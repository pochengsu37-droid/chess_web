#!/usr/bin/env python3
"""Shared chess board & move encoding for the two-stage training pipeline.

Dependencies: stdlib, python-chess, numpy only.
Canonical representation: board is always mirrored vertically when Black is to
move so the active player ("us") always sits on ranks 1-2 pushing toward rank 8.
"""
from __future__ import annotations

import json
from pathlib import Path
from typing import Dict, List, Tuple

import chess
import numpy as np

NUM_PLANES = 18
BOARD_SIDE = 8
MAX_HALFMOVE = 100
NO_EP_SQUARE = 255


def build_move_vocab() -> Tuple[List[str], Dict[str, int]]:
    """Deterministically build the canonical White-to-move UCI move vocabulary.

    Covers:
      - All queen-like and knight-like (from_sq, to_sq) pairs on an 8x8 board
        (normal moves, captures, pawn pushes/captures, and castling e1g1/e1c1).
      - Explicit pawn promotions (q, r, b, n) from rank 7 to rank 8.
    """
    moves: set[str] = set()
    queen_dirs = [
        (1, 0), (-1, 0), (0, 1), (0, -1),
        (1, 1), (1, -1), (-1, 1), (-1, -1),
    ]
    knight_offsets = [
        (2, 1), (2, -1), (-2, 1), (-2, -1),
        (1, 2), (1, -2), (-1, 2), (-1, -2),
    ]
    promo_pieces = (chess.QUEEN, chess.ROOK, chess.BISHOP, chess.KNIGHT)

    for from_sq in range(64):
        fr, fc = divmod(from_sq, 8)
        for dr, dc in queen_dirs:
            for step in range(1, 8):
                tr, tc = fr + dr * step, fc + dc * step
                if 0 <= tr < 8 and 0 <= tc < 8:
                    to_sq = tr * 8 + tc
                    moves.add(chess.Move(from_sq, to_sq).uci())
                else:
                    break
        for dr, dc in knight_offsets:
            tr, tc = fr + dr, fc + dc
            if 0 <= tr < 8 and 0 <= tc < 8:
                to_sq = tr * 8 + tc
                moves.add(chess.Move(from_sq, to_sq).uci())

    # Canonical promotions: rank 7 (index 6) -> rank 8 (index 7)
    for fc in range(8):
        from_sq = 6 * 8 + fc
        for dc in (-1, 0, 1):
            tc = fc + dc
            if 0 <= tc < 8:
                to_sq = 7 * 8 + tc
                for promo in promo_pieces:
                    moves.add(chess.Move(from_sq, to_sq, promotion=promo).uci())

    move_list = sorted(moves)
    move_to_idx = {uci: i for i, uci in enumerate(move_list)}
    return move_list, move_to_idx


MOVE_LIST, MOVE_TO_IDX = build_move_vocab()
NUM_MOVES = len(MOVE_LIST)


def save_move_vocab(path: str | Path) -> None:
    """Save the move vocabulary list to a JSON file."""
    p = Path(path)
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text(json.dumps(MOVE_LIST), encoding="utf-8")


def load_move_vocab(path: str | Path) -> Tuple[List[str], Dict[str, int]]:
    """Load a saved move vocabulary JSON file and validate against built-in vocab."""
    moves = json.loads(Path(path).read_text(encoding="utf-8"))
    if not isinstance(moves, list) or not moves:
        raise ValueError(f"Invalid move vocabulary in {path}")
    return moves, {u: i for i, u in enumerate(moves)}


def encode_board_compact(board: chess.Board) -> Tuple[np.ndarray, np.ndarray]:
    """Encode a chess.Board into compact uint8 arrays from the side-to-move's view.

    Returns:
      squares: (64,) uint8 — 0=empty, 1..6=us (P,N,B,R,Q,K), 7..12=them (P,N,B,R,Q,K)
      meta:    (3,)  uint8 — [castling_mask, ep_square_or_255, min(halfmove_clock, 100)]
               castling_mask bits: 1=us_K, 2=us_Q, 4=them_K, 8=them_Q
    """
    b = board.mirror() if board.turn == chess.BLACK else board

    squares = np.zeros(64, dtype=np.uint8)
    for sq, piece in b.piece_map().items():
        offset = 0 if piece.color == chess.WHITE else 6
        squares[sq] = piece.piece_type + offset

    castling = 0
    if b.has_kingside_castling_rights(chess.WHITE):
        castling |= 1
    if b.has_queenside_castling_rights(chess.WHITE):
        castling |= 2
    if b.has_kingside_castling_rights(chess.BLACK):
        castling |= 4
    if b.has_queenside_castling_rights(chess.BLACK):
        castling |= 8

    ep = b.ep_square if (b.ep_square is not None and b.has_legal_en_passant()) else NO_EP_SQUARE
    hmc = min(int(b.halfmove_clock), MAX_HALFMOVE)
    meta = np.array([castling, ep, hmc], dtype=np.uint8)
    return squares, meta


def encode_move(move: chess.Move, turn: bool) -> int:
    """Encode a chess.Move into a canonical vocabulary index."""
    if turn == chess.BLACK:
        canonical = chess.Move(
            move.from_square ^ 56,
            move.to_square ^ 56,
            promotion=move.promotion,
        )
    else:
        canonical = move
    uci = canonical.uci()
    idx = MOVE_TO_IDX.get(uci)
    if idx is None:
        raise KeyError(f"Move {uci!r} (original {move.uci()!r}, turn={turn}) not in vocabulary")
    return idx


def decode_move(idx: int, turn: bool) -> chess.Move:
    """Decode a canonical vocabulary index back into a chess.Move for `turn`."""
    uci = MOVE_LIST[idx]
    move = chess.Move.from_uci(uci)
    if turn == chess.BLACK:
        return chess.Move(
            move.from_square ^ 56,
            move.to_square ^ 56,
            promotion=move.promotion,
        )
    return move


def unpack_planes_nhwc(squares: np.ndarray, meta: np.ndarray) -> np.ndarray:
    """Unpack compact arrays into float32 (B, 8, 8, 18) NHWC planes (for JAX/TPU).

    Accepts single (64,), (3,) or batched (B, 64), (B, 3) inputs.
    """
    sq = np.asarray(squares, dtype=np.uint8)
    mt = np.asarray(meta, dtype=np.uint8)
    if sq.ndim == 1:
        sq = sq[None, :]
        mt = mt[None, :]
    if sq.ndim != 2 or sq.shape[1] != 64:
        raise ValueError(f"Expected squares shape (B, 64), got {sq.shape}")
    if mt.ndim != 2 or mt.shape != (sq.shape[0], 3):
        raise ValueError(f"Expected meta shape ({sq.shape[0]}, 3), got {mt.shape}")

    bsz = sq.shape[0]
    planes = np.zeros((bsz, BOARD_SIDE, BOARD_SIDE, NUM_PLANES), dtype=np.float32)
    grid = sq.reshape(bsz, BOARD_SIDE, BOARD_SIDE)

    # Planes 0..5: us P..K; 6..11: them P..K
    for p in range(1, 13):
        planes[:, :, :, p - 1] = (grid == p)

    # Planes 12..15: castling rights
    castling = mt[:, 0]
    for bit in range(4):
        vals = ((castling >> bit) & 1).astype(np.float32)
        planes[:, :, :, 12 + bit] = vals[:, None, None]

    # Plane 16: en passant square one-hot
    ep = mt[:, 1]
    valid = ep < 64
    if np.any(valid):
        b_idx = np.nonzero(valid)[0]
        ep_valid = ep[valid].astype(np.int64)
        planes[b_idx, ep_valid // 8, ep_valid % 8, 16] = 1.0

    # Plane 17: normalized halfmove clock
    hmc = np.minimum(mt[:, 2], MAX_HALFMOVE).astype(np.float32) / float(MAX_HALFMOVE)
    planes[:, :, :, 17] = hmc[:, None, None]

    return planes


def unpack_planes_nchw(squares: np.ndarray, meta: np.ndarray) -> np.ndarray:
    """Unpack compact arrays into float32 (B, 18, 8, 8) NCHW planes (for PyTorch/ONNX)."""
    return np.ascontiguousarray(np.transpose(unpack_planes_nhwc(squares, meta), (0, 3, 1, 2)))


def legal_move_mask(board: chess.Board) -> np.ndarray:
    """Return a boolean mask of shape (NUM_MOVES,) marking legal moves for `board`."""
    mask = np.zeros(NUM_MOVES, dtype=bool)
    turn = board.turn
    for move in board.legal_moves:
        mask[encode_move(move, turn)] = True
    return mask


def encode_board_nchw(board: chess.Board) -> np.ndarray:
    """Convenience helper: encode a single board directly to (1, 18, 8, 8) float32."""
    sq, mt = encode_board_compact(board)
    return unpack_planes_nchw(sq, mt)
