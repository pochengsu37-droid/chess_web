/**
 * FIDE-Compliant Chess Rules Engine
 * Supports full legal move generation, SAN, FEN, PGN, castling, en passant,
 * promotion, check/checkmate/stalemate, threefold repetition, 50-move rule,
 * insufficient material, and full timeline history navigation.
 */
(function (global) {
  'use strict';

  const ChessApp = (global.ChessApp = global.ChessApp || {});

  const DEFAULT_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
  const FILES = 'abcdefgh';
  const RANKS = '87654321'; // row 0 is rank 8, row 7 is rank 1
  const PIECE_VALUES = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };

  const KNIGHT_OFFSETS = [
    [-2, -1], [-2, 1], [-1, -2], [-1, 2],
    [1, -2], [1, 2], [2, -1], [2, 1]
  ];
  const KING_OFFSETS = [
    [-1, -1], [-1, 0], [-1, 1],
    [0, -1],           [0, 1],
    [1, -1],  [1, 0],  [1, 1]
  ];
  const BISHOP_DIRS = [[-1, -1], [-1, 1], [1, -1], [1, 1]];
  const ROOK_DIRS = [[-1, 0], [1, 0], [0, -1], [0, 1]];
  const QUEEN_DIRS = BISHOP_DIRS.concat(ROOK_DIRS);

  function sqToCoords(sq) {
    return { row: Math.floor(sq / 8), col: sq % 8 };
  }

  function coordsToSq(row, col) {
    return row * 8 + col;
  }

  function inBounds(row, col) {
    return row >= 0 && row < 8 && col >= 0 && col < 8;
  }

  function sqToAlgebraic(sq) {
    if (sq < 0 || sq > 63) return '-';
    const { row, col } = sqToCoords(sq);
    return FILES[col] + RANKS[row];
  }

  function algebraicToSq(alg) {
    if (!alg || alg.length !== 2) return -1;
    const col = FILES.indexOf(alg[0].toLowerCase());
    const row = RANKS.indexOf(alg[1]);
    if (col === -1 || row === -1) return -1;
    return coordsToSq(row, col);
  }

  function cloneBoard(board) {
    return board.map((p) => (p ? { color: p.color, type: p.type } : null));
  }

  function cloneCastling(c) {
    return { K: !!c.K, Q: !!c.Q, k: !!c.k, q: !!c.q };
  }

  function opposite(color) {
    return color === 'w' ? 'b' : 'w';
  }

  class ChessEngine {
    constructor(fen) {
      this.reset(fen || DEFAULT_FEN);
    }

    reset(fen = DEFAULT_FEN) {
      const parsed = ChessEngine.parseFEN(fen);
      if (!parsed.valid) {
        throw new Error(parsed.error || 'Invalid FEN');
      }
      this._applyParsedState(parsed);
      this.initialFen = this.getFEN();
      this.timeline = [this._createSnapshot(null)];
      this.currentIndex = 0;
      return true;
    }

    loadFEN(fen) {
      const parsed = ChessEngine.parseFEN(fen);
      if (!parsed.valid) {
        return { ok: false, error: parsed.error };
      }
      this._applyParsedState(parsed);
      this.initialFen = this.getFEN();
      this.timeline = [this._createSnapshot(null)];
      this.currentIndex = 0;
      return { ok: true };
    }

    _applyParsedState(state) {
      this.board = cloneBoard(state.board);
      this.turn = state.turn;
      this.castling = cloneCastling(state.castling);
      this.epSquare = state.epSquare;
      this.halfMoves = state.halfMoves;
      this.fullMoves = state.fullMoves;
    }

    _createSnapshot(moveRecord) {
      return {
        board: cloneBoard(this.board),
        turn: this.turn,
        castling: cloneCastling(this.castling),
        epSquare: this.epSquare,
        halfMoves: this.halfMoves,
        fullMoves: this.fullMoves,
        fen: this.getFEN(),
        posKey: this._getPositionKey(),
        move: moveRecord ? Object.assign({}, moveRecord) : null
      };
    }

    _restoreSnapshot(snap) {
      this.board = cloneBoard(snap.board);
      this.turn = snap.turn;
      this.castling = cloneCastling(snap.castling);
      this.epSquare = snap.epSquare;
      this.halfMoves = snap.halfMoves;
      this.fullMoves = snap.fullMoves;
    }

    static parseFEN(fen) {
      if (!fen || typeof fen !== 'string') {
        return { valid: false, error: 'FEN string is empty.' };
      }
      const parts = fen.trim().split(/\s+/);
      if (parts.length < 2 || parts.length > 6) {
        return { valid: false, error: 'FEN must have between 2 and 6 fields.' };
      }

      const [placement, turnStr, castlingStr = '-', epStr = '-', halfStr = '0', fullStr = '1'] = parts;
      const rows = placement.split('/');
      if (rows.length !== 8) {
        return { valid: false, error: 'FEN board placement must have 8 ranks.' };
      }

      const board = new Array(64).fill(null);
      let whiteKings = 0;
      let blackKings = 0;

      for (let r = 0; r < 8; r++) {
        let col = 0;
        for (const ch of rows[r]) {
          if (ch >= '1' && ch <= '8') {
            col += parseInt(ch, 10);
          } else if ('pnbrqkPNBRQK'.includes(ch)) {
            if (col >= 8) {
              return { valid: false, error: `Too many squares in rank ${8 - r}.` };
            }
            const color = ch === ch.toUpperCase() ? 'w' : 'b';
            const type = ch.toLowerCase();
            if (type === 'p' && (r === 0 || r === 7)) {
              return { valid: false, error: 'Pawns cannot sit on the 1st or 8th rank.' };
            }
            if (type === 'k') {
              if (color === 'w') whiteKings++;
              else blackKings++;
            }
            board[coordsToSq(r, col)] = { color, type };
            col++;
          } else {
            return { valid: false, error: `Invalid character '${ch}' in FEN.` };
          }
        }
        if (col !== 8) {
          return { valid: false, error: `Rank ${8 - r} does not contain 8 squares.` };
        }
      }

      if (whiteKings !== 1 || blackKings !== 1) {
        return { valid: false, error: 'Position must have exactly one White king and one Black king.' };
      }

      if (turnStr !== 'w' && turnStr !== 'b') {
        return { valid: false, error: 'Active color in FEN must be "w" or "b".' };
      }

      // Check that the side NOT to move is not already in check
      const inactiveColor = opposite(turnStr);
      const inactiveKingSq = ChessEngine.findKingOnBoard(board, inactiveColor);
      if (ChessEngine.isSquareAttackedOnBoard(board, inactiveKingSq, turnStr)) {
        return { valid: false, error: 'Invalid position: opponent king cannot already be capturable.' };
      }

      const castling = { K: false, Q: false, k: false, q: false };
      if (castlingStr !== '-') {
        for (const ch of castlingStr) {
          if (ch in castling) castling[ch] = true;
          else return { valid: false, error: `Invalid castling flag '${ch}'.` };
        }
      }
      // Sanitize castling flags against actual king/rook positions
      if (!board[60] || board[60].type !== 'k' || board[60].color !== 'w') {
        castling.K = false;
        castling.Q = false;
      }
      if (!board[63] || board[63].type !== 'r' || board[63].color !== 'w') castling.K = false;
      if (!board[56] || board[56].type !== 'r' || board[56].color !== 'w') castling.Q = false;

      if (!board[4] || board[4].type !== 'k' || board[4].color !== 'b') {
        castling.k = false;
        castling.q = false;
      }
      if (!board[7] || board[7].type !== 'r' || board[7].color !== 'b') castling.k = false;
      if (!board[0] || board[0].type !== 'r' || board[0].color !== 'b') castling.q = false;

      let epSquare = -1;
      if (epStr !== '-') {
        epSquare = algebraicToSq(epStr);
        const epRank = epStr[1];
        if (epSquare === -1 || (epRank !== '3' && epRank !== '6')) {
          return { valid: false, error: `Invalid en passant square '${epStr}'.` };
        }
        const expectedRank = turnStr === 'w' ? '6' : '3';
        const capturedPawnSq = turnStr === 'w' ? epSquare + 8 : epSquare - 8;
        const capPawn = board[capturedPawnSq];
        if (
          epRank !== expectedRank ||
          board[epSquare] !== null ||
          !capPawn ||
          capPawn.type !== 'p' ||
          capPawn.color !== inactiveColor
        ) {
          epSquare = -1;
        }
      }

      if (halfStr !== undefined && !/^\d+$/.test(halfStr)) {
        return { valid: false, error: `Invalid halfmove clock '${halfStr}'.` };
      }
      if (fullStr !== undefined && (!/^\d+$/.test(fullStr) || parseInt(fullStr, 10) < 1)) {
        return { valid: false, error: `Invalid fullmove number '${fullStr}'.` };
      }
      const halfMoves = halfStr !== undefined ? parseInt(halfStr, 10) : 0;
      const fullMoves = fullStr !== undefined ? parseInt(fullStr, 10) : 1;

      return {
        valid: true,
        board,
        turn: turnStr,
        castling,
        epSquare,
        halfMoves,
        fullMoves
      };
    }

    getFEN() {
      const rows = [];
      for (let r = 0; r < 8; r++) {
        let rowStr = '';
        let empty = 0;
        for (let c = 0; c < 8; c++) {
          const p = this.board[coordsToSq(r, c)];
          if (!p) {
            empty++;
          } else {
            if (empty > 0) {
              rowStr += empty;
              empty = 0;
            }
            rowStr += p.color === 'w' ? p.type.toUpperCase() : p.type;
          }
        }
        if (empty > 0) rowStr += empty;
        rows.push(rowStr);
      }

      let castlingStr = '';
      if (this.castling.K) castlingStr += 'K';
      if (this.castling.Q) castlingStr += 'Q';
      if (this.castling.k) castlingStr += 'k';
      if (this.castling.q) castlingStr += 'q';
      if (!castlingStr) castlingStr = '-';

      const epStr = this.epSquare !== -1 ? sqToAlgebraic(this.epSquare) : '-';
      return `${rows.join('/')} ${this.turn} ${castlingStr} ${epStr} ${this.halfMoves} ${this.fullMoves}`;
    }

    _getPositionKey() {
      const fenParts = this.getFEN().split(' ');
      // Only keep en passant square in repetition key if an ep capture is actually legal
      let epPart = '-';
      if (this.epSquare !== -1) {
        const epCaptureExists = this.getLegalMoves().some((m) => m.flags.includes('e'));
        if (epCaptureExists) epPart = fenParts[3];
      }
      return `${fenParts[0]} ${fenParts[1]} ${fenParts[2]} ${epPart}`;
    }

    static findKingOnBoard(board, color) {
      for (let i = 0; i < 64; i++) {
        const p = board[i];
        if (p && p.color === color && p.type === 'k') return i;
      }
      return -1;
    }

    findKing(color = this.turn) {
      return ChessEngine.findKingOnBoard(this.board, color);
    }

    static isSquareAttackedOnBoard(board, sq, byColor) {
      if (sq < 0 || sq > 63) return false;
      const { row, col } = sqToCoords(sq);

      // 1. Pawn attacks
      const pawnSourceRow = byColor === 'w' ? row + 1 : row - 1;
      for (const dc of [-1, 1]) {
        const pc = col + dc;
        if (inBounds(pawnSourceRow, pc)) {
          const p = board[coordsToSq(pawnSourceRow, pc)];
          if (p && p.color === byColor && p.type === 'p') return true;
        }
      }

      // 2. Knight attacks
      for (const [dr, dc] of KNIGHT_OFFSETS) {
        const r = row + dr;
        const c = col + dc;
        if (inBounds(r, c)) {
          const p = board[coordsToSq(r, c)];
          if (p && p.color === byColor && p.type === 'n') return true;
        }
      }

      // 3. King attacks
      for (const [dr, dc] of KING_OFFSETS) {
        const r = row + dr;
        const c = col + dc;
        if (inBounds(r, c)) {
          const p = board[coordsToSq(r, c)];
          if (p && p.color === byColor && p.type === 'k') return true;
        }
      }

      // 4. Diagonal rays (Bishop / Queen)
      for (const [dr, dc] of BISHOP_DIRS) {
        let r = row + dr;
        let c = col + dc;
        while (inBounds(r, c)) {
          const p = board[coordsToSq(r, c)];
          if (p) {
            if (p.color === byColor && (p.type === 'b' || p.type === 'q')) return true;
            break;
          }
          r += dr;
          c += dc;
        }
      }

      // 5. Orthogonal rays (Rook / Queen)
      for (const [dr, dc] of ROOK_DIRS) {
        let r = row + dr;
        let c = col + dc;
        while (inBounds(r, c)) {
          const p = board[coordsToSq(r, c)];
          if (p) {
            if (p.color === byColor && (p.type === 'r' || p.type === 'q')) return true;
            break;
          }
          r += dr;
          c += dc;
        }
      }

      return false;
    }

    isInCheck(color = this.turn) {
      const kingSq = this.findKing(color);
      return ChessEngine.isSquareAttackedOnBoard(this.board, kingSq, opposite(color));
    }

    _generatePseudoMoves(color = this.turn) {
      const moves = [];
      const enemy = opposite(color);

      for (let sq = 0; sq < 64; sq++) {
        const p = this.board[sq];
        if (!p || p.color !== color) continue;

        const { row, col } = sqToCoords(sq);

        if (p.type === 'p') {
          const dir = color === 'w' ? -1 : 1;
          const startRow = color === 'w' ? 6 : 1;
          const promoRow = color === 'w' ? 0 : 7;
          const nextRow = row + dir;

          // Single push
          if (inBounds(nextRow, col)) {
            const toSq = coordsToSq(nextRow, col);
            if (!this.board[toSq]) {
              if (nextRow === promoRow) {
                for (const promo of ['q', 'r', 'b', 'n']) {
                  moves.push({
                    from: sq, to: toSq, color, piece: 'p',
                    captured: null, promotion: promo, flags: 'np'
                  });
                }
              } else {
                moves.push({
                  from: sq, to: toSq, color, piece: 'p',
                  captured: null, promotion: null, flags: 'n'
                });
                // Double push
                if (row === startRow) {
                  const jumpRow = row + dir * 2;
                  const jumpSq = coordsToSq(jumpRow, col);
                  if (!this.board[jumpSq]) {
                    moves.push({
                      from: sq, to: jumpSq, color, piece: 'p',
                      captured: null, promotion: null, flags: 'b'
                    });
                  }
                }
              }
            }
          }

          // Captures & En Passant
          for (const dc of [-1, 1]) {
            const capCol = col + dc;
            if (!inBounds(nextRow, capCol)) continue;
            const toSq = coordsToSq(nextRow, capCol);
            const target = this.board[toSq];

            if (target && target.color === enemy) {
              if (nextRow === promoRow) {
                for (const promo of ['q', 'r', 'b', 'n']) {
                  moves.push({
                    from: sq, to: toSq, color, piece: 'p',
                    captured: target.type, promotion: promo, flags: 'cp'
                  });
                }
              } else {
                moves.push({
                  from: sq, to: toSq, color, piece: 'p',
                  captured: target.type, promotion: null, flags: 'c'
                });
              }
            } else if (!target && toSq === this.epSquare) {
              const epCapturedSq = coordsToSq(row, capCol);
              const epPawn = this.board[epCapturedSq];
              if (epPawn && epPawn.color === enemy && epPawn.type === 'p') {
                moves.push({
                  from: sq, to: toSq, color, piece: 'p',
                  captured: 'p', promotion: null, flags: 'e'
                });
              }
            }
          }
        } else if (p.type === 'n') {
          for (const [dr, dc] of KNIGHT_OFFSETS) {
            const r = row + dr;
            const c = col + dc;
            if (!inBounds(r, c)) continue;
            const toSq = coordsToSq(r, c);
            const target = this.board[toSq];
            if (!target) {
              moves.push({ from: sq, to: toSq, color, piece: 'n', captured: null, promotion: null, flags: 'n' });
            } else if (target.color === enemy) {
              moves.push({ from: sq, to: toSq, color, piece: 'n', captured: target.type, promotion: null, flags: 'c' });
            }
          }
        } else if (p.type === 'k') {
          for (const [dr, dc] of KING_OFFSETS) {
            const r = row + dr;
            const c = col + dc;
            if (!inBounds(r, c)) continue;
            const toSq = coordsToSq(r, c);
            const target = this.board[toSq];
            if (!target) {
              moves.push({ from: sq, to: toSq, color, piece: 'k', captured: null, promotion: null, flags: 'n' });
            } else if (target.color === enemy) {
              moves.push({ from: sq, to: toSq, color, piece: 'k', captured: target.type, promotion: null, flags: 'c' });
            }
          }

          // Castling
          if (!ChessEngine.isSquareAttackedOnBoard(this.board, sq, enemy)) {
            if (color === 'w' && sq === 60) {
              if (
                this.castling.K &&
                !this.board[61] && !this.board[62] &&
                this.board[63] && this.board[63].color === 'w' && this.board[63].type === 'r' &&
                !ChessEngine.isSquareAttackedOnBoard(this.board, 61, 'b') &&
                !ChessEngine.isSquareAttackedOnBoard(this.board, 62, 'b')
              ) {
                moves.push({ from: 60, to: 62, color: 'w', piece: 'k', captured: null, promotion: null, flags: 'k' });
              }
              if (
                this.castling.Q &&
                !this.board[59] && !this.board[58] && !this.board[57] &&
                this.board[56] && this.board[56].color === 'w' && this.board[56].type === 'r' &&
                !ChessEngine.isSquareAttackedOnBoard(this.board, 59, 'b') &&
                !ChessEngine.isSquareAttackedOnBoard(this.board, 58, 'b')
              ) {
                moves.push({ from: 60, to: 58, color: 'w', piece: 'k', captured: null, promotion: null, flags: 'q' });
              }
            } else if (color === 'b' && sq === 4) {
              if (
                this.castling.k &&
                !this.board[5] && !this.board[6] &&
                this.board[7] && this.board[7].color === 'b' && this.board[7].type === 'r' &&
                !ChessEngine.isSquareAttackedOnBoard(this.board, 5, 'w') &&
                !ChessEngine.isSquareAttackedOnBoard(this.board, 6, 'w')
              ) {
                moves.push({ from: 4, to: 6, color: 'b', piece: 'k', captured: null, promotion: null, flags: 'k' });
              }
              if (
                this.castling.q &&
                !this.board[3] && !this.board[2] && !this.board[1] &&
                this.board[0] && this.board[0].color === 'b' && this.board[0].type === 'r' &&
                !ChessEngine.isSquareAttackedOnBoard(this.board, 3, 'w') &&
                !ChessEngine.isSquareAttackedOnBoard(this.board, 2, 'w')
              ) {
                moves.push({ from: 4, to: 2, color: 'b', piece: 'k', captured: null, promotion: null, flags: 'q' });
              }
            }
          }
        } else {
          // Sliding pieces: b, r, q
          const dirs = p.type === 'b' ? BISHOP_DIRS : p.type === 'r' ? ROOK_DIRS : QUEEN_DIRS;
          for (const [dr, dc] of dirs) {
            let r = row + dr;
            let c = col + dc;
            while (inBounds(r, c)) {
              const toSq = coordsToSq(r, c);
              const target = this.board[toSq];
              if (!target) {
                moves.push({ from: sq, to: toSq, color, piece: p.type, captured: null, promotion: null, flags: 'n' });
              } else {
                if (target.color === enemy) {
                  moves.push({ from: sq, to: toSq, color, piece: p.type, captured: target.type, promotion: null, flags: 'c' });
                }
                break;
              }
              r += dr;
              c += dc;
            }
          }
        }
      }

      return moves;
    }

    static simulateMoveOnBoard(board, move) {
      const next = cloneBoard(board);
      const movingPiece = next[move.from];
      next[move.from] = null;

      if (move.flags.includes('e')) {
        const { row: fromRow } = sqToCoords(move.from);
        const { col: toCol } = sqToCoords(move.to);
        next[coordsToSq(fromRow, toCol)] = null;
      } else if (move.flags.includes('k')) {
        if (move.color === 'w') {
          next[61] = next[63];
          next[63] = null;
        } else {
          next[5] = next[7];
          next[7] = null;
        }
      } else if (move.flags.includes('q')) {
        if (move.color === 'w') {
          next[59] = next[56];
          next[56] = null;
        } else {
          next[3] = next[0];
          next[0] = null;
        }
      }

      next[move.to] = {
        color: move.color,
        type: move.promotion ? move.promotion : movingPiece.type
      };

      return next;
    }

    getLegalMoves(fromSquare = null) {
      let targetFrom = null;
      if (typeof fromSquare === 'string') {
        targetFrom = algebraicToSq(fromSquare);
      } else if (typeof fromSquare === 'number') {
        targetFrom = fromSquare;
      }

      const pseudo = this._generatePseudoMoves(this.turn);
      const enemy = opposite(this.turn);
      const legal = [];

      for (const m of pseudo) {
        if (targetFrom !== null && m.from !== targetFrom) continue;
        const simBoard = ChessEngine.simulateMoveOnBoard(this.board, m);
        const kingSq = ChessEngine.findKingOnBoard(simBoard, this.turn);
        if (!ChessEngine.isSquareAttackedOnBoard(simBoard, kingSq, enemy)) {
          legal.push(Object.assign({}, m, {
            fromAlg: sqToAlgebraic(m.from),
            toAlg: sqToAlgebraic(m.to),
            uci: sqToAlgebraic(m.from) + sqToAlgebraic(m.to) + (m.promotion || '')
          }));
        }
      }

      return legal;
    }

    hasAnyLegalMove() {
      const pseudo = this._generatePseudoMoves(this.turn);
      const enemy = opposite(this.turn);
      for (const m of pseudo) {
        const simBoard = ChessEngine.simulateMoveOnBoard(this.board, m);
        const kingSq = ChessEngine.findKingOnBoard(simBoard, this.turn);
        if (!ChessEngine.isSquareAttackedOnBoard(simBoard, kingSq, enemy)) {
          return true;
        }
      }
      return false;
    }

    parseSAN(sanStr) {
      if (typeof sanStr !== 'string' || !sanStr.trim()) return null;
      const allLegal = this.getLegalMoves();
      return this._resolveStringMove(sanStr, allLegal);
    }

    isPromotionMove(from, to) {
      const fromSq = typeof from === 'string' ? algebraicToSq(from) : from;
      const toSq = typeof to === 'string' ? algebraicToSq(to) : to;
      return this.getLegalMoves(fromSq).some((m) => m.to === toSq && !!m.promotion);
    }

    _buildSAN(move, allLegalMoves) {
      if (move.flags.includes('k')) return 'O-O';
      if (move.flags.includes('q')) return 'O-O-O';

      let san = '';
      const fromAlg = sqToAlgebraic(move.from);
      const toAlg = sqToAlgebraic(move.to);
      const isCapture = move.captured !== null;

      if (move.piece === 'p') {
        if (isCapture) san += fromAlg[0] + 'x';
        san += toAlg;
        if (move.promotion) san += '=' + move.promotion.toUpperCase();
      } else {
        san += move.piece.toUpperCase();
        // Disambiguation
        const ambiguous = allLegalMoves.filter(
          (m) => m.piece === move.piece && m.to === move.to && m.from !== move.from
        );
        if (ambiguous.length > 0) {
          const sameFile = ambiguous.some((m) => (m.from % 8) === (move.from % 8));
          const sameRank = ambiguous.some((m) => Math.floor(m.from / 8) === Math.floor(move.from / 8));
          if (!sameFile) {
            san += fromAlg[0];
          } else if (!sameRank) {
            san += fromAlg[1];
          } else {
            san += fromAlg;
          }
        }
        if (isCapture) san += 'x';
        san += toAlg;
      }

      return san;
    }

    makeMove(moveInput) {
      const allLegal = this.getLegalMoves();
      let chosen = null;

      if (typeof moveInput === 'string') {
        chosen = this._resolveStringMove(moveInput, allLegal);
      } else if (moveInput && typeof moveInput === 'object') {
        const fromSq = typeof moveInput.from === 'string' ? algebraicToSq(moveInput.from) : moveInput.from;
        const toSq = typeof moveInput.to === 'string' ? algebraicToSq(moveInput.to) : moveInput.to;
        const promo = moveInput.promotion ? moveInput.promotion.toLowerCase() : null;

        chosen = allLegal.find(
          (m) => m.from === fromSq && m.to === toSq && (!m.promotion || m.promotion === (promo || 'q'))
        );
      }

      if (!chosen) return null;

      let sanBase = this._buildSAN(chosen, allLegal);

      // Apply move to current state
      this.board = ChessEngine.simulateMoveOnBoard(this.board, chosen);

      // Update castling rights
      if (chosen.from === 60) { this.castling.K = false; this.castling.Q = false; }
      if (chosen.from === 4)  { this.castling.k = false; this.castling.q = false; }
      if (chosen.from === 63 || chosen.to === 63) this.castling.K = false;
      if (chosen.from === 56 || chosen.to === 56) this.castling.Q = false;
      if (chosen.from === 7  || chosen.to === 7)  this.castling.k = false;
      if (chosen.from === 0  || chosen.to === 0)  this.castling.q = false;

      // Update en passant target square
      if (chosen.flags.includes('b')) {
        const dir = chosen.color === 'w' ? -1 : 1;
        const { row, col } = sqToCoords(chosen.from);
        this.epSquare = coordsToSq(row + dir, col);
      } else {
        this.epSquare = -1;
      }

      // Update clocks
      if (chosen.piece === 'p' || chosen.captured !== null) {
        this.halfMoves = 0;
      } else {
        this.halfMoves++;
      }

      const moveNumberBefore = this.fullMoves;
      if (this.turn === 'b') {
        this.fullMoves++;
      }
      this.turn = opposite(this.turn);

      // Check / Checkmate suffix
      const inCheck = this.isInCheck(this.turn);
      const hasReply = this.hasAnyLegalMove();
      if (inCheck) {
        sanBase += !hasReply ? '#' : '+';
      }

      const moveRecord = Object.assign({}, chosen, {
        san: sanBase,
        inCheck,
        isCheckmate: inCheck && !hasReply,
        ply: this.currentIndex + 1,
        moveNumber: moveNumberBefore
      });

      // If branching from an earlier move in history, truncate forward moves
      if (this.currentIndex < this.timeline.length - 1) {
        this.timeline = this.timeline.slice(0, this.currentIndex + 1);
      }

      this.timeline.push(this._createSnapshot(moveRecord));
      this.currentIndex = this.timeline.length - 1;

      return moveRecord;
    }

    _resolveStringMove(str, allLegal) {
      let cleaned = str
        .trim()
        .replace(/e\.p\.$/i, '')
        .replace(/[+#?!]+$/g, '')
        .trim();
      if (/^[0oO]-[0oO]-[0oO]$/.test(cleaned)) cleaned = 'O-O-O';
      else if (/^[0oO]-[0oO]$/.test(cleaned)) cleaned = 'O-O';

      // Direct SAN match
      for (const m of allLegal) {
        const san = this._buildSAN(m, allLegal);
        if (san === cleaned) return m;
      }

      // UCI match (e.g. e2e4 or e7e8q)
      const uciLower = cleaned.toLowerCase();
      for (const m of allLegal) {
        if (m.uci === uciLower) return m;
      }

      // Loose SAN match (e.g. without '=' in promotion like e8Q or lowercase e8=q)
      const cleanedNormPromo = cleaned.replace(/=?([qrbnQRBN])$/, (_, p) => p.toUpperCase());
      for (const m of allLegal) {
        const sanNoEq = this._buildSAN(m, allLegal).replace('=', '');
        if (sanNoEq === cleaned || sanNoEq === cleanedNormPromo) return m;
      }

      // Fallback structural SAN parser (handles over-disambiguated SAN like Ng1f3 or R1a3 and lowercase promos)
      const sanRegex = /^([NBRQK])?([a-h])?([1-8])?x?([a-h][1-8])(?:=?([QRBNqrbn]))?$/;
      const match = cleaned.match(sanRegex);
      if (match) {
        const [, pieceCh, fromFile, fromRank, targetAlg, promoCh] = match;
        const pieceType = pieceCh ? pieceCh.toLowerCase() : 'p';
        const toSq = algebraicToSq(targetAlg);
        const promoType = promoCh ? promoCh.toLowerCase() : null;
        const candidates = allLegal.filter((m) => {
          if (m.piece !== pieceType || m.to !== toSq) return false;
          if ((m.promotion || null) !== promoType) return false;
          if (fromFile && m.fromAlg[0] !== fromFile) return false;
          if (fromRank && m.fromAlg[1] !== fromRank) return false;
          return true;
        });
        if (candidates.length === 1) return candidates[0];
      }

      return null;
    }

    // Timeline navigation
    goToMove(index) {
      const clamped = Math.max(0, Math.min(index, this.timeline.length - 1));
      this.currentIndex = clamped;
      this._restoreSnapshot(this.timeline[clamped]);
      return this.timeline[clamped];
    }

    stepBack() {
      if (this.currentIndex <= 0) return false;
      this.goToMove(this.currentIndex - 1);
      return true;
    }

    stepForward() {
      if (this.currentIndex >= this.timeline.length - 1) return false;
      this.goToMove(this.currentIndex + 1);
      return true;
    }

    goToStart() {
      this.goToMove(0);
    }

    goToEnd() {
      this.goToMove(this.timeline.length - 1);
    }

    undoMove() {
      if (this.currentIndex <= 0) return false;
      this.timeline = this.timeline.slice(0, this.currentIndex);
      this.currentIndex = this.timeline.length - 1;
      this._restoreSnapshot(this.timeline[this.currentIndex]);
      return true;
    }

    getLastMove() {
      return this.timeline[this.currentIndex].move;
    }

    getMoveHistory() {
      return this.timeline.slice(1).map((snap) => snap.move);
    }

    // Draw and game-over conditions
    isInsufficientMaterial() {
      const pieces = [];
      for (let sq = 0; sq < 64; sq++) {
        const p = this.board[sq];
        if (p && p.type !== 'k') {
          const { row, col } = sqToCoords(sq);
          pieces.push({ color: p.color, type: p.type, sqColor: (row + col) % 2 });
        }
      }
      if (pieces.length === 0) return true; // K vs K
      if (pieces.length === 1 && (pieces[0].type === 'n' || pieces[0].type === 'b')) {
        return true; // K+B vs K or K+N vs K
      }
      // K+B vs K+B (all bishops on same square color)
      if (pieces.every((p) => p.type === 'b')) {
        const firstSqColor = pieces[0].sqColor;
        if (pieces.every((p) => p.sqColor === firstSqColor)) return true;
      }
      return false;
    }

    isThreefoldRepetition() {
      const currentKey = this.timeline[this.currentIndex].posKey;
      let count = 0;
      for (let i = 0; i <= this.currentIndex; i++) {
        if (this.timeline[i].posKey === currentKey) {
          count++;
          if (count >= 3) return true;
        }
      }
      return false;
    }

    isFiftyMoveDraw() {
      return this.halfMoves >= 100;
    }

    getGameStatus() {
      const hasMove = this.hasAnyLegalMove();
      const inCheck = this.isInCheck(this.turn);

      if (!hasMove) {
        if (inCheck) {
          const winner = opposite(this.turn);
          return {
            isGameOver: true,
            outcome: 'checkmate',
            winner,
            inCheck: true,
            title: 'Checkmate',
            detail: `${winner === 'w' ? 'White' : 'Black'} wins by checkmate`
          };
        }
        return {
          isGameOver: true,
          outcome: 'stalemate',
          winner: null,
          inCheck: false,
          title: 'Stalemate',
          detail: 'Draw by stalemate'
        };
      }

      if (this.isInsufficientMaterial()) {
        return {
          isGameOver: true,
          outcome: 'insufficient',
          winner: null,
          inCheck,
          title: 'Draw',
          detail: 'Insufficient mating material'
        };
      }

      if (this.isThreefoldRepetition()) {
        return {
          isGameOver: true,
          outcome: 'repetition',
          winner: null,
          inCheck,
          title: 'Draw',
          detail: 'Threefold repetition'
        };
      }

      if (this.isFiftyMoveDraw()) {
        return {
          isGameOver: true,
          outcome: 'fifty-move',
          winner: null,
          inCheck,
          title: 'Draw',
          detail: '50-move rule'
        };
      }

      return {
        isGameOver: false,
        outcome: 'ongoing',
        winner: null,
        inCheck,
        title: inCheck ? 'Check!' : `${this.turn === 'w' ? 'White' : 'Black'} to move`,
        detail: inCheck
          ? `${this.turn === 'w' ? 'White' : 'Black'} king is under attack`
          : `Move ${this.fullMoves}`
      };
    }

    getMaterialSummary() {
      const currentCounts = {
        w: { q: 0, r: 0, b: 0, n: 0, p: 0 },
        b: { q: 0, r: 0, b: 0, n: 0, p: 0 }
      };
      let whiteScore = 0;
      let blackScore = 0;

      for (let sq = 0; sq < 64; sq++) {
        const p = this.board[sq];
        if (!p || p.type === 'k') continue;
        currentCounts[p.color][p.type]++;
        if (p.color === 'w') whiteScore += PIECE_VALUES[p.type];
        else blackScore += PIECE_VALUES[p.type];
      }

      // Net piece advantage icons (cleanly handles promotions & custom endgame FENs)
      const whiteAdvantagePieces = [];
      const blackAdvantagePieces = [];
      for (const type of ['q', 'r', 'b', 'n', 'p']) {
        const net = currentCounts.w[type] - currentCounts.b[type];
        if (net > 0) {
          for (let i = 0; i < net; i++) whiteAdvantagePieces.push(type);
        } else if (net < 0) {
          for (let i = 0; i < -net; i++) blackAdvantagePieces.push(type);
        }
      }

      return {
        whiteScore,
        blackScore,
        diff: whiteScore - blackScore,
        capturedByWhite: whiteAdvantagePieces,
        capturedByBlack: blackAdvantagePieces
      };
    }

    exportPGN() {
      const headers = [];
      if (this.initialFen !== DEFAULT_FEN) {
        headers.push('[SetUp "1"]');
        headers.push(`[FEN "${this.initialFen}"]`);
      }

      const startSnap = this.timeline[0];
      const moves = this.getMoveHistory();
      if (moves.length === 0) {
        return headers.length ? headers.join('\n') + '\n\n*' : '*';
      }

      const tokens = [];
      let moveNum = startSnap.fullMoves;
      let firstMoveBlack = startSnap.turn === 'b';

      for (let i = 0; i < moves.length; i++) {
        const m = moves[i];
        if (m.color === 'w') {
          tokens.push(`${moveNum}. ${m.san}`);
        } else {
          if (i === 0 && firstMoveBlack) {
            tokens.push(`${moveNum}... ${m.san}`);
          } else {
            tokens.push(m.san);
          }
          moveNum++;
        }
      }

      // Compute game result from the FINAL timeline snapshot, not currentIndex
      let resultToken = '*';
      const lastSnap = this.timeline[this.timeline.length - 1];
      if (lastSnap) {
        const prevIdx = this.currentIndex;
        if (prevIdx !== this.timeline.length - 1) {
          this._restoreSnapshot(lastSnap);
          const endStatus = this.getGameStatus();
          this._restoreSnapshot(this.timeline[prevIdx]);
          if (endStatus.isGameOver) {
            if (endStatus.winner === 'w') resultToken = '1-0';
            else if (endStatus.winner === 'b') resultToken = '0-1';
            else resultToken = '1/2-1/2';
          }
        } else {
          const endStatus = this.getGameStatus();
          if (endStatus.isGameOver) {
            if (endStatus.winner === 'w') resultToken = '1-0';
            else if (endStatus.winner === 'b') resultToken = '0-1';
            else resultToken = '1/2-1/2';
          }
        }
      }
      tokens.push(resultToken);

      return (headers.length ? headers.join('\n') + '\n\n' : '') + tokens.join(' ');
    }

    loadPGN(pgnText) {
      if (!pgnText || !pgnText.trim()) {
        return { ok: false, error: 'PGN input is empty.' };
      }

      // Extract optional FEN header
      let startFen = DEFAULT_FEN;
      const fenMatch = pgnText.match(/\[\s*FEN\s+"([^"]+)"\s*\]/i);
      if (fenMatch) {
        startFen = fenMatch[1];
      }

      const testEngine = new ChessEngine();
      const fenRes = testEngine.loadFEN(startFen);
      if (!fenRes.ok) {
        return { ok: false, error: `Invalid PGN FEN header: ${fenRes.error}` };
      }

      // Strip headers, semicolon line comments FIRST (so '{' inside ';' comments doesn't eat lines), then {...} comments
      let body = pgnText
        .replace(/\[[A-Za-z0-9_]+\s+"(?:\\.|[^"])*"\]/g, ' ')
        .replace(/;[^\n]*/g, ' ')
        .replace(/\{[^}]*\}/g, ' ');

      // Iteratively strip parenthesized side variations
      let prev;
      do {
        prev = body;
        body = body.replace(/\([^()]*\)/g, ' ');
      } while (body !== prev);

      body = body.replace(/\$\d+/g, ' ');

      const rawTokens = body.trim().split(/\s+/).filter(Boolean);
      for (let token of rawTokens) {
        // Ignore result markers, standalone ellipsis, and e.p. annotations
        if (token === '1-0' || token === '0-1' || token === '1/2-1/2' || token === '*') {
          break;
        }
        if (token === '...' || /^e\.p\.$/i.test(token)) continue;
        // Strip leading move numbers like "12.", "12..", or "12..."
        token = token.replace(/^\d+\.+/, '');
        if (!token || token === '...') continue;
        if (token === '1-0' || token === '0-1' || token === '1/2-1/2' || token === '*') {
          break;
        }

        const applied = testEngine.makeMove(token);
        if (!applied) {
          return { ok: false, error: `Illegal or unrecognized move '${token}' in PGN.` };
        }
      }

      // Commit parsed game into this engine
      this.initialFen = testEngine.initialFen;
      this.timeline = testEngine.timeline;
      this.currentIndex = testEngine.currentIndex;
      this._restoreSnapshot(this.timeline[this.currentIndex]);
      return { ok: true, movesLoaded: this.timeline.length - 1 };
    }
  }

  ChessApp.DEFAULT_FEN = DEFAULT_FEN;
  ChessApp.FILES = FILES;
  ChessApp.RANKS = RANKS;
  ChessApp.sqToCoords = sqToCoords;
  ChessApp.coordsToSq = coordsToSq;
  ChessApp.sqToAlgebraic = sqToAlgebraic;
  ChessApp.algebraicToSq = algebraicToSq;
  ChessApp.ChessEngine = ChessEngine;
})(window);
