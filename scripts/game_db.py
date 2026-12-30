#!/usr/bin/env python3
"""Local chess game database (SQLite) with fast online downloaders.

Commands:
  import FILE.pgn[.zst|.gz|.bz2|.zip] [...]   stream PGN files into the DB
  lichess-user NAME [--max N] [--since YYYY-MM-DD]   (set env LICHESS_TOKEN for a higher rate limit)
  chesscom-user NAME [--months N]
  lichess-monthly YYYY-MM [--limit N] [--min-elo N]
  lichess-all [--first YYYY-MM] [--last YYYY-MM] [--limit N] [--min-elo 2200]
  twic [--first 920] [--last N]               TWIC master OTB games (parallel download)
  twic-old [--first 210] [--last 919]         older TWIC issues (GitHub mirror, ~1998-2012)
  search [--player X] [--white X] [--black X] [--eco C40] [--opening TEXT] [--min-elo N]
         [--result 1-0] [--moves "e4 e5 Nf3"] [--limit 20]
  stats | reindex | fts | players

Speed design: download/decompress in the main process, PGN parsing fanned out over all CPU
cores in 8 MB chunks, bulk SQLite inserts with indexes built once at the end.
`pip install zstandard` is needed for .zst (Lichess dumps).
"""
import argparse, bz2, collections, concurrent.futures as cf, gzip, hashlib, heapq, io, json, os, re
import sqlite3, sys, time, unicodedata, urllib.error, urllib.request, zipfile
from pathlib import Path

DB_PATH = Path(__file__).resolve().parent.parent / "data" / "games.db"
UA = {"User-Agent": "chess-training-app/1.0 (local personal use)"}
START_PLIES = 16          # first 16 half-moves kept in an indexed column for fast opening search
WORKERS = max(1, (os.cpu_count() or 2) - 1)
CHUNK_CHARS = 1 << 23     # ~8 MB of PGN text per parse job
BULK_DROP_INDEX_BELOW = 2_000_000   # small DBs: drop secondary indexes during import, rebuild after
MMAP_BYTES = 2 * 1024 * 1024 * 1024 # 2 GB memory-mapped I/O for fast reads
FTS_TABLE = "games_fts"
PLAYERS_TABLE = "players"
PLAYERS_FTS = "players_fts"

TABLE = """
CREATE TABLE IF NOT EXISTS games(
  id INTEGER PRIMARY KEY,
  hash TEXT UNIQUE,
  site TEXT, event TEXT, date TEXT,
  white TEXT, black TEXT, result TEXT,
  white_elo INTEGER, black_elo INTEGER,
  eco TEXT, opening TEXT, time_control TEXT, termination TEXT,
  moves TEXT,
  start TEXT
)"""
INDEXES = {   # (key, date) so name/ECO/opening searches can be sorted by date from the index alone
    "x_white": "games(white COLLATE NOCASE, date)", "x_black": "games(black COLLATE NOCASE, date)",
    "x_eco": "games(eco, date)", "i_date": "games(date)", "i_welo": "games(white_elo)",
    "x_start": "games(start, date)",
}
OLD_INDEXES = ["i_white", "i_black", "i_eco", "i_start"]   # replaced by the covering indexes above


def drop_indexes(db):
    for name in list(INDEXES) + OLD_INDEXES:
        db.execute(f"DROP INDEX IF EXISTS {name}")
    db.commit()


def ensure_indexes(db):
    for name, spec in INDEXES.items():
        db.execute(f"CREATE INDEX IF NOT EXISTS {name} ON {spec}")
    for name in OLD_INDEXES:
        db.execute(f"DROP INDEX IF EXISTS {name}")
    db.commit()


def connect(path=DB_PATH, indexes=True):
    Path(path).parent.mkdir(parents=True, exist_ok=True)
    db = sqlite3.connect(path, timeout=120)
    db.execute("PRAGMA journal_mode=WAL")
    db.execute(TABLE)
    cols = [r[1] for r in db.execute("PRAGMA table_info(games)")]
    if "start" not in cols:  # migrate older DBs
        db.execute("ALTER TABLE games ADD COLUMN start TEXT")
        rows = [(" ".join(m.split()[:START_PLIES]), i) for i, m in db.execute("SELECT id, moves FROM games")]
        db.executemany("UPDATE games SET start=? WHERE id=?", rows)
        db.commit()
    if indexes:
        ensure_indexes(db)
    db.execute("PRAGMA cache_size=-200000")
    db.execute(f"PRAGMA mmap_size={MMAP_BYTES}")
    return db


def connect_ro(path=DB_PATH):
    """Fast read-only connection for searching (skips WAL/schema checks, enables mmap)."""
    uri = f"file:{Path(path).resolve().as_posix()}?mode=ro"
    db = sqlite3.connect(uri, uri=True, timeout=30, check_same_thread=False)
    db.execute("PRAGMA query_only=ON")
    db.execute("PRAGMA cache_size=-200000")
    db.execute(f"PRAGMA mmap_size={MMAP_BYTES}")
    return db


def has_fts(db):
    return db.execute(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name=?", (FTS_TABLE,)
    ).fetchone() is not None


def build_fts(db, log=print):
    """Create or rebuild the external-content FTS5 index for the `opening` column."""
    db.execute(f"""
        CREATE VIRTUAL TABLE IF NOT EXISTS {FTS_TABLE} USING fts5(
            opening,
            content='games',
            content_rowid='id',
            tokenize='unicode61 remove_diacritics 2'
        )
    """)
    t0 = time.time()
    log("Building FTS5 index for opening...")
    db.execute(f"INSERT INTO {FTS_TABLE}({FTS_TABLE}) VALUES('rebuild')")
    db.commit()
    log(f"FTS5 index ready in {time.time() - t0:.1f}s")


# ---------- player name normalization & resolution ----------
_NON_WORD = re.compile(r"[^\w]+", re.UNICODE)


def _norm_name(s):
    s = unicodedata.normalize("NFKD", s or "")
    s = "".join(c for c in s if not unicodedata.combining(c))
    return " ".join(_NON_WORD.sub(" ", s.lower()).split())


def _split_player_raw(raw):
    """Return (norm, surname, given, initial) for a PGN player name."""
    norm = _norm_name(raw)
    if "," in (raw or ""):
        left, right = raw.split(",", 1)
        surname = _norm_name(left)
        given = _norm_name(right)
    else:
        toks = norm.split()
        if len(toks) >= 2:
            surname, given = toks[0], " ".join(toks[1:])
        else:
            surname, given = norm, ""
    initial = given[0] if given else ""
    return norm, surname, given, initial


def has_players(db):
    return db.execute(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name=?", (PLAYERS_TABLE,)
    ).fetchone() is not None


def build_players(db, log=print):
    """Build the compact `players` lookup table + FTS5 index from covering indexes."""
    t0 = time.time()
    log("Scanning distinct players from white/black indexes...")
    counts = collections.Counter()
    for col in ("white", "black"):
        for name, n in db.execute(f"SELECT {col}, COUNT(*) FROM games WHERE {col} IS NOT NULL GROUP BY {col}"):
            if name:
                counts[name] += n
    log(f"Found {len(counts):,} distinct player names in {time.time() - t0:.1f}s; building tables...")
    db.execute(f"DROP TABLE IF EXISTS {PLAYERS_FTS}")
    db.execute(f"DROP TABLE IF EXISTS {PLAYERS_TABLE}")
    db.execute(f"""
        CREATE TABLE {PLAYERS_TABLE}(
            id INTEGER PRIMARY KEY,
            raw TEXT UNIQUE,
            norm TEXT,
            surname TEXT,
            given TEXT,
            initial TEXT,
            games INTEGER DEFAULT 0
        )
    """)
    rows = []
    for raw, cnt in counts.items():
        norm, surname, given, initial = _split_player_raw(raw)
        rows.append((raw, norm, surname, given, initial, cnt))
    db.executemany(
        f"INSERT INTO {PLAYERS_TABLE}(raw,norm,surname,given,initial,games) VALUES(?,?,?,?,?,?)",
        rows,
    )
    db.execute(f"CREATE INDEX IF NOT EXISTS p_surname ON {PLAYERS_TABLE}(surname, initial)")
    db.execute(f"CREATE INDEX IF NOT EXISTS p_norm ON {PLAYERS_TABLE}(norm)")
    db.execute(f"""
        CREATE VIRTUAL TABLE {PLAYERS_FTS} USING fts5(
            norm,
            content='{PLAYERS_TABLE}',
            content_rowid='id',
            tokenize='unicode61 remove_diacritics 2'
        )
    """)
    db.execute(f"INSERT INTO {PLAYERS_FTS}({PLAYERS_FTS}) VALUES('rebuild')")
    db.commit()
    log(f"Players index ready ({len(counts):,} names) in {time.time() - t0:.1f}s")


def resolve_player(db, query, max_raw=500):
    """Resolve a user player query to exact `games.white`/`games.black` raw strings.
    Handles word order ("Magnus Carlsen" / "Carlsen, Magnus"), punctuation ("Carlsen,M"),
    diacritics, and initial-only PGN names ("Carlsen,M" / "Kasparov,G" / "Ding,L").
    Returns None if `players` table is absent or query is too broad (> max_raw matches).
    """
    if not has_players(db):
        return None
    norm = _norm_name(query)
    if not norm:
        return None
    toks = norm.split()
    found = {}  # raw -> games count

    def add_rows(cur):
        for raw, g in cur:
            found[raw] = g

    # 1. Exact normalized match
    add_rows(db.execute(f"SELECT raw, games FROM {PLAYERS_TABLE} WHERE norm = ?", (norm,)))

    # 2. FTS5 word/prefix match (handles any word order, punctuation, diacritics)
    fq = " ".join(f'"{t}"*' for t in toks)
    try:
        add_rows(db.execute(
            f"SELECT p.raw, p.games FROM {PLAYERS_FTS} f "
            f"JOIN {PLAYERS_TABLE} p ON p.id = f.rowid "
            f"WHERE {PLAYERS_FTS} MATCH ?", (fq,)
        ))
    except sqlite3.OperationalError:
        pass

    # 3. Multi-word abbreviation expansion: match initial-only forms like "Carlsen,M", "Kasparov,G", "Ding,L"
    if len(toks) >= 2:
        pairs = {
            (toks[-1], toks[0][0]),   # "Magnus Carlsen" -> surname=carlsen, initial=m
            (toks[0], toks[1][0]),    # "Ding Liren" / "Carlsen Magnus" -> surname=ding, initial=l
        }
        for sur, ini in pairs:
            add_rows(db.execute(
                f"SELECT raw, games FROM {PLAYERS_TABLE} "
                f"WHERE surname = ? AND initial = ? AND length(given) <= 1",
                (sur, ini),
            ))

    if len(found) > max_raw:
        return None
    return [raw for raw, _ in sorted(found.items(), key=lambda kv: kv[1], reverse=True)]


def bulk_connect(path):
    """Connection tuned for big imports. Call finish_bulk() when done."""
    db = connect(path, indexes=False)
    if count(db) < BULK_DROP_INDEX_BELOW:
        drop_indexes(db)
    else:
        ensure_indexes(db)
    db.execute("PRAGMA synchronous=OFF")
    db.execute("PRAGMA temp_store=MEMORY")
    return db


def finish_bulk(db, log=print):
    log("Building indexes...")
    ensure_indexes(db)
    if has_fts(db):
        build_fts(db, log)
    if has_players(db):
        build_players(db, log)
    db.execute("PRAGMA synchronous=NORMAL")
    db.execute("PRAGMA wal_checkpoint(TRUNCATE)")


def count(db):
    return db.execute("SELECT COALESCE(MAX(id),0) FROM games").fetchone()[0]


def quick_count(path):
    try:
        c = sqlite3.connect(path, timeout=5)
        n = c.execute("SELECT COALESCE(MAX(id),0) FROM games").fetchone()[0]
        c.close()
        return n
    except sqlite3.Error:
        return 0


# ---------- PGN reading ----------
class _Multi(io.RawIOBase):
    """Concatenate all PGN members of a zip as one binary stream."""
    def __init__(self, z, names):
        self.z, self.names, self.cur = z, list(names), None
    def readable(self):
        return True
    def close(self):
        try:
            self.z.close()
        finally:
            super().close()
    def readinto(self, b):
        while True:
            if self.cur is None:
                if not self.names:
                    return 0
                self.cur = self.z.open(self.names.pop(0))
            data = self.cur.read(len(b))
            if data:
                b[:len(data)] = data
                return len(data)
            self.cur.close(); self.cur = None
            b[:1] = b"\n"
            return 1


def zstd_reader(raw):
    try:
        import zstandard
    except ImportError:
        sys.exit("Need zstandard for .zst files: pip install zstandard")
    d = zstandard.ZstdDecompressor(max_window_size=2 ** 31)   # Lichess dumps may use large windows
    return io.TextIOWrapper(d.stream_reader(raw, read_size=4 << 20), encoding="utf-8", errors="replace")


def open_text(path):
    p = str(path)
    low = p.lower()
    if low.endswith(".zst"):
        return zstd_reader(open(p, "rb"))
    if low.endswith(".zip"):
        z = zipfile.ZipFile(p)
        names = [n for n in z.namelist() if n.lower().endswith(".pgn")]
        return io.TextIOWrapper(io.BufferedReader(_Multi(z, names), 1 << 20), encoding="utf-8", errors="replace")
    if low.endswith(".gz"):
        return io.TextIOWrapper(gzip.open(p, "rb"), encoding="utf-8", errors="replace")
    if low.endswith(".bz2"):
        return io.TextIOWrapper(bz2.open(p, "rb"), encoding="utf-8", errors="replace")
    return open(p, "r", encoding="utf-8", errors="replace", buffering=1 << 20)


def decode(b):
    try:
        return b.decode("utf-8")
    except UnicodeDecodeError:
        return b.decode("cp1252", errors="replace")   # older TWIC files


TAG = re.compile(r'^\[(\w+)\s+"(.*)"\]\s*$')
_C1 = re.compile(r"\{[^}]*\}")
_C2 = re.compile(r"\([^)]*\)")
_C3 = re.compile(r"\d+\.(\.\.)?|\$\d+")
_C4 = re.compile(r"\s*(1-0|0-1|1/2-1/2|\*)\s*$")


def iter_pgn(lines):
    """Yield (headers dict, movetext str) per game."""
    headers, moves, in_moves = {}, [], False
    for line in lines:
        line = line.rstrip("\r\n")
        m = TAG.match(line)
        if m:
            if in_moves:
                yield headers, " ".join(moves)
                headers, moves, in_moves = {}, [], False
            headers[m.group(1)] = m.group(2)
        elif line.strip():
            in_moves = True
            moves.append(line.strip())
    if headers and moves:
        yield headers, " ".join(moves)


_WELO = re.compile(r'\[WhiteElo "(\d+)"\]')
_BELO = re.compile(r'\[BlackElo "(\d+)"\]')


def clean_moves(text):
    text = _C1.sub(" ", text)
    text = _C2.sub(" ", text)
    text = _C3.sub(" ", text)
    text = _C4.sub("", text)
    toks = text.split()
    return " ".join(toks), " ".join(toks[:START_PLIES])


def to_int(v):
    try:
        return int(v)
    except (TypeError, ValueError):
        return None


def row_from(h, mt):
    moves, start = clean_moves(mt)
    if not moves:
        return None
    key = "|".join([h.get("Site", ""), h.get("Date", h.get("UTCDate", "")), h.get("UTCTime", ""),
                    h.get("White", ""), h.get("Black", ""), moves[:200]])
    return (hashlib.sha1(key.encode()).hexdigest(), h.get("Site"), h.get("Event"),
            (h.get("UTCDate") or h.get("Date") or "").replace(".", "-"),
            h.get("White"), h.get("Black"), h.get("Result"),
            to_int(h.get("WhiteElo")), to_int(h.get("BlackElo")),
            h.get("ECO"), h.get("Opening"), h.get("TimeControl"), h.get("Termination"), moves,
            start)


INSERT = ("INSERT OR IGNORE INTO games(hash,site,event,date,white,black,result,white_elo,black_elo,"
          "eco,opening,time_control,termination,moves,start) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")


def parse_chunk(args):
    """Runs in a worker process: PGN text -> list of DB rows.
    When min_elo > 0, fast-filters raw game blocks before full header/movetext parsing."""
    text, min_elo = args
    rows = []
    if min_elo:
        kept = []
        pos = 0
        n = len(text)
        while pos < n:
            nxt = text.find("\n[Event ", pos + 1)
            block = text[pos:] if nxt == -1 else text[pos:nxt]
            pos = n if nxt == -1 else nxt + 1
            mw = _WELO.search(block)
            if not mw or int(mw.group(1)) < min_elo:
                continue
            mb = _BELO.search(block)
            if not mb or int(mb.group(1)) < min_elo:
                continue
            kept.append(block)
        if not kept:
            return rows
        text = "\n".join(kept)
    for h, mt in iter_pgn(io.StringIO(text)):
        if min_elo and min(to_int(h.get("WhiteElo")) or 0, to_int(h.get("BlackElo")) or 0) < min_elo:
            continue
        r = row_from(h, mt)
        if r:
            rows.append(r)
    return rows


def chunks(fh, size=CHUNK_CHARS):
    """Split a PGN text stream into ~size-char chunks on game boundaries."""
    buf = ""
    while True:
        data = fh.read(size)
        if not data:
            break
        buf += data
        cut = buf.rfind("\n[Event ")
        if cut > 0:
            yield buf[:cut + 1]
            buf = buf[cut + 1:]
    if buf.strip():
        yield buf


_pool = None


def get_pool():
    global _pool
    if _pool is None:
        _pool = cf.ProcessPoolExecutor(max_workers=WORKERS)
    return _pool


def _console_progress(total, rate):
    print(f"\r  {total:,} games ({rate:,.0f}/s)   ", end="", flush=True)


def import_chunks(db, chunk_iter, limit=None, min_elo=0, progress=None, should_stop=None):
    """Parse chunks in parallel and bulk-insert. Returns number of games parsed."""
    total, t0, last_report = 0, time.time(), 0.0
    it = iter(chunk_iter)

    def sink(rows):
        nonlocal total, last_report
        if limit:
            rows = rows[:max(0, limit - total)]
        if rows:
            db.executemany(INSERT, rows)
            db.commit()
            total += len(rows)
        now = time.time()
        if progress and now - last_report > 2:
            last_report = now
            progress(total, total / max(now - t0, 1e-6))
        return bool(limit and total >= limit)

    first = next(it, None)
    if first is None:
        return 0
    second = next(it, None)
    if second is None:                       # tiny input: parse inline, no process overhead
        sink(parse_chunk((first, min_elo)))
    else:
        pool, pending = get_pool(), collections.deque()
        done = False
        try:
            for c in _chain(first, second, it):
                if should_stop and should_stop():
                    break
                pending.append(pool.submit(parse_chunk, (c, min_elo)))
                while len(pending) >= WORKERS * 2:
                    if sink(pending.popleft().result()):
                        done = True
                        break
                if done:
                    break
            while pending and not done and not (should_stop and should_stop()):
                if sink(pending.popleft().result()):
                    break
        finally:
            for f in pending:
                f.cancel()
    if progress:
        progress(total, total / max(time.time() - t0, 1e-6))
    return total


def _chain(a, b, rest):
    yield a
    yield b
    yield from rest


def import_stream(db, fh, limit=None, min_elo=0, progress=None, should_stop=None):
    return import_chunks(db, chunks(fh), limit, min_elo, progress, should_stop)


# ---------- network ----------
def http_stream(url, headers=None):
    req = urllib.request.Request(url, headers={**UA, **(headers or {})})
    return urllib.request.urlopen(req, timeout=60)


def http_get(url, headers=None, tries=4):
    last = None
    for i in range(tries):
        try:
            with http_stream(url, headers) as r:
                return r.read()
        except urllib.error.HTTPError as e:
            if e.code in (403, 404):
                raise
            last = e
            time.sleep(60 if e.code == 429 else 3 * (i + 1))
        except (urllib.error.URLError, TimeoutError, ConnectionError) as e:
            last = e
            time.sleep(2 * (i + 1))
    raise IOError(f"{url}: {last}")


def _twic_one(n):
    try:
        return n, http_get(f"https://theweekinchess.com/zips/twic{n}g.zip")
    except urllib.error.HTTPError:
        return n, None


def twic_texts(first=920, last=None, workers=8, log=print, should_stop=None):
    """Download TWIC issues in parallel batches; yield each issue's PGN text in order."""
    n, misses = first, 0
    with cf.ThreadPoolExecutor(workers) as ex:
        while not (should_stop and should_stop()):
            batch = [x for x in range(n, n + workers) if not last or x <= last]
            if not batch:
                return
            for num, data in ex.map(_twic_one, batch):
                if data is None:
                    misses += 1
                    if misses >= 3:
                        return
                    continue
                misses = 0
                z = zipfile.ZipFile(io.BytesIO(data))
                text = "\n\n".join(decode(z.read(nm)) for nm in z.namelist() if nm.lower().endswith(".pgn"))
                log(f"  TWIC {num} downloaded")
                yield text
            n += workers


def chesscom_texts(user, months=0, workers=4, log=print, should_stop=None):
    arch = json.loads(http_get(f"https://api.chess.com/pub/player/{user.lower()}/games/archives"))["archives"]
    arch = arch[-months:] if months else arch

    def one(u):
        if should_stop and should_stop():
            return ""
        data = json.loads(http_get(u))
        return "\n\n".join(g["pgn"] for g in data.get("games", []) if g.get("pgn"))

    with cf.ThreadPoolExecutor(workers) as ex:
        for u, text in zip(arch, ex.map(one, arch)):
            log(f"  {u[-7:]} downloaded")
            if text:
                yield text


# ---------- source runners (shared by CLI and GUI) ----------
def run_monthly(db, month, limit=None, min_elo=0, log=print, progress=None, stop=None):
    url = f"https://database.lichess.org/standard/lichess_db_standard_rated_{month}.pgn.zst"
    log("Streaming " + url)
    return import_stream(db, zstd_reader(http_stream(url)), limit, min_elo, progress, stop)


def list_lichess_months():
    """Return sorted YYYY-MM list of all available Lichess standard rated monthly dumps."""
    text = http_get("https://database.lichess.org/standard/list.txt").decode("utf-8", errors="replace")
    months = sorted(set(re.findall(r"lichess_db_standard_rated_(\d{4}-\d{2})\.pgn\.zst", text)))
    return months


def run_monthly_all(db, first=None, last=None, limit_per_month=None, min_elo=2200,
                    log=print, progress=None, stop=None):
    """Stream all (or a YYYY-MM range of) Lichess monthly dumps filtered by min_elo (both players)."""
    months = list_lichess_months()
    if first:
        months = [m for m in months if m >= first]
    if last:
        months = [m for m in months if m <= last]
    if not months:
        log("No matching Lichess monthly dumps found.")
        return 0
    log(f"Found {len(months)} Lichess monthly dumps ({months[0]} .. {months[-1]}), min_elo={min_elo}")
    total = 0
    for i, m in enumerate(months, 1):
        if stop and stop():
            break
        log(f"[{i}/{len(months)}] Month {m} (min_elo={min_elo})...")
        total += run_monthly(db, m, limit_per_month, min_elo, log, progress, stop)
    return total


def run_lichess_user(db, name, max_games=None, since=None, log=print, progress=None, stop=None):
    url = f"https://lichess.org/api/games/user/{name}?opening=true&clocks=false&evals=false"
    if max_games:
        url += f"&max={max_games}"
    if since:
        url += f"&since={int(time.mktime(time.strptime(since, '%Y-%m-%d')) * 1000)}"
    hdr = {"Accept": "application/x-chess-pgn"}
    if os.environ.get("LICHESS_TOKEN"):
        hdr["Authorization"] = "Bearer " + os.environ["LICHESS_TOKEN"]
    try:
        resp = http_stream(url, hdr)
    except urllib.error.HTTPError as e:
        raise IOError(f"HTTP {e.code} {e.reason} (429 = wait a minute and retry)")
    fh = io.TextIOWrapper(resp, encoding="utf-8", errors="replace")
    return import_stream(db, fh, None, 0, progress, stop)


def run_chesscom(db, name, months=0, log=print, progress=None, stop=None):
    return import_chunks(db, chesscom_texts(name, months, log=log, should_stop=stop), progress=progress, should_stop=stop)


def run_twic(db, first=920, last=None, log=print, progress=None, stop=None):
    return import_chunks(db, twic_texts(first, last, log=log, should_stop=stop), progress=progress, should_stop=stop)


def run_twic_old(db, first=210, last=919, log=print, progress=None, stop=None, workers=8):
    """TWIC issues that theweekinchess.com no longer serves (#210-#919, ~1998-2012),
    from the public GitHub mirror rozim/ChessData."""
    tree = json.loads(http_get("https://api.github.com/repos/rozim/ChessData/git/trees/master?recursive=1"))
    nums = []
    for x in tree["tree"]:
        m = re.fullmatch(r"Twic/twic(\d+)\.pgn", x["path"])
        if m and first <= int(m.group(1)) <= last:
            nums.append(int(m.group(1)))
    nums.sort()
    log(f"  {len(nums)} old TWIC issues found on the mirror")

    def one(n):
        return decode(http_get(f"https://raw.githubusercontent.com/rozim/ChessData/master/Twic/twic{n}.pgn"))

    def texts():
        with cf.ThreadPoolExecutor(workers) as ex:
            for k in range(0, len(nums), workers * 2):      # bounded read-ahead
                if stop and stop():
                    return
                batch = nums[k:k + workers * 2]
                for n, t in zip(batch, ex.map(one, batch)):
                    log(f"  TWIC {n} downloaded")
                    yield t

    return import_chunks(db, texts(), progress=progress, should_stop=stop)


def run_files(db, files, min_elo=0, log=print, progress=None, stop=None):
    n = 0
    for f in files:
        log("Importing " + str(f))
        with open_text(f) as fh:
            n += import_stream(db, fh, None, min_elo, progress, stop)
    return n


# ---------- search ----------
COLS = "date,white,white_elo,black,black_elo,result,eco,opening,site,moves,id"
_ECO_EXACT = re.compile(r"^[A-E]\d\d$")
_FTS_TOKEN = re.compile(r"[\w']+", re.UNICODE)


def _fts_query(text):
    """Convert user opening text into a safe FTS5 prefix AND query."""
    toks = _FTS_TOKEN.findall(text or "")
    if not toks:
        return None
    return " ".join(f'"{t}"*' for t in toks)


def search(db, limit=200, player=None, white=None, black=None, eco=None, opening=None,
           result=None, min_elo=None, moves=None):
    """Fast search for large DBs.
    - Exact-match single index filters (ECO code / 16-ply start) stream directly from (key, date)
      in date-descending order and stop as soon as `limit` rows are found.
    - Name / ECO-prefix / opening-move filters use covering indexes (id+date) and intersect.
    - Opening text uses the FTS5 index automatically when present, otherwise falls back to LIKE.
    - Remaining filters (result, Elo, deep moves, LIKE opening) run on small batches newest first.
    """
    toks = moves.split() if moves else []
    cons = []                                   # each constraint = list of (sql_kind, cond, params)
    exact_fast = None                           # (where_sql, params) ordered directly by index date
    def _raw_cond(col, raws, text):
        if raws is None:
            return (col + " LIKE ?", [text + "%"])
        if len(raws) == 1:
            return (col + "=?", raws)
        return (f"{col} IN ({','.join('?' * len(raws))})", raws)

    if player:
        raws = resolve_player(db, player)
        if raws == []:
            return []
        cons.append([("where", *_raw_cond("white", raws, player)), ("where", *_raw_cond("black", raws, player))])
    if white:
        raws = resolve_player(db, white)
        if raws == []:
            return []
        cons.append([("where", *_raw_cond("white", raws, white))])
    if black:
        raws = resolve_player(db, black)
        if raws == []:
            return []
        cons.append([("where", *_raw_cond("black", raws, black))])
    if eco:
        e = eco.strip().upper()
        if _ECO_EXACT.match(e):
            cons.append([("where", "eco=?", [e])])
            exact_fast = ("eco=?", [e])
        else:
            cons.append([("where", "eco>=? AND eco<?", [e, e + "\uffff"])])
    tw, tp = [], []                             # conditions needing the full row
    if toks:
        pre = " ".join(toks[:START_PLIES])
        if len(toks) < START_PLIES:
            cons.append([("where", "start>=? AND start<?", [pre, pre + "\uffff"])])
        else:
            cons.append([("where", "start=?", [pre])])
            if exact_fast is None:
                exact_fast = ("start=?", [pre])
            if len(toks) > START_PLIES:
                full = " ".join(toks); tw.append("substr(moves,1,?)=?"); tp += [len(full), full]
    opening_fts = _fts_query(opening) if (opening and has_fts(db)) else None
    if opening and not opening_fts:
        tw.append("opening LIKE ?"); tp.append(f"%{opening}%")
    if result: tw.append("result=?"); tp.append(result)
    if min_elo: tw.append("white_elo>=? AND black_elo>=?"); tp += [min_elo, min_elo]
    extra = (" AND " + " AND ".join(tw)) if tw else ""

    if not cons and not opening_fts:            # broad search: walk the date index, stop early
        q = f"SELECT {COLS} FROM games" + (" WHERE " + " AND ".join(tw) if tw else "")
        return db.execute(q + " ORDER BY date DESC LIMIT ?", tp + [limit]).fetchall()

    # Fast path: single FTS5 opening filter — stream rowids newest-first without joining all matches
    if not cons and opening_fts:
        try:
            if not tw:
                top_ids = [r[0] for r in db.execute(
                    f"SELECT rowid FROM {FTS_TABLE} WHERE {FTS_TABLE} MATCH ? ORDER BY rowid DESC LIMIT ?",
                    [opening_fts, limit],
                )]
                if not top_ids:
                    return []
                rows = db.execute(
                    f"SELECT {COLS} FROM games WHERE id IN ({','.join('?' * len(top_ids))})", top_ids
                ).fetchall()
                rows.sort(key=lambda r: r[0] or "", reverse=True)
                return rows
            out = []
            cur = db.execute(
                f"SELECT rowid FROM {FTS_TABLE} WHERE {FTS_TABLE} MATCH ? ORDER BY rowid DESC",
                [opening_fts],
            )
            while len(out) < limit:
                part = [r[0] for r in cur.fetchmany(200)]
                if not part:
                    break
                rows = {r[10]: r for r in db.execute(
                    f"SELECT {COLS} FROM games WHERE id IN ({','.join('?' * len(part))}){extra}",
                    part + tp,
                )}
                out += [rows[i] for i in part if i in rows]
            out.sort(key=lambda r: r[0] or "", reverse=True)
            return out[:limit]
        except sqlite3.OperationalError:
            tw.append("opening LIKE ?"); tp.append(f"%{opening}%")
            extra = (" AND " + " AND ".join(tw))
            q = f"SELECT {COLS} FROM games WHERE " + " AND ".join(tw)
            return db.execute(q + " ORDER BY date DESC LIMIT ?", tp + [limit]).fetchall()

    # Fast path: single exact-match indexed constraint can read newest rows straight from the index
    if len(cons) == 1 and exact_fast is not None and not opening_fts:
        wsql, wp = exact_fast
        if not tw:
            return db.execute(
                f"SELECT {COLS} FROM games WHERE {wsql} ORDER BY date DESC LIMIT ?",
                wp + [limit],
            ).fetchall()
        out = []
        cur = db.execute(
            f"SELECT id FROM games WHERE {wsql} ORDER BY date DESC", wp
        )
        while len(out) < limit:
            part = [r[0] for r in cur.fetchmany(200)]
            if not part:
                break
            rows = {r[10]: r for r in db.execute(
                f"SELECT {COLS} FROM games WHERE id IN ({','.join('?' * len(part))}){extra}",
                part + tp,
            )}
            out += [rows[i] for i in part if i in rows]
        return out[:limit]

    ids = None
    for alts in cons:
        found = {}
        for kind, cond, p in alts:
            for i, d in db.execute(f"SELECT id, date FROM games WHERE {cond}", p):
                found[i] = d or ""
        ids = found if ids is None else {i: d for i, d in ids.items() if i in found}
        if not ids:
            return []

    if opening_fts:
        # Intersect raw FTS5 rowids against the covering-index results (avoids joining all FTS hits to `games`)
        try:
            fts_ids = {r[0] for r in db.execute(
                f"SELECT rowid FROM {FTS_TABLE} WHERE {FTS_TABLE} MATCH ?", [opening_fts]
            )}
            ids = {i: d for i, d in ids.items() if i in fts_ids}
            if not ids:
                return []
        except sqlite3.OperationalError:
            tw.append("opening LIKE ?"); tp.append(f"%{opening}%")
            extra = (" AND " + " AND ".join(tw))

    if not tw:
        top_ids = heapq.nlargest(limit, ids, key=ids.__getitem__)
        rows = {r[10]: r for r in db.execute(
            f"SELECT {COLS} FROM games WHERE id IN ({','.join('?' * len(top_ids))})", top_ids
        )}
        return [rows[i] for i in top_ids if i in rows]

    ordered = sorted(ids, key=ids.__getitem__, reverse=True)
    out, step = [], 200
    for k in range(0, len(ordered), step):
        part = ordered[k:k + step]
        rows = {r[10]: r for r in db.execute(
            f"SELECT {COLS} FROM games WHERE id IN ({','.join('?' * len(part))}){extra}", part + tp)}
        out += [rows[i] for i in part if i in rows]
        if len(out) >= limit:
            break
    return out[:limit]

# ---------- CLI ----------
def _dbs(a):
    return bulk_connect(a.db)


def cmd_import(a):
    db = _dbs(a); before = count(db)
    try:
        run_files(db, a.files, a.min_elo, progress=_console_progress)
    finally:
        finish_bulk(db)
    print(f"\nDB: {before:,} -> {count(db):,} games")


def cmd_lichess_user(a):
    db = _dbs(a); before = count(db)
    try:
        run_lichess_user(db, a.name, a.max, a.since, progress=_console_progress)
    finally:
        finish_bulk(db)
    print(f"\nAdded {count(db)-before:,}. Total {count(db):,}")


def cmd_chesscom(a):
    db = _dbs(a); before = count(db)
    try:
        run_chesscom(db, a.name, a.months, progress=_console_progress)
    finally:
        finish_bulk(db)
    print(f"\nAdded {count(db)-before:,}. Total {count(db):,}")


def cmd_monthly(a):
    db = _dbs(a); before = count(db)
    try:
        run_monthly(db, a.month, a.limit, a.min_elo, progress=_console_progress)
    except KeyboardInterrupt:
        print("\nInterrupted; progress kept.")
    finally:
        finish_bulk(db)
    print(f"\nAdded {count(db)-before:,}. Total {count(db):,}")


def cmd_monthly_all(a):
    db = _dbs(a); before = count(db)
    try:
        run_monthly_all(db, a.first, a.last, a.limit, a.min_elo, progress=_console_progress)
    except KeyboardInterrupt:
        print("\nInterrupted; progress kept.")
    finally:
        finish_bulk(db)
    print(f"\nAdded {count(db)-before:,}. Total {count(db):,}")


def cmd_twic(a):
    db = _dbs(a); before = count(db)
    try:
        run_twic(db, a.first, a.last, progress=_console_progress)
    finally:
        finish_bulk(db)
    print(f"\nAdded {count(db)-before:,}. Total {count(db):,}")


def cmd_twic_old(a):
    db = _dbs(a); before = count(db)
    try:
        run_twic_old(db, a.first, a.last, progress=_console_progress)
    finally:
        finish_bulk(db)
    print(f"\nAdded {count(db)-before:,}. Total {count(db):,}")


def cmd_search(a):
    db = connect(a.db)
    for r in search(db, a.limit, a.player, a.white, a.black, a.eco, a.opening, a.result, a.min_elo, a.moves):
        print(f"{r[0]} {r[1]} ({r[2]}) vs {r[3]} ({r[4]}) {r[5]} [{r[6]}] {r[7] or ''}\n   {r[8]}\n   {r[9][:100]}")


def cmd_stats(a):
    db = connect(a.db)
    print(f"{count(db):,} games; DB size {Path(a.db).stat().st_size/1e6:,.1f} MB")
    for r in db.execute("SELECT substr(date,1,7) m,COUNT(*) FROM games GROUP BY m ORDER BY m DESC LIMIT 12"):
        print("  ", r[0], f"{r[1]:,}")


def cmd_reindex(a):
    ensure_indexes(connect(a.db, indexes=False)); print("Indexes ready.")


def cmd_fts(a):
    db = connect(a.db, indexes=False)
    build_fts(db)
    db.execute("PRAGMA wal_checkpoint(TRUNCATE)")
    db.close()


def cmd_players(a):
    db = connect(a.db, indexes=False)
    build_players(db)
    db.execute("PRAGMA wal_checkpoint(TRUNCATE)")
    db.close()


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--db", default=str(DB_PATH))
    s = ap.add_subparsers(dest="cmd", required=True)
    x = s.add_parser("import"); x.add_argument("files", nargs="+"); x.add_argument("--min-elo", type=int, default=0); x.set_defaults(f=cmd_import)
    x = s.add_parser("lichess-user"); x.add_argument("name"); x.add_argument("--max", type=int); x.add_argument("--since"); x.set_defaults(f=cmd_lichess_user)
    x = s.add_parser("chesscom-user"); x.add_argument("name"); x.add_argument("--months", type=int, default=0); x.set_defaults(f=cmd_chesscom)
    x = s.add_parser("lichess-monthly"); x.add_argument("month"); x.add_argument("--limit", type=int); x.add_argument("--min-elo", type=int, default=0); x.set_defaults(f=cmd_monthly)
    x = s.add_parser("lichess-all"); x.add_argument("--first"); x.add_argument("--last"); x.add_argument("--limit", type=int); x.add_argument("--min-elo", type=int, default=2200); x.set_defaults(f=cmd_monthly_all)
    x = s.add_parser("twic"); x.add_argument("--first", type=int, default=920); x.add_argument("--last", type=int); x.set_defaults(f=cmd_twic)
    x = s.add_parser("twic-old"); x.add_argument("--first", type=int, default=210); x.add_argument("--last", type=int, default=919); x.set_defaults(f=cmd_twic_old)
    x = s.add_parser("search")
    for k in ("player", "white", "black", "eco", "opening", "result", "moves"): x.add_argument("--" + k)
    x.add_argument("--min-elo", type=int); x.add_argument("--limit", type=int, default=20); x.set_defaults(f=cmd_search)
    x = s.add_parser("stats"); x.set_defaults(f=cmd_stats)
    x = s.add_parser("reindex"); x.set_defaults(f=cmd_reindex)
    x = s.add_parser("fts"); x.set_defaults(f=cmd_fts)
    x = s.add_parser("players"); x.set_defaults(f=cmd_players)
    a = ap.parse_args(); a.f(a)


if __name__ == "__main__":
    main()
