/**
 * Chess.com-Style Game Review Engine
 * - Expected Points (Win-Probability) model with rating-adjusted conversion curve
 * - Opening Book detection using ChessApp.OPENINGS_CATALOG (3,865 ECO lines)
 * - Stockfish MultiPV=2 batch analysis with Fast / Balanced / Deep presets
 * - Move Classifications: Brilliant (!!), Great (!), Best (☆), Excellent, Good,
 *   Inaccuracy (?!), Mistake (?), Blunder (??), Miss (✗), Book, Forced (□)
 * - CAPS2 Accuracy Score (0–100%) & Estimated Game Rating (Elo)
 * - Tactical & positional Coach Commentary generator
 */
(function (global) {
  'use strict';

  const ChessApp = (global.ChessApp = global.ChessApp || {});

  const DEPTH_PRESETS = {
    fast: { key: 'fast', label: 'Fast', depth: 10, movetime: 150, desc: 'Depth 10 (~150ms/move)' },
    balanced: { key: 'balanced', label: 'Balanced', depth: 14, movetime: 340, desc: 'Depth 14 (~340ms/move)' },
    deep: { key: 'deep', label: 'Deep', depth: 18, movetime: 720, desc: 'Depth 18 (~720ms/move)' }
  };

  const CLASSIFICATIONS = {
    brilliant: { key: 'brilliant', label: 'Brilliant', symbol: '!!', color: '#1baca6', bg: 'rgba(27, 172, 166, 0.18)', order: 0 },
    great:     { key: 'great',     label: 'Great',     symbol: '!',  color: '#5c8bb0', bg: 'rgba(92, 139, 176, 0.18)', order: 1 },
    best:      { key: 'best',      label: 'Best',      symbol: '☆',  color: '#96bc4b', bg: 'rgba(150, 188, 75, 0.18)', order: 2 },
    excellent: { key: 'excellent', label: 'Excellent', symbol: '✓',  color: '#96bc4b', bg: 'rgba(150, 188, 75, 0.12)', order: 3 },
    good:      { key: 'good',      label: 'Good',      symbol: '•',  color: '#81b64c', bg: 'rgba(129, 182, 76, 0.10)', order: 4 },
    book:      { key: 'book',      label: 'Book',      symbol: '📖', color: '#a88865', bg: 'rgba(168, 136, 101, 0.18)', order: 5 },
    forced:    { key: 'forced',    label: 'Forced',    symbol: '□',  color: '#94a3b8', bg: 'rgba(148, 163, 184, 0.16)', order: 6 },
    inaccuracy:{ key: 'inaccuracy',label: 'Inaccuracy',symbol: '?!', color: '#f7c631', bg: 'rgba(247, 198, 49, 0.18)', order: 7 },
    mistake:   { key: 'mistake',   label: 'Mistake',   symbol: '?',  color: '#e6912c', bg: 'rgba(230, 145, 44, 0.18)', order: 8 },
    miss:      { key: 'miss',      label: 'Miss',      symbol: '✗',  color: '#ff7769', bg: 'rgba(255, 119, 105, 0.18)', order: 9 },
    blunder:   { key: 'blunder',   label: 'Blunder',   symbol: '??', color: '#ca3431', bg: 'rgba(202, 52, 49, 0.20)', order: 10 }
  };

  const PIECE_VALUES = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };

  let _bookMap = null;

  function _normalizePgnKey(pgnStr) {
    if (!pgnStr) return '';
    return pgnStr
      .replace(/\d+\.\s*/g, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function getOpeningBookMap() {
    if (_bookMap) return _bookMap;
    _bookMap = new Map();
    const catalog = Array.isArray(ChessApp.OPENINGS_CATALOG) ? ChessApp.OPENINGS_CATALOG : [];
    for (const fam of catalog) {
      if (!fam || !Array.isArray(fam.variations)) continue;
      for (const v of fam.variations) {
        if (!v || !v.pgn) continue;
        const key = _normalizePgnKey(v.pgn);
        if (!key) continue;
        if (!_bookMap.has(key)) {
          _bookMap.set(key, {
            eco: v.eco || '',
            name: fam.name || 'Opening',
            variation: v.v || ''
          });
        }
      }
    }
    return _bookMap;
  }

  /**
   * Rating-adjusted Expected Points model [0.00 .. 1.00] from White's perspective.
   * Higher-rated players convert smaller centipawn edges more reliably.
   */
  function cpToExpectedPoints(whiteCp, whiteMate, avgRating = 1500) {
    if (typeof whiteMate === 'number' && whiteMate !== 0) {
      return whiteMate > 0 ? 1.0 : 0.0;
    }
    const cp = typeof whiteCp === 'number' ? whiteCp : 0;
    const clampedRating = Math.max(400, Math.min(2800, avgRating || 1500));
    // Steepness scales gently with rating around Lichess/Chess.com sigmoid (0.003682)
    const k = 0.0031 + ((clampedRating - 800) / 2000) * 0.0012;
    const winProb = 1 / (1 + Math.exp(-k * cp));
    return Math.max(0, Math.min(1, winProb));
  }

  function evalToPlayerExpectedPoints(evalData, color, avgRating = 1500) {
    if (!evalData) return 0.5;
    if (evalData.terminal) {
      if (evalData.winner === color) return 1.0;
      if (evalData.winner && evalData.winner !== color) return 0.0;
      return 0.5;
    }
    const whiteEp = cpToExpectedPoints(evalData.whiteCp, evalData.whiteMate, avgRating);
    return color === 'w' ? whiteEp : 1.0 - whiteEp;
  }

  function _countMaterial(fen) {
    const boardPart = (fen || '').split(' ')[0];
    let w = 0;
    let b = 0;
    for (let i = 0; i < boardPart.length; i++) {
      const ch = boardPart[i];
      const lower = ch.toLowerCase();
      const val = PIECE_VALUES[lower];
      if (!val) continue;
      if (ch === ch.toUpperCase()) w += val;
      else b += val;
    }
    return { w, b };
  }

  function _formatUciToSan(fen, uci) {
    if (!uci || uci.length < 4 || !ChessApp.ChessEngine) return uci || '';
    try {
      const eng = new ChessApp.ChessEngine(fen);
      const m = eng.makeMove({
        from: uci.slice(0, 2),
        to: uci.slice(2, 4),
        promotion: uci.length > 4 ? uci[4] : null
      });
      return m ? m.san : uci;
    } catch (_) {
      return uci;
    }
  }

  function _formatPvSan(fen, pvUci, maxPlies = 5) {
    if (!Array.isArray(pvUci) || pvUci.length === 0 || !ChessApp.ChessEngine) return '';
    try {
      const eng = new ChessApp.ChessEngine(fen);
      const out = [];
      const limit = Math.min(pvUci.length, maxPlies);
      for (let i = 0; i < limit; i++) {
        const uci = pvUci[i];
        if (!uci || uci.length < 4) break;
        const moveNum = eng.fullMoves;
        const turnBefore = eng.turn;
        const m = eng.makeMove({
          from: uci.slice(0, 2),
          to: uci.slice(2, 4),
          promotion: uci.length > 4 ? uci[4] : null
        });
        if (!m) break;
        if (turnBefore === 'w') out.push(`${moveNum}. ${m.san}`);
        else if (i === 0) out.push(`${moveNum}... ${m.san}`);
        else out.push(m.san);
      }
      return out.join(' ');
    } catch (_) {
      return '';
    }
  }

  function _evalToDisplayText(evalData) {
    if (!evalData) return '0.0';
    if (evalData.terminal) {
      if (evalData.winner === 'w') return '1-0';
      if (evalData.winner === 'b') return '0-1';
      return '½-½';
    }
    if (typeof evalData.whiteMate === 'number' && evalData.whiteMate !== 0) {
      return evalData.whiteMate > 0 ? `+M${evalData.whiteMate}` : `-M${Math.abs(evalData.whiteMate)}`;
    }
    const pawns = (evalData.whiteCp || 0) / 100;
    if (Math.abs(pawns) < 0.05) return '0.0';
    return `${pawns > 0 ? '+' : ''}${pawns.toFixed(1)}`;
  }

  function _getTerminalEval(fen) {
    try {
      const eng = new ChessApp.ChessEngine(fen);
      const status = eng.getGameStatus();
      if (!status || !status.isGameOver) return null;
      if (status.winner === 'w') return { terminal: true, winner: 'w', whiteCp: 10000, whiteMate: 0 };
      if (status.winner === 'b') return { terminal: true, winner: 'b', whiteCp: -10000, whiteMate: 0 };
      return { terminal: true, winner: null, whiteCp: 0, whiteMate: 0 };
    } catch (_) {
      return null;
    }
  }

  /**
   * CAPS2-style Accuracy (0..100%) from per-move Expected Points loss.
   * Calibrated so typical human games land in 50%–95% and flawless play reaches 100%.
   */
  function computeCaps2Accuracy(moveReviews, color) {
    const relevant = moveReviews.filter(
      (r) => r.color === color && r.classification !== 'book' && r.classification !== 'forced'
    );
    if (relevant.length === 0) return 100;

    let scoreSum = 0;
    for (const r of relevant) {
      const loss = Math.max(0, r.epLoss || 0);
      // Smooth CAPS2 exponential decay mapped to 0..100
      const moveAcc = 103.1668 * Math.exp(-4.35 * loss) - 3.1668;
      scoreSum += Math.max(0, Math.min(100, moveAcc));
    }
    return Math.round((scoreSum / relevant.length) * 10) / 10;
  }

  /**
   * Estimate single-game performance Elo from CAPS2 accuracy & player/opponent rating.
   */
  function estimateGameRating(accuracy, baseRating = 1500) {
    const base = Math.max(400, Math.min(2800, baseRating || 1500));
    // Map accuracy 50..98 around base rating (-500 to +550 adjustment)
    const accDelta = (accuracy - 76) * 22;
    const raw = base + accDelta;
    return Math.round(Math.max(200, Math.min(3100, raw)) / 50) * 50;
  }

  function _generateCoachComment(rec) {
    const cls = rec.classification;
    const san = rec.san;
    const bestSan = rec.bestSan;
    const bestLine = rec.bestLineSan;
    const isMateMissed =
      typeof rec.evalBefore.whiteMate === 'number' &&
      rec.evalBefore.whiteMate !== 0 &&
      ((rec.color === 'w' && rec.evalBefore.whiteMate > 0) ||
        (rec.color === 'b' && rec.evalBefore.whiteMate < 0)) &&
      (!rec.evalAfter.whiteMate ||
        (rec.color === 'w' && rec.evalAfter.whiteMate <= 0) ||
        (rec.color === 'b' && rec.evalAfter.whiteMate >= 0));

    if (cls === 'book') {
      return rec.openingName
        ? `Book move in the ${rec.openingName}${rec.openingVariation ? ` (${rec.openingVariation})` : ''}.`
        : 'Standard opening theory.';
    }
    if (cls === 'forced') {
      return `${san} is the only legal move in this position.`;
    }
    if (cls === 'brilliant') {
      return `${san} is a Brilliant sacrifice! Giving up material here is completely sound and keeps the initiative.`;
    }
    if (cls === 'great') {
      return `${san} is a Great move — the only critical continuation that holds or swings the evaluation.`;
    }
    if (cls === 'best') {
      if (rec.evalAfter.terminal && rec.evalAfter.winner === rec.color) {
        return `${san} delivers checkmate!`;
      }
      return `${san} is the engine's top choice in this position.`;
    }
    if (cls === 'excellent') {
      return `${san} is an accurate move, keeping virtually the same evaluation as ${bestSan || 'the top line'}.`;
    }
    if (cls === 'good') {
      return `${san} is a solid, playable move.${bestSan && bestSan !== san ? ` ${bestSan} was slightly more precise.` : ''}`;
    }
    if (cls === 'miss') {
      if (isMateMissed) {
        return `${san} misses a forced checkmate! ${bestSan ? `${bestSan} (${bestLine || ''})` : 'The winning continuation'} was decisive.`;
      }
      return `${san} misses a golden tactical opportunity after your opponent's slip. ${bestSan ? `Play ${bestSan} instead.` : ''}`;
    }
    if (cls === 'inaccuracy') {
      return `${san} is a slight inaccuracy.${bestSan ? ` ${bestSan} kept better control.` : ''}`;
    }
    if (cls === 'mistake') {
      if (isMateMissed) {
        return `${san} is a mistake that lets a forced mate slip away. ${bestSan ? `${bestSan} was winning.` : ''}`;
      }
      return `${san} is a mistake that damages your position.${bestSan ? ` ${bestSan} was much stronger.` : ''}`;
    }
    // blunder
    if (isMateMissed) {
      return `${san} is a blunder — you missed a forced checkmate (${bestSan || 'winning line'}).`;
    }
    if (
      typeof rec.evalAfter.whiteMate === 'number' &&
      rec.evalAfter.whiteMate !== 0 &&
      ((rec.color === 'w' && rec.evalAfter.whiteMate < 0) ||
        (rec.color === 'b' && rec.evalAfter.whiteMate > 0))
    ) {
      return `${san} is a blunder that walks into a forced checkmate! ${bestSan ? `${bestSan} was needed to defend.` : ''}`;
    }
    return `${san} is a blunder that swings the game.${bestSan ? ` ${bestSan}${bestLine ? ` (${bestLine})` : ''} was much better.` : ''}`;
  }

  /**
   * Run full Chess.com-style Game Review over an engine timeline.
   * @param {Object} opts
   * @param {Array} opts.timeline - engine.timeline ([ { fen, move, san, turn, ... }, ... ])
   * @param {number} [opts.whiteRating=1500]
   * @param {number} [opts.blackRating=1500]
   * @param {string} [opts.depthPreset='balanced'] - 'fast' | 'balanced' | 'deep'
   * @param {Object} opts.stockfish - StockfishClient instance
   * @param {Function} [opts.onProgress] - ({ done, total, pct, message }) => void
   * @param {Function} [opts.isCancelled] - () => boolean
   */
  async function analyzeGame({
    timeline,
    whiteRating = 1500,
    blackRating = 1500,
    depthPreset = 'balanced',
    stockfish,
    onProgress,
    isCancelled
  }) {
    if (!Array.isArray(timeline) || timeline.length < 2) {
      throw new Error('Play or load at least 1 move before running Game Review.');
    }
    if (!stockfish) {
      throw new Error('Stockfish engine is not available.');
    }

    const preset = DEPTH_PRESETS[depthPreset] || DEPTH_PRESETS.balanced;
    const avgRating = Math.round(((whiteRating || 1500) + (blackRating || 1500)) / 2);
    const totalPlies = timeline.length - 1;
    const bookMap = getOpeningBookMap();

    // 1. Detect opening book prefix from move SANs (only from standard starting position)
    const isStandardStart =
      !timeline[0] || !timeline[0].fen || timeline[0].fen.split(' ')[0] === ChessApp.DEFAULT_FEN.split(' ')[0];
    const sanSequence = [];
    let lastBookInfo = null;
    const isBookPly = new Array(totalPlies + 1).fill(false);

    if (isStandardStart) {
      for (let ply = 1; ply <= totalPlies; ply++) {
        const san = timeline[ply].san || (timeline[ply].move && timeline[ply].move.san) || '';
        sanSequence.push(san);
        const normKey = ChessApp.OpeningIndex
          ? ChessApp.OpeningIndex.normalizeSanKey(sanSequence.join(' '))
          : sanSequence.join(' ');
        if (bookMap.has(normKey)) {
          isBookPly[ply] = true;
          lastBookInfo = bookMap.get(normKey);
        } else if (ChessApp.OpeningIndex && timeline[ply].fen) {
          const fenHit = ChessApp.OpeningIndex.lookupByFen(timeline[ply].fen);
          if (fenHit && ply <= 16) {
            isBookPly[ply] = true;
            lastBookInfo = fenHit;
          }
        }
      }
    }

    // 2. Evaluate each position 0 .. totalPlies (reusing eval[i] as both after[i-1] and before[i])
    const posEvals = new Array(totalPlies + 1).fill(null);

    for (let i = 0; i <= totalPlies; i++) {
      if (isCancelled && isCancelled()) {
        throw new Error('REVIEW_CANCELLED');
      }

      const node = timeline[i];
      const fen = node.fen;
      const term = _getTerminalEval(fen);

      if (onProgress) {
        onProgress({
          done: i,
          total: totalPlies + 1,
          pct: Math.round((i / (totalPlies + 1)) * 100),
          message: `Analyzing position ${i + 1} of ${totalPlies + 1} (${preset.label})…`
        });
      }

      if (term) {
        posEvals[i] = {
          fen,
          whiteCp: term.whiteCp,
          whiteMate: term.whiteMate,
          terminal: true,
          winner: term.winner,
          bestMoveUci: null,
          secondBestEval: null,
          pv: []
        };
        continue;
      }

      const turn = fen.split(' ')[1] || 'w';
      const res = await stockfish.analyzePositionAsync({
        fen,
        turn,
        depth: preset.depth,
        movetime: preset.movetime,
        multipv: 2
      });

      const cand1 = res && Array.isArray(res.candidates) ? res.candidates[0] || null : null;
      const cand2 = res && Array.isArray(res.candidates) ? res.candidates[1] || null : null;
      const cand1Pv = cand1 ? (Array.isArray(cand1.pvUci) ? cand1.pvUci : Array.isArray(cand1.pv) ? cand1.pv : []) : [];

      if (res && res.error && !cand1) {
        // Carry forward previous eval instead of injecting a fake 0 cp spike
        const prevEval = i > 0 ? posEvals[i - 1] : null;
        posEvals[i] = {
          fen,
          whiteCp: prevEval ? prevEval.whiteCp : 0,
          whiteMate: prevEval ? prevEval.whiteMate : 0,
          terminal: false,
          winner: null,
          evalFailed: true,
          bestMoveUci: null,
          pv: [],
          secondBestEval: null
        };
      } else {
        posEvals[i] = {
          fen,
          whiteCp: cand1 && typeof cand1.whiteCp === 'number' ? cand1.whiteCp : 0,
          whiteMate: cand1 && typeof cand1.whiteMate === 'number' ? cand1.whiteMate : 0,
          terminal: false,
          winner: null,
          bestMoveUci: (res && res.bestMoveUci) || cand1Pv[0] || null,
          pv: cand1Pv,
          secondBestEval: cand2
            ? { whiteCp: cand2.whiteCp, whiteMate: cand2.whiteMate }
            : null
        };
      }
    }

    // 3. Classify each move ply 1 .. totalPlies
    const moveReviews = [];
    let prevEpLoss = 0;

    for (let ply = 1; ply <= totalPlies; ply++) {
      const beforeNode = timeline[ply - 1];
      const afterNode = timeline[ply];
      const evalBefore = posEvals[ply - 1];
      const evalAfter = posEvals[ply];
      const moveObj = afterNode.move || {};
      const color = moveObj.color || (beforeNode.fen.split(' ')[1] || 'w');
      const san = afterNode.san || moveObj.san || '';
      const fromAlg =
        typeof moveObj.from === 'number' && ChessApp.sqToAlgebraic
          ? ChessApp.sqToAlgebraic(moveObj.from)
          : typeof moveObj.from === 'string'
          ? moveObj.from
          : '';
      const toAlg =
        typeof moveObj.to === 'number' && ChessApp.sqToAlgebraic
          ? ChessApp.sqToAlgebraic(moveObj.to)
          : typeof moveObj.to === 'string'
          ? moveObj.to
          : '';
      const toSq =
        typeof moveObj.to === 'number'
          ? moveObj.to
          : toAlg && ChessApp.algebraicToSq
          ? ChessApp.algebraicToSq(toAlg)
          : -1;
      const playedUci =
        moveObj.uci ||
        (fromAlg + toAlg + (moveObj.promotion ? String(moveObj.promotion).toLowerCase() : ''));

      const playerRating = color === 'w' ? whiteRating : blackRating;
      const epBefore = evalToPlayerExpectedPoints(evalBefore, color, avgRating);
      const epAfter = evalToPlayerExpectedPoints(evalAfter, color, avgRating);
      const epLoss = Math.max(0, epBefore - epAfter);

      const bestUci = evalBefore.bestMoveUci;
      const bestSan = bestUci ? _formatUciToSan(beforeNode.fen, bestUci) : san;
      const bestLineSan = _formatPvSan(beforeNode.fen, evalBefore.pv, 5);

      let legalCount = 2;
      try {
        const tmpEng = new ChessApp.ChessEngine(beforeNode.fen);
        legalCount = tmpEng.getLegalMoves().length;
      } catch (_) {}

      let classification = 'good';

      // Check material sacrifice for Brilliant detection (ignore recapture of >= equal value)
      const matBefore = _countMaterial(beforeNode.fen);
      const myMatBefore = color === 'w' ? matBefore.w : matBefore.b;
      const oppMatBefore = color === 'w' ? matBefore.b : matBefore.w;
      const capturedType = moveObj.captured || '';
      const isHeavyRecapture = capturedType === 'q' || capturedType === 'r';

      let isPieceSacrifice = false;
      if (!isHeavyRecapture && ply + 1 <= totalPlies) {
        // Opponent captures on the very next ply for net material loss of >= 2 pawns
        const nextMat = _countMaterial(timeline[ply + 1].fen);
        const myNext = color === 'w' ? nextMat.w : nextMat.b;
        const oppNext = color === 'w' ? nextMat.b : nextMat.w;
        if ((myNext - oppNext) - (myMatBefore - oppMatBefore) <= -2) {
          isPieceSacrifice = true;
        }
      }

      const secondEp = evalBefore.secondBestEval
        ? evalToPlayerExpectedPoints(evalBefore.secondBestEval, color, avgRating)
        : null;
      const isOnlyMove = secondEp !== null && epBefore - secondEp >= 0.12;
      const isBest = (bestUci && playedUci === bestUci) || epLoss <= 0.005;

      if (evalAfter && evalAfter.terminal && evalAfter.winner === color) {
        classification = 'best';
      } else if (isBookPly[ply]) {
        classification = 'book';
      } else if (legalCount === 1) {
        classification = 'forced';
      } else if (
        isPieceSacrifice &&
        (isBest || epLoss <= 0.03) &&
        epAfter >= 0.45 &&
        epBefore < 0.94
      ) {
        classification = 'brilliant';
      } else {
        if (isBest && isOnlyMove && epAfter >= 0.42) {
          classification = 'great';
        } else if (isBest) {
          classification = 'best';
        } else if (epLoss <= 0.02) {
          classification = 'excellent';
        } else if (epLoss <= 0.05) {
          classification = 'good';
        } else if (epLoss > 0.20 && epAfter < 0.35) {
          classification = 'blunder';
        } else if (
          epAfter >= 0.35 &&
          ((prevEpLoss >= 0.12 && epLoss >= 0.10) ||
            (epBefore >= 0.72 && epLoss >= 0.16))
        ) {
          classification = 'miss';
        } else if (epLoss <= 0.10) {
          classification = 'inaccuracy';
        } else if (epLoss <= 0.20) {
          classification = 'mistake';
        } else {
          classification = 'blunder';
        }
      }

      const record = {
        ply,
        moveNumber: Math.ceil(ply / 2),
        color,
        san,
        playedUci,
        from: fromAlg || playedUci.slice(0, 2),
        to: toAlg || playedUci.slice(2, 4),
        toSq,
        fenBefore: beforeNode.fen,
        fenAfter: afterNode.fen,
        evalBefore,
        evalAfter,
        evalText: _evalToDisplayText(evalAfter),
        whiteWinPct: Math.round(
          cpToExpectedPoints(evalAfter.whiteCp, evalAfter.whiteMate, avgRating) * 1000
        ) / 10,
        epBefore,
        epAfter,
        epLoss,
        bestUci,
        bestSan,
        bestLineSan,
        classification,
        openingName: isBookPly[ply] && lastBookInfo ? lastBookInfo.name : '',
        openingVariation: isBookPly[ply] && lastBookInfo ? lastBookInfo.variation : '',
        playerRating
      };

      record.comment = _generateCoachComment(record);
      moveReviews.push(record);
      prevEpLoss = epLoss;
    }

    // 4. Summary stats
    const whiteAccuracy = computeCaps2Accuracy(moveReviews, 'w');
    const blackAccuracy = computeCaps2Accuracy(moveReviews, 'b');
    const whiteEstElo = estimateGameRating(whiteAccuracy, whiteRating);
    const blackEstElo = estimateGameRating(blackAccuracy, blackRating);

    const counts = { w: {}, b: {} };
    for (const key of Object.keys(CLASSIFICATIONS)) {
      counts.w[key] = 0;
      counts.b[key] = 0;
    }
    for (const r of moveReviews) {
      if (counts[r.color] && counts[r.color][r.classification] !== undefined) {
        counts[r.color][r.classification]++;
      }
    }

    if (onProgress) {
      onProgress({ done: totalPlies + 1, total: totalPlies + 1, pct: 100, message: 'Review complete!' });
    }

    return {
      depthPreset: preset.key,
      opening: lastBookInfo,
      posEvals,
      moveReviews,
      summary: {
        white: { accuracy: whiteAccuracy, estElo: whiteEstElo, counts: counts.w },
        black: { accuracy: blackAccuracy, estElo: blackEstElo, counts: counts.b }
      }
    };
  }

  /**
   * Split a multi-game PGN string (e.g. from Lichess or Chess.com) into selectable game objects.
   */
  function splitPgnGames(multiPgnText) {
    if (!multiPgnText || !multiPgnText.trim()) return [];
    const normalized = multiPgnText.replace(/\r\n/g, '\n').trim();
    // Split at [Event "..."] boundaries
    const rawChunks = normalized.split(/\n(?=\[Event\s+")/g);
    const games = [];

    for (const chunk of rawChunks) {
      const pgn = chunk.trim();
      if (!pgn) continue;
      const getTag = (name) => {
        const m = new RegExp(`\\[${name}\\s+"([^"]*)"\\]`, 'i').exec(pgn);
        return m ? m[1] : '';
      };
      const white = getTag('White') || 'White';
      const black = getTag('Black') || 'Black';
      const whiteElo = parseInt(getTag('WhiteElo'), 10) || 1500;
      const blackElo = parseInt(getTag('BlackElo'), 10) || 1500;
      const result = getTag('Result') || '*';
      const date = getTag('UTCDate') || getTag('Date') || '';
      const opening = getTag('Opening') || getTag('ECO') || '';

      games.push({
        white,
        black,
        whiteElo,
        blackElo,
        result,
        date,
        opening,
        pgn
      });
    }
    return games;
  }

  ChessApp.GameReview = {
    DEPTH_PRESETS,
    CLASSIFICATIONS,
    cpToExpectedPoints,
    evalToPlayerExpectedPoints,
    computeCaps2Accuracy,
    estimateGameRating,
    analyzeGame,
    splitPgnGames
  };
})(window);
