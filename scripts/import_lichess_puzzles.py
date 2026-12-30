#!/usr/bin/env python3
"""
Import puzzles from the Lichess Open Puzzle Database CSV into js/puzzles-data.js.

Usage:
  1. Download the CSV from https://database.lichess.org/#puzzles
     (extract the .zst file to .csv, or pass .zst if `zstandard` is installed).
  2. Run:
     python scripts/import_lichess_puzzles.py path/to/lichess_db_puzzle.csv --per-tier 250

This generates js/puzzles-data.js with balanced Easy, Medium, Hard, and Master puzzles
while preserving ChessApp.EndlessPuzzleManager.
"""

import argparse
import csv
import io
import json
import pathlib
import sys
from typing import Dict, List, Optional


TIERS = ("easy", "medium", "hard", "master")


def rating_to_difficulty(rating: int) -> str:
    if rating < 1150:
        return "easy"
    if rating < 1550:
        return "medium"
    if rating < 1950:
        return "hard"
    return "master"


def format_title(themes: List[str], rating: int) -> str:
    if not themes:
        return f"Tactical Puzzle ({rating})"
    label_map = {
        "mateIn1": "Mate in 1",
        "mateIn2": "Mate in 2",
        "mateIn3": "Mate in 3",
        "fork": "Knight/Piece Fork",
        "pin": "Tactical Pin",
        "skewer": "Skewer",
        "discoveredAttack": "Discovered Attack",
        "sacrifice": "Tactical Sacrifice",
        "backRankMate": "Back-Rank Mate",
        "smotheredMate": "Smothered Mate",
        "deflection": "Deflection",
        "attraction": "Attraction",
        "endgame": "Endgame Tactic",
        "promotion": "Pawn Promotion",
        "underPromotion": "Underpromotion",
        "quietMove": "Quiet Move",
        "zugzwang": "Zugzwang",
        "hangingPiece": "Hanging Piece",
        "trappedPiece": "Trapped Piece",
        "doubleCheck": "Double Check",
    }
    for t in themes:
        if t in label_map:
            return label_map[t]
    primary = themes[0]
    return primary[0].upper() + primary[1:]


def open_csv_stream(path: pathlib.Path):
    if path.suffix.lower() == ".zst":
        try:
            import zstandard as zstd  # type: ignore
        except ImportError:
            print(
                "Error: .zst input requires `pip install zstandard`, "
                "or extract the .zst file to .csv first.",
                file=sys.stderr,
            )
            sys.exit(1)
        fh = path.open("rb")
        dctx = zstd.ZstdDecompressor()
        reader = dctx.stream_reader(fh)
        return io.TextIOWrapper(reader, encoding="utf-8", newline="")
    return path.open("r", encoding="utf-8", newline="")


def parse_lichess_csv(
    csv_path: pathlib.Path,
    per_tier: int,
    min_popularity: int,
    min_plays: int,
    max_moves: int,
) -> List[Dict]:
    buckets: Dict[str, List[Dict]] = {t: [] for t in TIERS}

    with open_csv_stream(csv_path) as stream:
        reader = csv.DictReader(stream)
        for row in reader:
            if all(len(buckets[t]) >= per_tier for t in TIERS):
                break

            try:
                rating = int(row["Rating"])
                popularity = int(row.get("Popularity", "0"))
                nb_plays = int(row.get("NbPlays", "0"))
            except ValueError:
                continue

            if popularity < min_popularity or nb_plays < min_plays:
                continue

            diff = rating_to_difficulty(rating)
            if len(buckets[diff]) >= per_tier:
                continue

            move_tokens = row["Moves"].strip().split()
            # Lichess format: Moves[0] is opponent setup move, Moves[1:] is solution
            if len(move_tokens) < 2 or len(move_tokens) - 1 > max_moves:
                continue

            themes = [t for t in row.get("Themes", "").strip().split() if t][:4]
            buckets[diff].append(
                {
                    "id": f"li-{row['PuzzleId']}",
                    "difficulty": diff,
                    "rating": rating,
                    "themes": themes,
                    "title": format_title(themes, rating),
                    "fen": row["FEN"].strip(),
                    "setup": move_tokens[0],
                    "moves": move_tokens[1:],
                }
            )

    combined: List[Dict] = []
    for t in TIERS:
        combined.extend(buckets[t])
    return combined


JS_TEMPLATE = """/**
 * Chess Training Studio — Endless Tactical Puzzle Bank
 * Generated from Lichess Open Puzzle Database ({total} puzzles).
 */
(function (global) {{
  'use strict';

  const ChessApp = (global.ChessApp = global.ChessApp || {{}});

  const PUZZLES = {puzzles_json};

  const DIFFICULTIES = ['easy', 'medium', 'hard', 'master'];

  const DIFFICULTY_META = {{
    easy: {{ label: 'Easy', range: '800–1150', desc: 'Mate in 1 & basic forks' }},
    medium: {{ label: 'Medium', range: '1150–1550', desc: 'Mate in 2, pins & skewers' }},
    hard: {{ label: 'Hard', range: '1550–1950', desc: 'Sacrifices & multi-move tactics' }},
    master: {{ label: 'Master', range: '1950+', desc: 'Deep combinations & studies' }},
    adaptive: {{ label: 'Adaptive', range: 'Auto', desc: 'Matches your puzzle rating' }}
  }};

  function shuffleArray(arr) {{
    const copy = arr.slice();
    for (let i = copy.length - 1; i > 0; i--) {{
      const j = Math.floor(Math.random() * (i + 1));
      const tmp = copy[i];
      copy[i] = copy[j];
      copy[j] = tmp;
    }}
    return copy;
  }}

  function canMirrorHorizontally(fen) {{
    const parts = fen.split(' ');
    if (parts.length < 4) return false;
    return parts[2] === '-' && parts[3] === '-';
  }}

  function mirrorFileChar(ch) {{
    const files = 'abcdefgh';
    const idx = files.indexOf(ch);
    return idx >= 0 ? files[7 - idx] : ch;
  }}

  function mirrorUciMove(uci) {{
    if (!uci || uci.length < 4) return uci;
    const f1 = mirrorFileChar(uci[0]);
    const r1 = uci[1];
    const f2 = mirrorFileChar(uci[2]);
    const r2 = uci[3];
    const promo = uci.length > 4 ? uci[4] : '';
    return `${{f1}}${{r1}}${{f2}}${{r2}}${{promo}}`;
  }}

  function mirrorRankFen(rankStr) {{
    return rankStr.split('').reverse().join('');
  }}

  function mirrorPuzzleHorizontally(puzzle) {{
    if (!canMirrorHorizontally(puzzle.fen)) return puzzle;
    const parts = puzzle.fen.split(' ');
    parts[0] = parts[0].split('/').map(mirrorRankFen).join('/');
    return {{
      ...puzzle,
      id: `${{puzzle.id}}-m`,
      fen: parts.join(' '),
      setup: puzzle.setup ? mirrorUciMove(puzzle.setup) : null,
      moves: puzzle.moves.map(mirrorUciMove)
    }};
  }}

  class EndlessPuzzleManager {{
    constructor() {{
      this.queues = new Map();
      this.lastPuzzleId = null;
    }}

    getAvailableThemes() {{
      const set = new Set();
      for (const p of PUZZLES) {{
        if (Array.isArray(p.themes)) {{
          for (const t of p.themes) set.add(t);
        }}
      }}
      return Array.from(set).sort();
    }}

    getPool(difficulty, playerRating = 1200, theme = 'all', missedIds = []) {{
      if (theme === 'missed') {{
        const cleanIds = new Set(missedIds.map((id) => id.replace(/-m$/, '')));
        return PUZZLES.filter((p) => cleanIds.has(p.id));
      }}

      let pool;
      if (difficulty === 'adaptive') {{
        if (playerRating < 1150) pool = PUZZLES.filter((p) => p.difficulty === 'easy');
        else if (playerRating < 1550) pool = PUZZLES.filter((p) => p.difficulty === 'medium');
        else if (playerRating < 1950) pool = PUZZLES.filter((p) => p.difficulty === 'hard');
        else pool = PUZZLES.filter((p) => p.difficulty === 'master');
      }} else if (DIFFICULTIES.includes(difficulty)) {{
        pool = PUZZLES.filter((p) => p.difficulty === difficulty);
      }} else {{
        pool = PUZZLES;
      }}

      if (theme && theme !== 'all') {{
        const themed = pool.filter((p) => Array.isArray(p.themes) && p.themes.includes(theme));
        if (themed.length > 0) return themed;
        const anyDiffThemed = PUZZLES.filter(
          (p) => Array.isArray(p.themes) && p.themes.includes(theme)
        );
        if (anyDiffThemed.length > 0) return anyDiffThemed;
      }}

      return pool;
    }}

    nextPuzzle(difficulty = 'easy', playerRating = 1200, theme = 'all', missedIds = []) {{
      const basePool = this.getPool(difficulty, playerRating, theme, missedIds);
      if (basePool.length === 0) return null;

      const diffKey =
        difficulty === 'adaptive'
          ? `adaptive-${{playerRating < 1150 ? 'e' : playerRating < 1550 ? 'm' : playerRating < 1950 ? 'h' : 'x'}}`
          : difficulty;
      const key = `${{diffKey}}:${{theme}}`;

      let queue = this.queues.get(key);
      if (!queue || queue.length === 0) {{
        queue = shuffleArray(basePool);
        if (queue.length > 1 && queue[0].id === this.lastPuzzleId) {{
          const first = queue.shift();
          queue.push(first);
        }}
        this.queues.set(key, queue);
      }}

      const raw = queue.shift();
      this.lastPuzzleId = raw.id;

      if (Math.random() < 0.4 && canMirrorHorizontally(raw.fen)) {{
        return mirrorPuzzleHorizontally(raw);
      }}
      return {{ ...raw, moves: raw.moves.slice() }};
    }}

    nextRushPuzzle(rushScore = 0) {{
      let diff = 'easy';
      if (rushScore >= 15) diff = 'master';
      else if (rushScore >= 9) diff = 'hard';
      else if (rushScore >= 4) diff = 'medium';
      return this.nextPuzzle(diff, 1200, 'all', []);
    }}
  }}

  ChessApp.PUZZLES_CATALOG = PUZZLES;
  ChessApp.PUZZLE_DIFFICULTIES = DIFFICULTY_META;
  ChessApp.EndlessPuzzleManager = EndlessPuzzleManager;
}})(window);
"""


def main(argv: Optional[List[str]] = None) -> int:
    parser = argparse.ArgumentParser(
        description="Convert Lichess Open Puzzle CSV into js/puzzles-data.js"
    )
    parser.add_argument("csv_path", type=pathlib.Path, help="Path to lichess_db_puzzle.csv(.zst)")
    parser.add_argument(
        "--output",
        type=pathlib.Path,
        default=pathlib.Path("js/puzzles-data.js"),
        help="Output JS file path (default: js/puzzles-data.js)",
    )
    parser.add_argument("--per-tier", type=int, default=250, help="Max puzzles per difficulty tier")
    parser.add_argument("--min-popularity", type=int, default=85, help="Minimum Lichess popularity (-100..100)")
    parser.add_argument("--min-plays", type=int, default=500, help="Minimum number of plays")
    parser.add_argument("--max-moves", type=int, default=8, help="Max solution plies")
    args = parser.parse_args(argv)

    if not args.csv_path.exists():
        print(f"Error: File not found: {args.csv_path}", file=sys.stderr)
        return 1

    puzzles = parse_lichess_csv(
        args.csv_path,
        per_tier=args.per_tier,
        min_popularity=args.min_popularity,
        min_plays=args.min_plays,
        max_moves=args.max_moves,
    )
    if not puzzles:
        print("Error: No puzzles matched the filter criteria.", file=sys.stderr)
        return 1

    counts = {t: sum(1 for p in puzzles if p["difficulty"] == t) for t in TIERS}
    js_text = JS_TEMPLATE.format(
        total=len(puzzles),
        puzzles_json=json.dumps(puzzles, indent=2),
    )
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(js_text, encoding="utf-8")

    print(f"Wrote {len(puzzles)} puzzles to {args.output}: {counts}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
