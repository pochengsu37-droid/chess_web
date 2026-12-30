#!/usr/bin/env python3
"""Play against your trained ONNX chess bot in the terminal (CLI) or via UCI.

Requires: python-chess, numpy, onnxruntime.
Install locally with: pip install onnxruntime
"""
from __future__ import annotations

import argparse
import json
import math
import sys
from pathlib import Path
from typing import Dict, Optional, Tuple

import chess
import numpy as np

_THIS_DIR = Path(__file__).resolve().parent
if str(_THIS_DIR) not in sys.path:
    sys.path.insert(0, str(_THIS_DIR))

from chess_encoding import (
    decode_move,
    encode_board_nchw,
    encode_move,
    load_move_vocab,
)


def _pos_key3(board: chess.Board) -> str:
    return f"{board.board_fen()} {'w' if board.turn else 'b'} {board.castling_xfen()}"


def _value_to_cp(v: float) -> int:
    v = max(-0.999, min(0.999, float(v)))
    return int(round(400.0 * math.atanh(v)))


class OnnxChessBot:
    def __init__(
        self,
        model_path: Path,
        vocab_path: Optional[Path] = None,
        book_path: Optional[Path] = None,
        temperature: float = 0.3,
        use_book: bool = True,
        seed: Optional[int] = None,
    ):
        import onnxruntime as ort

        self.session = ort.InferenceSession(str(model_path), providers=["CPUExecutionProvider"])
        self.input_name = self.session.get_inputs()[0].name
        self.temperature = float(temperature)
        self.use_book = bool(use_book)
        self.rng = np.random.default_rng(seed)

        if vocab_path and vocab_path.exists():
            self.move_list, self.move_to_idx = load_move_vocab(vocab_path)
        else:
            from chess_encoding import MOVE_LIST, MOVE_TO_IDX
            self.move_list, self.move_to_idx = MOVE_LIST, MOVE_TO_IDX

        self.book: Dict[str, Dict[str, int]] = {}
        if book_path and book_path.exists():
            self.book = json.loads(book_path.read_text(encoding="utf-8"))

    def _pick_book_move(self, board: chess.Board) -> Optional[Tuple[chess.Move, float]]:
        if not self.use_book or not self.book:
            return None
        entries = self.book.get(_pos_key3(board))
        if not entries:
            return None
        legal = []
        weights = []
        for uci, count in entries.items():
            try:
                m = chess.Move.from_uci(uci)
            except ValueError:
                continue
            if m in board.legal_moves and count > 0:
                legal.append(m)
                weights.append(float(count))
        if not legal:
            return None
        probs = np.asarray(weights, dtype=np.float64)
        probs /= probs.sum()
        if self.temperature <= 0.0:
            idx = int(np.argmax(probs))
        else:
            idx = int(self.rng.choice(len(legal), p=probs))
        return legal[idx], float(probs[idx])

    def choose_move(self, board: chess.Board) -> Tuple[chess.Move, float, str]:
        """Return (move, value_eval_in_[-1,1], source_note)."""
        book_hit = self._pick_book_move(board)
        if book_hit is not None:
            move, prob = book_hit
            return move, 0.0, f"book ({prob*100:.0f}%)"

        x = encode_board_nchw(board)
        policy_logits, value_arr = self.session.run(None, {self.input_name: x})
        logits = policy_logits[0].astype(np.float64)
        value = float(value_arr[0, 0])

        legal_moves = list(board.legal_moves)
        if not legal_moves:
            raise ValueError("No legal moves in position")
        legal_indices = np.array([encode_move(m, board.turn) for m in legal_moves], dtype=np.int64)
        legal_logits = logits[legal_indices]

        if self.temperature <= 0.0:
            best_pos = int(np.argmax(legal_logits))
            chosen = legal_moves[best_pos]
            shifted = legal_logits - np.max(legal_logits)
            probs = np.exp(shifted)
            probs /= probs.sum()
            return chosen, value, f"nn greedy ({probs[best_pos]*100:.0f}%)"

        scaled = legal_logits / self.temperature
        scaled -= np.max(scaled)
        probs = np.exp(scaled)
        probs /= probs.sum()
        chosen_pos = int(self.rng.choice(len(legal_moves), p=probs))
        return legal_moves[chosen_pos], value, f"nn t={self.temperature:.2f} ({probs[chosen_pos]*100:.0f}%)"


def run_cli(bot: OnnxChessBot, play_as: str) -> None:
    board = chess.Board()
    human_color = chess.WHITE if play_as == "white" else chess.BLACK
    print(f"Playing as {'White' if human_color else 'Black'}. Enter moves in SAN (e.g. e4, Nf3) or UCI (e.g. e2e4). Type 'quit' to exit.\n")

    while not board.is_game_over():
        print(board)
        print()
        if board.turn == human_color:
            raw = input("Your move: ").strip()
            if raw.lower() in {"quit", "exit", "q"}:
                print("Goodbye!")
                return
            try:
                move = board.parse_san(raw)
            except ValueError:
                try:
                    move = chess.Move.from_uci(raw)
                    if move not in board.legal_moves:
                        raise ValueError("Illegal move")
                except ValueError:
                    print(f"Invalid move: {raw!r}. Try again.\n")
                    continue
            board.push(move)
        else:
            move, val, src = bot.choose_move(board)
            san = board.san(move)
            board.push(move)
            win_pct = (val + 1.0) * 50.0
            print(f"Bot plays: {san} ({move.uci()})  [{src}, eval={val:+.2f} (~{win_pct:.0f}%)]\n")

    print(board)
    print(f"\nGame over: {board.result()} ({board.outcome().termination.name if board.outcome() else 'done'})")


def run_uci(bot: OnnxChessBot, name: str) -> None:
    board = chess.Board()
    for raw_line in sys.stdin:
        line = raw_line.strip()
        if not line:
            continue
        parts = line.split()
        cmd = parts[0]

        if cmd == "uci":
            print(f"id name {name}", flush=True)
            print("id author PersonalChessBot", flush=True)
            print(f"option name Temperature type string default {bot.temperature}", flush=True)
            print(f"option name UseBook type check default {'true' if bot.use_book else 'false'}", flush=True)
            print("uciok", flush=True)
        elif cmd == "isready":
            print("readyok", flush=True)
        elif cmd == "ucinewgame":
            board = chess.Board()
        elif cmd == "setoption":
            try:
                name_idx = parts.index("name") + 1
                val_idx = parts.index("value")
                opt_name = " ".join(parts[name_idx:val_idx]).lower()
                opt_val = " ".join(parts[val_idx + 1:])
                if opt_name == "temperature":
                    bot.temperature = max(0.0, float(opt_val))
                elif opt_name == "usebook":
                    bot.use_book = opt_val.lower() in {"true", "1", "yes"}
            except Exception:
                pass
        elif cmd == "position":
            idx = 1
            if idx < len(parts) and parts[idx] == "startpos":
                board = chess.Board()
                idx += 1
            elif idx < len(parts) and parts[idx] == "fen":
                idx += 1
                fen_parts = []
                while idx < len(parts) and parts[idx] != "moves":
                    fen_parts.append(parts[idx])
                    idx += 1
                board = chess.Board(" ".join(fen_parts))
            if idx < len(parts) and parts[idx] == "moves":
                for uci in parts[idx + 1:]:
                    board.push(chess.Move.from_uci(uci))
        elif cmd == "go":
            if board.is_game_over():
                print("bestmove 0000", flush=True)
                continue
            move, val, src = bot.choose_move(board)
            cp = _value_to_cp(val)
            print(f"info depth 1 score cp {cp} string {src}", flush=True)
            print(f"bestmove {move.uci()}", flush=True)
        elif cmd == "quit":
            break


def main() -> None:
    parser = argparse.ArgumentParser(description="Play against your trained ONNX chess bot.")
    parser.add_argument("--model", required=True, help="Path to exported model.onnx")
    parser.add_argument("--vocab", default=None, help="Path to move_vocab.json (optional)")
    parser.add_argument("--book", default=None, help="Path to opening_book.json (optional)")
    parser.add_argument("--mode", choices=["cli", "uci"], default="cli")
    parser.add_argument("--play-as", choices=["white", "black"], default="white")
    parser.add_argument("--temperature", type=float, default=0.3, help="0.0 = greedy strongest, higher = more varied")
    parser.add_argument("--use-book", dest="use_book", action="store_true", default=True)
    parser.add_argument("--no-book", dest="use_book", action="store_false")
    parser.add_argument("--name", default="PersonalChessBot")
    parser.add_argument("--seed", type=int, default=None)
    args = parser.parse_args()

    model_path = Path(args.model)
    vocab_path = Path(args.vocab) if args.vocab else (model_path.parent / "move_vocab.json")
    book_path = Path(args.book) if args.book else (model_path.parent / "opening_book.json")

    bot = OnnxChessBot(
        model_path=model_path,
        vocab_path=vocab_path if vocab_path.exists() else None,
        book_path=book_path if book_path.exists() else None,
        temperature=args.temperature,
        use_book=args.use_book,
        seed=args.seed,
    )

    if args.mode == "uci":
        run_uci(bot, args.name)
    else:
        run_cli(bot, args.play_as)


if __name__ == "__main__":
    main()
