#!/usr/bin/env python3
"""
Convert free online chess books (Project Gutenberg TXT/HTML, EPUB, or PGN)
into Interactive Course JSON for Chess Training Studio.

Usage:
  python scripts/import_chess_book.py input_book.txt --title "Chess Fundamentals" --author "J.R. Capablanca" --out capablanca.json
  python scripts/import_chess_book.py study.pgn --out study_course.json

Optional dependencies:
  pip install python-chess   (enables full move validation, FEN generation, and Descriptive -> Algebraic conversion)
"""

import argparse
import html
import json
import os
import re
import sys
import zipfile
from pathlib import Path
from typing import Dict, List, Optional, Tuple

try:
    import chess
    import chess.pgn
    HAS_PYTHON_CHESS = True
except ImportError:
    HAS_PYTHON_CHESS = False


CHAPTER_HEADING_RE = re.compile(
    r"^\s*(?:CHAPTER\s+[IVXLCDM0-9]+[^\n]*|PART\s+[IVXLCDM0-9]+[^\n]*|EXAMPLE\s+\d+[^\n]*|GAME\s+\d+[^\n]*)$",
    re.IGNORECASE | re.MULTILINE,
)

MOVE_SEQ_RE = re.compile(
    r"(?:^|\s)(\d{1,3}\.\s*(?:\.\.\.)?\s*[A-Za-z0-9\-+=#x/]+(?:\s+[A-Za-z0-9\-+=#x/]+)?)"
)

DESC_FILES = ["QR", "QKt", "QB", "Q", "K", "KB", "KKt", "KR"]
DESC_PIECE_MAP = {"P": "P", "KT": "N", "N": "N", "B": "B", "R": "R", "Q": "Q", "K": "K"}


def strip_html_to_text(raw_html: str) -> str:
    """Convert HTML/XHTML to clean plain text preserving paragraph and heading breaks."""
    text = re.sub(r"<(script|style)[^>]*>.*?</\1>", " ", raw_html, flags=re.DOTALL | re.IGNORECASE)
    text = re.sub(r"</(p|div|h1|h2|h3|h4|li|br|tr)>", "\n", text, flags=re.IGNORECASE)
    text = re.sub(r"<[^>]+>", " ", text)
    text = html.unescape(text)
    text = re.sub(r"[ \t]+", " ", text)
    text = re.sub(r"\n{3,}", "\n\n", text)
    return text.strip()


def read_book_text(path: Path) -> str:
    """Read TXT, HTML, or EPUB into plain text."""
    ext = path.suffix.lower()
    if ext in (".html", ".htm"):
        return strip_html_to_text(path.read_text(encoding="utf-8", errors="replace"))
    if ext == ".epub":
        chunks: List[str] = []
        with zipfile.ZipFile(path, "r") as zf:
            html_names = sorted(
                n for n in zf.namelist()
                if n.lower().endswith((".html", ".xhtml", ".htm"))
            )
            for name in html_names:
                raw = zf.read(name).decode("utf-8", errors="replace")
                chunks.append(strip_html_to_text(raw))
        return "\n\n".join(chunks)
    return path.read_text(encoding="utf-8", errors="replace")


def strip_gutenberg_boilerplate(text: str) -> str:
    """Remove Project Gutenberg header/footer if present."""
    start_m = re.search(r"\*\*\*\s*START OF (?:THE|THIS) PROJECT GUTENBERG EBOOK.*?\*\*\*", text, re.IGNORECASE)
    if start_m:
        text = text[start_m.end():]
    end_m = re.search(r"\*\*\*\s*END OF (?:THE|THIS) PROJECT GUTENBERG EBOOK", text, re.IGNORECASE)
    if end_m:
        text = text[:end_m.start()]
    return text.strip()


def split_into_chapters(text: str) -> List[Tuple[str, str]]:
    """Split book text into (title, body) pairs."""
    matches = list(CHAPTER_HEADING_RE.finditer(text))
    if not matches:
        return [("Chapter 1", text)]

    chapters: List[Tuple[str, str]] = []
    for idx, m in enumerate(matches):
        title = re.sub(r"\s+", " ", m.group(0)).strip()
        start = m.end()
        end = matches[idx + 1].start() if idx + 1 < len(matches) else len(text)
        body = text[start:end].strip()
        if body:
            chapters.append((title, body))
    return chapters or [("Chapter 1", text)]


def descriptive_square_candidates(desc_sq: str, turn_white: bool) -> List[int]:
    """Return candidate chess.Square indices for a descriptive square like 'K4' or 'QB3'."""
    if not HAS_PYTHON_CHESS:
        return []
    m = re.match(r"^(Q|K|QR|QKt|QB|KB|KKt|KR|R|B|Kt)(\d)$", desc_sq, re.IGNORECASE)
    if not m:
        return []
    file_token = m.group(1).upper()
    rank_num = int(m.group(2))
    if rank_num < 1 or rank_num > 8:
        return []

    rank_idx = (rank_num - 1) if turn_white else (8 - rank_num)
    if file_token in DESC_FILES:
        file_indices = [DESC_FILES.index(file_token)]
    elif file_token == "R":
        file_indices = [0, 7]
    elif file_token in ("KT", "N"):
        file_indices = [1, 6]
    elif file_token == "B":
        file_indices = [2, 5]
    else:
        return []

    return [chess.square(f, rank_idx) for f in file_indices]


def try_push_token(board: "chess.Board", token: str) -> Optional[Tuple[str, str]]:
    """
    Try to push either an Algebraic (SAN) or Descriptive move onto python-chess Board.
    Returns (san, fen_after) or None if invalid.
    """
    clean = re.sub(r"[!?.,]+$", "", token.strip())
    if not clean:
        return None

    # 1. Try standard SAN first
    try:
        move = board.parse_san(clean)
        san = board.san(move)
        board.push(move)
        return san, board.fen()
    except Exception:
        pass

    # 2. Try Descriptive Notation (e.g., P-K4, Kt-KB3, O-O, PxP, BxKt)
    upper = clean.upper()
    if upper in ("O-O", "0-0", "O-O-O", "0-0-0"):
        san_castle = upper.replace("0", "O")
        try:
            move = board.parse_san(san_castle)
            san = board.san(move)
            board.push(move)
            return san, board.fen()
        except Exception:
            return None

    # Handle P-K4 / Kt-KB3 / B-B4
    move_m = re.match(r"^(P|KT|N|B|R|Q|K)-([A-Z]+\d)[+#]?$", upper)
    if move_m:
        piece_code = DESC_PIECE_MAP.get(move_m.group(1))
        dest_sqs = descriptive_square_candidates(move_m.group(2), board.turn == chess.WHITE)
        for mv in board.legal_moves:
            p = board.piece_at(mv.from_square)
            if p and chess.piece_symbol(p.piece_type).upper() == piece_code and mv.to_square in dest_sqs:
                san = board.san(mv)
                board.push(mv)
                return san, board.fen()

    # Handle captures like PxP, BxKt, QxR
    cap_m = re.match(r"^(P|KT|N|B|R|Q|K)X(P|KT|N|B|R|Q|K)[+#]?$", upper)
    if cap_m:
        atk_code = DESC_PIECE_MAP.get(cap_m.group(1))
        tgt_code = DESC_PIECE_MAP.get(cap_m.group(2))
        for mv in board.legal_moves:
            if not board.is_capture(mv):
                continue
            atk_p = board.piece_at(mv.from_square)
            tgt_p = board.piece_at(mv.to_square)
            if (
                atk_p and chess.piece_symbol(atk_p.piece_type).upper() == atk_code
                and tgt_p and chess.piece_symbol(tgt_p.piece_type).upper() == tgt_code
            ):
                san = board.san(mv)
                board.push(mv)
                return san, board.fen()

    return None


def extract_chapter_nodes(body: str) -> Tuple[str, List[Dict]]:
    """Extract intro prose and move nodes from a chapter body."""
    paragraphs = [p.strip() for p in re.split(r"\n\s*\n", body) if p.strip()]
    intro_parts: List[str] = []
    nodes: List[Dict] = []

    board = chess.Board() if HAS_PYTHON_CHESS else None
    seen_moves = False

    for para in paragraphs:
        # Check if paragraph contains numbered chess moves
        has_numbered_moves = bool(re.search(r"\b\d{1,3}\.\s*[A-Za-z0-9O]", para))
        if not has_numbered_moves:
            if not seen_moves:
                intro_parts.append(para)
            elif nodes:
                nodes[-1]["comment"] = (nodes[-1].get("comment", "") + " " + para).strip()
            continue

        seen_moves = True
        tokens = re.findall(r"\S+", para)
        prose_buf: List[str] = []

        for tok in tokens:
            if re.match(r"^\d{1,3}\.+$", tok) or tok in ("1-0", "0-1", "1/2-1/2", "*"):
                continue
            tok_clean = re.sub(r"^\d{1,3}\.+", "", tok)
            if HAS_PYTHON_CHESS and board is not None:
                res = try_push_token(board, tok_clean)
                if res:
                    san, _fen = res
                    if prose_buf and nodes:
                        nodes[-1]["comment"] = (nodes[-1].get("comment", "") + " " + " ".join(prose_buf)).strip()
                        prose_buf.clear()
                    nodes.append({"san": san, "comment": ""})
                    continue
            else:
                if re.match(r"^(?:[KQRBN]?[a-h]?[1-8]?x?[a-h][1-8](?:=[QRBN])?[+#]?|O-O(?:-O)?)$", tok_clean):
                    nodes.append({"san": tok_clean, "comment": ""})
                    continue
            prose_buf.append(tok)

        if prose_buf and nodes:
            nodes[-1]["comment"] = (nodes[-1].get("comment", "") + " " + " ".join(prose_buf)).strip()

    intro = "\n\n".join(intro_parts[:3])
    return intro, nodes


def clean_latex_prose(raw: str) -> str:
    """Convert LaTeX prose & inline chess piece macros into clean readable text."""
    s = raw
    s = re.sub(r"\\chessboard\[.*?\]", " ", s, flags=re.DOTALL)
    s = re.sub(r"\\(?:begin|end)\{[^}]+\}(?:\{[^}]*\})?(?:\[[^\]]*\])?", " ", s)
    s = re.sub(r"\\(?:vspace|hspace|styleA|styleB|newgame|clearpage|newpage|centering|noindent|hline)\*?(?:\{[^}]*\})?", " ", s)
    s = re.sub(r"\\fenboard\{[^}]*\}", " ", s)
    s = re.sub(r"\\king\s*", "K", s)
    s = re.sub(r"\\queen\s*", "Q", s)
    s = re.sub(r"\\rook\s*", "R", s)
    s = re.sub(r"\\bishop\s*", "B", s)
    s = re.sub(r"\\knight\s*", "N", s)
    s = re.sub(r"\\pawn\s*", "", s)
    s = re.sub(r"\\(?:textbf|emph|textit|underline|footnote)\{([^{}]*)\}", r"\1", s)
    s = s.replace(r"\#", "#").replace(r"\%", "%").replace(r"\&", "&").replace("\\\\", " ")
    s = re.sub(r"\\[a-zA-Z]+\*?(?:\[[^\]]*\])?(?:\{([^{}]*)\})?", lambda m: m.group(1) or " ", s)
    s = re.sub(r"[{}]", "", s)
    s = re.sub(r"\s+", " ", s)
    return s.strip()


def convert_tex_to_course(input_path: Path, title: str, author: str) -> Dict:
    """Convert a LaTeX chess book (xskak/skak \\fenboard + \\mainline) into Course JSON."""
    raw = input_path.read_text(encoding="utf-8", errors="replace")
    doc_m = re.search(r"\\begin\{document\}(.*?)\\end\{document\}", raw, re.DOTALL)
    body = doc_m.group(1) if doc_m else raw
    # Remove unescaped LaTeX line comments
    body = re.sub(r"(?<!\\)%[^\n]*", "", body)

    heading_re = re.compile(r"\\(chapter|section|subsection|subsubsection)\*?\{([^{}]+)\}")
    game_split_re = re.compile(r"(?=\\newgame\b)")

    # Split by headings first to build section context, then split by \newgame
    parts = heading_re.split(body)
    # parts: [pre, level1, title1, content1, level2, title2, content2, ...]
    cur_chapter = ""
    cur_section = ""
    cur_sub = ""
    sections: List[Tuple[str, str]] = []

    if parts[0].strip():
        sections.append(("Introduction", parts[0]))

    for i in range(1, len(parts), 3):
        lvl, htitle, content = parts[i], clean_latex_prose(parts[i + 1]), parts[i + 2]
        if lvl == "chapter":
            cur_chapter = htitle
            cur_section = ""
            cur_sub = ""
        elif lvl == "section":
            cur_section = htitle
            cur_sub = ""
        elif lvl == "subsection":
            cur_sub = htitle
        elif lvl == "subsubsection":
            pass

        label_parts = [p for p in (cur_chapter, cur_section, cur_sub, htitle if lvl == "subsubsection" else "") if p]
        full_title = " — ".join(label_parts) or "Chapter"

        # Split sub-examples by \newgame if there are multiple games in one section
        games = [g for g in game_split_re.split(content) if g.strip()]
        if len(games) <= 1:
            sections.append((full_title, content))
        else:
            for g_idx, g_text in enumerate(games, start=1):
                g_title = full_title if g_idx == 1 else f"{full_title} (Ex. {g_idx})"
                sections.append((g_title, g_text))

    chapters = []
    token_re = re.compile(r"\\(mainline|variation)\{([^{}]+)\}")

    for idx, (sec_title, sec_body) in enumerate(sections, start=1):
        fen_m = re.search(r"\\fenboard\{([^}]+)\}", sec_body)
        if not fen_m:
            fen_m = re.search(r"setfen\s*=\s*([^\n,\]]+)", sec_body)

        start_fen = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"
        if fen_m:
            cand = fen_m.group(1).strip()
            parts_fen = cand.split()
            if len(parts_fen) == 2:
                cand = f"{cand} - - 0 1"
            elif len(parts_fen) == 4:
                cand = f"{cand} 0 1"
            if HAS_PYTHON_CHESS:
                try:
                    test_b = chess.Board(cand)
                    if test_b.king(chess.WHITE) is not None and test_b.king(chess.BLACK) is not None:
                        start_fen = cand
                except Exception:
                    pass
            else:
                start_fen = cand

        has_moves = bool(token_re.search(sec_body))
        if not has_moves:
            prose = clean_latex_prose(sec_body)
            if len(prose) < 40:
                continue
            chapters.append({
                "id": f"ch-{idx}",
                "title": sec_title,
                "startFen": start_fen,
                "orientation": "w",
                "intro": prose,
                "nodes": [],
            })
            continue

        board = chess.Board(start_fen) if HAS_PYTHON_CHESS else None
        intro_parts: List[str] = []
        nodes: List[Dict] = []
        last_pos = 0

        for m in token_re.finditer(sec_body):
            prose_before = clean_latex_prose(sec_body[last_pos:m.start()])
            last_pos = m.end()
            if prose_before:
                if not nodes:
                    intro_parts.append(prose_before)
                else:
                    nodes[-1]["comment"] = (nodes[-1]["comment"] + " " + prose_before).strip()

            cmd, arg = m.group(1), m.group(2).replace(r"\#", "#").replace(",", " ")
            if cmd == "variation":
                if nodes:
                    nodes[-1]["comment"] = (nodes[-1]["comment"] + f" (Variation: {arg.strip()})").strip()
                continue

            # Parse \mainline{...} moves
            for raw_tok in arg.split():
                if re.match(r"^\d+\.+$", raw_tok) or raw_tok in ("1-0", "0-1", "1/2-1/2", "*"):
                    continue
                tok = re.sub(r"^\d+\.+", "", raw_tok)
                if not tok:
                    continue
                if HAS_PYTHON_CHESS and board is not None:
                    res = try_push_token(board, tok)
                    if res:
                        san, _fen = res
                        nodes.append({"san": san, "comment": ""})
                else:
                    nodes.append({"san": tok, "comment": ""})

        trailing = clean_latex_prose(sec_body[last_pos:])
        if trailing:
            if nodes:
                nodes[-1]["comment"] = (nodes[-1]["comment"] + " " + trailing).strip()
            else:
                intro_parts.append(trailing)

        if not nodes and not intro_parts:
            continue

        chapters.append({
            "id": f"ch-{len(chapters) + 1}",
            "title": sec_title,
            "startFen": start_fen,
            "orientation": "b" if " b " in start_fen else "w",
            "intro": " ".join(intro_parts).strip(),
            "nodes": nodes,
        })

    return {
        "id": re.sub(r"[^a-z0-9]+", "-", title.lower()).strip("-") or "imported-book",
        "title": title,
        "author": author,
        "source": f"Converted from {input_path.name}",
        "chapters": chapters,
    }


def convert_book_to_course(input_path: Path, title: str, author: str) -> Dict:
    """Convert TXT/HTML/EPUB/TEX into Course JSON."""
    if input_path.suffix.lower() == ".tex":
        return convert_tex_to_course(input_path, title, author)
    raw_text = read_book_text(input_path)
    clean_text = strip_gutenberg_boilerplate(raw_text)
    raw_chapters = split_into_chapters(clean_text)

    chapters = []
    for idx, (ch_title, ch_body) in enumerate(raw_chapters, start=1):
        intro, nodes = extract_chapter_nodes(ch_body)
        if not intro and not nodes:
            continue
        chapters.append({
            "id": f"ch-{idx}",
            "title": ch_title,
            "startFen": "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
            "orientation": "w",
            "intro": intro or ch_body[:400],
            "nodes": nodes,
        })

    return {
        "id": re.sub(r"[^a-z0-9]+", "-", title.lower()).strip("-") or "imported-book",
        "title": title,
        "author": author,
        "source": f"Converted from {input_path.name}",
        "chapters": chapters,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="Convert a chess book (TXT/HTML/EPUB) to Course JSON.")
    parser.add_argument("input", help="Path to input .txt, .html, or .epub file")
    parser.add_argument("--title", default="Imported Chess Book", help="Course title")
    parser.add_argument("--author", default="Unknown Author", help="Book author")
    parser.add_argument("--out", required=True, help="Output .json file path")
    args = parser.parse_args()

    in_path = Path(args.input)
    if not in_path.exists():
        print(f"Error: file not found: {in_path}", file=sys.stderr)
        return 1

    if not HAS_PYTHON_CHESS:
        print(
            "Warning: python-chess is not installed. Descriptive notation & FEN validation are disabled.\n"
            "Install with: pip install python-chess",
            file=sys.stderr,
        )

    course = convert_book_to_course(in_path, args.title, args.author)
    out_path = Path(args.out)
    out_path.write_text(json.dumps(course, indent=2, ensure_ascii=False), encoding="utf-8")
    print(f"Converted '{course['title']}' -> {out_path} ({len(course['chapters'])} chapters)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
