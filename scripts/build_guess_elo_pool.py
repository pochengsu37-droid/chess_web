#!/usr/bin/env python3
"""Build a curated, wide-Elo bundled game pool for Guess the Elo mode.

Collects verified standard chess games across:
  - FIDE / OTB games from local data/twic_masters.db (~80 games, 1000-2850 Elo)
  - Lichess online games from public standard arenas (~60 games, ~700-2500 Elo)
  - Chess.com online games from public club members (~50 games, ~400-2400 Elo)

Writes d:/chess training app/js/guess-elo-data.js.
"""
from __future__ import annotations

import hashlib
import json
import random
import re
import sqlite3
import time
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
TWIC_DB = ROOT / "data" / "twic_masters.db"
OUT_JS = ROOT / "js" / "guess-elo-data.js"
UA = {"User-Agent": "chess-training-studio/1.0 (guess-the-elo-pool-builder)"}

TAG_RE = re.compile(r'^\[(\w+)\s+"(.*)"\]\s*$')
COMMENT_RE = re.compile(r"\{[^}]*\}")
NAG_RE = re.compile(r"\$\d+")
RESULT_TAIL_RE = re.compile(r"\s*(1-0|0-1|1/2-1/2|\*)\s*$")
MOVE_NUM_RE = re.compile(r"^\d+\.(\.\.)?")
SAN_RE = re.compile(r"^(O-O(-O)?|[KQRBN]?[a-h]?[1-8]?x?[a-h][1-8](=[QRBN])?)[+#]?$")


def clean_movetext(raw: str) -> str:
    text = COMMENT_RE.sub(" ", raw)
    # Strip parenthesized variations iteratively
    while True:
        nxt = re.sub(r"\([^()]*\)", " ", text)
        if nxt == text:
            break
        text = nxt
    text = NAG_RE.sub(" ", text)
    text = RESULT_TAIL_RE.sub("", text)
    tokens = []
    for tok in text.split():
        if tok in ("1-0", "0-1", "1/2-1/2", "*"):
            break
        tok = MOVE_NUM_RE.sub("", tok).strip()
        if not tok:
            continue
        if tok in ("1-0", "0-1", "1/2-1/2", "*"):
            break
        tok = tok.rstrip("!?")
        if not SAN_RE.match(tok):
            return ""
        tokens.append(tok)
    return " ".join(tokens)


def infer_time_class(tc_str: str) -> tuple[str, str]:
    """Return (timeClass, displayTimeControl) from a PGN TimeControl tag."""
    if not tc_str or tc_str in ("-", "?"):
        return "classical", "OTB"
    m = re.match(r"^(\d+)\+(\d+)$", tc_str.strip())
    if m:
        base, inc = int(m.group(1)), int(m.group(2))
        est = base + 40 * inc
        base_label = f"{base // 60}" if base % 60 == 0 else f"{base / 60:.1f}".rstrip("0").rstrip(".")
        disp = f"{base_label}+{inc}"
    else:
        m2 = re.match(r"^(\d+)$", tc_str.strip())
        if not m2:
            return "rapid", tc_str.strip()
        base = int(m2.group(1))
        est = base
        if base >= 86400:
            return "classical", "Daily"
        disp = f"{base // 60}+0" if base % 60 == 0 else f"{base}s"
    if est < 180:
        return "bullet", disp
    if est < 480:
        return "blitz", disp
    if est < 1500:
        return "rapid", disp
    return "classical", disp


def map_termination(raw_term: str, result: str, moves: str) -> str:
    last_move = moves.split()[-1] if moves else ""
    if last_move.endswith("#"):
        return "Checkmate"
    if result == "1/2-1/2":
        return "Draw"
    t = (raw_term or "").strip().lower()
    if "time" in t or "flag" in t:
        return "Time forfeit"
    if "checkmate" in t or "mate" in t:
        return "Checkmate"
    if "resign" in t:
        return "Resignation"
    if "abandon" in t:
        return "Resignation"
    return "Resignation"


def parse_pgn_games(pgn_text: str) -> list[tuple[dict[str, str], str]]:
    games: list[tuple[dict[str, str], str]] = []
    headers: dict[str, str] = {}
    moves_lines: list[str] = []
    in_moves = False
    for line in pgn_text.splitlines():
        s = line.strip()
        m = TAG_RE.match(s)
        if m:
            if in_moves:
                if headers and moves_lines:
                    games.append((headers, " ".join(moves_lines)))
                headers = {}
                moves_lines = []
                in_moves = False
            headers[m.group(1)] = m.group(2)
        elif s:
            in_moves = True
            moves_lines.append(s)
    if headers and moves_lines:
        games.append((headers, " ".join(moves_lines)))
    return games


def http_get_text(url: str, accept: str = "application/json", timeout: int = 12, max_bytes: int | None = None) -> str:
    headers = {**UA, "Accept": accept}
    req = urllib.request.Request(url, headers=headers)
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        if max_bytes is None:
            return resp.read().decode("utf-8", errors="replace")
        chunks: list[bytes] = []
        total = 0
        while total < max_bytes:
            chunk = resp.read(min(16384, max_bytes - total))
            if not chunk:
                break
            chunks.append(chunk)
            total += len(chunk)
        return b"".join(chunks).decode("utf-8", errors="replace")


def collect_otb_games(target_per_band: int = 12) -> list[dict]:
    if not TWIC_DB.exists():
        print(f"[OTB] Database not found: {TWIC_DB}")
        return []

    bands = [
        (1000, 1400),
        (1400, 1700),
        (1700, 2000),
        (2000, 2200),
        (2200, 2400),
        (2400, 2600),
        (2600, 2850),
    ]
    out: list[dict] = []
    con = sqlite3.connect(TWIC_DB)
    cur = con.cursor()
    rng = random.Random(20261222)

    try:
        for lo, hi in bands:
            # Fast indexed count within band (filter online/blitz/rapid events in Python so SQLite uses white_elo index)
            cnt = cur.execute(
                "SELECT COUNT(*) FROM games WHERE white_elo >= ? AND white_elo < ?",
                (lo, hi),
            ).fetchone()[0]
            if cnt == 0:
                continue

            bad_event_keywords = (
                "titled tuesday", "speedchess", "speed chess", "online", "blitz",
                "rapid", "bullet", "chess.com", "lichess", "3-0", "3+0", "1+0",
                "arena", "late titled",
            )
            band_games: list[dict] = []
            seen_local: set[str] = set()
            elo_counts: dict[int, int] = {}
            attempts = 0
            while len(band_games) < target_per_band and attempts < 120:
                attempts += 1
                offset = rng.randint(0, max(0, cnt - 12))
                rows = cur.execute(
                    """SELECT white, black, white_elo, black_elo, result, eco, opening,
                              event, date, site, moves
                       FROM games
                       WHERE white_elo >= ? AND white_elo < ?
                       LIMIT 12 OFFSET ?""",
                    (lo, hi, offset),
                ).fetchall()
                rng.shuffle(rows)
                for row in rows:
                    if len(band_games) >= target_per_band:
                        break
                    white, black, welo, belo, result, eco, opening, event, date, site, raw_moves = row
                    if not welo or not belo:
                        continue
                    ev_lower = (event or "").lower()
                    if any(k in ev_lower for k in bad_event_keywords):
                        continue
                    if not (400 <= welo <= 2900 and 400 <= belo <= 2900):
                        continue
                    if abs(welo - belo) > 450:
                        continue
                    if result not in ("1-0", "0-1", "1/2-1/2"):
                        continue
                    welo_int = int(welo)
                    if elo_counts.get(welo_int, 0) >= 1 and attempts < 70:
                        continue
                    moves = clean_movetext(raw_moves or "")
                    if not moves:
                        continue
                    plies = len(moves.split())
                    if not (24 <= plies <= 140):
                        continue
                    gid = "otb-" + hashlib.sha1(f"{white}|{black}|{date}|{moves[:80]}".encode()).hexdigest()[:12]
                    if gid in seen_local:
                        continue
                    seen_local.add(gid)
                    elo_counts[welo_int] = elo_counts.get(welo_int, 0) + 1
                    term = map_termination("", result, moves)
                    band_games.append(
                        {
                            "id": gid,
                            "source": "otb",
                            "platformLabel": "FIDE / OTB",
                            "timeClass": "classical",
                            "timeControl": "OTB",
                            "result": result,
                            "termination": term,
                            "white": (white or "Unknown").strip(),
                            "black": (black or "Unknown").strip(),
                            "whiteElo": welo_int,
                            "blackElo": int(belo),
                            "eco": (eco or "").strip(),
                            "opening": (opening or "").strip(),
                            "event": (event or "OTB Tournament").strip(),
                            "date": (date or "").strip().replace("-", "."),
                            "site": (site or "").strip() if (site or "").startswith("http") else "",
                            "moves": moves,
                        }
                    )
            print(f"[OTB] Band {lo}-{hi}: collected {len(band_games)}")
            out.extend(band_games)
    finally:
        con.close()
    return out


def collect_lichess_games(target: int = 60) -> list[dict]:
    out: list[dict] = []
    seen_ids: set[str] = set()
    try:
        data = json.loads(http_get_text("https://lichess.org/api/tournament", timeout=15))
    except Exception as exc:
        print(f"[Lichess] Tournament list failed: {exc}")
        return out

    pool_arenas = []
    for bucket in ("finished", "started"):
        for t in data.get(bucket, []):
            variant = (t.get("variant") or {}).get("key", "")
            perf = (t.get("perf") or {}).get("key", "")
            if variant != "standard":
                continue
            if perf not in ("bullet", "blitz", "rapid", "classical"):
                continue
            if not t.get("id"):
                continue
            max_r = (t.get("maxRating") or {}).get("rating")
            pool_arenas.append((t["id"], t.get("fullName", "Lichess Arena"), perf, max_r))

    # Prefer a diverse mix: rating-capped arenas first, then open arenas
    rng = random.Random(20261223)
    capped = [a for a in pool_arenas if a[3] is not None]
    open_a = [a for a in pool_arenas if a[3] is None]
    rng.shuffle(capped)
    rng.shuffle(open_a)
    selected_arenas = capped[:10] + open_a[:10]
    print(f"[Lichess] Found {len(pool_arenas)} standard arenas; sampling {len(selected_arenas)}")

    for tid, tname, perf, max_r in selected_arenas:
        if len(out) >= target:
            break
        try:
            url = f"https://lichess.org/api/tournament/{tid}/games?opening=true&clocks=false&evals=false"
            pgn = http_get_text(url, accept="application/x-chess-pgn", timeout=12, max_bytes=65000)
        except Exception as exc:
            print(f"[Lichess] Arena {tid} failed: {exc}")
            continue

        parsed = parse_pgn_games(pgn)
        rng.shuffle(parsed)
        added_here = 0
        max_per_arena = 8 if max_r else 6
        for h, raw_mt in parsed:
            if len(out) >= target or added_here >= max_per_arena:
                break
            if h.get("Variant", "Standard").lower() != "standard":
                continue
            if "FEN" in h or "SetUp" in h:
                continue
            result = h.get("Result", "")
            if result not in ("1-0", "0-1", "1/2-1/2"):
                continue
            try:
                welo = int(h.get("WhiteElo", "0"))
                belo = int(h.get("BlackElo", "0"))
            except ValueError:
                continue
            if not (400 <= welo <= 2850 and 400 <= belo <= 2850):
                continue
            moves = clean_movetext(raw_mt)
            if not moves:
                continue
            plies = len(moves.split())
            if not (20 <= plies <= 150):
                continue
            site = h.get("Site", "")
            game_id = h.get("GameId") or hashlib.sha1(f"{site}|{moves[:80]}".encode()).hexdigest()[:10]
            gid = f"li-{game_id}"
            if gid in seen_ids:
                continue
            seen_ids.add(gid)
            tclass, tdisp = infer_time_class(h.get("TimeControl", ""))
            if perf in ("bullet", "blitz", "rapid", "classical"):
                tclass = perf
            term = map_termination(h.get("Termination", ""), result, moves)
            out.append(
                {
                    "id": gid,
                    "source": "lichess",
                    "platformLabel": "Lichess",
                    "timeClass": tclass,
                    "timeControl": tdisp,
                    "result": result,
                    "termination": term,
                    "white": (h.get("White") or "Anonymous").strip(),
                    "black": (h.get("Black") or "Anonymous").strip(),
                    "whiteElo": welo,
                    "blackElo": belo,
                    "eco": (h.get("ECO") or "").strip(),
                    "opening": (h.get("Opening") or "").strip(),
                    "event": (h.get("Event") or tname).strip(),
                    "date": (h.get("UTCDate") or h.get("Date") or "").strip(),
                    "site": site if site.startswith("http") else "",
                    "moves": moves,
                }
            )
            added_here += 1
        time.sleep(0.25)

    # Also grab a few games from rated players across varied ratings using Lichess TV / known bracket users if needed
    print(f"[Lichess] Collected {len(out)} games from arenas")
    return out


def map_chesscom_result(g: dict) -> tuple[str, str]:
    w_res = ((g.get("white") or {}).get("result") or "").lower()
    b_res = ((g.get("black") or {}).get("result") or "").lower()
    draw_codes = {"agreed", "stalemate", "repetition", "insufficient", "50move", "timevsinsufficient"}
    if w_res == "win":
        result = "1-0"
        loser = b_res
    elif b_res == "win":
        result = "0-1"
        loser = w_res
    else:
        return "1/2-1/2", "Draw"

    if loser == "checkmated":
        term = "Checkmate"
    elif loser == "timeout":
        term = "Time forfeit"
    elif loser in ("resigned", "abandoned"):
        term = "Resignation"
    elif loser in draw_codes:
        term = "Draw"
    else:
        term = "Resignation"
    return result, term


def collect_chesscom_games(target: int = 50) -> list[dict]:
    out: list[dict] = []
    seen_ids: set[str] = set()
    clubs = [
        "chess-com-developer-community",
        "team-usa",
        "chess-com-official",
    ]
    rng = random.Random(20261224)
    members: list[str] = []
    for club in clubs:
        try:
            d = json.loads(http_get_text(f"https://api.chess.com/pub/club/{club}/members", timeout=12))
            for bucket in ("weekly", "monthly"):
                for m in d.get(bucket, [])[:120]:
                    u = m.get("username")
                    if u:
                        members.append(u)
        except Exception as exc:
            print(f"[Chess.com] Club {club} failed: {exc}")

    members = list(dict.fromkeys(members))
    rng.shuffle(members)
    print(f"[Chess.com] Candidate members: {len(members)}")

    checked = 0
    for user in members:
        if len(out) >= target or checked >= 35:
            break
        checked += 1
        try:
            arch = json.loads(
                http_get_text(f"https://api.chess.com/pub/player/{user.lower()}/games/archives", timeout=10)
            )
            archives = arch.get("archives") or []
            if not archives:
                continue
            latest_url = archives[-1]
            data = json.loads(http_get_text(latest_url, timeout=12))
        except Exception:
            continue

        games = data.get("games") or []
        rng.shuffle(games)
        added_user = 0
        for g in games:
            if len(out) >= target or added_user >= 3:
                break
            if g.get("rules") != "chess" or not g.get("rated"):
                continue
            pgn = g.get("pgn") or ""
            if not pgn or "[FEN " in pgn or "[SetUp " in pgn:
                continue
            tc = g.get("time_class", "")
            if tc not in ("bullet", "blitz", "rapid", "classical"):
                continue
            w = g.get("white") or {}
            b = g.get("black") or {}
            welo = int(w.get("rating") or 0)
            belo = int(b.get("rating") or 0)
            if not (400 <= welo <= 2850 and 400 <= belo <= 2850):
                continue
            parsed = parse_pgn_games(pgn)
            if not parsed:
                continue
            h, raw_mt = parsed[0]
            moves = clean_movetext(raw_mt)
            if not moves:
                continue
            plies = len(moves.split())
            if not (20 <= plies <= 150):
                continue
            result, term = map_chesscom_result(g)
            _, tc_disp = infer_time_class(str(g.get("time_control") or ""))
            url = g.get("url") or ""
            gid = "cc-" + hashlib.sha1((url or f"{w.get('username')}|{b.get('username')}|{moves[:80]}").encode()).hexdigest()[:12]
            if gid in seen_ids:
                continue
            seen_ids.add(gid)
            eco_url = g.get("eco") or h.get("ECOUrl") or ""
            opening = ""
            if eco_url:
                opening = eco_url.rstrip("/").split("/")[-1].replace("-", " ")
                opening = re.sub(r"\s+\d+.*$", "", opening).strip()
            out.append(
                {
                    "id": gid,
                    "source": "chesscom",
                    "platformLabel": "Chess.com",
                    "timeClass": tc,
                    "timeControl": tc_disp,
                    "result": result,
                    "termination": term,
                    "white": str(w.get("username") or "Player").strip(),
                    "black": str(b.get("username") or "Player").strip(),
                    "whiteElo": welo,
                    "blackElo": belo,
                    "eco": (h.get("ECO") or "").strip(),
                    "opening": opening,
                    "event": f"Rated {tc.title()} game",
                    "date": (h.get("Date") or "").strip(),
                    "site": url if url.startswith("http") else "",
                    "moves": moves,
                }
            )
            added_user += 1
        time.sleep(0.15)

    print(f"[Chess.com] Collected {len(out)} games from {checked} players")
    return out


def main() -> None:
    otb = collect_otb_games(target_per_band=12)
    lichess = collect_lichess_games(target=60)
    chesscom = collect_chesscom_games(target=50)

    all_games = otb + lichess + chesscom
    dedup: dict[str, dict] = {}
    for g in all_games:
        dedup[g["id"]] = g
    games = list(dedup.values())

    rng = random.Random(20261225)
    rng.shuffle(games)

    OUT_JS.parent.mkdir(parents=True, exist_ok=True)
    header = (
        "/**\n"
        " * Curated wide-Elo bundled game pool for Guess the Elo mode.\n"
        " * Generated by scripts/build_guess_elo_pool.py\n"
        f" * Total games: {len(games)}\n"
        " */\n"
        "(function (global) {\n"
        "  'use strict';\n"
        "  const ChessApp = (global.ChessApp = global.ChessApp || {});\n"
        "  ChessApp.GUESS_ELO_GAMES = "
    )
    body = json.dumps(games, ensure_ascii=False, separators=(",", ":"))
    OUT_JS.write_text(header + body + ";\n})(window);\n", encoding="utf-8")

    by_src: dict[str, int] = {}
    by_band: dict[str, int] = {}
    by_tc: dict[str, int] = {}
    for g in games:
        by_src[g["source"]] = by_src.get(g["source"], 0) + 1
        by_tc[g["timeClass"]] = by_tc.get(g["timeClass"], 0) + 1
        avg = (g["whiteElo"] + g["blackElo"]) // 2
        if avg < 1000:
            b = "<1000"
        elif avg < 1400:
            b = "1000-1399"
        elif avg < 1800:
            b = "1400-1799"
        elif avg < 2200:
            b = "1800-2199"
        elif avg < 2500:
            b = "2200-2499"
        else:
            b = "2500+"
        by_band[b] = by_band.get(b, 0) + 1

    print(f"\nWrote {len(games)} games ({OUT_JS.stat().st_size / 1024:.1f} KB) to {OUT_JS}")
    print("By source:", by_src)
    print("By timeClass:", by_tc)
    print("By avg Elo band:", dict(sorted(by_band.items())))


if __name__ == "__main__":
    main()
