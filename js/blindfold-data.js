/**
 * Blindfold Practice Data, Generators, Speech & Persistent Stats
 * Provides:
 *  - Board geometry helpers (color, diagonals, lines, knight BFS, 1-move reach)
 *  - 5 Vision Drill generators
 *  - Position Recall pool selector, F1 reconstruction grader & 5-question quiz generator
 *  - 3-tier curated Endgame Drills (12 drills) with validated legal starting FENs
 *  - Piece-list formatter, SAN-to-speech converter & spoken move parser
 *  - Web Speech API TTS + Voice Recognition controller (safe offline fallbacks)
 *  - Persistent localStorage stats & badges store
 */
(function (global) {
  'use strict';

  const ChessApp = (global.ChessApp = global.ChessApp || {});

  const FILES = 'abcdefgh';
  const RANKS = '87654321'; // row 0 = rank 8, row 7 = rank 1
  const PIECE_NAMES = {
    k: 'King',
    q: 'Queen',
    r: 'Rook',
    b: 'Bishop',
    n: 'Knight',
    p: 'Pawn'
  };
  const PIECE_ORDER = ['k', 'q', 'r', 'b', 'n', 'p'];
  const PIECE_VALUES = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };

  const KNIGHT_OFFSETS = [
    [-2, -1], [-2, 1], [-1, -2], [-1, 2],
    [1, -2], [1, 2], [2, -1], [2, 1]
  ];

  const STATS_STORAGE_KEY = 'chess_blindfold_stats_v1';

  function sqToCoords(sq) {
    return ChessApp.sqToCoords
      ? ChessApp.sqToCoords(sq)
      : { row: Math.floor(sq / 8), col: sq % 8 };
  }

  function coordsToSq(row, col) {
    return ChessApp.coordsToSq ? ChessApp.coordsToSq(row, col) : row * 8 + col;
  }

  function sqToAlg(sq) {
    if (sq < 0 || sq > 63) return '-';
    const { row, col } = sqToCoords(sq);
    return FILES[col] + RANKS[row];
  }

  function algToSq(alg) {
    if (!alg || typeof alg !== 'string' || alg.length !== 2) return -1;
    const col = FILES.indexOf(alg[0].toLowerCase());
    const row = RANKS.indexOf(alg[1]);
    if (col === -1 || row === -1) return -1;
    return coordsToSq(row, col);
  }

  function randomInt(min, maxInclusive) {
    return min + Math.floor(Math.random() * (maxInclusive - min + 1));
  }

  function pickRandom(arr) {
    return arr[Math.floor(Math.random() * arr.length)];
  }

  function shuffle(arr) {
    const out = arr.slice();
    for (let i = out.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      const tmp = out[i];
      out[i] = out[j];
      out[j] = tmp;
    }
    return out;
  }

  // ---------------------------------------------------------------------------
  // Board & Coordinate Geometry Helpers
  // ---------------------------------------------------------------------------

  function sqToColor(sq) {
    const { row, col } = sqToCoords(sq);
    return (row + col) % 2 === 0 ? 'light' : 'dark';
  }

  function areSameDiagonal(a, b) {
    if (a === b || a < 0 || b < 0 || a > 63 || b > 63) return false;
    const ca = sqToCoords(a);
    const cb = sqToCoords(b);
    return Math.abs(ca.row - cb.row) === Math.abs(ca.col - cb.col);
  }

  function areSameFileOrRank(a, b) {
    if (a === b || a < 0 || b < 0 || a > 63 || b > 63) return false;
    const ca = sqToCoords(a);
    const cb = sqToCoords(b);
    return ca.row === cb.row || ca.col === cb.col;
  }

  function knightShortestPath(fromSq, toSq) {
    if (fromSq < 0 || fromSq > 63 || toSq < 0 || toSq > 63) {
      return { distance: -1, path: [] };
    }
    if (fromSq === toSq) {
      return { distance: 0, path: [fromSq] };
    }
    const visited = new Uint8Array(64);
    const parent = new Int8Array(64).fill(-1);
    const queue = [fromSq];
    visited[fromSq] = 1;
    let head = 0;

    while (head < queue.length) {
      const cur = queue[head++];
      const { row, col } = sqToCoords(cur);
      for (let i = 0; i < KNIGHT_OFFSETS.length; i++) {
        const nr = row + KNIGHT_OFFSETS[i][0];
        const nc = col + KNIGHT_OFFSETS[i][1];
        if (nr < 0 || nr > 7 || nc < 0 || nc > 7) continue;
        const next = coordsToSq(nr, nc);
        if (visited[next]) continue;
        visited[next] = 1;
        parent[next] = cur;
        if (next === toSq) {
          const path = [toSq];
          let p = cur;
          while (p !== -1) {
            path.push(p);
            p = parent[p];
          }
          path.reverse();
          return { distance: path.length - 1, path };
        }
        queue.push(next);
      }
    }
    return { distance: -1, path: [] };
  }

  function canPieceAttackInOne(pieceType, fromSq, targetSq) {
    if (fromSq === targetSq || fromSq < 0 || targetSq < 0 || fromSq > 63 || targetSq > 63) {
      return false;
    }
    const t = String(pieceType || '').toLowerCase();
    const a = sqToCoords(fromSq);
    const b = sqToCoords(targetSq);
    const dr = Math.abs(a.row - b.row);
    const dc = Math.abs(a.col - b.col);

    if (t === 'r') return dr === 0 || dc === 0;
    if (t === 'b') return dr === dc;
    if (t === 'q') return dr === 0 || dc === 0 || dr === dc;
    if (t === 'n') return (dr === 1 && dc === 2) || (dr === 2 && dc === 1);
    if (t === 'k') return dr <= 1 && dc <= 1;
    return false;
  }

  // ---------------------------------------------------------------------------
  // Vision Drill Generators
  // ---------------------------------------------------------------------------

  function generateSquareColorQuestion(excludeSq = -1) {
    let sq = randomInt(0, 63);
    if (sq === excludeSq) sq = (sq + 17) % 64;
    const answer = sqToColor(sq);
    return {
      sq,
      alg: sqToAlg(sq),
      isLight: answer === 'light',
      answer
    };
  }

  function generateCoordinateQuestion(excludeSq = -1) {
    let sq = randomInt(0, 63);
    if (sq === excludeSq) sq = (sq + 19) % 64;
    return {
      sq,
      alg: sqToAlg(sq)
    };
  }

  function generateLineQuestion() {
    const roll = Math.random();
    let desired = 'none';
    if (roll < 0.35) desired = 'diagonal';
    else if (roll < 0.65) desired = 'line';

    for (let attempt = 0; attempt < 80; attempt++) {
      const sqA = randomInt(0, 63);
      const sqB = randomInt(0, 63);
      if (sqA === sqB) continue;
      const isDiag = areSameDiagonal(sqA, sqB);
      const isLine = areSameFileOrRank(sqA, sqB);
      const relation = isDiag ? 'diagonal' : isLine ? 'line' : 'none';
      if (relation === desired) {
        return {
          sqA,
          algA: sqToAlg(sqA),
          sqB,
          algB: sqToAlg(sqB),
          relation
        };
      }
    }
    return {
      sqA: algToSq('c1'),
      algA: 'c1',
      sqB: algToSq('h6'),
      algB: 'h6',
      relation: 'diagonal'
    };
  }

  function generateKnightPathTask(minDist = 2, maxDist = 5) {
    for (let attempt = 0; attempt < 120; attempt++) {
      const startSq = randomInt(0, 63);
      const targetSq = randomInt(0, 63);
      if (startSq === targetSq) continue;
      const res = knightShortestPath(startSq, targetSq);
      if (res.distance >= minDist && res.distance <= maxDist) {
        return {
          startSq,
          startAlg: sqToAlg(startSq),
          targetSq,
          targetAlg: sqToAlg(targetSq),
          optimalLength: res.distance,
          samplePath: res.path
        };
      }
    }
    const fallbackStart = algToSq('b1');
    const fallbackTarget = algToSq('e5');
    const fb = knightShortestPath(fallbackStart, fallbackTarget);
    return {
      startSq: fallbackStart,
      startAlg: 'b1',
      targetSq: fallbackTarget,
      targetAlg: 'e5',
      optimalLength: fb.distance,
      samplePath: fb.path
    };
  }

  function generatePieceAttackQuestion() {
    const pieces = ['q', 'r', 'b', 'n'];
    const pieceType = pickRandom(pieces);
    const wantReachable = Math.random() < 0.5;

    for (let attempt = 0; attempt < 120; attempt++) {
      const fromSq = randomInt(0, 63);
      const targetSq = randomInt(0, 63);
      if (fromSq === targetSq) continue;
      const reachable = canPieceAttackInOne(pieceType, fromSq, targetSq);
      if (reachable === wantReachable) {
        return {
          pieceType,
          pieceName: PIECE_NAMES[pieceType],
          fromSq,
          fromAlg: sqToAlg(fromSq),
          targetSq,
          targetAlg: sqToAlg(targetSq),
          canReachInOne: reachable
        };
      }
    }
    return {
      pieceType: 'b',
      pieceName: 'Bishop',
      fromSq: algToSq('c1'),
      fromAlg: 'c1',
      targetSq: algToSq('g5'),
      targetAlg: 'g5',
      canReachInOne: true
    };
  }

  // ---------------------------------------------------------------------------
  // Position Recall Pool, Grader & Quiz Generator
  // ---------------------------------------------------------------------------

  const RECALL_TIERS = {
    beginner: { id: 'beginner', label: 'Beginner (4–7)', min: 4, max: 7 },
    intermediate: { id: 'intermediate', label: 'Intermediate (8–14)', min: 8, max: 14 },
    advanced: { id: 'advanced', label: 'Advanced (15–22)', min: 15, max: 22 },
    full: { id: 'full', label: 'Full Board (23–32)', min: 23, max: 32 }
  };

  const RECALL_FALLBACKS = {
    beginner: [
      { id: 'fb-b1', fen: '8/5pk1/6p1/8/3R4/5P2/5KPP/8 w - - 0 40', title: 'Rook Endgame' },
      { id: 'fb-b2', fen: '6k1/5p2/6p1/3N4/8/5PK1/6P1/8 w - - 0 36', title: 'Knight Endgame' },
      { id: 'fb-b3', fen: '4k3/8/4K3/4P3/8/8/8/5R2 w - - 0 45', title: 'Rook & Pawn' },
      { id: 'fb-b4', fen: '8/2k5/8/2K1B3/5P2/8/8/b7 w - - 0 50', title: 'Same-Color Bishops' }
    ],
    intermediate: [
      { id: 'fb-i1', fen: 'r4rk1/pp3ppp/2p5/4P3/3P4/2P2N2/PP3PPP/R4RK1 w - - 0 18', title: 'Symmetrical Rooks' },
      { id: 'fb-i2', fen: '2r3k1/1p3pp1/p2bpn1p/8/3P4/1P2PN2/PB3PPP/2R3K1 w - - 0 22', title: 'Positional Endgame' },
      { id: 'fb-i3', fen: '3r2k1/5ppp/1p2p3/p2bP3/P2P1P2/2B3P1/1P4KP/3R4 w - - 0 28', title: 'Bishop vs Bishop' },
      { id: 'fb-i4', fen: 'r5k1/p4pp1/1p2p2p/2n5/2P5/1P3N2/P4PPP/3R2K1 w - - 0 25', title: 'Knight vs Rook' }
    ],
    advanced: [
      { id: 'fb-a1', fen: 'r2q1rk1/pp2bppp/2n1bn2/3pp3/4P3/2NPBN2/PPP1BPPP/R2Q1RK1 w - - 4 10', title: 'Classical Center' },
      { id: 'fb-a2', fen: 'r1bq1rk1/pp1n1ppp/2pbpn2/3p4/2PP4/2N1PN2/PP3PPP/R1BQKB1R w KQ - 2 8', title: 'Carlsbad Structure' },
      { id: 'fb-a3', fen: 'r4rk1/1bqnbppp/pp1pp3/8/3NP3/2N1BP2/PPPQB1PP/2KR3R w - - 0 12', title: 'Sicilian Scheveningen' },
      { id: 'fb-a4', fen: 'r2q1rk1/1p1nbppp/p2p1n2/3Pp3/2P5/2N2NP1/PP2PPBP/R1BQ1RK1 b - - 0 10', title: "King's Indian" }
    ],
    full: [
      { id: 'fb-f1', fen: 'r1bqk2r/pppp1ppp/2n2n2/2b1p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 4', title: 'Italian Game' },
      { id: 'fb-f2', fen: 'rnbqkb1r/pp2pppp/3p1n2/2p5/4P3/2N2N2/PPPP1PPP/R1BQKB1R w KQkq - 0 4', title: 'Sicilian Defense' },
      { id: 'fb-f3', fen: 'rnbqk2r/ppp1bppp/4pn2/3p4/2PP4/2N2N2/PP2PPPP/R1BQKB1R w KQkq - 2 5', title: "Queen's Gambit Declined" },
      { id: 'fb-f4', fen: 'r1bqkbnr/pppp1ppp/2n5/1B2p3/4P3/5N2/PPPP1PPP/RNBQK2R b KQkq - 3 3', title: 'Ruy Lopez' }
    ]
  };

  function countPiecesInFen(fen) {
    if (!fen || typeof fen !== 'string') return 0;
    const boardPart = fen.trim().split(/\s+/)[0] || '';
    let count = 0;
    for (let i = 0; i < boardPart.length; i++) {
      const ch = boardPart[i];
      if (/[pnbrqkPNBRQK]/.test(ch)) count++;
    }
    return count;
  }

  function applySetupMoveSafe(fen, setupUci) {
    if (!ChessApp.ChessEngine) return fen;
    try {
      const e = new ChessApp.ChessEngine(fen);
      if (setupUci) {
        const played = e.makeMove(setupUci);
        if (played) return e.getFEN();
      }
      return e.getFEN();
    } catch (_) {
      return fen;
    }
  }

  function pickRecallPosition(tierId, excludeId = '') {
    const tier = RECALL_TIERS[tierId] || RECALL_TIERS.beginner;
    const puzzles = Array.isArray(ChessApp.PUZZLES_CATALOG)
      ? ChessApp.PUZZLES_CATALOG
      : Array.isArray(ChessApp.PUZZLES)
      ? ChessApp.PUZZLES
      : [];
    const candidates = [];

    // Sample efficiently without scanning huge lists needlessly if we already have plenty
    for (let i = 0; i < puzzles.length; i++) {
      const p = puzzles[i];
      if (!p || !p.fen || p.id === excludeId) continue;
      const approx = countPiecesInFen(p.fen);
      if (approx >= tier.min && approx <= tier.max + 1) {
        candidates.push(p);
      }
    }

    if (candidates.length > 0) {
      for (let attempt = 0; attempt < 25; attempt++) {
        const chosen = pickRandom(candidates);
        const postFen = applySetupMoveSafe(chosen.fen, chosen.setup);
        const pc = countPiecesInFen(postFen);
        if (pc >= tier.min && pc <= tier.max) {
          return {
            id: chosen.id,
            fen: postFen,
            pieceCount: pc,
            tier: tier.id,
            title: chosen.title || 'Game Position'
          };
        }
      }
    }

    const fbList = (RECALL_FALLBACKS[tier.id] || RECALL_FALLBACKS.beginner).filter(
      (x) => x.id !== excludeId
    );
    const fb = pickRandom(fbList.length ? fbList : RECALL_FALLBACKS[tier.id]);
    return {
      id: fb.id,
      fen: fb.fen,
      pieceCount: countPiecesInFen(fb.fen),
      tier: tier.id,
      title: fb.title
    };
  }

  function gradeReconstruction(targetBoard, userBoard) {
    let exact = 0;
    let wrongPiece = 0;
    let missing = 0;
    let extra = 0;
    let targetCount = 0;
    let userCount = 0;
    const diffMap = new Map();

    for (let sq = 0; sq < 64; sq++) {
      const tp = targetBoard[sq] || null;
      const up = userBoard[sq] || null;
      if (tp) targetCount++;
      if (up) userCount++;

      if (!tp && !up) continue;

      if (tp && up && tp.color === up.color && tp.type === up.type) {
        exact++;
        diffMap.set(sq, { status: 'exact', expectedPiece: tp, placedPiece: up });
      } else if (tp && up) {
        wrongPiece++;
        diffMap.set(sq, { status: 'wrong', expectedPiece: tp, placedPiece: up });
      } else if (tp && !up) {
        missing++;
        diffMap.set(sq, { status: 'missing', expectedPiece: tp, placedPiece: null });
      } else if (!tp && up) {
        extra++;
        diffMap.set(sq, { status: 'extra', expectedPiece: null, placedPiece: up });
      }
    }

    const denom = Math.max(1, targetCount + userCount);
    const accuracyPct = Math.round(((2 * exact) / denom) * 100);
    return {
      exact,
      wrongPiece,
      missing,
      extra,
      targetCount,
      userCount,
      accuracyPct,
      diffMap
    };
  }

  function describePieceLabel(piece) {
    if (!piece) return 'Empty';
    const side = piece.color === 'w' ? 'White' : 'Black';
    return `${side} ${PIECE_NAMES[piece.type]}`;
  }

  function generateRecallQuiz(fen, count = 5) {
    const eng = new ChessApp.ChessEngine(fen);
    const board = eng.board;
    const occupied = [];
    const emptySqs = [];
    const uniquePieces = [];
    const pieceFreq = new Map();

    let wPawns = 0;
    let bPawns = 0;
    let wMat = 0;
    let bMat = 0;

    for (let sq = 0; sq < 64; sq++) {
      const p = board[sq];
      if (p) {
        occupied.push({ sq, alg: sqToAlg(sq), piece: p });
        const key = p.color + p.type;
        pieceFreq.set(key, (pieceFreq.get(key) || 0) + 1);
        if (p.type === 'p') {
          if (p.color === 'w') wPawns++;
          else bPawns++;
        }
        if (p.color === 'w') wMat += PIECE_VALUES[p.type];
        else bMat += PIECE_VALUES[p.type];
      } else {
        emptySqs.push(sq);
      }
    }

    for (const item of occupied) {
      const key = item.piece.color + item.piece.type;
      if (pieceFreq.get(key) === 1 && item.piece.type !== 'p') {
        uniquePieces.push(item);
      }
    }

    const questions = [];
    const usedKeys = new Set();

    // Helper: 1. What piece is on <sq>?
    const makeSquarePieceQ = () => {
      const pool = shuffle(occupied);
      const target = pool.find((o) => !usedKeys.has(`sp:${o.sq}`));
      if (!target) return null;
      usedKeys.add(`sp:${target.sq}`);
      const correct = describePieceLabel(target.piece);
      const allLabels = [
        'Empty',
        'White King', 'White Queen', 'White Rook', 'White Bishop', 'White Knight', 'White Pawn',
        'Black King', 'Black Queen', 'Black Rook', 'Black Bishop', 'Black Knight', 'Black Pawn'
      ];
      const distractors = shuffle(allLabels.filter((l) => l !== correct)).slice(0, 3);
      return {
        type: 'square-piece',
        prompt: `What piece is on ${target.alg}?`,
        targetSq: target.sq,
        options: shuffle([correct].concat(distractors)),
        answer: correct
      };
    };

    // Helper: 2. Where is <Color> <Piece>?
    const makeFindPieceQ = () => {
      const pool = shuffle(uniquePieces);
      const target = pool.find((o) => !usedKeys.has(`fp:${o.piece.color}${o.piece.type}`));
      if (!target) return null;
      usedKeys.add(`fp:${target.piece.color}${target.piece.type}`);
      const label = describePieceLabel(target.piece);
      const { row, col } = sqToCoords(target.sq);
      const nearby = [];
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          if (dr === 0 && dc === 0) continue;
          const nr = row + dr;
          const nc = col + dc;
          if (nr >= 0 && nr <= 7 && nc >= 0 && nc <= 7) {
            nearby.push(sqToAlg(coordsToSq(nr, nc)));
          }
        }
      }
      const distractors = shuffle(nearby).slice(0, 3);
      return {
        type: 'find-piece-square',
        prompt: `Where is the ${label}?`,
        targetSq: target.sq,
        options: shuffle([target.alg].concat(distractors)),
        answer: target.alg
      };
    };

    // Helper: 3. Pawn count
    const makePawnCountQ = () => {
      const side = Math.random() < 0.5 ? 'w' : 'b';
      if (usedKeys.has(`pc:${side}`)) return null;
      usedKeys.add(`pc:${side}`);
      const actual = side === 'w' ? wPawns : bPawns;
      const sideName = side === 'w' ? 'White' : 'Black';
      const optsSet = new Set([actual]);
      const offsets = shuffle([-2, -1, 1, 2, 3]);
      for (const off of offsets) {
        const cand = actual + off;
        if (cand >= 0 && cand <= 8) optsSet.add(cand);
        if (optsSet.size >= 4) break;
      }
      const options = shuffle(Array.from(optsSet).map(String));
      return {
        type: 'pawn-count',
        prompt: `How many ${sideName} pawns are on the board?`,
        options,
        answer: String(actual)
      };
    };

    // Helper: 4. Material lead
    const makeMaterialQ = () => {
      if (usedKeys.has('mat')) return null;
      usedKeys.add('mat');
      const answer = wMat > bMat ? 'White' : bMat > wMat ? 'Black' : 'Equal';
      return {
        type: 'material-lead',
        prompt: 'Which side has more material?',
        options: ['White', 'Black', 'Equal'],
        answer
      };
    };

    // Helper: 5. Piece count on a rank or file (with at least 1 piece)
    const makeLineCountQ = () => {
      const useRank = Math.random() < 0.5;
      if (usedKeys.has(`lc:${useRank}`)) return null;
      usedKeys.add(`lc:${useRank}`);
      let bestLabel = '';
      let bestCount = 0;
      const candidates = shuffle([0, 1, 2, 3, 4, 5, 6, 7]);
      for (const idx of candidates) {
        let c = 0;
        for (let k = 0; k < 8; k++) {
          const sq = useRank ? coordsToSq(idx, k) : coordsToSq(k, idx);
          if (board[sq]) c++;
        }
        if (c > 0) {
          bestCount = c;
          bestLabel = useRank ? `rank ${RANKS[idx]}` : `the ${FILES[idx]}-file`;
          break;
        }
      }
      if (!bestLabel) return null;
      const optsSet = new Set([bestCount]);
      for (const off of shuffle([-2, -1, 1, 2, 3])) {
        const cand = bestCount + off;
        if (cand >= 0 && cand <= 8) optsSet.add(cand);
        if (optsSet.size >= 4) break;
      }
      return {
        type: 'piece-count',
        prompt: `How many total pieces (incl. kings & pawns) are on ${bestLabel}?`,
        options: shuffle(Array.from(optsSet).map(String)),
        answer: String(bestCount)
      };
    };

    // Ensure diverse mix
    const makers = [makeSquarePieceQ, makeFindPieceQ, makePawnCountQ, makeMaterialQ, makeLineCountQ];
    for (const fn of makers) {
      if (questions.length >= count) break;
      const q = fn();
      if (q) questions.push(q);
    }

    // Fill any remaining slots with extra square-piece or find-piece questions
    let guard = 0;
    while (questions.length < count && guard++ < 20) {
      const q = Math.random() < 0.5 ? makeSquarePieceQ() : makeFindPieceQ() || makeSquarePieceQ();
      if (q) questions.push(q);
      else if (emptySqs.length > 0 && guard > 10) {
        const esq = pickRandom(emptySqs);
        const eAlg = sqToAlg(esq);
        const distractors = shuffle(['White Pawn', 'Black Pawn', 'White Knight', 'Black Rook']).slice(0, 3);
        questions.push({
          type: 'square-piece',
          prompt: `What piece is on ${eAlg}?`,
          targetSq: esq,
          options: shuffle(['Empty'].concat(distractors)),
          answer: 'Empty'
        });
      }
    }

    return questions.slice(0, count);
  }

  // ---------------------------------------------------------------------------
  // 3-Tier Curated Endgame Drills (12 Drills)
  // ---------------------------------------------------------------------------

  function buildFenFromMap(pieceMap, turn = 'w') {
    const rows = [];
    for (let r = 0; r < 8; r++) {
      let rowStr = '';
      let empties = 0;
      for (let c = 0; c < 8; c++) {
        const ch = pieceMap.get(coordsToSq(r, c));
        if (ch) {
          if (empties > 0) {
            rowStr += empties;
            empties = 0;
          }
          rowStr += ch;
        } else {
          empties++;
        }
      }
      if (empties > 0) rowStr += empties;
      rows.push(rowStr);
    }
    return `${rows.join('/')} ${turn} - - 0 1`;
  }

  function kingsAdjacent(sqA, sqB) {
    const a = sqToCoords(sqA);
    const b = sqToCoords(sqB);
    return Math.abs(a.row - b.row) <= 1 && Math.abs(a.col - b.col) <= 1;
  }

  function isValidNonTerminalEndgameFen(fen, disallowMateIn1 = true) {
    if (!ChessApp.ChessEngine) return true;
    try {
      const e = new ChessApp.ChessEngine(fen);
      const oppColor = e.turn === 'w' ? 'b' : 'w';
      if (e.isInCheck(oppColor)) return false;
      const st = e.getGameStatus();
      if (st.isGameOver) return false;
      if (disallowMateIn1) {
        const legal = e.getLegalMoves();
        for (let i = 0; i < legal.length; i++) {
          const test = new ChessApp.ChessEngine(fen);
          test.makeMove(legal[i]);
          if (test.getGameStatus().outcome === 'checkmate') return false;
        }
      }
      return true;
    } catch (_) {
      return false;
    }
  }

  function generateRandomMateFen(whitePieceChars, fallbackFen) {
    for (let attempt = 0; attempt < 80; attempt++) {
      const used = new Set();
      const map = new Map();

      const bk = randomInt(0, 63);
      used.add(bk);
      map.set(bk, 'k');

      let wk = -1;
      for (let i = 0; i < 30; i++) {
        const cand = randomInt(0, 63);
        if (!used.has(cand) && !kingsAdjacent(bk, cand)) {
          wk = cand;
          break;
        }
      }
      if (wk === -1) continue;
      used.add(wk);
      map.set(wk, 'K');

      let ok = true;
      for (const ch of whitePieceChars) {
        let placed = -1;
        for (let i = 0; i < 30; i++) {
          const cand = randomInt(0, 63);
          if (!used.has(cand)) {
            placed = cand;
            break;
          }
        }
        if (placed === -1) {
          ok = false;
          break;
        }
        used.add(placed);
        map.set(placed, ch);
      }
      if (!ok) continue;

      const fen = buildFenFromMap(map, 'w');
      if (isValidNonTerminalEndgameFen(fen, true)) {
        return fen;
      }
    }
    return fallbackFen;
  }

  function mirrorFenFiles(fen) {
    const parts = fen.trim().split(/\s+/);
    const ranks = parts[0].split('/');
    const mirrored = ranks.map((rk) => {
      const expanded = [];
      for (const ch of rk) {
        if (/\d/.test(ch)) {
          const n = parseInt(ch, 10);
          for (let i = 0; i < n; i++) expanded.push('.');
        } else {
          expanded.push(ch);
        }
      }
      expanded.reverse();
      let out = '';
      let empties = 0;
      for (const c of expanded) {
        if (c === '.') empties++;
        else {
          if (empties) {
            out += empties;
            empties = 0;
          }
          out += c;
        }
      }
      if (empties) out += empties;
      return out;
    });
    parts[0] = mirrored.join('/');
    return parts.join(' ');
  }

  const ENDGAME_TIERS = [
    { id: 'basic', label: 'Tier 1: Basic Mates' },
    { id: 'pawn', label: 'Tier 2: Pawn Endgames' },
    { id: 'practical', label: 'Tier 3: Practical Endgames' }
  ];

  const ENDGAME_DRILLS = [
    // Tier 1: Basic Mates
    {
      id: 'kq-vs-k',
      tier: 'basic',
      title: 'King & Queen vs King',
      goal: 'Checkmate Black',
      goalType: 'win',
      playerColor: 'w',
      parMoves: 12,
      tip: 'Use the queen to box in the Black king, bring your king closer, and avoid stalemate.',
      generateFen: () => generateRandomMateFen(['Q'], '4k3/8/8/8/4Q3/8/8/4K3 w - - 0 1')
    },
    {
      id: 'kr-vs-k',
      tier: 'basic',
      title: 'King & Rook vs King',
      goal: 'Checkmate Black',
      goalType: 'win',
      playerColor: 'w',
      parMoves: 18,
      tip: 'Cut off the king along a rank or file and force opposition before delivering check.',
      generateFen: () => generateRandomMateFen(['R'], '4k3/8/8/8/3R4/8/8/4K3 w - - 0 1')
    },
    {
      id: 'k2r-vs-k',
      tier: 'basic',
      title: 'Two Rooks (Ladder Mate)',
      goal: 'Checkmate Black',
      goalType: 'win',
      playerColor: 'w',
      parMoves: 10,
      tip: 'Alternate checking with each rook to roll the Black king to the edge.',
      generateFen: () => generateRandomMateFen(['R', 'R'], '4k3/8/8/8/8/8/RR6/4K3 w - - 0 1')
    },
    {
      id: 'kbb-vs-k',
      tier: 'basic',
      title: 'Two Bishops vs King',
      goal: 'Checkmate Black',
      goalType: 'win',
      playerColor: 'w',
      parMoves: 22,
      tip: 'Keep the bishops on adjacent diagonals like a sweeping wall to drive the king to a corner.',
      generateFen: () => {
        for (let i = 0; i < 40; i++) {
          const fen = generateRandomMateFen(['B', 'B'], '4k3/8/8/8/2BB4/8/8/4K3 w - - 0 1');
          try {
            const e = new ChessApp.ChessEngine(fen);
            const bishops = [];
            for (let sq = 0; sq < 64; sq++) {
              if (e.board[sq] && e.board[sq].color === 'w' && e.board[sq].type === 'b') {
                bishops.push(sqToColor(sq));
              }
            }
            if (bishops.length === 2 && bishops[0] !== bishops[1]) return fen;
          } catch (_) {}
        }
        return '4k3/8/8/8/2BB4/8/8/4K3 w - - 0 1';
      }
    },
    {
      id: 'kbn-vs-k',
      tier: 'basic',
      title: 'Bishop & Knight vs King',
      goal: 'Checkmate Black',
      goalType: 'win',
      playerColor: 'w',
      parMoves: 35,
      tip: 'Drive the Black king into the corner that matches the color of your bishop.',
      generateFen: () => generateRandomMateFen(['B', 'N'], '4k3/8/8/8/3BN3/8/8/4K3 w - - 0 1')
    },

    // Tier 2: Pawn Endgames
    {
      id: 'kp-opposition',
      tier: 'pawn',
      title: 'K+P Opposition & Key Squares',
      goal: 'Promote and checkmate',
      goalType: 'win',
      playerColor: 'w',
      parMoves: 16,
      tip: 'Keep your king in front of the pawn and seize direct opposition.',
      variants: [
        '4k3/8/4K3/4P3/8/8/8/8 w - - 0 1',
        '3k4/8/3K4/3P4/8/8/8/8 w - - 0 1',
        '2k5/8/2K5/2P5/8/8/8/8 w - - 0 1',
        '4k3/8/8/4K3/4P3/8/8/8 w - - 0 1'
      ],
      generateFen() {
        const base = pickRandom(this.variants);
        return Math.random() < 0.5 ? mirrorFenFiles(base) : base;
      }
    },
    {
      id: 'square-rule',
      tier: 'pawn',
      title: 'Rule of the Square',
      goal: 'Promote and win',
      goalType: 'win',
      playerColor: 'w',
      parMoves: 14,
      tip: 'Verify whether the Black king can enter the square of your passed pawn.',
      variants: [
        '8/8/8/P7/6k1/8/8/4K3 w - - 0 1',
        '8/8/8/1P6/7k/8/8/4K3 w - - 0 1',
        '8/8/8/8/2P5/7k/8/4K3 w - - 0 1'
      ],
      generateFen() {
        const base = pickRandom(this.variants);
        return Math.random() < 0.5 ? mirrorFenFiles(base) : base;
      }
    },
    {
      id: 'outside-passer',
      tier: 'pawn',
      title: 'Outside Passed Pawn',
      goal: 'Win the pawn endgame',
      goalType: 'win',
      playerColor: 'w',
      parMoves: 20,
      tip: 'Push the outside passer to deflect Black’s king, then gobble the kingside pawns.',
      variants: [
        '8/5p2/5kp1/8/P5P1/5K2/8/8 w - - 0 1',
        '8/6p1/5k2/1P6/6p1/5K2/6P1/8 w - - 0 1',
        '8/4kp2/6p1/P7/6P1/5K2/5P2/8 w - - 0 1'
      ],
      generateFen() {
        return pickRandom(this.variants);
      }
    },

    // Tier 3: Practical Endgames
    {
      id: 'lucena',
      tier: 'practical',
      title: 'Lucena Position (Build a Bridge)',
      goal: 'Promote and win',
      goalType: 'win',
      playerColor: 'w',
      parMoves: 18,
      tip: 'Lift your rook to the 4th rank first to shield your king from checks.',
      variants: [
        '1K1k4/1P6/8/8/8/8/r7/4R3 w - - 0 1',
        '2K1k3/2P5/8/8/8/8/1r6/5R2 w - - 0 1',
        '3K1k2/3P4/8/8/8/8/2r5/6R1 w - - 0 1'
      ],
      generateFen() {
        const base = pickRandom(this.variants);
        return Math.random() < 0.5 ? mirrorFenFiles(base) : base;
      }
    },
    {
      id: 'philidor-draw',
      tier: 'practical',
      title: 'Philidor Defense (Hold the Draw)',
      goal: 'Draw (survive 18 moves)',
      goalType: 'draw',
      playerColor: 'b',
      drawTargetMoves: 18,
      parMoves: 18,
      tip: 'Hold your rook on the 6th rank to deny the king shelter; drop to the back rank when the pawn pushes.',
      variants: [
        '4k3/8/r7/4PK2/8/8/8/5R2 b - - 0 1',
        '3k4/8/r7/3PK3/8/8/8/4R3 b - - 0 1'
      ],
      generateFen() {
        const base = pickRandom(this.variants);
        return Math.random() < 0.5 ? mirrorFenFiles(base) : base;
      }
    },
    {
      id: 'q-vs-pawn',
      tier: 'practical',
      title: 'Queen vs 7th-Rank Pawn',
      goal: 'Stop the pawn and win',
      goalType: 'win',
      playerColor: 'w',
      parMoves: 20,
      tip: 'Force the enemy king in front of its own pawn with checks so you gain a tempo to bring your king up.',
      variants: [
        '8/8/8/8/8/1Q6/3pk3/5K2 w - - 0 1',
        '8/8/8/8/8/6Q1/4pk2/2K5 w - - 0 1',
        '8/8/8/8/8/2Q5/1pk5/5K2 w - - 0 1'
      ],
      generateFen() {
        const base = pickRandom(this.variants);
        return Math.random() < 0.5 ? mirrorFenFiles(base) : base;
      }
    },
    {
      id: 'r-vs-minor',
      tier: 'practical',
      title: 'Rook + Pawn vs Minor Piece',
      goal: 'Convert the exchange advantage',
      goalType: 'win',
      playerColor: 'w',
      parMoves: 24,
      tip: 'Activate your king and rook together while restricting the minor piece.',
      variants: [
        '8/8/3k4/4b3/3P4/3K4/8/R7 w - - 0 1',
        '8/8/4k3/3n4/4P3/4K3/8/1R6 w - - 0 1',
        '8/5k2/8/4n3/5P2/4K3/8/2R5 w - - 0 1'
      ],
      generateFen() {
        return pickRandom(this.variants);
      }
    }
  ];

  // ---------------------------------------------------------------------------
  // Piece-List Formatter, SAN-to-Speech & Voice Move Parser
  // ---------------------------------------------------------------------------

  function formatPositionPieceList(fen) {
    const eng = new ChessApp.ChessEngine(fen);
    const groups = { w: {}, b: {} };
    for (const pt of PIECE_ORDER) {
      groups.w[pt] = [];
      groups.b[pt] = [];
    }

    for (let sq = 0; sq < 64; sq++) {
      const p = eng.board[sq];
      if (!p) continue;
      groups[p.color][p.type].push(sqToAlg(sq));
    }

    const buildTokens = (color) => {
      const tokens = [];
      for (const pt of PIECE_ORDER) {
        const list = groups[color][pt];
        if (!list.length) continue;
        list.sort();
        for (const alg of list) {
          tokens.push(pt === 'p' ? alg : pt.toUpperCase() + alg);
        }
      }
      return tokens;
    };

    const buildSpoken = (color, label) => {
      const parts = [];
      for (const pt of PIECE_ORDER) {
        const list = groups[color][pt];
        if (!list.length) continue;
        list.sort();
        const pName = PIECE_NAMES[pt] + (list.length > 1 ? 's' : '');
        parts.push(`${pName} on ${list.join(', ')}`);
      }
      return `${label}: ${parts.join('. ')}.`;
    };

    const white = buildTokens('w');
    const black = buildTokens('b');
    const turnLabel = eng.turn === 'w' ? 'White' : 'Black';

    return {
      white,
      black,
      turn: eng.turn,
      whiteText: `White: ${white.join(', ')}`,
      blackText: `Black: ${black.join(', ')}`,
      spokenText: `${buildSpoken('w', 'White')} ${buildSpoken('b', 'Black')} ${turnLabel} to move.`
    };
  }

  function sanToSpokenText(san, sideLabel = '') {
    if (!san) return '';
    const prefix = sideLabel ? `${sideLabel} plays ` : '';
    let s = String(san).trim();

    let suffix = '';
    if (s.endsWith('#')) {
      suffix = ', checkmate';
      s = s.slice(0, -1);
    } else if (s.endsWith('+')) {
      suffix = ', check';
      s = s.slice(0, -1);
    }
    s = s.replace(/[!?]+$/g, '');

    if (s === 'O-O' || s === '0-0') {
      return `${prefix}castles kingside${suffix}`;
    }
    if (s === 'O-O-O' || s === '0-0-0') {
      return `${prefix}castles queenside${suffix}`;
    }

    let promo = '';
    const promoMatch = s.match(/=([QRBN])$/i);
    if (promoMatch) {
      promo = `, promotes to ${PIECE_NAMES[promoMatch[1].toLowerCase()]}`;
      s = s.slice(0, -2);
    }

    const isCapture = s.includes('x');
    s = s.replace('x', '');

    let pieceWord = '';
    if (/^[KQRBN]/.test(s)) {
      pieceWord = PIECE_NAMES[s[0].toLowerCase()];
      s = s.slice(1);
    }

    // Disambiguation + destination
    const dest = s.slice(-2);
    const disamb = s.slice(0, -2);
    const parts = [];
    if (pieceWord) parts.push(pieceWord);
    if (disamb) parts.push(disamb.split('').join(' '));
    if (isCapture) parts.push('takes');
    else if (pieceWord) parts.push('to');
    if (dest.length === 2) {
      parts.push(`${dest[0]} ${dest[1]}`);
    } else {
      parts.push(s);
    }

    return `${prefix}${parts.join(' ')}${promo}${suffix}`;
  }

  function parseSpokenMove(transcript, chessEngine) {
    if (!transcript || !chessEngine) return null;
    const raw = String(transcript).toLowerCase().trim();
    if (!raw) return null;

    // 1. Castling (only when not saying "castle to <square>" which means Rook)
    if (/\bcastles?\b/.test(raw) && !/\bcastle\s+to\s+[a-h]\s*[1-8]\b/.test(raw)) {
      const target = /queen|long/.test(raw) ? 'O-O-O' : 'O-O';
      const legal = chessEngine.getLegalMoves();
      const chosen = legal.find(
        (m) => m.flags && (target === 'O-O' ? m.flags.includes('k') : m.flags.includes('q'))
      );
      if (chosen) return { move: chosen, san: target, uci: chosen.uci };
      return null;
    }

    // Tokenize and normalize homophones
    const wordMap = {
      night: 'n', nite: 'n', knight: 'n',
      bishop: 'b',
      rook: 'r', rock: 'r', castle: 'r',
      queen: 'q',
      king: 'k',
      pawn: '',
      takes: 'x', take: 'x', captures: 'x', capture: 'x', times: 'x', x: 'x',
      equals: '=', promote: '=', promotes: '=', promotion: '=',
      check: '', mate: '', checkmate: '',
      to: '', on: '', the: '', play: '', move: '',
      // File homophones
      alpha: 'a', ay: 'a', eh: 'a',
      bravo: 'b', bee: 'b', be: 'b',
      charlie: 'c', see: 'c', sea: 'c',
      delta: 'd', dee: 'd',
      echo: 'e', ee: 'e',
      foxtrot: 'f', ef: 'f', eff: 'f',
      golf: 'g', gee: 'g',
      hotel: 'h', aitch: 'h', age: 'h',
      // Rank words
      one: '1', won: '1',
      two: '2', too: '2',
      three: '3', tree: '3',
      four: '4', for: '4', fore: '4',
      five: '5',
      six: '6',
      seven: '7',
      eight: '8', ate: '8'
    };

    const tokens = raw
      .replace(/[^a-z0-9\s=]/g, ' ')
      .split(/\s+/)
      .filter(Boolean);

    const mapped = [];
    for (let i = 0; i < tokens.length; i++) {
      const tk = tokens[i];
      if (tk === 'to') {
        const prev = i > 0 ? mapped[mapped.length - 1] : '';
        const next = i + 1 < tokens.length ? tokens[i + 1] : '';
        // "e to" / "a to" -> rank 2; otherwise "to" is preposition
        if (/^[a-h]$/.test(prev) && (!next || !/^[a-h][1-8]?$/.test(next))) {
          mapped.push('2');
        }
        continue;
      }
      if (Object.prototype.hasOwnProperty.call(wordMap, tk)) {
        const rep = wordMap[tk];
        if (rep !== '') mapped.push(rep);
      } else {
        mapped.push(tk);
      }
    }

    const compact = mapped.join('').replace(/=+/g, '=');
    if (!compact) return null;

    // Build SAN candidates (uppercase piece prefix if present)
    const candidates = [compact];
    if (/^[kqrbn]/.test(compact)) {
      candidates.push(compact[0].toUpperCase() + compact.slice(1));
    }
    // Also handle "b" ambiguity when spoken as "bee" vs "Bishop" (e.g. "b takes c4" vs "Bxc4")
    if (/^b[a-h]?x?[a-h][1-8]/i.test(compact)) {
      candidates.push('B' + compact.slice(1));
      candidates.push('b' + compact.slice(1));
    }
    // Promotion suffix normalization
    for (const base of candidates.slice()) {
      const m = base.match(/^([a-h](?:x?[a-h])?[18])=?([qrbn])$/i);
      if (m) {
        candidates.push(`${m[1]}=${m[2].toUpperCase()}`);
      }
    }

    const allLegal = chessEngine.getLegalMoves();
    for (const cand of candidates) {
      const resolved = chessEngine._resolveStringMove
        ? chessEngine._resolveStringMove(cand, allLegal)
        : null;
      if (resolved) {
        const san = chessEngine._buildSAN ? chessEngine._buildSAN(resolved, allLegal) : cand;
        return { move: resolved, san, uci: resolved.uci };
      }
    }

    // Try matching last valid square if a piece + destination was spoken clearly
    const lastSqMatch = compact.match(/([a-h][1-8])$/);
    if (lastSqMatch) {
      const toSq = algToSq(lastSqMatch[1]);
      const pieceCh = /^[kqrbn]/.test(compact) ? compact[0] : null;
      const matching = allLegal.filter(
        (m) => m.to === toSq && (!pieceCh || m.piece === pieceCh)
      );
      if (matching.length === 1) {
        const san = chessEngine._buildSAN
          ? chessEngine._buildSAN(matching[0], allLegal)
          : matching[0].uci;
        return { move: matching[0], san, uci: matching[0].uci };
      }
    }

    return null;
  }

  // ---------------------------------------------------------------------------
  // Web Speech API Controller (TTS + Optional Voice Recognition)
  // ---------------------------------------------------------------------------

  const BlindfoldSpeech = {
    _recognition: null,
    _listening: false,

    isTtsSupported() {
      return typeof global.speechSynthesis !== 'undefined' && typeof global.SpeechSynthesisUtterance !== 'undefined';
    },

    isVoiceSupported() {
      return Boolean(global.SpeechRecognition || global.webkitSpeechRecognition);
    },

    isListening() {
      return this._listening;
    },

    speak(text, opts = {}) {
      if (!text || opts.enabled === false || !this.isTtsSupported()) return false;
      try {
        if (opts.interrupt) {
          global.speechSynthesis.cancel();
        }
        const utter = new global.SpeechSynthesisUtterance(String(text));
        utter.lang = opts.lang || 'en-US';
        utter.rate = Math.max(0.6, Math.min(2.0, Number(opts.rate) || 1.0));
        global.speechSynthesis.speak(utter);
        return true;
      } catch (_) {
        return false;
      }
    },

    cancel() {
      if (!this.isTtsSupported()) return;
      try {
        global.speechSynthesis.cancel();
      } catch (_) {}
    },

    startListening({ onResult, onError, onEnd } = {}) {
      if (!this.isVoiceSupported()) {
        if (onError) onError('Voice recognition is not supported in this browser.');
        return false;
      }
      this.stopListening();
      try {
        const SpeechRec = global.SpeechRecognition || global.webkitSpeechRecognition;
        const rec = new SpeechRec();
        rec.lang = 'en-US';
        rec.interimResults = false;
        rec.maxAlternatives = 3;
        this._recognition = rec;
        this._listening = true;

        rec.onresult = (event) => {
          const results = event.results && event.results[0];
          const transcripts = [];
          if (results) {
            for (let i = 0; i < results.length; i++) {
              if (results[i] && results[i].transcript) {
                transcripts.push(results[i].transcript);
              }
            }
          }
          if (onResult) onResult(transcripts[0] || '', transcripts);
        };
        rec.onerror = (event) => {
          if (this._recognition !== rec) return;
          this._listening = false;
          this._recognition = null;
          if (onError) onError((event && event.error) || 'Voice recognition error.');
        };
        rec.onend = () => {
          if (this._recognition !== rec) return;
          this._listening = false;
          this._recognition = null;
          if (onEnd) onEnd();
        };
        rec.start();
        return true;
      } catch (err) {
        this._listening = false;
        this._recognition = null;
        if (onError) onError((err && err.message) || 'Could not start microphone.');
        return false;
      }
    },

    stopListening() {
      if (this._recognition) {
        try {
          this._recognition.abort();
        } catch (_) {}
      }
      this._recognition = null;
      this._listening = false;
    }
  };

  // ---------------------------------------------------------------------------
  // Persistent localStorage Stats & Badges Store
  // ---------------------------------------------------------------------------

  function defaultStats() {
    return {
      games: { played: 0, wins: 0, draws: 0, losses: 0, cleanWins: 0 },
      tactics: { solved: 0, failed: 0, streak: 0, bestStreak: 0 },
      vision: {
        bestSprint: { color: 0, coord: 0, line: 0, knight: 0, attack: 0 },
        attempts: { color: 0, coord: 0, line: 0, knight: 0, attack: 0 },
        correct: { color: 0, coord: 0, line: 0, knight: 0, attack: 0 }
      },
      recall: {
        attempts: 0,
        bestAccuracy: { beginner: 0, intermediate: 0, advanced: 0, full: 0 },
        quizBest: { beginner: 0, intermediate: 0, advanced: 0, full: 0 }
      },
      endgames: {}
    };
  }

  function mergeStats(raw) {
    const d = defaultStats();
    if (!raw || typeof raw !== 'object') return d;
    if (raw.games) Object.assign(d.games, raw.games);
    if (raw.tactics) Object.assign(d.tactics, raw.tactics);
    if (raw.vision) {
      if (raw.vision.bestSprint) Object.assign(d.vision.bestSprint, raw.vision.bestSprint);
      if (raw.vision.attempts) Object.assign(d.vision.attempts, raw.vision.attempts);
      if (raw.vision.correct) Object.assign(d.vision.correct, raw.vision.correct);
    }
    if (raw.recall) {
      if (typeof raw.recall.attempts === 'number') d.recall.attempts = raw.recall.attempts;
      if (raw.recall.bestAccuracy) Object.assign(d.recall.bestAccuracy, raw.recall.bestAccuracy);
      if (raw.recall.quizBest) Object.assign(d.recall.quizBest, raw.recall.quizBest);
    }
    if (raw.endgames && typeof raw.endgames === 'object') {
      d.endgames = Object.assign({}, raw.endgames);
    }
    return d;
  }

  const BlindfoldStats = {
    load(storage) {
      try {
        const s = storage || global.localStorage;
        const raw = s ? s.getItem(STATS_STORAGE_KEY) : null;
        return raw ? mergeStats(JSON.parse(raw)) : defaultStats();
      } catch (_) {
        return defaultStats();
      }
    },

    save(stats, storage) {
      try {
        const s = storage || global.localStorage;
        if (s) s.setItem(STATS_STORAGE_KEY, JSON.stringify(stats));
      } catch (_) {}
      return stats;
    },

    recordGameResult(result, peeksUsed = 0, storage) {
      const st = this.load(storage);
      st.games.played++;
      if (result === 'win') {
        st.games.wins++;
        if (peeksUsed === 0) st.games.cleanWins++;
      } else if (result === 'draw') {
        st.games.draws++;
      } else {
        st.games.losses++;
      }
      return this.save(st, storage);
    },

    recordTacticResult(solved, storage) {
      const st = this.load(storage);
      if (solved) {
        st.tactics.solved++;
        st.tactics.streak++;
        if (st.tactics.streak > st.tactics.bestStreak) {
          st.tactics.bestStreak = st.tactics.streak;
        }
      } else {
        st.tactics.failed++;
        st.tactics.streak = 0;
      }
      return this.save(st, storage);
    },

    recordVisionAttempt(drill, isCorrect, storage) {
      const st = this.load(storage);
      if (drill && Object.prototype.hasOwnProperty.call(st.vision.attempts, drill)) {
        st.vision.attempts[drill]++;
        if (isCorrect) st.vision.correct[drill]++;
      }
      return this.save(st, storage);
    },

    recordVisionSprint(drill, score, storage) {
      const st = this.load(storage);
      if (drill && Object.prototype.hasOwnProperty.call(st.vision.bestSprint, drill)) {
        if (score > st.vision.bestSprint[drill]) {
          st.vision.bestSprint[drill] = score;
        }
      }
      return this.save(st, storage);
    },

    recordRecallResult(tier, mode, scoreValue, storage) {
      const st = this.load(storage);
      st.recall.attempts++;
      if (mode === 'quiz') {
        if (scoreValue > (st.recall.quizBest[tier] || 0)) {
          st.recall.quizBest[tier] = scoreValue;
        }
      } else {
        if (scoreValue > (st.recall.bestAccuracy[tier] || 0)) {
          st.recall.bestAccuracy[tier] = scoreValue;
        }
      }
      return this.save(st, storage);
    },

    recordEndgameClear(drillId, movesCount, peeksUsed = 0, storage) {
      const st = this.load(storage);
      const prev = st.endgames[drillId] || { completed: false, clean: false, bestMoves: null };
      prev.completed = true;
      if (peeksUsed === 0) prev.clean = true;
      if (movesCount > 0 && (prev.bestMoves === null || movesCount < prev.bestMoves)) {
        prev.bestMoves = movesCount;
      }
      st.endgames[drillId] = prev;
      return this.save(st, storage);
    },

    resetStats(storage) {
      return this.save(defaultStats(), storage);
    }
  };

  ChessApp.BlindfoldData = {
    PIECE_NAMES,
    PIECE_ORDER,
    RECALL_TIERS,
    ENDGAME_TIERS,
    ENDGAME_DRILLS,
    sqToColor,
    areSameDiagonal,
    areSameFileOrRank,
    knightShortestPath,
    canPieceAttackInOne,
    generateSquareColorQuestion,
    generateCoordinateQuestion,
    generateLineQuestion,
    generateKnightPathTask,
    generatePieceAttackQuestion,
    countPiecesInFen,
    pickRecallPosition,
    gradeReconstruction,
    generateRecallQuiz,
    formatPositionPieceList,
    sanToSpokenText,
    parseSpokenMove
  };
  ChessApp.BlindfoldSpeech = BlindfoldSpeech;
  ChessApp.BlindfoldStats = BlindfoldStats;
})(window);
