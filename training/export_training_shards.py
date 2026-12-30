#!/usr/bin/env python3
"""Multiprocess training shard exporter for Stage 1 (base) and Stage 2 (player).

Subcommands:
  base    Export general TWIC + Lichess games into compact compressed .npz shards.
  player  Export a single target player's moves (from SQLite DBs and/or raw PGNs)
          for Stage 2 fine-tuning, plus an optional weighted opening_book.json.

Only uses stdlib, python-chess, and numpy so it runs cleanly on the local PC.
"""
from __future__ import annotations

import argparse
import collections
import concurrent.futures as cf
import hashlib
import io
import json
import os
import re
import sqlite3
import sys
import time
import unicodedata
from pathlib import Path
from typing import Dict, Iterable, List, Optional, Sequence, Tuple

import chess
import chess.pgn
import numpy as np

# Allow running both as `python training/export_training_shards.py` and as a module.
_THIS_DIR = Path(__file__).resolve().parent
if str(_THIS_DIR) not in sys.path:
    sys.path.insert(0, str(_THIS_DIR))

from chess_encoding import (
    NUM_MOVES,
    encode_board_compact,
    encode_move,
    save_move_vocab,
)

RESULT_TO_WHITE = {
    "1-0": 1,
    "0-1": -1,
    "1/2-1/2": 0,
}

_TC_BASE_RE = re.compile(r"^(\d+)")
_NON_WORD_RE = re.compile(r"[^\w]+", re.UNICODE)
_BAD_TERM_RE = re.compile(r"abandoned|unterminated", re.IGNORECASE)


def _norm_name(s: str) -> str:
    s = unicodedata.normalize("NFKD", s or "")
    s = "".join(c for c in s if not unicodedata.combining(c))
    return " ".join(_NON_WORD_RE.sub(" ", s.lower()).split())


def _parse_base_seconds(time_control: Optional[str]) -> Optional[int]:
    """Return base clock seconds, or None if missing/OTB/unknown."""
    if not time_control:
        return None
    tc = time_control.strip()
    if not tc or tc == "-":
        return None
    m = _TC_BASE_RE.match(tc)
    return int(m.group(1)) if m else None


def _is_val_game(key: str, val_ratio: float, seed: int) -> bool:
    if val_ratio <= 0.0:
        return False
    digest = hashlib.blake2b(f"{seed}:{key}".encode("utf-8"), digest_size=8).digest()
    bucket = int.from_bytes(digest, "little") / float(1 << 64)
    return bucket < val_ratio


def _pos_key3(board: chess.Board) -> str:
    return f"{board.board_fen()} {'w' if board.turn else 'b'} {board.castling_xfen()}"


def _game_passes_filters(
    result: Optional[str],
    white_elo: Optional[int],
    black_elo: Optional[int],
    time_control: Optional[str],
    termination: Optional[str],
    min_elo: int,
    min_base_seconds: int,
) -> bool:
    if result not in RESULT_TO_WHITE:
        return False
    if termination and _BAD_TERM_RE.search(termination):
        return False
    if min_base_seconds > 0:
        base_sec = _parse_base_seconds(time_control)
        # Keep NULL/empty OTB time controls (TWIC); filter only when numeric TC is present.
        if base_sec is not None and base_sec < min_base_seconds:
            return False
    if min_elo > 0:
        w = int(white_elo) if white_elo is not None else 0
        b = int(black_elo) if black_elo is not None else 0
        if w <= 0 and b <= 0:
            return False
        if (w > 0 and w < min_elo) or (b > 0 and b < min_elo):
            return False
    return True


def _empty_result() -> Tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    return (
        np.empty((0, 64), dtype=np.uint8),
        np.empty((0, 3), dtype=np.uint8),
        np.empty((0,), dtype=np.int16),
        np.empty((0,), dtype=np.int8),
    )


def _process_base_batch(args: Tuple) -> Tuple:
    """Top-level worker function for Windows-safe ProcessPoolExecutor."""
    rows, min_plies, skip_opening_plies, val_ratio, seed = args

    tr_sq, tr_mt, tr_mv, tr_vl = [], [], [], []
    va_sq, va_mt, va_mv, va_vl = [], [], [], []
    games_ok = 0
    games_err = 0

    for key, result, moves_str in rows:
        white_val = RESULT_TO_WHITE.get(result)
        if white_val is None or not moves_str:
            games_err += 1
            continue
        tokens = moves_str.split()
        if len(tokens) < min_plies:
            continue

        board = chess.Board()
        game_sq = []
        game_mt = []
        game_mv = []
        game_vl = []
        ok = True

        for ply, san in enumerate(tokens):
            try:
                move = board.parse_san(san)
            except (chess.InvalidMoveError, chess.IllegalMoveError, chess.AmbiguousMoveError, ValueError):
                ok = False
                break
            if ply >= skip_opening_plies:
                sq, mt = encode_board_compact(board)
                mv_idx = encode_move(move, board.turn)
                val = white_val if board.turn == chess.WHITE else -white_val
                game_sq.append(sq)
                game_mt.append(mt)
                game_mv.append(mv_idx)
                game_vl.append(val)
            board.push(move)

        if not ok or not game_sq:
            if not ok:
                games_err += 1
            continue

        games_ok += 1
        if _is_val_game(key, val_ratio, seed):
            va_sq.extend(game_sq)
            va_mt.extend(game_mt)
            va_mv.extend(game_mv)
            va_vl.extend(game_vl)
        else:
            tr_sq.extend(game_sq)
            tr_mt.extend(game_mt)
            tr_mv.extend(game_mv)
            tr_vl.extend(game_vl)

    def _pack(sq, mt, mv, vl):
        if not sq:
            return _empty_result()
        return (
            np.asarray(sq, dtype=np.uint8),
            np.asarray(mt, dtype=np.uint8),
            np.asarray(mv, dtype=np.int16),
            np.asarray(vl, dtype=np.int8),
        )

    return _pack(tr_sq, tr_mt, tr_mv, tr_vl), _pack(va_sq, va_mt, va_mv, va_vl), games_ok, games_err


def _process_player_batch(args: Tuple) -> Tuple:
    """Top-level worker function exporting only the target player's moves."""
    rows, min_plies, val_ratio, seed, export_book, book_max_plies = args

    tr_sq, tr_mt, tr_mv, tr_vl = [], [], [], []
    va_sq, va_mt, va_mv, va_vl = [], [], [], []
    book_counts: Dict[str, Dict[str, int]] = {}
    games_ok = 0
    games_err = 0

    for key, result, moves_str, target_white, target_black in rows:
        white_val = RESULT_TO_WHITE.get(result)
        if white_val is None or not moves_str:
            games_err += 1
            continue
        tokens = moves_str.split()
        if len(tokens) < min_plies:
            continue

        board = chess.Board()
        game_sq = []
        game_mt = []
        game_mv = []
        game_vl = []
        local_book: List[Tuple[str, str]] = []
        ok = True

        for ply, san in enumerate(tokens):
            try:
                move = board.parse_san(san)
            except (chess.InvalidMoveError, chess.IllegalMoveError, chess.AmbiguousMoveError, ValueError):
                ok = False
                break

            is_target_turn = (board.turn == chess.WHITE and target_white) or (
                board.turn == chess.BLACK and target_black
            )
            if is_target_turn:
                sq, mt = encode_board_compact(board)
                mv_idx = encode_move(move, board.turn)
                val = white_val if board.turn == chess.WHITE else -white_val
                game_sq.append(sq)
                game_mt.append(mt)
                game_mv.append(mv_idx)
                game_vl.append(val)
                if export_book and ply < book_max_plies:
                    local_book.append((_pos_key3(board), move.uci()))
            board.push(move)

        if not ok or not game_sq:
            if not ok:
                games_err += 1
            continue

        games_ok += 1
        if export_book:
            for fk, uci in local_book:
                d = book_counts.setdefault(fk, {})
                d[uci] = d.get(uci, 0) + 1

        if _is_val_game(key, val_ratio, seed):
            va_sq.extend(game_sq)
            va_mt.extend(game_mt)
            va_mv.extend(game_mv)
            va_vl.extend(game_vl)
        else:
            tr_sq.extend(game_sq)
            tr_mt.extend(game_mt)
            tr_mv.extend(game_mv)
            tr_vl.extend(game_vl)

    def _pack(sq, mt, mv, vl):
        if not sq:
            return _empty_result()
        return (
            np.asarray(sq, dtype=np.uint8),
            np.asarray(mt, dtype=np.uint8),
            np.asarray(mv, dtype=np.int16),
            np.asarray(vl, dtype=np.int8),
        )

    return _pack(tr_sq, tr_mt, tr_mv, tr_vl), _pack(va_sq, va_mt, va_mv, va_vl), book_counts, games_ok, games_err


class ShardWriter:
    """Buffers compact arrays in RAM and flushes compressed .npz shards."""

    def __init__(self, out_dir: Path, prefix: str, shard_size: int):
        self.out_dir = out_dir
        self.prefix = prefix
        self.shard_size = max(1, shard_size)
        self.sq_buf: List[np.ndarray] = []
        self.mt_buf: List[np.ndarray] = []
        self.mv_buf: List[np.ndarray] = []
        self.vl_buf: List[np.ndarray] = []
        self.buffered = 0
        self.shard_idx = 0
        self.total_positions = 0
        self.files: List[Dict[str, object]] = []

    def add(self, sq: np.ndarray, mt: np.ndarray, mv: np.ndarray, vl: np.ndarray) -> None:
        if sq.shape[0] == 0:
            return
        self.sq_buf.append(sq)
        self.mt_buf.append(mt)
        self.mv_buf.append(mv)
        self.vl_buf.append(vl)
        self.buffered += int(sq.shape[0])

        while self.buffered >= self.shard_size:
            self._flush(self.shard_size)

    def _flush(self, count: Optional[int] = None) -> None:
        if self.buffered == 0:
            return
        sq_all = np.concatenate(self.sq_buf, axis=0)
        mt_all = np.concatenate(self.mt_buf, axis=0)
        mv_all = np.concatenate(self.mv_buf, axis=0)
        vl_all = np.concatenate(self.vl_buf, axis=0)

        take = sq_all.shape[0] if count is None else min(count, sq_all.shape[0])
        out_name = f"{self.prefix}_{self.shard_idx:04d}.npz"
        out_path = self.out_dir / out_name
        np.savez_compressed(
            out_path,
            squares=sq_all[:take],
            meta=mt_all[:take],
            move_id=mv_all[:take],
            value=vl_all[:take],
        )
        self.files.append({"file": out_name, "positions": int(take)})
        self.total_positions += int(take)
        self.shard_idx += 1

        if take < sq_all.shape[0]:
            self.sq_buf = [sq_all[take:]]
            self.mt_buf = [mt_all[take:]]
            self.mv_buf = [mv_all[take:]]
            self.vl_buf = [vl_all[take:]]
            self.buffered = int(sq_all.shape[0] - take)
        else:
            self.sq_buf.clear()
            self.mt_buf.clear()
            self.mv_buf.clear()
            self.vl_buf.clear()
            self.buffered = 0

    def close(self) -> None:
        self._flush(None)


def _open_ro_sqlite(path: Path) -> sqlite3.Connection:
    uri = f"file:{path.resolve().as_posix()}?mode=ro"
    con = sqlite3.connect(uri, uri=True, timeout=60)
    con.execute("PRAGMA query_only=ON")
    con.execute("PRAGMA cache_size=-131072")
    return con


def _stream_base_db_rows(
    db_path: Path,
    budget: int,
    min_elo: int,
    min_base_seconds: int,
    min_plies: int,
) -> Iterable[Tuple[str, str, str]]:
    """Yield up to `budget` (or all if budget<=0) filtered (key, result, moves) rows."""
    db_name = db_path.name
    con = _open_ro_sqlite(db_path)
    try:
        cols = {r[1] for r in con.execute("PRAGMA table_info(games)")}
        has_tc = "time_control" in cols
        has_term = "termination" in cols
        tc_expr = "time_control" if has_tc else "NULL"
        term_expr = "termination" if has_term else "NULL"

        sql = (
            f"SELECT id, result, white_elo, black_elo, {tc_expr}, {term_expr}, moves "
            f"FROM games"
        )
        yielded = 0
        cur = con.execute(sql)
        for gid, result, welo, belo, tc, term, moves in cur:
            if not moves:
                continue
            if not _game_passes_filters(result, welo, belo, tc, term, min_elo, min_base_seconds):
                continue
            if len(moves.split()) < min_plies:
                continue
            yield (f"{db_name}:{gid}", result, moves)
            yielded += 1
            if budget > 0 and yielded >= budget:
                break
    finally:
        con.close()


def _distribute_budget(db_paths: List[Path], max_games: int) -> List[int]:
    """Allocate per-DB budgets so smaller DBs (e.g., Lichess) aren't starved."""
    if max_games <= 0:
        return [0 for _ in db_paths]
    # Check available sizes roughly via file size, giving each DB an equal share
    # capped gently if a file is very small, leaving leftovers handled cleanly.
    n = len(db_paths)
    base_share = max_games // n
    rem = max_games % n
    budgets = [base_share + (1 if i < rem else 0) for i in range(n)]
    return budgets


def cmd_base(args: argparse.Namespace) -> None:
    t0 = time.time()
    out_dir = Path(args.out)
    out_dir.mkdir(parents=True, exist_ok=True)

    db_paths = [Path(p) for p in args.dbs]
    missing = [p for p in db_paths if not p.exists()]
    if missing:
        raise FileNotFoundError(f"Database file(s) not found: {', '.join(str(p) for p in missing)}")

    budgets = _distribute_budget(db_paths, args.max_games)
    print(
        f"[base] Exporting from {len(db_paths)} DB(s) -> {out_dir}\n"
        f"  max_games={args.max_games} (per-DB target budgets: {dict(zip([p.name for p in db_paths], budgets))})\n"
        f"  min_elo={args.min_elo}, min_base_seconds={args.min_base_seconds}, "
        f"min_plies={args.min_plies}, skip_opening_plies={args.skip_opening_plies}, val_ratio={args.val_ratio}"
    )

    train_writer = ShardWriter(out_dir, "train", args.shard_size)
    val_writer = ShardWriter(out_dir, "val", args.shard_size)

    workers = max(1, args.workers)
    batch_size = max(50, args.batch_size)
    total_games_ok = 0
    total_games_err = 0
    per_db_games: Dict[str, int] = {}

    def _consume_future(fut: cf.Future, db_label: str) -> None:
        nonlocal total_games_ok, total_games_err
        (tr_sq, tr_mt, tr_mv, tr_vl), (va_sq, va_mt, va_mv, va_vl), ok, err = fut.result()
        train_writer.add(tr_sq, tr_mt, tr_mv, tr_vl)
        val_writer.add(va_sq, va_mt, va_mv, va_vl)
        total_games_ok += ok
        total_games_err += err
        per_db_games[db_label] = per_db_games.get(db_label, 0) + ok

    # If a DB returns fewer than its share, roll unused budget forward to later DBs.
    remaining_global = args.max_games if args.max_games > 0 else 0
    with cf.ProcessPoolExecutor(max_workers=workers) as ex:
        for idx, (db_path, share) in enumerate(zip(db_paths, budgets)):
            if args.max_games > 0:
                left_dbs = len(db_paths) - idx
                budget = min(remaining_global, max(share, remaining_global // left_dbs))
                if budget <= 0:
                    continue
            else:
                budget = 0

            print(f"  -> Reading {db_path.name} (budget={'ALL' if budget == 0 else f'{budget:,}'})...")
            db_t0 = time.time()
            db_selected = 0
            pending: List[cf.Future] = []
            batch: List[Tuple[str, str, str]] = []

            for row in _stream_base_db_rows(
                db_path, budget, args.min_elo, args.min_base_seconds, args.min_plies
            ):
                batch.append(row)
                db_selected += 1
                if len(batch) >= batch_size:
                    payload = (batch, args.min_plies, args.skip_opening_plies, args.val_ratio, args.seed)
                    pending.append(ex.submit(_process_base_batch, payload))
                    batch = []
                    if len(pending) >= workers * 2:
                        _consume_future(pending.pop(0), db_path.name)
            if batch:
                payload = (batch, args.min_plies, args.skip_opening_plies, args.val_ratio, args.seed)
                pending.append(ex.submit(_process_base_batch, payload))
            for fut in pending:
                _consume_future(fut, db_path.name)

            if args.max_games > 0:
                remaining_global = max(0, remaining_global - db_selected)
            print(
                f"     {db_path.name}: selected={db_selected:,}, parsed_ok={per_db_games.get(db_path.name, 0):,} "
                f"({time.time() - db_t0:.1f}s)"
            )

    train_writer.close()
    val_writer.close()
    save_move_vocab(out_dir / "move_vocab.json")

    manifest = {
        "mode": "base",
        "num_moves": NUM_MOVES,
        "num_planes": 18,
        "games_ok": total_games_ok,
        "games_err": total_games_err,
        "per_db_games": per_db_games,
        "train_positions": train_writer.total_positions,
        "val_positions": val_writer.total_positions,
        "train_shards": train_writer.files,
        "val_shards": val_writer.files,
        "filters": {
            "max_games": args.max_games,
            "min_elo": args.min_elo,
            "min_base_seconds": args.min_base_seconds,
            "min_plies": args.min_plies,
            "skip_opening_plies": args.skip_opening_plies,
            "val_ratio": args.val_ratio,
            "seed": args.seed,
        },
        "elapsed_seconds": round(time.time() - t0, 2),
    }
    (out_dir / "manifest.json").write_text(json.dumps(manifest, indent=2), encoding="utf-8")
    print(
        f"[base] Done in {manifest['elapsed_seconds']}s — "
        f"games={total_games_ok:,} (err={total_games_err:,}), "
        f"train={train_writer.total_positions:,} pos ({len(train_writer.files)} shards), "
        f"val={val_writer.total_positions:,} pos ({len(val_writer.files)} shards)"
    )


def _compile_aliases(raw_values: Sequence[str]) -> List[str]:
    aliases: List[str] = []
    for raw in raw_values:
        for part in raw.split(";"):
            norm = _norm_name(part)
            if norm and norm not in aliases:
                aliases.append(norm)
    if not aliases:
        raise ValueError("--player must contain at least one non-empty name or alias")
    return aliases


def _name_matches(name: Optional[str], aliases: Sequence[str], exact: bool) -> bool:
    if not name:
        return False
    norm = _norm_name(name)
    if exact:
        return norm in aliases
    return any(a in norm for a in aliases)


def _iter_player_db_rows(
    db_path: Path,
    aliases: Sequence[str],
    exact: bool,
    min_base_seconds: int,
    min_plies: int,
) -> Iterable[Tuple[str, str, str, bool, bool]]:
    db_name = db_path.name
    con = _open_ro_sqlite(db_path)
    try:
        cols = {r[1] for r in con.execute("PRAGMA table_info(games)")}
        tc_expr = "time_control" if "time_control" in cols else "NULL"
        term_expr = "termination" if "termination" in cols else "NULL"

        where_parts = []
        params: List[str] = []
        for alias in aliases:
            pat = alias if exact else f"%{alias}%"
            where_parts.append("white LIKE ? COLLATE NOCASE")
            params.append(pat)
            where_parts.append("black LIKE ? COLLATE NOCASE")
            params.append(pat)

        sql = (
            f"SELECT id, white, black, result, {tc_expr}, {term_expr}, moves "
            f"FROM games WHERE " + " OR ".join(where_parts)
        )
        cur = con.execute(sql, params)
        for gid, white, black, result, tc, term, moves in cur:
            if not moves:
                continue
            if not _game_passes_filters(result, None, None, tc, term, 0, min_base_seconds):
                continue
            if len(moves.split()) < min_plies:
                continue
            tw = _name_matches(white, aliases, exact)
            tb = _name_matches(black, aliases, exact)
            if not (tw or tb):
                continue
            yield (f"{db_name}:{gid}", result, moves, tw, tb)
    finally:
        con.close()


def _iter_player_pgn_rows(
    pgn_path: Path,
    aliases: Sequence[str],
    exact: bool,
    min_base_seconds: int,
    min_plies: int,
) -> Iterable[Tuple[str, str, str, bool, bool]]:
    pgn_name = pgn_path.name
    with pgn_path.open("r", encoding="utf-8", errors="replace") as f:
        idx = 0
        while True:
            game = chess.pgn.read_game(f)
            if game is None:
                break
            idx += 1
            headers = game.headers
            white = headers.get("White", "")
            black = headers.get("Black", "")
            tw = _name_matches(white, aliases, exact)
            tb = _name_matches(black, aliases, exact)
            if not (tw or tb):
                continue
            result = headers.get("Result", "")
            tc = headers.get("TimeControl")
            term = headers.get("Termination")
            if not _game_passes_filters(result, None, None, tc, term, 0, min_base_seconds):
                continue

            board = game.board()
            sans: List[str] = []
            ok = True
            for move in game.mainline_moves():
                try:
                    sans.append(board.san(move))
                    board.push(move)
                except Exception:
                    ok = False
                    break
            if not ok or len(sans) < min_plies:
                continue
            yield (f"{pgn_name}:{idx}", result, " ".join(sans), tw, tb)


def cmd_player(args: argparse.Namespace) -> None:
    t0 = time.time()
    aliases = _compile_aliases(args.player)
    out_dir = Path(args.out)
    out_dir.mkdir(parents=True, exist_ok=True)

    db_paths = [Path(p) for p in (args.dbs or [])]
    pgn_paths = [Path(p) for p in (args.pgns or [])]
    if not db_paths and not pgn_paths:
        raise ValueError("Provide at least one source via --dbs and/or --pgns")
    for p in db_paths + pgn_paths:
        if not p.exists():
            raise FileNotFoundError(f"Source file not found: {p}")

    print(
        f"[player] Exporting moves for {args.player!r} (aliases={aliases}, exact={args.exact}) -> {out_dir}\n"
        f"  dbs={[p.name for p in db_paths]}, pgns={[p.name for p in pgn_paths]}\n"
        f"  min_base_seconds={args.min_base_seconds}, min_plies={args.min_plies}, "
        f"val_ratio={args.val_ratio}, export_book={args.export_book}"
    )

    train_writer = ShardWriter(out_dir, "train", args.shard_size)
    val_writer = ShardWriter(out_dir, "val", args.shard_size)
    merged_book: Dict[str, Dict[str, int]] = {}
    total_games_ok = 0
    total_games_err = 0

    def _merge_book(part: Dict[str, Dict[str, int]]) -> None:
        for fk, moves in part.items():
            dst = merged_book.setdefault(fk, {})
            for uci, cnt in moves.items():
                dst[uci] = dst.get(uci, 0) + cnt

    def _all_rows() -> Iterable[Tuple[str, str, str, bool, bool]]:
        for dbp in db_paths:
            print(f"  -> Scanning DB {dbp.name}...")
            yield from _iter_player_db_rows(
                dbp, aliases, args.exact, args.min_base_seconds, args.min_plies
            )
        for pgnp in pgn_paths:
            print(f"  -> Scanning PGN {pgnp.name}...")
            yield from _iter_player_pgn_rows(
                pgnp, aliases, args.exact, args.min_base_seconds, args.min_plies
            )

    workers = max(1, args.workers)
    batch_size = max(50, args.batch_size)
    batch: List[Tuple[str, str, str, bool, bool]] = []
    seen_games = 0

    def _consume(fut: cf.Future) -> None:
        nonlocal total_games_ok, total_games_err
        (tr_sq, tr_mt, tr_mv, tr_vl), (va_sq, va_mt, va_mv, va_vl), part_book, ok, err = fut.result()
        train_writer.add(tr_sq, tr_mt, tr_mv, tr_vl)
        val_writer.add(va_sq, va_mt, va_mv, va_vl)
        if args.export_book:
            _merge_book(part_book)
        total_games_ok += ok
        total_games_err += err

    with cf.ProcessPoolExecutor(max_workers=workers) as ex:
        pending: List[cf.Future] = []
        for row in _all_rows():
            batch.append(row)
            seen_games += 1
            if args.max_games > 0 and seen_games >= args.max_games:
                break
            if len(batch) >= batch_size:
                payload = (batch, args.min_plies, args.val_ratio, args.seed, args.export_book, args.book_max_plies)
                pending.append(ex.submit(_process_player_batch, payload))
                batch = []
                if len(pending) >= workers * 2:
                    _consume(pending.pop(0))
        if batch:
            payload = (batch, args.min_plies, args.val_ratio, args.seed, args.export_book, args.book_max_plies)
            pending.append(ex.submit(_process_player_batch, payload))
        for fut in pending:
            _consume(fut)

    train_writer.close()
    val_writer.close()
    save_move_vocab(out_dir / "move_vocab.json")

    book_positions = 0
    if args.export_book:
        filtered_book: Dict[str, Dict[str, int]] = {}
        for fk, moves in merged_book.items():
            kept = {u: c for u, c in moves.items() if c >= args.book_min_count}
            if kept:
                # Sort descending by frequency for readability.
                filtered_book[fk] = dict(sorted(kept.items(), key=lambda kv: kv[1], reverse=True))
        book_positions = len(filtered_book)
        (out_dir / "opening_book.json").write_text(
            json.dumps(filtered_book, indent=2), encoding="utf-8"
        )

    manifest = {
        "mode": "player",
        "player": args.player,
        "aliases": aliases,
        "exact": args.exact,
        "num_moves": NUM_MOVES,
        "num_planes": 18,
        "games_ok": total_games_ok,
        "games_err": total_games_err,
        "train_positions": train_writer.total_positions,
        "val_positions": val_writer.total_positions,
        "train_shards": train_writer.files,
        "val_shards": val_writer.files,
        "opening_book_positions": book_positions,
        "filters": {
            "min_base_seconds": args.min_base_seconds,
            "min_plies": args.min_plies,
            "val_ratio": args.val_ratio,
            "book_max_plies": args.book_max_plies,
            "book_min_count": args.book_min_count,
            "seed": args.seed,
        },
        "elapsed_seconds": round(time.time() - t0, 2),
    }
    (out_dir / "manifest.json").write_text(json.dumps(manifest, indent=2), encoding="utf-8")
    print(
        f"[player] Done in {manifest['elapsed_seconds']}s — "
        f"games={total_games_ok:,} (err={total_games_err:,}), "
        f"train={train_writer.total_positions:,} pos, val={val_writer.total_positions:,} pos, "
        f"book_positions={book_positions:,}"
    )


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(description="Export SQLite/PGN chess games to compressed .npz training shards.")
    sub = p.add_subparsers(dest="command", required=True)

    pb = sub.add_parser("base", help="Stage 1: export TWIC + Lichess games for base pre-training.")
    pb.add_argument(
        "--dbs",
        nargs="+",
        default=["data/twic_masters.db", "data/twic_old.db", "data/lichess_monthly.db"],
        help="SQLite DB paths created by scripts/game_db.py",
    )
    pb.add_argument("--out", default="training/shards/base", help="Output shard directory")
    pb.add_argument("--max-games", type=int, default=300000, help="Total games cap (0 = unlimited)")
    pb.add_argument("--min-elo", type=int, default=2000, help="Minimum Elo for both players (when present)")
    pb.add_argument(
        "--min-base-seconds",
        type=int,
        default=180,
        help="Minimum base time control in seconds (NULL/OTB TWIC games are kept)",
    )
    pb.add_argument("--min-plies", type=int, default=16, help="Minimum game length in half-moves")
    pb.add_argument("--skip-opening-plies", type=int, default=4, help="Skip first N plies per game")
    pb.add_argument("--val-ratio", type=float, default=0.05, help="Fraction of games assigned to val split")
    pb.add_argument("--shard-size", type=int, default=500000, help="Max positions per .npz shard")
    pb.add_argument("--batch-size", type=int, default=2000, help="Games per worker task")
    pb.add_argument("--workers", type=int, default=max(1, (os.cpu_count() or 2) - 1))
    pb.add_argument("--seed", type=int, default=42)
    pb.set_defaults(func=cmd_base)

    pp = sub.add_parser("player", help="Stage 2: export one player's moves for fine-tuning + opening book.")
    pp.add_argument(
        "--player",
        nargs="+",
        required=True,
        help="Player name(s) or ';'-separated aliases (e.g. --player 'GothamChess' 'Rozman,L')",
    )
    pp.add_argument("--exact", action="store_true", help="Match normalized player names exactly instead of substring")
    pp.add_argument("--dbs", nargs="*", default=[], help="SQLite DB paths to search")
    pp.add_argument("--pgns", nargs="*", default=[], help="Raw .pgn files to scan")
    pp.add_argument("--out", default="training/shards/player", help="Output shard directory")
    pp.add_argument("--max-games", type=int, default=0, help="Optional max matched games (0 = unlimited)")
    pp.add_argument("--min-base-seconds", type=int, default=180)
    pp.add_argument("--min-plies", type=int, default=12)
    pp.add_argument("--val-ratio", type=float, default=0.10)
    pp.add_argument("--shard-size", type=int, default=200000)
    pp.add_argument("--batch-size", type=int, default=1000)
    pp.add_argument("--workers", type=int, default=max(1, (os.cpu_count() or 2) - 1))
    pp.add_argument("--seed", type=int, default=42)
    pp.add_argument("--export-book", dest="export_book", action="store_true", default=True)
    pp.add_argument("--no-book", dest="export_book", action="store_false")
    pp.add_argument("--book-max-plies", type=int, default=16)
    pp.add_argument("--book-min-count", type=int, default=2)
    pp.set_defaults(func=cmd_player)

    return p


def main() -> None:
    parser = build_parser()
    args = parser.parse_args()
    args.func(args)


if __name__ == "__main__":
    main()
