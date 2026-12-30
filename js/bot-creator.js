/**
 * Stockfish Custom & Friend Bot Creator
 * - Imports real games from Lichess API, Chess.com Public API, or uploaded/pasted PGNs.
 * - Filters out short abandoned/aborted games (<10 plies unless ending in checkmate, or Unterminated).
 * - Quantifies Personal Opening Book + 8 Play-Style Factors:
 *     1. Rating / Accuracy (elo: 800–2600)
 *     2. Aggression (aggression: 15–95) — checks, tactical captures, enemy-half attacks
 *     3. Piece Trades (tradeRate: 15–95) — equal exchanges & early queen trades
 *     4. Sharpness / Complexity (sharpness: 15–95) — flank pawn pushes, early queen sorties, opposite castling
 *     5. Bishop vs. Knight (bishopAffinity: 15–95) — <45 prefers Knights, >55 preserves Bishop pair
 *     6. Castling Urgency (castleUrgency: 15–95) — early castling safety vs delayed/central king
 *     7. Volatility (volatility: 15–95) — steady consistency vs sharp moves + occasional blunder spikes
 *     8. Endgame King Activity (endgameKing: 15–95) — king centralization once queens are off
 * - Selects moves using the player's real opening book first, then Style-Biased Stockfish MultiPV.
 */
(function (global) {
  'use strict';

  const ChessApp = (global.ChessApp = global.ChessApp || {});

  const STORAGE_KEY = 'chess_custom_bots_v1';
  const PIECE_VAL = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };

  function posKey3FromFen(fen) {
    const parts = fen.split(' ');
    return `${parts[0]} ${parts[1]} ${parts[2]}`;
  }

  function clamp(val, min, max) {
    return Math.max(min, Math.min(max, val));
  }

  function centerDistance(sq) {
    const r = Math.floor(sq / 8);
    const c = sq % 8;
    return Math.abs(r - 3.5) + Math.abs(c - 3.5); // min 1.0 (d4/e4/d5/e5), max 7.0 (corners)
  }

  function countPiecesOnBoard(board) {
    let queens = 0;
    const bishops = { w: 0, b: 0 };
    const knights = { w: 0, b: 0 };
    for (let sq = 0; sq < 64; sq++) {
      const p = board[sq];
      if (!p) continue;
      if (p.type === 'q') queens++;
      else if (p.type === 'b') bishops[p.color]++;
      else if (p.type === 'n') knights[p.color]++;
    }
    return { queens, bishops, knights };
  }

  function materialScoreFor(board, color) {
    let sum = 0;
    for (let sq = 0; sq < 64; sq++) {
      const p = board[sq];
      if (p && p.color === color && p.type !== 'k') {
        sum += PIECE_VAL[p.type] || 0;
      }
    }
    return sum;
  }

  function countPawnDefects(board, color) {
    const fileCounts = [0, 0, 0, 0, 0, 0, 0, 0];
    for (let sq = 0; sq < 64; sq++) {
      const p = board[sq];
      if (p && p.color === color && p.type === 'p') {
        fileCounts[sq % 8]++;
      }
    }
    let defects = 0;
    for (let f = 0; f < 8; f++) {
      const cnt = fileCounts[f];
      if (cnt === 0) continue;
      if (cnt > 1) defects += cnt - 1; // Doubled/tripled pawns
      const left = f > 0 ? fileCounts[f - 1] : 0;
      const right = f < 7 ? fileCounts[f + 1] : 0;
      if (left === 0 && right === 0) defects += cnt; // Isolated pawns
    }
    return defects;
  }

  function createEmptyHeatmap() {
    return {
      all: new Array(64).fill(0),
      n: new Array(64).fill(0),
      b: new Array(64).fill(0),
      r: new Array(64).fill(0),
      q: new Array(64).fill(0)
    };
  }

  function recordHeatmapMove(hm, piece, toSq, color) {
    if (!hm || (piece !== 'n' && piece !== 'b' && piece !== 'r' && piece !== 'q')) return;
    const row = Math.floor(toSq / 8);
    const col = toSq % 8;
    // Normalize from player's own perspective (rank 1 = own back rank, rank 8 = enemy back rank)
    const normRow = color === 'w' ? row : 7 - row;
    const normSq = normRow * 8 + col;
    hm.all[normSq]++;
    hm[piece][normSq]++;
  }

  function isCountedGambitOpening(openingFamily, firstMoveSan) {
    if (!openingFamily || typeof openingFamily !== 'string') return false;
    if (!/gambit/i.test(openingFamily)) return false;
    if (firstMoveSan === 'd4') {
      return /benko|budapest/i.test(openingFamily);
    }
    return true;
  }

  function getStyleArchetype(bot) {
    const b = normalizeBotFields(bot || {});
    const tacticalIndex = Math.round(
      0.4 * b.sharpness + 0.35 * b.aggression + 0.25 * (100 - b.tradeRate)
    );
    if (tacticalIndex >= 62) {
      return { label: 'Tactical', icon: '⚔', index: tacticalIndex, key: 'tactical' };
    }
    if (tacticalIndex <= 44) {
      return { label: 'Positional', icon: '🏛', index: tacticalIndex, key: 'positional' };
    }
    return { label: 'Universal', icon: '⚖', index: tacticalIndex, key: 'universal' };
  }

  function getStockfishContempt(bot) {
    const c = clamp(parseInt((bot && bot.contempt) ?? 50, 10), 0, 100);
    return Math.round(((c - 50) / 50) * 42); // -42..+42 UCI contempt
  }

  const STYLE_TRAIT_KEYS = [
    'aggression',
    'tradeRate',
    'sharpness',
    'bishopAffinity',
    'castleUrgency',
    'volatility',
    'endgameKing',
    'endgameSkill',
    'fightingSpirit',
    'contempt',
    'prophylaxis',
    'pawnDiscipline',
    'sacrificeRate'
  ];

  const AGGRESSIVE_OPENING_RE =
    /gambit|sicilian|king'?s indian|benoni|benko|budapest|dutch|alekhine|scandinavian|vienna|pirc|modern|latvian|elephant|halloween|fried liver|traxler|smith-morra|evans|albin|gr[uü]nfeld|bird|polish|sokolsky|dragon|najdorf|winawer|sveshnikov/i;

  function classifyOpeningBucket(openingFamily, firstMoveSan = null, variation = '') {
    if (isCountedGambitOpening(openingFamily, firstMoveSan)) return 'aggressive';
    const text = `${openingFamily || ''} ${variation || ''}`.trim();
    if (text && AGGRESSIVE_OPENING_RE.test(text)) return 'aggressive';
    return 'subtle';
  }

  function createStyleCounters() {
    return {
      analyzedGames: 0,
      playerMovesTotal: 0,
      checkMoves: 0,
      attackTerritoryMoves: 0,
      captureMoves: 0,
      equalTradeMoves: 0,
      unequalMaterialSwings: 0,
      earlyQueenlessGames: 0,
      flankPawnPushes: 0,
      earlyQueenMoves: 0,
      oppositeCastleGames: 0,
      nTakesB: 0,
      bTakesN: 0,
      minorEndDiffSum: 0,
      castleKingside: 0,
      castleQueenside: 0,
      castleMoveSum: 0,
      castledGamesCount: 0,
      shortDecisiveGames: 0,
      fastTimeControlGames: 0,
      queenlessPlayerMoves: 0,
      queenlessKingAdvanceMoves: 0,
      drawGames: 0,
      endgameGames: 0,
      endgameWins: 0,
      endgameLosses: 0,
      fightingComebacks: 0,
      quickLosses: 0,
      prophylaxisMoves: 0,
      pawnDefectCreations: 0,
      sacrificeScoreSum: 0,
      gambitGames: 0
    };
  }

  function computeStyleTraitsFromCounters(c, hasGambitPref = false) {
    const games = Math.max(1, c.analyzedGames);
    const moves = Math.max(1, c.playerMovesTotal);

    const checkRate = c.checkMoves / moves;
    const territoryRate = c.attackTerritoryMoves / moves;
    const captureRate = c.captureMoves / moves;
    const aggression = clamp(
      Math.round(
        50 +
          (checkRate - 0.045) * 420 +
          (territoryRate - 0.28) * 140 +
          (captureRate - 0.185) * 150
      ),
      0,
      100
    );

    const equalTradeRate = c.equalTradeMoves / moves;
    const queenTradeGameRate = c.earlyQueenlessGames / games;
    const tradeRate = clamp(
      Math.round(50 + (equalTradeRate - 0.042) * 520 + (queenTradeGameRate - 0.36) * 65),
      0,
      100
    );

    const gambitRate = c.gambitGames / games;
    const gambitSharpBoost = Math.round(gambitRate * 28 + (hasGambitPref ? 6 : 0));
    const flankRate = c.flankPawnPushes / moves;
    const earlyQRate = c.earlyQueenMoves / games;
    const oppCastleRate = c.oppositeCastleGames / games;
    const sharpness = clamp(
      Math.round(
        50 +
          (flankRate - 0.055) * 380 +
          (earlyQRate - 0.65) * 18 +
          (oppCastleRate - 0.08) * 120 +
          gambitSharpBoost
      ),
      0,
      100
    );

    const minorTrades = c.nTakesB + c.bTakesN;
    const tradeRatioBias = minorTrades > 0 ? (c.nTakesB - c.bTakesN) / minorTrades : 0;
    const avgMinorDiff = c.minorEndDiffSum / games;
    const bishopAffinity = clamp(
      Math.round(50 + tradeRatioBias * 28 + avgMinorDiff * 14),
      0,
      100
    );

    const castleRate = c.castledGamesCount / games;
    const avgCastleMove = c.castledGamesCount > 0 ? c.castleMoveSum / c.castledGamesCount : 13;
    const castleUrgency = clamp(
      Math.round(35 + castleRate * 48 + (10.5 - avgCastleMove) * 5.5),
      0,
      100
    );

    const shortDecisiveRate = c.shortDecisiveGames / games;
    const fastTcRate = c.fastTimeControlGames / games;
    const swingRate = c.unequalMaterialSwings / moves;
    const volatility = clamp(
      Math.round(
        45 +
          (shortDecisiveRate - 0.32) * 65 +
          (fastTcRate - 0.4) * 22 +
          (swingRate - 0.12) * 180
      ),
      0,
      100
    );

    const kingActRate =
      c.queenlessPlayerMoves >= 10 ? c.queenlessKingAdvanceMoves / c.queenlessPlayerMoves : 0.11;
    const endgameKing = clamp(Math.round(50 + (kingActRate - 0.11) * 280), 0, 100);

    const egScoreRate = c.endgameGames >= 5 ? (c.endgameWins - c.endgameLosses) / c.endgameGames : 0;
    const endgameSkill = clamp(
      Math.round(50 + egScoreRate * 38 + (endgameKing - 50) * 0.25),
      0,
      100
    );

    const comebackRate = c.fightingComebacks / games;
    const quickLossRate = c.quickLosses / games;
    const fightingSpirit = clamp(
      Math.round(52 + (comebackRate - 0.14) * 110 - (quickLossRate - 0.18) * 75),
      0,
      100
    );

    const drawRate = c.drawGames / games;
    const contempt = clamp(
      Math.round(58 - (drawRate - 0.06) * 210 + (aggression - 50) * 0.18),
      0,
      100
    );

    const prophRate = c.prophylaxisMoves / moves;
    const prophylaxis = clamp(Math.round(50 + (prophRate - 0.042) * 520), 0, 100);

    const defectRate = c.pawnDefectCreations / moves;
    const pawnDiscipline = clamp(
      Math.round(58 - (defectRate - 0.035) * 420 - (sharpness - 50) * 0.15),
      0,
      100
    );

    const avgSacPerGame = c.sacrificeScoreSum / games;
    const gambitSacBoost = Math.round(gambitRate * 32 + (hasGambitPref ? 8 : 0));
    const sacrificeRate = clamp(
      Math.round(50 + (avgSacPerGame - 0.18) * 115 + gambitSacBoost),
      0,
      100
    );

    return {
      aggression,
      tradeRate,
      sharpness,
      bishopAffinity,
      castleUrgency,
      volatility,
      endgameKing,
      endgameSkill,
      fightingSpirit,
      contempt,
      prophylaxis,
      pawnDiscipline,
      sacrificeRate,
      castleKingsidePct: Math.round((c.castleKingside / games) * 100),
      castleQueensidePct: Math.round((c.castleQueenside / games) * 100)
    };
  }

  function isMaiaEligibleElo(elo) {
    const n = parseInt(elo, 10);
    return Number.isFinite(n) && n >= 1100 && n <= 2100;
  }

  function parseIntOr(val, fallback) {
    if (val === null || val === undefined || val === '') return fallback;
    const n = parseInt(val, 10);
    return Number.isFinite(n) ? n : fallback;
  }

  function normalizeBotFields(bot) {
    const src = bot && typeof bot === 'object' ? bot : {};
    const resolvedElo = clamp(parseIntOr(src.elo, 1500), 750, 2750);
    const requestedEngine = src.moveEngine === 'maia-stockfish' ? 'maia-stockfish' : 'stockfish';
    const base = Object.assign(
      {
        elo: 1500,
        moveEngine: 'stockfish',
        aggression: 50,
        tradeRate: 50,
        sharpness: 50,
        bishopAffinity: 50,
        castleUrgency: 60,
        volatility: 45,
        endgameKing: 55,
        endgameSkill: 55,
        fightingSpirit: 55,
        contempt: 50,
        prophylaxis: 50,
        pawnDiscipline: 55,
        sacrificeRate: 50,
        pieceHeatmap: null,
        openingHeatmaps: null,
        castleKingsidePct: 65,
        castleQueensidePct: 10,
        gamesAnalyzed: 0,
        preferredOpeningGamesCount: 0,
        whiteGames: 0,
        blackGames: 0,
        bookPositionsCount: 0,
        favoriteWhite: [],
        favoriteBlack: [],
        book: {},
        openingPrefs: null,
        styleWeightMode: 'overall',
        openingBuckets: null
      },
      src,
      {
        elo: resolvedElo,
        moveEngine:
          requestedEngine === 'maia-stockfish' && isMaiaEligibleElo(resolvedElo)
            ? 'maia-stockfish'
            : 'stockfish',
        styleWeightMode: src.styleWeightMode === 'split' ? 'split' : 'overall',
        aggression: clamp(parseIntOr(src.aggression, 50), 0, 100),
        tradeRate: clamp(parseIntOr(src.tradeRate, 50), 0, 100),
        sharpness: clamp(parseIntOr(src.sharpness, 50), 0, 100),
        bishopAffinity: clamp(parseIntOr(src.bishopAffinity, 50), 0, 100),
        castleUrgency: clamp(parseIntOr(src.castleUrgency, 60), 0, 100),
        volatility: clamp(parseIntOr(src.volatility, 45), 0, 100),
        endgameKing: clamp(parseIntOr(src.endgameKing, 55), 0, 100),
        endgameSkill: clamp(parseIntOr(src.endgameSkill, 55), 0, 100),
        fightingSpirit: clamp(parseIntOr(src.fightingSpirit, 55), 0, 100),
        contempt: clamp(parseIntOr(src.contempt, 50), 0, 100),
        prophylaxis: clamp(parseIntOr(src.prophylaxis, 50), 0, 100),
        pawnDiscipline: clamp(parseIntOr(src.pawnDiscipline, 55), 0, 100),
        sacrificeRate: clamp(parseIntOr(src.sacrificeRate, 50), 0, 100),
        openingPrefs: normalizeOpeningPrefs(src.openingPrefs)
      }
    );

    const normalizeBucket = (rawBucket) => {
      const out = {
        games: Math.max(0, parseInt((rawBucket && rawBucket.games) || 0, 10) || 0)
      };
      for (const k of STYLE_TRAIT_KEYS) {
        const val = rawBucket && rawBucket[k] !== undefined ? parseInt(rawBucket[k], 10) : base[k];
        out[k] = clamp(Number.isFinite(val) ? val : base[k], 0, 100);
      }
      return out;
    };

    const rawBuckets = (bot && bot.openingBuckets) || {};
    base.openingBuckets = {
      aggressive: normalizeBucket(rawBuckets.aggressive),
      subtle: normalizeBucket(rawBuckets.subtle)
    };
    return base;
  }

  function resolveEffectiveStyleBot(rawBot, openingFamily = null, firstMoveSan = null, variation = '') {
    const bot = normalizeBotFields(rawBot || {});
    if (bot.styleWeightMode !== 'split' || !bot.openingBuckets) {
      return bot;
    }
    const bucketKey = classifyOpeningBucket(openingFamily, firstMoveSan, variation);
    const bucket = bot.openingBuckets[bucketKey];
    if (!bucket) return bot;
    const merged = Object.assign({}, bot);
    for (const k of STYLE_TRAIT_KEYS) {
      if (typeof bucket[k] === 'number') {
        merged[k] = bucket[k];
      }
    }
    merged._activeBucket = bucketKey;
    return merged;
  }

  /**
   * Curated opening repertoire presets for per-color & vs-defense configuration.
   */
  const REPERTOIRE_PRESETS = {
    whitePrimary: [
      { id: '', label: '(Auto / Use Player Book)', short: 'Auto', lines: [] },
      { id: 'italian', label: 'Italian Game (1.e4 e5 2.Nf3 Nc6 3.Bc4)', short: 'Italian', lines: ['e4 e5 Nf3 Nc6 Bc4'] },
      { id: 'ruy_lopez', label: 'Ruy Lopez (1.e4 e5 2.Nf3 Nc6 3.Bb5)', short: 'Ruy Lopez', lines: ['e4 e5 Nf3 Nc6 Bb5'] },
      { id: 'scotch', label: 'Scotch Game (1.e4 e5 2.Nf3 Nc6 3.d4)', short: 'Scotch', lines: ['e4 e5 Nf3 Nc6 d4'] },
      { id: 'vienna', label: 'Vienna Game (1.e4 e5 2.Nc3)', short: 'Vienna', lines: ['e4 e5 Nc3'] },
      { id: 'kings_gambit', label: "King's Gambit (1.e4 e5 2.f4)", short: "King's Gambit", lines: ['e4 e5 f4'] },
      { id: 'queens_gambit', label: "Queen's Gambit (1.d4 d5 2.c4)", short: "Queen's Gambit", lines: ['d4 d5 c4', 'd4 Nf6 c4'] },
      { id: 'london', label: 'London System (1.d4 d5/Nf6 2.Bf4)', short: 'London', lines: ['d4 d5 Bf4', 'd4 Nf6 Bf4', 'd4 d5 Nf3 Nf6 Bf4', 'd4 Nf6 Nf3 d5 Bf4'] },
      { id: 'catalan', label: 'Catalan Opening (1.d4 Nf6 2.c4 e6 3.g3)', short: 'Catalan', lines: ['d4 Nf6 c4 e6 g3', 'd4 d5 c4 e6 g3'] },
      { id: 'english', label: 'English Opening (1.c4)', short: 'English', lines: ['c4 e5 Nc3', 'c4 c5 Nc3', 'c4 Nf6 Nc3'] },
      { id: 'reti', label: 'Réti Opening (1.Nf3)', short: 'Réti', lines: ['Nf3 d5 c4', 'Nf3 Nf6 c4', 'Nf3 d5 g3'] }
    ],
    whiteResponses: {
      vsE5: [
        { id: '', label: '(Use Primary / Auto)', lines: [] },
        { id: 'italian', label: 'Italian Game (2.Nf3 Nc6 3.Bc4)', lines: ['e4 e5 Nf3 Nc6 Bc4'] },
        { id: 'ruy_lopez', label: 'Ruy Lopez (2.Nf3 Nc6 3.Bb5)', lines: ['e4 e5 Nf3 Nc6 Bb5'] },
        { id: 'scotch', label: 'Scotch Game (2.Nf3 Nc6 3.d4)', lines: ['e4 e5 Nf3 Nc6 d4'] },
        { id: 'vienna', label: 'Vienna Game (2.Nc3)', lines: ['e4 e5 Nc3'] },
        { id: 'kings_gambit', label: "King's Gambit (2.f4)", lines: ['e4 e5 f4'] },
        { id: 'bishops_opening', label: "Bishop's Opening (2.Bc4)", lines: ['e4 e5 Bc4'] }
      ],
      vsSicilian: [
        { id: '', label: '(Auto)', lines: [] },
        { id: 'open_sicilian', label: 'Open Sicilian (2.Nf3 & 3.d4)', lines: ['e4 c5 Nf3 d6 d4', 'e4 c5 Nf3 Nc6 d4', 'e4 c5 Nf3 e6 d4'] },
        { id: 'alapin', label: 'Alapin Sicilian (2.c3)', lines: ['e4 c5 c3'] },
        { id: 'closed_sicilian', label: 'Closed Sicilian (2.Nc3 & g3)', lines: ['e4 c5 Nc3 Nc6 g3', 'e4 c5 Nc3 d6 g3', 'e4 c5 Nc3 e6 g3'] },
        { id: 'smith_morra', label: 'Smith-Morra Gambit (2.d4 cxd4 3.c3)', lines: ['e4 c5 d4 cxd4 c3'] },
        { id: 'grand_prix', label: 'Grand Prix Attack (2.Nc3 & 3.f4)', lines: ['e4 c5 Nc3 Nc6 f4', 'e4 c5 Nc3 d6 f4'] },
        { id: 'rossolimo', label: 'Rossolimo / Moscow (3.Bb5)', lines: ['e4 c5 Nf3 Nc6 Bb5', 'e4 c5 Nf3 d6 Bb5+'] }
      ],
      vsFrench: [
        { id: '', label: '(Auto)', lines: [] },
        { id: 'french_advance', label: 'Advance (2.d4 d5 3.e5)', lines: ['e4 e6 d4 d5 e5'] },
        { id: 'french_tarrasch', label: 'Tarrasch (2.d4 d5 3.Nd2)', lines: ['e4 e6 d4 d5 Nd2'] },
        { id: 'french_classical', label: 'Mainline (2.d4 d5 3.Nc3)', lines: ['e4 e6 d4 d5 Nc3'] },
        { id: 'french_exchange', label: 'Exchange (2.d4 d5 3.exd5)', lines: ['e4 e6 d4 d5 exd5'] }
      ],
      vsCaroKann: [
        { id: '', label: '(Auto)', lines: [] },
        { id: 'caro_advance', label: 'Advance (2.d4 d5 3.e5)', lines: ['e4 c6 d4 d5 e5'] },
        { id: 'caro_classical', label: 'Classical / Mainline (2.d4 d5 3.Nc3)', lines: ['e4 c6 d4 d5 Nc3'] },
        { id: 'caro_exchange', label: 'Exchange (2.d4 d5 3.exd5)', lines: ['e4 c6 d4 d5 exd5'] },
        { id: 'caro_fantasy', label: 'Fantasy (2.d4 d5 3.f3)', lines: ['e4 c6 d4 d5 f3'] },
        { id: 'caro_two_knights', label: 'Two Knights (2.Nf3 d5 3.Nc3)', lines: ['e4 c6 Nf3 d5 Nc3'] }
      ],
      vsScandi: [
        { id: '', label: '(Auto)', lines: [] },
        { id: 'scandi_main', label: 'Capture 2.exd5 & 3.Nc3/d4', lines: ['e4 d5 exd5 Qxd5 Nc3', 'e4 d5 exd5 Nf6 d4'] }
      ],
      vsPircModern: [
        { id: '', label: '(Auto)', lines: [] },
        { id: 'pirc_austrian', label: 'Austrian Attack (4.f4)', lines: ['e4 d6 d4 Nf6 Nc3 g6 f4', 'e4 g6 d4 Bg7 Nc3 d6 f4'] },
        { id: 'pirc_classical', label: 'Classical Setup (4.Nf3)', lines: ['e4 d6 d4 Nf6 Nc3 g6 Nf3', 'e4 g6 d4 Bg7 Nc3 d6 Nf3'] },
        { id: 'pirc_150', label: '150 Attack (Be3 + Qd2)', lines: ['e4 d6 d4 Nf6 Nc3 g6 Be3', 'e4 g6 d4 Bg7 Be3 d6'] }
      ],
      vsD5: [
        { id: '', label: '(Use Primary / Auto)', lines: [] },
        { id: 'qg', label: "Queen's Gambit (2.c4)", lines: ['d4 d5 c4'] },
        { id: 'london_d5', label: 'London System (2.Bf4)', lines: ['d4 d5 Bf4', 'd4 d5 Nf3 Nf6 Bf4'] },
        { id: 'colle', label: 'Colle System (2.Nf3 & 3.e3)', lines: ['d4 d5 Nf3 Nf6 e3'] },
        { id: 'jobava', label: 'Jobava London (2.Nc3 & 3.Bf4)', lines: ['d4 d5 Nc3 Nf6 Bf4'] }
      ],
      vsNf6: [
        { id: '', label: '(Use Primary / Auto)', lines: [] },
        { id: 'c4_main', label: 'Mainline 2.c4', lines: ['d4 Nf6 c4'] },
        { id: 'london_nf6', label: 'London System (2.Bf4)', lines: ['d4 Nf6 Bf4', 'd4 Nf6 Nf3 g6 Bf4', 'd4 Nf6 Nf3 e6 Bf4'] },
        { id: 'trompowsky', label: 'Trompowsky Attack (2.Bg5)', lines: ['d4 Nf6 Bg5'] }
      ]
    },
    blackVsE4: [
      { id: '', label: '(Auto / Use Player Book)', short: 'Auto', lines: [] },
      { id: 'sicilian', label: 'Sicilian Defense (1...c5)', short: 'Sicilian', lines: ['e4 c5 Nf3 d6 d4 cxd4 Nxd4 Nf6 Nc3', 'e4 c5 Nf3 Nc6 d4 cxd4 Nxd4', 'e4 c5 Nc3 Nc6'] },
      { id: 'french', label: 'French Defense (1...e6 2...d5)', short: 'French', lines: ['e4 e6 d4 d5', 'e4 e6 Nf3 d5'] },
      { id: 'caro_kann', label: 'Caro-Kann Defense (1...c6 2...d5)', short: 'Caro-Kann', lines: ['e4 c6 d4 d5', 'e4 c6 Nf3 d5'] },
      { id: 'e5_open', label: 'Open Game 1...e5 (2...Nc6 / Petrov)', short: '1...e5', lines: ['e4 e5 Nf3 Nc6', 'e4 e5 Bc4 Nf6', 'e4 e5 Nc3 Nf6'] },
      { id: 'scandinavian', label: 'Scandinavian Defense (1...d5)', short: 'Scandi', lines: ['e4 d5 exd5 Qxd5 Nc3 Qa5', 'e4 d5 exd5 Nf6'] },
      { id: 'pirc_modern', label: 'Pirc / Modern Defense (1...d6 / g6)', short: 'Pirc', lines: ['e4 d6 d4 Nf6 Nc3 g6'] },
      { id: 'alekhine', label: "Alekhine's Defense (1...Nf6)", short: 'Alekhine', lines: ['e4 Nf6 e5 Nd5'] }
    ],
    blackVsD4: [
      { id: '', label: '(Auto / Use Player Book)', short: 'Auto', lines: [] },
      { id: 'qgd', label: "Queen's Gambit Declined (1...d5 2...e6)", short: 'QGD', lines: ['d4 d5 c4 e6', 'd4 d5 Nf3 Nf6 c4 e6', 'c4 e6 Nc3 d5', 'Nf3 d5 c4 e6'] },
      { id: 'slav', label: 'Slav Defense (1...d5 2...c6)', short: 'Slav', lines: ['d4 d5 c4 c6', 'd4 d5 Nf3 Nf6 c4 c6', 'c4 c6 Nf3 d5'] },
      { id: 'kid', label: "King's Indian Defense (1...Nf6 2...g6 3...Bg7)", short: "King's Indian", lines: ['d4 Nf6 c4 g6 Nc3 Bg7 e4 d6', 'd4 Nf6 Nf3 g6 c4 Bg7', 'c4 g6 Nc3 Bg7', 'Nf3 Nf6 c4 g6'] },
      { id: 'nimzo_bogo', label: 'Nimzo-Indian / QID (1...Nf6 2...e6 3...Bb4)', short: 'Nimzo/QID', lines: ['d4 Nf6 c4 e6 Nc3 Bb4', 'd4 Nf6 c4 e6 Nf3 b6', 'Nf3 Nf6 c4 e6'] },
      { id: 'grunfeld', label: 'Grünfeld Defense (1...Nf6 2...g6 3...d5)', short: 'Grünfeld', lines: ['d4 Nf6 c4 g6 Nc3 d5'] },
      { id: 'dutch', label: 'Dutch Defense (1...f5)', short: 'Dutch', lines: ['d4 f5 c4 Nf6 g3 e6', 'c4 f5 Nf3 Nf6', 'Nf3 f5 g3 Nf6'] },
      { id: 'benoni', label: 'Modern Benoni (1...Nf6 2...c5)', short: 'Benoni', lines: ['d4 Nf6 c4 c5 d5 e6'] }
    ]
  };

  const WHITE_RESPONSE_KEYS = ['vsE5', 'vsSicilian', 'vsFrench', 'vsCaroKann', 'vsScandi', 'vsPircModern', 'vsD5', 'vsNf6'];
  const E4_RESPONSE_KEYS = ['vsE5', 'vsSicilian', 'vsFrench', 'vsCaroKann', 'vsScandi', 'vsPircModern'];
  const D4_RESPONSE_KEYS = ['vsD5', 'vsNf6'];

  function validPresetId(list, id) {
    if (!id || typeof id !== 'string') return '';
    return list.some((item) => item.id === id) ? id : '';
  }

  function normalizeOpeningPrefs(raw) {
    const src = raw && typeof raw === 'object' ? raw : {};
    const wrIn = src.whiteResponses && typeof src.whiteResponses === 'object' ? src.whiteResponses : {};
    const whiteResponses = {};
    for (const k of WHITE_RESPONSE_KEYS) {
      whiteResponses[k] = validPresetId(REPERTOIRE_PRESETS.whiteResponses[k], wrIn[k]);
    }
    return {
      whitePrimary: validPresetId(REPERTOIRE_PRESETS.whitePrimary, src.whitePrimary),
      whiteResponses,
      blackVsE4: validPresetId(REPERTOIRE_PRESETS.blackVsE4, src.blackVsE4),
      blackVsD4: validPresetId(REPERTOIRE_PRESETS.blackVsD4, src.blackVsD4),
      boostMode: src.boostMode === 'strict' ? 'strict' : 'high'
    };
  }

  function hasAnyOpeningPref(prefs) {
    const p = normalizeOpeningPrefs(prefs);
    if (p.whitePrimary || p.blackVsE4 || p.blackVsD4) return true;
    for (const k of WHITE_RESPONSE_KEYS) {
      if (p.whiteResponses[k]) return true;
    }
    return false;
  }

  function findPresetLabel(list, id, useShort = true) {
    if (!id) return '';
    const hit = list.find((x) => x.id === id);
    return hit ? (useShort && hit.short ? hit.short : hit.label) : '';
  }

  function summarizeOpeningPrefs(prefs) {
    const p = normalizeOpeningPrefs(prefs);
    const whiteParts = [];
    if (p.whitePrimary) whiteParts.push(findPresetLabel(REPERTOIRE_PRESETS.whitePrimary, p.whitePrimary, true));
    let wrCount = 0;
    for (const k of WHITE_RESPONSE_KEYS) {
      if (p.whiteResponses[k]) wrCount++;
    }
    if (wrCount > 0) whiteParts.push(`${wrCount} vs Black`);

    const blackParts = [];
    if (p.blackVsE4) blackParts.push(findPresetLabel(REPERTOIRE_PRESETS.blackVsE4, p.blackVsE4, true));
    if (p.blackVsD4) blackParts.push(findPresetLabel(REPERTOIRE_PRESETS.blackVsD4, p.blackVsD4, true));

    const segs = [];
    if (whiteParts.length > 0) segs.push('W: ' + whiteParts.join(' + '));
    if (blackParts.length > 0) segs.push('B: ' + blackParts.join(' / '));
    if (segs.length === 0) return 'Natural (no override)';
    return segs.join(' | ') + (p.boostMode === 'strict' ? ' [Strict]' : '');
  }

  const prefMapCache = new Map();

  function addPresetLinesToMap(map, lines, label, targetColor, minPly, soft, overrideSourceTag) {
    if (!Array.isArray(lines) || lines.length === 0 || !ChessApp.ChessEngine) return;
    const touchedInSlot = new Set();
    for (const lineStr of lines) {
      const tokens = String(lineStr).trim().split(/\s+/).filter(Boolean);
      if (tokens.length === 0) continue;
      const eng = new ChessApp.ChessEngine();
      for (let ply = 0; ply < tokens.length; ply++) {
        const turnColor = ply % 2 === 0 ? 'w' : 'b';
        const key = posKey3FromFen(eng.getFEN());
        const mv = eng.makeMove(tokens[ply]);
        if (!mv) break;
        if (turnColor === targetColor && ply >= minPly) {
          let list = map.get(key);
          if (overrideSourceTag && !touchedInSlot.has(key) && list) {
            list = list.filter((e) => e.sourceTag !== overrideSourceTag);
            map.set(key, list);
          }
          touchedInSlot.add(key);
          if (!list) {
            list = [];
            map.set(key, list);
          }
          if (!list.some((e) => e.uci === mv.uci)) {
            list.push({
              uci: mv.uci,
              san: mv.san,
              label,
              soft: !!soft,
              ply,
              sourceTag: overrideSourceTag || 'slot'
            });
          }
        }
      }
    }
  }

  function getPreferredMovesMap(prefs) {
    const p = normalizeOpeningPrefs(prefs);
    const cacheKey = JSON.stringify(p);
    if (prefMapCache.has(cacheKey)) return prefMapCache.get(cacheKey);

    const map = new Map();

    // 1. White Primary Opening (plies 0, 2, 4...)
    if (p.whitePrimary) {
      const opt = REPERTOIRE_PRESETS.whitePrimary.find((x) => x.id === p.whitePrimary);
      if (opt) addPresetLinesToMap(map, opt.lines, opt.short || opt.label, 'w', 0, false, 'whitePrimary');
    } else {
      // Soft ply-0 nudge only if responses were configured cleanly without a primary override
      const hasE4Resp = E4_RESPONSE_KEYS.some((k) => !!p.whiteResponses[k]);
      const hasD4Resp = D4_RESPONSE_KEYS.some((k) => !!p.whiteResponses[k]);
      if (hasE4Resp && !hasD4Resp) {
        addPresetLinesToMap(map, ['e4'], '1.e4 setup', 'w', 0, true, 'softPrimary');
      } else if (hasD4Resp && !hasE4Resp) {
        addPresetLinesToMap(map, ['d4'], '1.d4 setup', 'w', 0, true, 'softPrimary');
      } else if (hasE4Resp && hasD4Resp) {
        addPresetLinesToMap(map, ['e4'], '1.e4 setup', 'w', 0, true, 'softPrimary');
        addPresetLinesToMap(map, ['d4'], '1.d4 setup', 'w', 0, true, 'softPrimary');
      }
    }

    // 2. White Responses vs Specific Black Defenses (strictly ply >= 2, never altering Move 1)
    for (const k of WHITE_RESPONSE_KEYS) {
      const id = p.whiteResponses[k];
      if (!id) continue;
      const opt = REPERTOIRE_PRESETS.whiteResponses[k].find((x) => x.id === id);
      if (opt) addPresetLinesToMap(map, opt.lines, opt.label, 'w', 2, false, 'whitePrimary');
    }

    // 3. Black vs 1.e4 & Black vs 1.d4/c4/Nf3
    if (p.blackVsE4) {
      const opt = REPERTOIRE_PRESETS.blackVsE4.find((x) => x.id === p.blackVsE4);
      if (opt) addPresetLinesToMap(map, opt.lines, opt.short || opt.label, 'b', 1, false, 'blackVsE4');
    }
    if (p.blackVsD4) {
      const opt = REPERTOIRE_PRESETS.blackVsD4.find((x) => x.id === p.blackVsD4);
      if (opt) addPresetLinesToMap(map, opt.lines, opt.short || opt.label, 'b', 1, false, 'blackVsD4');
    }

    if (prefMapCache.size > 40) prefMapCache.clear();
    prefMapCache.set(cacheKey, map);
    return map;
  }

  function getBotPrefMap(bot) {
    if (!bot || !hasAnyOpeningPref(bot.openingPrefs)) return new Map();
    return getPreferredMovesMap(bot.openingPrefs);
  }

  function gameMatchesOpeningPrefs(parsedMoves, trackColor, prefs) {
    if (!Array.isArray(parsedMoves) || parsedMoves.length < 2 || !hasAnyOpeningPref(prefs)) {
      return false;
    }
    const p = normalizeOpeningPrefs(prefs);
    const prefMap = getPreferredMovesMap(p);
    if (prefMap.size === 0 || !ChessApp.ChessEngine) return false;

    const eng = new ChessApp.ChessEngine();
    const maxPlies = Math.min(parsedMoves.length, 10);
    let whiteDeepHit = false;
    let whitePly0Hit = false;
    let blackHit = false;

    for (let ply = 0; ply < maxPlies; ply++) {
      const turn = ply % 2 === 0 ? 'w' : 'b';
      const key = posKey3FromFen(eng.getFEN());
      const mv = eng.makeMove(parsedMoves[ply].san);
      if (!mv) break;

      const cands = prefMap.get(key);
      if (!cands || cands.length === 0) continue;

      if (turn === 'w' && (trackColor === 'w' || trackColor === 'both')) {
        const hit = cands.find((c) => !c.soft && c.uci === mv.uci);
        if (hit) {
          if (ply >= 2) whiteDeepHit = true;
          else whitePly0Hit = true;
        }
      } else if (turn === 'b' && (trackColor === 'b' || trackColor === 'both')) {
        const hit = cands.find((c) => !c.soft && c.uci === mv.uci);
        if (hit) blackHit = true;
      }
    }

    if (whiteDeepHit || blackHit) return true;
    // Allow move-1 primary matches when Black deviated early (e.g. 1.c4 or 1.e4 vs uncommon reply)
    if (whitePly0Hit && p.whitePrimary) return true;
    return false;
  }

  function extractHeader(pgn, tag) {
    const re = new RegExp(`\\[\\s*${tag}\\s+"([^"]*)"\\s*\\]`, 'i');
    const m = pgn.match(re);
    return m ? m[1].trim() : '';
  }

  function splitMultiGamePgn(rawText) {
    if (!rawText || !rawText.trim()) return [];
    const normalized = rawText.replace(/\r\n/g, '\n').trim();
    return normalized
      .split(/\n(?=\[\s*Event\b)/i)
      .map((s) => s.trim())
      .filter(Boolean);
  }

  function parseClockSeconds(clkStr) {
    if (!clkStr) return null;
    const parts = clkStr.trim().split(':').map((x) => parseFloat(x));
    if (parts.some((n) => Number.isNaN(n))) return null;
    if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
    if (parts.length === 2) return parts[0] * 60 + parts[1];
    if (parts.length === 1) return parts[0];
    return null;
  }

  function parseTimeControlParts(tcStr) {
    if (!tcStr || tcStr === '-' || tcStr.includes('/')) return null;
    const m = tcStr.match(/^(\d+)(?:\+(\d+))?/);
    if (!m) return null;
    return {
      base: parseInt(m[1], 10),
      inc: m[2] ? parseInt(m[2], 10) : 0
    };
  }

  function parsePgnMovesWithClocks(pgn) {
    let body = pgn
      .replace(/\[[^\]]*\]/g, ' ')
      .replace(/;[^\n]*/g, ' ');

    // Strip parenthesized side variations iteratively
    let prev;
    do {
      prev = body;
      body = body.replace(/\([^()]*\)/g, ' ');
    } while (body !== prev);

    body = body.replace(/\$\d+/g, ' ');

    // Tokenize keeping {...} comment blocks intact so we can attach [%clk ...] to the preceding move
    const tokenRegex = /\{[^}]*\}|\S+/g;
    const out = [];
    let match;

    while ((match = tokenRegex.exec(body)) !== null) {
      let tok = match[0];
      if (tok.startsWith('{')) {
        const clkMatch = tok.match(/\[%clk\s+([0-9:.]+)\]/);
        if (clkMatch && out.length > 0 && out[out.length - 1].clk === null) {
          out[out.length - 1].clk = parseClockSeconds(clkMatch[1]);
        }
        continue;
      }

      if (tok === '1-0' || tok === '0-1' || tok === '1/2-1/2' || tok === '*') break;
      tok = tok.replace(/^\d+\.+/, '');
      if (!tok) continue;
      if (tok === '1-0' || tok === '0-1' || tok === '1/2-1/2' || tok === '*') break;
      tok = tok.replace(/[!?]+$/g, '');
      if (tok) {
        out.push({ san: tok, clk: null });
      }
    }

    return out;
  }

  function sleepWithAbort(ms, signal) {
    return new Promise((resolve, reject) => {
      if (signal && signal.aborted) {
        reject(new DOMException('Aborted', 'AbortError'));
        return;
      }
      const timer = setTimeout(() => {
        if (signal) signal.removeEventListener('abort', onAbort);
        resolve();
      }, ms);
      function onAbort() {
        clearTimeout(timer);
        reject(new DOMException('Aborted', 'AbortError'));
      }
      if (signal) signal.addEventListener('abort', onAbort, { once: true });
    });
  }

  function parseRetryAfterMs(headerVal, defaultMs) {
    if (!headerVal) return defaultMs;
    const secs = Number(headerVal);
    if (!Number.isNaN(secs) && secs >= 0) {
      return Math.max(1000, Math.min(90000, secs * 1000));
    }
    const dateMs = Date.parse(headerVal);
    if (!Number.isNaN(dateMs)) {
      return Math.max(1000, Math.min(90000, dateMs - Date.now()));
    }
    return defaultMs;
  }

  async function fetchWithRetry(url, fetchOptions = {}, retryOpts = {}) {
    const {
      onProgress = null,
      label = 'API',
      signal = null,
      maxRetries = 4,
      baseBackoffMs = 5000
    } = retryOpts;

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      if (signal && signal.aborted) {
        throw new DOMException('Request cancelled.', 'AbortError');
      }

      let resp;
      const reqAbort = new AbortController();
      const timeoutId = setTimeout(() => reqAbort.abort(), 15000);
      const onOuterAbort = () => reqAbort.abort();
      if (signal) signal.addEventListener('abort', onOuterAbort, { once: true });
      try {
        resp = await fetch(url, { ...fetchOptions, signal: reqAbort.signal });
      } catch (err) {
        if (signal && signal.aborted) throw new DOMException('Request cancelled.', 'AbortError');
        if (attempt < maxRetries) {
          const waitMs = Math.min(30000, baseBackoffMs * Math.pow(2, attempt));
          if (onProgress) {
            onProgress(`Network hiccup reaching ${label} — retrying in ${Math.ceil(waitMs / 1000)}s…`);
          }
          await sleepWithAbort(waitMs, signal);
          continue;
        }
        throw new Error(`Network error reaching ${label}. Check your internet connection.`);
      } finally {
        clearTimeout(timeoutId);
        if (signal) signal.removeEventListener('abort', onOuterAbort);
      }

      if (resp.status === 429 || resp.status === 502 || resp.status === 503) {
        if (attempt >= maxRetries) {
          if (resp.status === 429) {
            throw new Error(`${label} rate limit (429) reached after ${maxRetries + 1} attempts. Please wait a minute and try again.`);
          }
          throw new Error(`${label} temporarily unavailable (HTTP ${resp.status}).`);
        }
        const fallbackWait = Math.min(65000, baseBackoffMs * Math.pow(2, attempt) + Math.round(Math.random() * 1000));
        const waitMs = parseRetryAfterMs(resp.headers && resp.headers.get('Retry-After'), fallbackWait);
        let remaining = Math.ceil(waitMs / 1000);
        while (remaining > 0) {
          if (onProgress) {
            const reason = resp.status === 429 ? 'Rate limited (429)' : `Server busy (${resp.status})`;
            onProgress(`${reason} by ${label} — waiting ${remaining}s before retry (${attempt + 1}/${maxRetries})…`);
          }
          const step = Math.min(1000, remaining * 1000);
          await sleepWithAbort(step, signal);
          remaining -= 1;
        }
        continue;
      }

      return resp;
    }
    throw new Error(`Failed to reach ${label}.`);
  }

  async function readStreamingText(resp, onProgress, label, signal, maxBytes = 20 * 1024 * 1024) {
    if (!resp.body || typeof resp.body.getReader !== 'function') {
      const txt = await resp.text();
      return txt.length > maxBytes ? txt.slice(0, maxBytes) : txt;
    }
    const reader = resp.body.getReader();
    const decoder = new TextDecoder();
    const chunks = [];
    let gameCount = 0;
    let totalBytes = 0;
    let lastReport = 0;
    let prevTail = '';

    while (true) {
      if (signal && signal.aborted) {
        try { await reader.cancel(); } catch (_) {}
        throw new DOMException('Request cancelled.', 'AbortError');
      }
      const { done, value } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      const chunkText = decoder.decode(value, { stream: true });
      chunks.push(chunkText);
      const scanText = prevTail + chunkText;
      const matches = scanText.match(/\[Event "/g);
      if (matches) gameCount += matches.length;
      prevTail = chunkText.slice(-10);
      if (onProgress && gameCount - lastReport >= 15) {
        lastReport = gameCount;
        onProgress(`Downloading ${label}… ${gameCount} games received`);
      }
      if (totalBytes >= maxBytes || gameCount >= 3000) {
        try { await reader.cancel(); } catch (_) {}
        if (onProgress) {
          onProgress(`Reached safety limit (${gameCount} games) — processing…`);
        }
        break;
      }
    }
    const tail = decoder.decode();
    if (tail) chunks.push(tail);
    return chunks.join('');
  }

  async function fetchLichessPgn(
    username,
    maxGames = 130,
    timeFormat = 'all',
    onProgress,
    openingPrefs = null,
    options = {}
  ) {
    const clean = (username || '').trim();
    if (!clean) throw new Error('Please enter a Lichess username.');

    const { sinceMs = null, untilMs = null, includeEvals = false, signal = null } = options || {};
    const fetchAllInRange = maxGames === 0 || maxGames === 'all' || maxGames === null;

    const perfParam =
      timeFormat && timeFormat !== 'all' ? timeFormat : 'bullet,blitz,rapid,classical';
    const hasPrefs = hasAnyOpeningPref(openingPrefs);
    const fetchMax = fetchAllInRange
      ? null
      : hasPrefs
      ? Math.min(1200, Math.round(maxGames * 2.5))
      : maxGames;

    if (onProgress) {
      const label = timeFormat === 'all' ? 'all formats' : timeFormat;
      onProgress(
        fetchAllInRange
          ? `Fetching all ${clean}'s ${label} games in selected range from Lichess…`
          : hasPrefs
          ? `Fetching ${fetchMax} ${clean} ${label} games on Lichess to target preferred openings…`
          : `Fetching ${clean}'s ${label} games from Lichess…`
      );
    }

    const params = new URLSearchParams({
      clocks: 'true',
      evals: includeEvals ? 'true' : 'false',
      opening: 'true',
      perfType: perfParam
    });
    if (fetchMax) params.set('max', String(fetchMax));
    if (typeof sinceMs === 'number' && sinceMs > 0) params.set('since', String(Math.floor(sinceMs)));
    if (typeof untilMs === 'number' && untilMs > 0) params.set('until', String(Math.floor(untilMs)));

    const url = `https://lichess.org/api/games/user/${encodeURIComponent(clean)}?${params.toString()}`;

    const resp = await fetchWithRetry(
      url,
      { headers: { Accept: 'application/x-chess-pgn' } },
      { onProgress, label: 'Lichess API', signal, maxRetries: 3, baseBackoffMs: 60000 }
    );

    if (resp.status === 404) throw new Error(`Lichess player "${clean}" was not found.`);
    if (!resp.ok) throw new Error(`Lichess API returned status ${resp.status}.`);

    const text = await readStreamingText(resp, onProgress, 'Lichess games', signal);
    if (!text || !text.trim()) {
      throw new Error(
        `No public ${timeFormat === 'all' ? 'standard' : timeFormat} games found for "${clean}" on Lichess in that time range.`
      );
    }
    return { pgnText: text, resolvedUsername: clean, source: 'lichess' };
  }

  function matchesChessComTimeClass(timeClass, timeFormat) {
    if (!timeFormat || timeFormat === 'all') return true;
    const allowed = timeFormat.split(',');
    if (timeClass === 'daily' && allowed.includes('classical')) return true;
    return allowed.includes(timeClass);
  }

  function parseChessComArchiveMonthRange(archiveUrl) {
    const m = /\/games\/(\d{4})\/(\d{2})$/.exec(archiveUrl || '');
    if (!m) return null;
    const year = parseInt(m[1], 10);
    const month = parseInt(m[2], 10);
    const startMs = Date.UTC(year, month - 1, 1, 0, 0, 0, 0);
    const endMs = Date.UTC(year, month, 1, 0, 0, 0, 0) - 1;
    return { year, month, startMs, endMs };
  }

  async function fetchChessComPgn(
    username,
    maxGames = 130,
    timeFormat = 'all',
    onProgress,
    openingPrefs = null,
    options = {}
  ) {
    const clean = (username || '').trim();
    if (!clean) throw new Error('Please enter a Chess.com username.');

    const { sinceMs = null, untilMs = null, signal = null } = options || {};
    const fetchAllInRange = maxGames === 0 || maxGames === 'all' || maxGames === null;

    const hasPrefs = hasAnyOpeningPref(openingPrefs);
    const fetchMax = fetchAllInRange
      ? Infinity
      : hasPrefs
      ? Math.min(1500, Math.round(maxGames * 3))
      : maxGames;

    if (onProgress) onProgress(`Looking up ${clean}'s archives on Chess.com…`);
    const archivesUrl = `https://api.chess.com/pub/player/${encodeURIComponent(
      clean.toLowerCase()
    )}/games/archives`;

    const archResp = await fetchWithRetry(
      archivesUrl,
      {},
      { onProgress, label: 'Chess.com API', signal, maxRetries: 4, baseBackoffMs: 4000 }
    );

    if (archResp.status === 404) throw new Error(`Chess.com player "${clean}" was not found.`);
    if (!archResp.ok) throw new Error(`Chess.com API returned status ${archResp.status}.`);

    const archData = await archResp.json();
    let archives = Array.isArray(archData.archives) ? archData.archives.slice().reverse() : [];
    if (archives.length === 0) {
      throw new Error(`No public game archives found for "${clean}" on Chess.com.`);
    }

    if (sinceMs || untilMs) {
      archives = archives.filter((archUrl) => {
        const range = parseChessComArchiveMonthRange(archUrl);
        if (!range) return true;
        if (sinceMs && range.endMs < sinceMs) return false;
        if (untilMs && range.startMs > untilMs) return false;
        return true;
      });
      if (archives.length === 0) {
        throw new Error(`No Chess.com game archives found for "${clean}" in the selected date range.`);
      }
    }

    const pgns = [];
    let maxMonths = archives.length;
    if (!fetchAllInRange) {
      const baseMonths = maxGames >= 500 ? 18 : maxGames >= 250 ? 9 : 4;
      maxMonths = Math.min(archives.length, hasPrefs ? Math.min(24, baseMonths * 2 + 2) : baseMonths);
    }

    const paceDelayMs = maxMonths > 6 ? 350 : 200;

    for (let i = 0; i < maxMonths && pgns.length < fetchMax; i++) {
      if (signal && signal.aborted) {
        throw new DOMException('Request cancelled.', 'AbortError');
      }
      if (onProgress) {
        onProgress(
          hasPrefs
            ? `Scanning Chess.com archive ${i + 1}/${maxMonths} (${pgns.length} candidate games)…`
            : `Downloading Chess.com archive ${i + 1}/${maxMonths} (${pgns.length} games)…`
        );
      }

      const mResp = await fetchWithRetry(
        archives[i],
        {},
        { onProgress, label: 'Chess.com archive', signal, maxRetries: 4, baseBackoffMs: 4000 }
      );

      if (mResp.ok) {
        const mData = await mResp.json();
        const games = Array.isArray(mData.games) ? mData.games.slice().reverse() : [];
        for (const g of games) {
          const endMs = typeof g.end_time === 'number' ? g.end_time * 1000 : null;
          if (sinceMs && endMs && endMs < sinceMs) continue;
          if (untilMs && endMs && endMs > untilMs) continue;
          if (
            g.rules === 'chess' &&
            matchesChessComTimeClass(g.time_class, timeFormat) &&
            typeof g.pgn === 'string' &&
            g.pgn.trim()
          ) {
            pgns.push(g.pgn.trim());
            if (pgns.length >= fetchMax) break;
          }
        }
      }

      if (i + 1 < maxMonths && pgns.length < fetchMax) {
        await sleepWithAbort(paceDelayMs, signal);
      }
    }

    if (pgns.length === 0) {
      throw new Error(
        `No ${timeFormat === 'all' ? 'standard' : timeFormat} chess games found for "${clean}" in the selected range.`
      );
    }

    return { pgnText: pgns.join('\n\n'), resolvedUsername: clean, source: 'chesscom' };
  }

  function summarizePlayers(pgnText, limit = 15) {
    if (!pgnText || !pgnText.trim()) return { totalGames: 0, players: [] };
    const counts = new Map();
    const tagRe = /\[\s*(White|Black)\s+"([^"]*)"\s*\]/gi;
    let whiteCount = 0;
    let blackCount = 0;
    let match;
    while ((match = tagRe.exec(pgnText)) !== null) {
      const side = match[1].toLowerCase() === 'white' ? 'w' : 'b';
      if (side === 'w') whiteCount++;
      else blackCount++;
      const name = match[2].trim();
      if (!name || name === '?' || name.toLowerCase() === 'anonymous') continue;
      let entry = counts.get(name);
      if (!entry) {
        entry = { name, total: 0, white: 0, black: 0 };
        counts.set(name, entry);
      }
      entry.total++;
      if (side === 'w') entry.white++;
      else entry.black++;
    }
    const eventMatches = pgnText.match(/^\[\s*Event\b/gim);
    const totalGames = eventMatches ? eventMatches.length : Math.max(whiteCount, blackCount);
    const players = Array.from(counts.values())
      .sort((a, b) => b.total - a.total || a.name.localeCompare(b.name))
      .slice(0, Math.max(1, limit));
    return { totalGames, players };
  }

  function detectPrimaryPlayer(games) {
    const counts = new Map();
    for (const g of games) {
      for (const tag of ['White', 'Black']) {
        const name = extractHeader(g, tag);
        if (name && name !== '?' && name.toLowerCase() !== 'anonymous') {
          counts.set(name, (counts.get(name) || 0) + 1);
        }
      }
    }
    let bestName = '';
    let bestCount = 0;
    for (const [name, c] of counts.entries()) {
      if (c > bestCount) {
        bestCount = c;
        bestName = name;
      }
    }
    return bestName;
  }

  function getOpeningLookup() {
    if (getOpeningLookup._cache) return getOpeningLookup._cache;
    const map = new Map();
    const catalog = Array.isArray(ChessApp.OPENINGS_CATALOG) ? ChessApp.OPENINGS_CATALOG : [];
    for (const fam of catalog) {
      for (const v of fam.variations) {
        const key = v.pgn.replace(/\d+\.(\.\.)?\s*/g, '').trim().replace(/\s+/g, ' ');
        if (key && !map.has(key)) {
          map.set(key, fam.name);
        }
      }
    }
    getOpeningLookup._cache = map;
    return map;
  }

  function parseBaseTimeSeconds(tcStr) {
    if (!tcStr || tcStr === '-') return 600;
    if (tcStr.includes('/')) return 86400; // Daily / correspondence
    const m = tcStr.match(/^(\d+)(?:\+(\d+))?/);
    if (!m) return 600;
    const base = parseInt(m[1], 10);
    const inc = m[2] ? parseInt(m[2], 10) : 0;
    return base + 40 * inc;
  }

  function classifyTimeControl(tcStr) {
    if (!tcStr || tcStr === '-') return 'unknown';
    if (tcStr.includes('/')) return 'classical';
    const est = parseBaseTimeSeconds(tcStr);
    if (est < 180) return 'bullet';
    if (est < 600) return 'blitz';
    if (est < 1800) return 'rapid';
    return 'classical';
  }

  /**
   * Analyze a collection of PGN games to build Personal Opening Book + all 8 Style Factors.
   * Excludes aborted / early-abandoned games (<10 plies unless ending in actual checkmate '#').
   */
  async function buildBotFromPgn({
    pgnText,
    targetPlayer = '',
    customName = '',
    source = 'pgn',
    maxGames = 160,
    timeFormat = 'all',
    colorFilter = 'both',
    openingPrefs = null,
    moveEngine = 'stockfish',
    onProgress
  }) {
    const rawGamesAll = splitMultiGamePgn(pgnText);
    if (rawGamesAll.length === 0) {
      throw new Error('No valid PGN games found in input.');
    }

    let playerToTrack = (targetPlayer || '').trim();
    if (!playerToTrack) {
      playerToTrack = detectPrimaryPlayer(rawGamesAll);
    }
    const targetLower = playerToTrack.toLowerCase();
    const normalizedColorFilter = colorFilter === 'w' || colorFilter === 'b' ? colorFilter : 'both';
    const normalizedPrefs = normalizeOpeningPrefs(openingPrefs);
    const hasPrefs = hasAnyOpeningPref(normalizedPrefs);
    const analyzeAll = maxGames === 0 || maxGames === 'all' || maxGames === null;
    const targetCap = analyzeAll ? rawGamesAll.length : Math.max(20, parseInt(maxGames, 10) || 160);

    // Pre-scan candidate pool when opening preferences are set so targeted openings fill ~80% of slots first
    let orderedGames = rawGamesAll;
    let preferredOpeningGamesCount = 0;
    const preferredGameSet = new Set();

    if (hasPrefs) {
      const scanCap = Math.min(rawGamesAll.length, 2500);
      if (onProgress) {
        onProgress(`Scanning ${scanCap} games to prioritize preferred openings…`);
        await new Promise((r) => setTimeout(r, 0));
      }
      const preferredBucket = [];
      const generalBucket = [];
      for (let i = 0; i < scanCap; i++) {
        const gPgn = rawGamesAll[i];
        const variant = extractHeader(gPgn, 'Variant');
        if (variant && variant.toLowerCase() !== 'standard') continue;
        const tcHeader = extractHeader(gPgn, 'TimeControl');
        if (timeFormat && timeFormat !== 'all') {
          const tcClass = classifyTimeControl(tcHeader);
          if (tcClass !== 'unknown' && !timeFormat.split(',').includes(tcClass)) continue;
        }
        const whiteName = extractHeader(gPgn, 'White');
        const blackName = extractHeader(gPgn, 'Black');
        let tc = null;
        if (!targetLower) tc = normalizedColorFilter;
        else if (whiteName.toLowerCase() === targetLower || whiteName.toLowerCase().includes(targetLower)) tc = 'w';
        else if (blackName.toLowerCase() === targetLower || blackName.toLowerCase().includes(targetLower)) tc = 'b';
        else continue;
        if (normalizedColorFilter !== 'both' && tc !== normalizedColorFilter) continue;

        const parsedMoves = parsePgnMovesWithClocks(gPgn);
        if (parsedMoves.length < 4) continue;
        if (gameMatchesOpeningPrefs(parsedMoves, tc, normalizedPrefs)) {
          preferredBucket.push(gPgn);
          preferredGameSet.add(gPgn);
        } else {
          generalBucket.push(gPgn);
        }
      }
      const prefQuota = Math.round(targetCap * 0.8);
      const pickedPref = preferredBucket.slice(0, prefQuota);
      const remainingPref = preferredBucket.slice(prefQuota);
      const pickedGeneral = generalBucket.slice(0, Math.max(0, targetCap - pickedPref.length));
      orderedGames = pickedPref.concat(pickedGeneral);
      if (orderedGames.length < targetCap && remainingPref.length > 0) {
        orderedGames = orderedGames.concat(remainingPref.slice(0, targetCap - orderedGames.length));
      }
    }

    const rawGames = orderedGames;

    const bookMap = new Map();
    const openingLookup = getOpeningLookup();
    const whiteOpeningsCount = new Map();
    const blackOpeningsCount = new Map();

    let analyzedGames = 0;
    let skippedShortGames = 0;
    let whiteGames = 0;
    let blackGames = 0;
    let eloSum = 0;
    let eloCount = 0;

    // Raw counters for all 8 style traits
    let playerMovesTotal = 0;
    let checkMoves = 0;
    let attackTerritoryMoves = 0;
    let captureMoves = 0;
    let equalTradeMoves = 0;
    let unequalMaterialSwings = 0;
    let earlyQueenlessGames = 0;

    // Sharpness counters
    let flankPawnPushes = 0;
    let earlyQueenMoves = 0;
    let oppositeCastleGames = 0;

    // Bishop vs Knight counters
    let nTakesB = 0; // Kept bishops, traded knight for opponent bishop
    let bTakesN = 0; // Gave up bishop for opponent knight
    let minorEndDiffSum = 0; // (playerBishops - playerKnights) at middlegame sample

    // Castling urgency & side counters
    let castleKingside = 0;
    let castleQueenside = 0;
    let castleMoveSum = 0;
    let castledGamesCount = 0;

    // Volatility counters
    let shortDecisiveGames = 0;
    let fastTimeControlGames = 0;

    // Endgame King Activity counters
    let queenlessPlayerMoves = 0;
    let queenlessKingAdvanceMoves = 0;

    // Think-time counters (from [%clk] annotations)
    let openTimeSum = 0;
    let openTimeCount = 0;
    let midTimeSum = 0;
    let midTimeCount = 0;

    // Advanced trait counters: Phase Endgame Skill, Fighting Spirit, Contempt, Prophylaxis, Pawn Discipline, Heatmap
    let drawGames = 0;
    let endgameGames = 0;
    let endgameWins = 0;
    let endgameLosses = 0;
    let fightingComebacks = 0;
    let quickLosses = 0;
    let prophylaxisMoves = 0;
    let pawnDefectCreations = 0;
    let sacrificeScoreSum = 0;
    let gambitGames = 0;
    const pieceHeatmap = createEmptyHeatmap();
    const openingHeatmapsMap = new Map();
    const bucketCounters = {
      aggressive: createStyleCounters(),
      subtle: createStyleCounters()
    };
    const snapshotCounters = () => ({
      analyzedGames,
      playerMovesTotal,
      checkMoves,
      attackTerritoryMoves,
      captureMoves,
      equalTradeMoves,
      unequalMaterialSwings,
      earlyQueenlessGames,
      flankPawnPushes,
      earlyQueenMoves,
      oppositeCastleGames,
      nTakesB,
      bTakesN,
      minorEndDiffSum,
      castleKingside,
      castleQueenside,
      castleMoveSum,
      castledGamesCount,
      shortDecisiveGames,
      fastTimeControlGames,
      queenlessPlayerMoves,
      queenlessKingAdvanceMoves,
      drawGames,
      endgameGames,
      endgameWins,
      endgameLosses,
      fightingComebacks,
      quickLosses,
      prophylaxisMoves,
      pawnDefectCreations,
      sacrificeScoreSum,
      gambitGames
    });

    const simEngine = new ChessApp.ChessEngine();
    const maxToProcess = analyzeAll
      ? rawGames.length
      : Math.min(rawGames.length, Math.max(20, parseInt(maxGames, 10) || 160));

    for (let gi = 0; gi < maxToProcess; gi++) {
      if (gi > 0 && gi % 20 === 0) {
        if (onProgress) onProgress(`Analyzing game ${gi} of ${maxToProcess}…`);
        await new Promise((r) => setTimeout(r, 0));
      }

      const gPgn = rawGames[gi];
      const variant = extractHeader(gPgn, 'Variant');
      if (variant && variant.toLowerCase() !== 'standard') continue;
      const customFen = extractHeader(gPgn, 'FEN');
      if (customFen && customFen.trim() !== ChessApp.DEFAULT_FEN) continue;

      const termination = extractHeader(gPgn, 'Termination').toLowerCase();
      if (termination.includes('unterminated')) continue;

      const tcHeader = extractHeader(gPgn, 'TimeControl');
      if (timeFormat && timeFormat !== 'all') {
        const tcClass = classifyTimeControl(tcHeader);
        if (tcClass !== 'unknown' && !timeFormat.split(',').includes(tcClass)) {
          continue;
        }
      }

      const whiteName = extractHeader(gPgn, 'White');
      const blackName = extractHeader(gPgn, 'Black');

      let trackColor = null;
      if (!targetLower) {
        trackColor = normalizedColorFilter;
      } else if (whiteName.toLowerCase() === targetLower) {
        trackColor = 'w';
      } else if (blackName.toLowerCase() === targetLower) {
        trackColor = 'b';
      } else if (whiteName.toLowerCase().includes(targetLower)) {
        trackColor = 'w';
      } else if (blackName.toLowerCase().includes(targetLower)) {
        trackColor = 'b';
      } else {
        continue;
      }
      if (normalizedColorFilter !== 'both' && trackColor !== normalizedColorFilter) {
        continue;
      }

      const parsedMoves = parsePgnMovesWithClocks(gPgn);
      const endsInCheckmate =
        parsedMoves.length > 0 && parsedMoves[parsedMoves.length - 1].san.endsWith('#');

      // Filter out short abandoned/aborted games (< 10 plies = 5 full moves, or < 16 plies if marked abandoned)
      if (!endsInCheckmate) {
        if (parsedMoves.length < 10 || (termination.includes('abandoned') && parsedMoves.length < 16)) {
          skippedShortGames++;
          continue;
        }
      } else if (parsedMoves.length < 4) {
        continue;
      }

      if (hasPrefs && preferredGameSet.has(gPgn)) {
        preferredOpeningGamesCount++;
      }

      // Rating extraction
      if (trackColor === 'w' || trackColor === 'both') {
        const wElo = parseInt(extractHeader(gPgn, 'WhiteElo'), 10);
        if (wElo >= 400 && wElo <= 3300) {
          eloSum += wElo;
          eloCount++;
        }
      }
      if (trackColor === 'b' || trackColor === 'both') {
        const bElo = parseInt(extractHeader(gPgn, 'BlackElo'), 10);
        if (bElo >= 400 && bElo <= 3300) {
          eloSum += bElo;
          eloCount++;
        }
      }

      const tcParts = parseTimeControlParts(tcHeader);
      const prevClk = tcParts ? { w: tcParts.base, b: tcParts.base } : { w: null, b: null };
      const gameSnap = snapshotCounters();
      const tcInc = tcParts ? tcParts.inc : 0;

      const baseTc = parseBaseTimeSeconds(tcHeader);
      if (baseTc <= 180) fastTimeControlGames++;

      const resultHdr = extractHeader(gPgn, 'Result');
      if ((resultHdr === '1-0' || resultHdr === '0-1') && parsedMoves.length <= 50) {
        shortDecisiveGames++;
      }

      simEngine.reset(ChessApp.DEFAULT_FEN);
      const gameHeatmap = createEmptyHeatmap();
      const maxPlies = Math.min(parsedMoves.length, 64);
      const playedSanSeq = [];
      let validPlies = 0;
      let firstQueenlessPly = null;
      let whiteCastleSide = null;
      let blackCastleSide = null;
      let playerCastleMove = null;
      const pendingSacByColor = { w: null, b: null };
      let gameSacrifices = 0;

      for (let ply = 0; ply < maxPlies; ply++) {
        const turnColor = simEngine.turn;
        const isTrackedTurn = trackColor === 'both' || turnColor === trackColor;
        const posKey = ply < 26 && isTrackedTurn ? posKey3FromFen(simEngine.getFEN()) : null;
        const countsBefore = countPiecesOnBoard(simEngine.board);
        const kingSqBefore = isTrackedTurn ? simEngine.findKing(turnColor) : -1;
        const oppColor = turnColor === 'w' ? 'b' : 'w';
        const matDiffBefore =
          isTrackedTurn && ply >= 6 && ply <= 70
            ? materialScoreFor(simEngine.board, turnColor) - materialScoreFor(simEngine.board, oppColor)
            : 0;
        const defectsBefore =
          isTrackedTurn ? countPawnDefects(simEngine.board, turnColor) : 0;

        const moveItem = parsedMoves[ply];
        const moveRec = simEngine.makeMove(moveItem.san);
        if (!moveRec) break;
        validPlies++;
        playedSanSeq.push(moveRec.san);

        if (firstQueenlessPly === null && countPiecesOnBoard(simEngine.board).queens === 0) {
          firstQueenlessPly = validPlies;
        }

        // Resolve any pending sacrifice check for the opponent (works even when trackColor === 'both')
        const oppPendingSac = pendingSacByColor[oppColor];
        if (oppPendingSac) {
          const matDiffNow =
            materialScoreFor(simEngine.board, oppPendingSac.color) -
            materialScoreFor(simEngine.board, oppPendingSac.opp);
          if (matDiffNow <= oppPendingSac.prevDiff - 1) {
            gameSacrifices += oppPendingSac.prevDiff - matDiffNow >= 2 ? 1.5 : 1;
          }
          pendingSacByColor[oppColor] = null;
        }
        if (isTrackedTurn && ply >= 6 && ply <= 70) {
          const placedOnAttacked =
            ChessApp.ChessEngine &&
            ChessApp.ChessEngine.isSquareAttackedOnBoard(simEngine.board, moveRec.to, oppColor);
          if (
            placedOnAttacked &&
            ((moveRec.captured && (PIECE_VAL[moveRec.piece] || 0) > (PIECE_VAL[moveRec.captured] || 0)) ||
              (!moveRec.captured && (PIECE_VAL[moveRec.piece] || 0) >= 3))
          ) {
            pendingSacByColor[turnColor] = { color: turnColor, opp: oppColor, prevDiff: matDiffBefore };
          }
        }

        // Compute think time from [%clk] if available
        let moveSpentSec = null;
        if (moveItem.clk !== null && prevClk[turnColor] !== null) {
          const spent = prevClk[turnColor] - moveItem.clk + tcInc;
          if (spent >= 0 && spent <= 120) {
            moveSpentSec = spent;
          }
          prevClk[turnColor] = moveItem.clk;
        } else if (moveItem.clk !== null) {
          prevClk[turnColor] = moveItem.clk;
        }

        // Track castling sides of both players to detect opposite-side castling games
        if (moveRec.flags.includes('k')) {
          if (turnColor === 'w') whiteCastleSide = 'K';
          else blackCastleSide = 'K';
        } else if (moveRec.flags.includes('q')) {
          if (turnColor === 'w') whiteCastleSide = 'Q';
          else blackCastleSide = 'Q';
        }

        if (isTrackedTurn) {
          const moveNum = Math.floor(ply / 2) + 1;
          if (moveSpentSec !== null) {
            if (moveNum <= 10) {
              openTimeSum += moveSpentSec;
              openTimeCount++;
            } else {
              midTimeSum += moveSpentSec;
              midTimeCount++;
            }
          }

          if (posKey) {
            let entryMap = bookMap.get(posKey);
            if (!entryMap) {
              entryMap = new Map();
              bookMap.set(posKey, entryMap);
            }
            const prev = entryMap.get(moveRec.uci);
            if (prev) {
              prev.c++;
              if (moveSpentSec !== null) {
                prev._tSum = (prev._tSum || 0) + moveSpentSec;
                prev._tCnt = (prev._tCnt || 0) + 1;
              }
            } else {
              entryMap.set(moveRec.uci, {
                uci: moveRec.uci,
                san: moveRec.san,
                c: 1,
                _tSum: moveSpentSec !== null ? moveSpentSec : 0,
                _tCnt: moveSpentSec !== null ? 1 : 0
              });
            }
          }

          playerMovesTotal++;
          recordHeatmapMove(pieceHeatmap, moveRec.piece, moveRec.to, turnColor);
          recordHeatmapMove(gameHeatmap, moveRec.piece, moveRec.to, turnColor);

          if (moveRec.inCheck) checkMoves++;

          // Color-specific prophylaxis signal
          if (!moveRec.captured && !moveRec.inCheck) {
            const pAlg = ChessApp.sqToAlgebraic(moveRec.to);
            const isWhiteProph =
              turnColor === 'w' &&
              ((moveRec.piece === 'p' && (pAlg === 'h3' || pAlg === 'a3')) ||
                (moveRec.piece === 'k' && (pAlg === 'h1' || pAlg === 'g1' || pAlg === 'b1')) ||
                (moveRec.piece === 'r' && (pAlg === 'e1' || pAlg === 'd1')));
            const isBlackProph =
              turnColor === 'b' &&
              ((moveRec.piece === 'p' && (pAlg === 'h6' || pAlg === 'a6')) ||
                (moveRec.piece === 'k' && (pAlg === 'h8' || pAlg === 'g8' || pAlg === 'b8')) ||
                (moveRec.piece === 'r' && (pAlg === 'e8' || pAlg === 'd8')));
            if (isWhiteProph || isBlackProph) {
              prophylaxisMoves++;
            }
          }

          // Pawn structure discipline: only count when a move/capture actually increases own doubled/isolated pawns
          if (moveRec.piece === 'p') {
            const defectsAfter = countPawnDefects(simEngine.board, turnColor);
            if (defectsAfter > defectsBefore) {
              pawnDefectCreations++;
            }
          }

          if (moveRec.flags.includes('k')) {
            castleKingside++;
            if (playerCastleMove === null) playerCastleMove = moveNum;
          } else if (moveRec.flags.includes('q')) {
            castleQueenside++;
            if (playerCastleMove === null) playerCastleMove = moveNum;
          }

          const toRow = Math.floor(moveRec.to / 8);
          const toCol = moveRec.to % 8;
          const inEnemyHalf = turnColor === 'w' ? toRow <= 3 : toRow >= 4;

          if (inEnemyHalf && moveRec.piece !== 'k') {
            attackTerritoryMoves++;
          }

          // Sharpness signals: flank pawn push (a/b/g/h advancing into middlegame) & early queen sortie
          if (moveRec.piece === 'p' && (toCol <= 1 || toCol >= 6) && moveNum <= 24) {
            const advancedRank = turnColor === 'w' ? toRow <= 4 : toRow >= 3;
            if (advancedRank) flankPawnPushes++;
          }
          if (moveRec.piece === 'q' && moveNum <= 9) {
            earlyQueenMoves++;
          }

          // Captures, Trades, Bishop vs Knight, and Material Swings
          if (moveRec.captured) {
            captureMoves++;
            const moverVal = PIECE_VAL[moveRec.piece] || 0;
            const capVal = PIECE_VAL[moveRec.captured] || 0;
            if (moverVal >= 3 && moverVal === capVal) {
              equalTradeMoves++;
              if (moveRec.piece === 'n' && moveRec.captured === 'b') nTakesB++;
              else if (moveRec.piece === 'b' && moveRec.captured === 'n') bTakesN++;
            } else if (moverVal !== capVal) {
              unequalMaterialSwings++;
            }
          }

          // Endgame King Activity (once queens are off the board)
          if (countsBefore.queens === 0) {
            queenlessPlayerMoves++;
            if (moveRec.piece === 'k' && kingSqBefore !== -1) {
              if (centerDistance(moveRec.to) < centerDistance(kingSqBefore)) {
                queenlessKingAdvanceMoves++;
              }
            }
          }
        }
      }

      if (validPlies < 8) continue;
      analyzedGames++;
      if (trackColor === 'w') whiteGames++;
      else if (trackColor === 'b') blackGames++;

      if (playerCastleMove !== null) {
        castledGamesCount++;
        castleMoveSum += playerCastleMove;
      }

      if (whiteCastleSide && blackCastleSide && whiteCastleSide !== blackCastleSide) {
        oppositeCastleGames++;
      }

      const endCounts = countPiecesOnBoard(simEngine.board);
      if (firstQueenlessPly !== null && firstQueenlessPly <= 48) {
        earlyQueenlessGames++;
      }
      if (trackColor === 'w' || trackColor === 'b') {
        minorEndDiffSum += endCounts.bishops[trackColor] - endCounts.knights[trackColor];
      }

      // Track Contempt (draws), Endgame Skill, and Fighting Spirit from result + game length
      const playerWon =
        (trackColor === 'w' && resultHdr === '1-0') ||
        (trackColor === 'b' && resultHdr === '0-1');
      const playerLost =
        (trackColor === 'w' && resultHdr === '0-1') ||
        (trackColor === 'b' && resultHdr === '1-0');

      if (resultHdr === '1/2-1/2') drawGames++;
      if (endCounts.queens === 0 || parsedMoves.length >= 60) {
        endgameGames++;
        if (playerWon) endgameWins++;
        else if (playerLost) endgameLosses++;
      }
      if (playerWon && parsedMoves.length >= 70) fightingComebacks++;
      if (playerLost && parsedMoves.length <= 44) quickLosses++;
      if (gameSacrifices > 0 && (!playerLost || validPlies >= 48)) {
        sacrificeScoreSum += Math.min(gameSacrifices, 3);
      }

      let detectedFam = null;
      for (let len = Math.min(playedSanSeq.length, 16); len >= 2; len--) {
        const key = playedSanSeq.slice(0, len).join(' ');
        if (openingLookup.has(key)) {
          detectedFam = openingLookup.get(key);
          break;
        }
      }
      if (detectedFam) {
        if (isCountedGambitOpening(detectedFam, playedSanSeq[0])) {
          gambitGames++;
        }
        if (trackColor === 'w' || trackColor === 'both') {
          whiteOpeningsCount.set(detectedFam, (whiteOpeningsCount.get(detectedFam) || 0) + 1);
        }
        if (trackColor === 'b' || trackColor === 'both') {
          blackOpeningsCount.set(detectedFam, (blackOpeningsCount.get(detectedFam) || 0) + 1);
        }
        const hmColorLabel = trackColor === 'w' ? 'White' : trackColor === 'b' ? 'Black' : null;
        const opHmKey = hmColorLabel ? `${detectedFam} (${hmColorLabel})` : detectedFam;
        let opHm = openingHeatmapsMap.get(opHmKey);
        if (!opHm) {
          opHm = Object.assign({ games: 0 }, createEmptyHeatmap());
          openingHeatmapsMap.set(opHmKey, opHm);
        }
        opHm.games++;
        for (const pt of ['all', 'n', 'b', 'r', 'q']) {
          for (let sq = 0; sq < 64; sq++) {
            opHm[pt][sq] += gameHeatmap[pt][sq];
          }
        }
      }

      const endSnap = snapshotCounters();
      const gameBucketKey = classifyOpeningBucket(detectedFam, playedSanSeq[0], '');
      const targetBucket = bucketCounters[gameBucketKey];
      for (const k of Object.keys(endSnap)) {
        targetBucket[k] += endSnap[k] - gameSnap[k];
      }
    }

    if (analyzedGames === 0 || playerMovesTotal === 0) {
      throw new Error(
        playerToTrack
          ? `Found 0 non-abandoned standard games matching "${playerToTrack}".`
          : 'Could not parse any valid standard chess games from the provided PGN.'
      );
    }

    const avgElo = eloCount > 0 ? clamp(Math.round(eloSum / eloCount), 750, 2750) : 1500;
    const hasGambitPref =
      normalizedPrefs.whitePrimary === 'kings_gambit' ||
      normalizedPrefs.whiteResponses?.vsE5 === 'kings_gambit' ||
      normalizedPrefs.whiteResponses?.vsSicilian === 'smith_morra';

    const overallTraits = computeStyleTraitsFromCounters(snapshotCounters(), hasGambitPref);
    const {
      aggression,
      tradeRate,
      sharpness,
      bishopAffinity,
      castleUrgency,
      volatility,
      endgameKing,
      endgameSkill,
      fightingSpirit,
      contempt,
      prophylaxis,
      pawnDiscipline,
      sacrificeRate,
      castleKingsidePct,
      castleQueensidePct
    } = overallTraits;

    const buildBucketProfile = (bCounters, isAggressiveBucket) => {
      if (bCounters.analyzedGames >= 3 && bCounters.playerMovesTotal > 0) {
        const t = computeStyleTraitsFromCounters(bCounters, isAggressiveBucket && hasGambitPref);
        return Object.assign({ games: bCounters.analyzedGames }, t);
      }
      return Object.assign({ games: bCounters.analyzedGames }, overallTraits);
    };
    const openingBuckets = {
      aggressive: buildBucketProfile(bucketCounters.aggressive, true),
      subtle: buildBucketProfile(bucketCounters.subtle, false)
    };

    const topN = (map, n = 2) =>
      Array.from(map.entries())
        .sort((a, b) => b[1] - a[1])
        .slice(0, n)
        .map(([name]) => name);

    const bookCap = maxToProcess >= 500 ? 650 : 360;
    const sortedPositions = Array.from(bookMap.entries())
      .map(([posKey, mMap]) => {
        const moves = Array.from(mMap.values())
          .sort((a, b) => b.c - a.c)
          .map((item) => {
            const out = { uci: item.uci, san: item.san, c: item.c };
            if (item._tCnt > 0) {
              out.t = Math.round((item._tSum / item._tCnt) * 10) / 10;
            }
            return out;
          });
        const total = moves.reduce((acc, x) => acc + x.c, 0);
        return { posKey, moves, total };
      })
      .sort((a, b) => b.total - a.total)
      .slice(0, bookCap);

    const serializedBook = {};
    for (const item of sortedPositions) {
      serializedBook[item.posKey] = item.moves;
    }

    const avgOpenSec =
      openTimeCount > 0 ? Math.round((openTimeSum / openTimeCount) * 10) / 10 : null;
    const avgMidSec =
      midTimeCount > 0 ? Math.round((midTimeSum / midTimeCount) * 10) / 10 : null;

    const displayName = (customName || playerToTrack || 'Custom Player').trim();

    // Keep top 16 most-played opening-color heatmaps to keep localStorage compact
    const openingHeatmaps = {};
    const topOpeningHms = Array.from(openingHeatmapsMap.entries())
      .sort((a, b) => b[1].games - a[1].games)
      .slice(0, 16);
    for (const [opName, opHm] of topOpeningHms) {
      openingHeatmaps[opName] = opHm;
    }

    return normalizeBotFields({
      id: 'bot_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
      name: displayName,
      source,
      timeFormat: timeFormat || 'all',
      username: playerToTrack,
      elo: avgElo,
      aggression,
      tradeRate,
      sharpness,
      bishopAffinity,
      castleUrgency,
      volatility,
      endgameKing,
      endgameSkill,
      fightingSpirit,
      contempt,
      prophylaxis,
      pawnDiscipline,
      sacrificeRate,
      pieceHeatmap,
      openingHeatmaps: Object.keys(openingHeatmaps).length > 0 ? openingHeatmaps : null,
      avgOpenSec,
      avgMidSec,
      castleKingsidePct,
      castleQueensidePct,
      gamesAnalyzed: analyzedGames,
      preferredOpeningGamesCount,
      skippedShortGames,
      whiteGames,
      blackGames,
      bookPositionsCount: sortedPositions.length,
      favoriteWhite: topN(whiteOpeningsCount, 2),
      favoriteBlack: topN(blackOpeningsCount, 2),
      book: serializedBook,
      openingPrefs: normalizedPrefs,
      moveEngine,
      styleWeightMode: 'overall',
      openingBuckets
    });
  }

  function createManualBot(opts = {}) {
    const aggression = clamp(parseIntOr(opts.aggression, 60), 0, 100);
    const sharpness = clamp(parseIntOr(opts.sharpness, 55), 0, 100);

    return normalizeBotFields({
      id: 'bot_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
      name: (opts.name || 'Custom Style Bot').trim(),
      source: 'manual',
      username: '',
      elo: clamp(parseIntOr(opts.elo, 1500), 750, 2750),
      aggression,
      tradeRate: clamp(parseIntOr(opts.tradeRate, 45), 0, 100),
      sharpness,
      bishopAffinity: clamp(parseIntOr(opts.bishopAffinity, 50), 0, 100),
      castleUrgency: clamp(parseIntOr(opts.castleUrgency, 60), 0, 100),
      volatility: clamp(parseIntOr(opts.volatility, 45), 0, 100),
      endgameKing: clamp(parseIntOr(opts.endgameKing, 55), 0, 100),
      endgameSkill: clamp(parseIntOr(opts.endgameSkill, 55), 0, 100),
      fightingSpirit: clamp(parseIntOr(opts.fightingSpirit, 55), 0, 100),
      contempt: clamp(parseIntOr(opts.contempt, 50), 0, 100),
      prophylaxis: clamp(parseIntOr(opts.prophylaxis, 50), 0, 100),
      pawnDiscipline: clamp(parseIntOr(opts.pawnDiscipline, 55), 0, 100),
      sacrificeRate: clamp(parseIntOr(opts.sacrificeRate, 50), 0, 100),
      castleKingsidePct: sharpness >= 70 ? 52 : 75,
      castleQueensidePct: sharpness >= 70 ? 30 : 8,
      gamesAnalyzed: 0,
      preferredOpeningGamesCount: 0,
      bookPositionsCount: 0,
      favoriteWhite: [],
      favoriteBlack: [],
      book: {},
      openingPrefs: normalizeOpeningPrefs(opts.openingPrefs),
      moveEngine: opts.moveEngine === 'maia-stockfish' ? 'maia-stockfish' : 'stockfish'
    });
  }

  function pickBookMove(bot, engine) {
    if (!bot || engine.fullMoves > 15) return null;
    const key = posKey3FromFen(engine.getFEN());
    const entries = (bot.book && bot.book[key]) || [];

    const legalMoves = engine.getLegalMoves();
    const legalUciSet = new Set(legalMoves.map((m) => m.uci));

    const validEntries = entries.filter((e) => legalUciSet.has(e.uci));
    const prefMap = getBotPrefMap(bot);
    const prefEntries = prefMap.get(key) || [];
    const validPrefs = prefEntries.filter((p) => legalUciSet.has(p.uci));
    const prefByUci = new Map(validPrefs.map((p) => [p.uci, p]));
    const prefs = normalizeOpeningPrefs(bot.openingPrefs);

    if (validEntries.length === 0 && validPrefs.length === 0) return null;

    const totalGamesHere = validEntries.reduce((acc, e) => acc + e.c, 0);

    // Strict mode: always follow configured repertoire move if non-soft line exists
    if (prefs.boostMode === 'strict' && validPrefs.length > 0) {
      const nonSoftPrefs = validPrefs.filter((p) => !p.soft);
      if (nonSoftPrefs.length > 0) {
        const nonSoftUcis = new Set(nonSoftPrefs.map((p) => p.uci));
        const strictBookHits = validEntries.filter((e) => nonSoftUcis.has(e.uci));
        if (strictBookHits.length > 0) {
          const weights = strictBookHits.map((e) => Math.pow(e.c, 1.15));
          const wSum = weights.reduce((a, b) => a + b, 0);
          let r = Math.random() * wSum;
          for (let i = 0; i < strictBookHits.length; i++) {
            r -= weights[i];
            if (r <= 0 || i === strictBookHits.length - 1) {
              const chosen = strictBookHits[i];
              const mp = prefByUci.get(chosen.uci);
              return {
                uci: chosen.uci,
                san: chosen.san,
                fromBook: true,
                bookCount: chosen.c,
                bookTotal: totalGamesHere,
                avgSec: chosen.t ?? null,
                isPreferredLine: true,
                prefLabel: mp ? mp.label : ''
              };
            }
          }
        }
        const chosenPref = nonSoftPrefs[0];
        return {
          uci: chosenPref.uci,
          san: chosenPref.san,
          fromBook: true,
          bookCount: 0,
          bookTotal: totalGamesHere,
          avgSec: null,
          isPreferredLine: true,
          prefLabel: chosenPref.label
        };
      }
    }

    // No player book at this position -> synthesize configured preferred move if non-soft
    if (validEntries.length === 0) {
      const explicitPrefs = validPrefs.filter((p) => !p.soft);
      if (explicitPrefs.length === 0) return null;
      const chosenPref = explicitPrefs[Math.floor(Math.random() * explicitPrefs.length)];
      return {
        uci: chosenPref.uci,
        san: chosenPref.san,
        fromBook: true,
        bookCount: 0,
        bookTotal: 0,
        avgSec: null,
        isPreferredLine: true,
        prefLabel: chosenPref.label
      };
    }

    // Build weighted pool from book entries + synthetic boost for configured preferences missing from book
    const candidates = validEntries.map((e) => {
      const mp = prefByUci.get(e.uci);
      let w = Math.pow(e.c, 1.15);
      if (mp) {
        w *= mp.soft ? 3.5 : 6.5;
      }
      return {
        uci: e.uci,
        san: e.san,
        c: e.c,
        t: e.t ?? null,
        w,
        isPreferredLine: !!(mp && !mp.soft),
        prefLabel: mp ? mp.label : ''
      };
    });

    const baseBookWeightSum = validEntries.reduce((acc, e) => acc + Math.pow(e.c, 1.15), 0);
    for (const p of validPrefs) {
      if (!p.soft && !candidates.some((c) => c.uci === p.uci)) {
        candidates.push({
          uci: p.uci,
          san: p.san,
          c: 0,
          t: null,
          w: Math.max(4, baseBookWeightSum * 2.4),
          isPreferredLine: true,
          prefLabel: p.label
        });
      }
    }

    const weightSum = candidates.reduce((acc, c) => acc + c.w, 0);
    let r = Math.random() * weightSum;
    for (let i = 0; i < candidates.length; i++) {
      r -= candidates[i].w;
      if (r <= 0 || i === candidates.length - 1) {
        const picked = candidates[i];
        return {
          uci: picked.uci,
          san: picked.san,
          fromBook: true,
          bookCount: picked.c,
          bookTotal: totalGamesHere,
          avgSec: picked.t,
          isPreferredLine: picked.isPreferredLine,
          prefLabel: picked.prefLabel
        };
      }
    }

    const fallback = candidates[0];
    return {
      uci: fallback.uci,
      san: fallback.san,
      fromBook: true,
      bookCount: fallback.c,
      bookTotal: totalGamesHere,
      avgSec: fallback.t,
      isPreferredLine: fallback.isPreferredLine,
      prefLabel: fallback.prefLabel
    };
  }

  function computeBookMoveDelayMs(bot, bookChoice) {
    const rawSec =
      typeof bookChoice.avgSec === 'number'
        ? bookChoice.avgSec
        : typeof bot.avgOpenSec === 'number'
        ? bot.avgOpenSec
        : 1.3;
    // Compress real clock time into comfortable interactive UX pacing (240ms..1600ms)
    const jitter = 0.85 + Math.random() * 0.3;
    return clamp(Math.round(rawSec * 240 * jitter), 240, 1600);
  }

  /**
   * Detect whether the current out-of-book position is a "Critical Position"
   * using 4 signals from Stockfish MultiPV candidates & board state:
   *  1. Cliff Edge / Only Move (top move >= 120 cp better than #2)
   *  2. Tough Choice (top 2 moves within 22 cp with tactical tension)
   *  3. Sudden Eval Swing (|now - prevEval| >= 85 cp)
   *  4. In Check / Forced Tactical Tension
   */
  function detectCriticalPosition(bot, candidates, prevSideCp, engine) {
    if (!candidates || candidates.length === 0) {
      return { isCritical: false, reason: '', targetDelayMs: 420, topCp: prevSideCp };
    }

    const toScoreCp = (cand) => {
      if (typeof cand.sideMate === 'number' && cand.sideMate !== 0) {
        return cand.sideMate > 0
          ? 28000 - cand.sideMate * 120
          : -28000 - cand.sideMate * 120;
      }
      return typeof cand.sideCp === 'number' ? cand.sideCp : 0;
    };

    const sorted = candidates
      .filter((c) => c.bestMoveUci)
      .map((c) => ({ cp: toScoreCp(c), uci: c.bestMoveUci }))
      .sort((a, b) => b.cp - a.cp);

    if (sorted.length === 0) {
      return { isCritical: false, reason: '', targetDelayMs: 420, topCp: prevSideCp };
    }

    const topCp = sorted[0].cp;
    const secondCp = sorted.length > 1 ? sorted[1].cp : topCp;
    const gap = topCp - secondCp;
    const inCheck = engine.isInCheck(engine.turn);
    const legalCount = engine.getLegalMoves().length;

    let isCritical = false;
    let reason = '';

    if (legalCount > 3 && gap >= 120 && Math.abs(topCp) < 15000) {
      isCritical = true;
      reason = 'Only move / cliff edge';
    } else if (typeof prevSideCp === 'number' && Math.abs(topCp - prevSideCp) >= 85) {
      isCritical = true;
      reason = 'Sharp evaluation swing';
    } else if (inCheck && legalCount >= 3) {
      isCritical = true;
      reason = 'Defending check';
    } else if (sorted.length >= 2 && gap <= 22) {
      // Check if there is tactical tension (captures/checks among top moves)
      let tacticalCount = 0;
      for (const c of sorted.slice(0, 3)) {
        const toSq = ChessApp.algebraicToSq(c.uci.slice(2, 4));
        if (toSq !== -1 && engine.board[toSq]) tacticalCount++;
      }
      if (tacticalCount >= 2) {
        isCritical = true;
        reason = 'Tough tactical choice';
      }
    }

    const midBaseSec = typeof bot.avgMidSec === 'number' ? bot.avgMidSec : 4.2;
    const jitter = 0.85 + Math.random() * 0.3;

    if (isCritical) {
      const critMs = clamp(Math.round((1150 + midBaseSec * 240) * jitter), 1400, 3200);
      return { isCritical: true, reason, targetDelayMs: critMs, topCp };
    }

    const routineMs = clamp(Math.round((260 + midBaseSec * 55) * jitter), 320, 820);
    return { isCritical: false, reason: '', targetDelayMs: routineMs, topCp };
  }

  /**
   * Score Stockfish MultiPV candidates using ALL quantified style factors:
   * - Phase-Specific Endgame Strength + Elo + Volatility modulate centipawn temperature sigmaCp
   * - Eval-Aware Fighting Spirit adapts Trade/Aggression when winning vs losing
   * - Contempt, Prophylaxis, Pawn Structure Discipline, and Piece-Square Heatmap add realistic tie-breakers
   * - Bounded styleBonus (-52..+52 cp) guarantees the bot never hangs material for style.
   */
  function pickStyleBiasedCandidate(
    rawBot,
    fen,
    fallbackBestUci,
    candidates,
    openingFamily = null,
    firstMoveSan = null,
    maiaProbs = null
  ) {
    if (!candidates || candidates.length === 0) {
      return { uci: fallbackBestUci, fromBook: false };
    }

    const bot = normalizeBotFields(rawBot || {});

    const toScoreCp = (cand) => {
      if (typeof cand.sideMate === 'number' && cand.sideMate !== 0) {
        return cand.sideMate > 0
          ? 28000 - cand.sideMate * 120
          : -28000 - cand.sideMate * 120;
      }
      return typeof cand.sideCp === 'number' ? cand.sideCp : 0;
    };

    const scored = candidates
      .filter((c) => c.bestMoveUci && c.bestMoveUci.length >= 4)
      .map((c) => Object.assign({}, c, { cpVal: toScoreCp(c) }))
      .sort((a, b) => b.cpVal - a.cpVal);

    if (scored.length === 0) {
      return { uci: fallbackBestUci, fromBook: false };
    }

    if (scored[0].sideMate === 1) {
      return { uci: scored[0].bestMoveUci, fromBook: false };
    }

    let baseEngine;
    try {
      baseEngine = new ChessApp.ChessEngine(fen);
    } catch (_) {
      return { uci: scored[0].bestMoveUci, fromBook: false };
    }

    const bestCp = scored[0].cpVal;
    const preCounts = countPiecesOnBoard(baseEngine.board);
    const isEndgame = preCounts.queens === 0;

    // 1. Phase-Specific Strength + Elo + Volatility temperature
    const baseSigma = clamp(105 - (bot.elo - 800) * 0.055, 16, 110);
    const egMod = isEndgame ? 1 - ((bot.endgameSkill - 50) / 50) * 0.32 : 1; // stronger endgame = tighter sigma
    const volNorm = (bot.volatility - 50) / 50;
    const spikeProb = clamp(0.04 + Math.max(0, volNorm) * 0.16, 0.02, 0.2);
    const isVolatilitySpike = Math.random() < spikeProb;
    const sigmaCp = isVolatilitySpike
      ? clamp(baseSigma * egMod * (1.55 + Math.max(0, volNorm) * 0.6), 28, 175)
      : clamp(baseSigma * egMod * (1 - volNorm * 0.22), 14, 125);

    // 2. Eval-Aware Fighting Spirit adaptation
    const spiritBias = (bot.fightingSpirit - 50) / 50; // -0.7..+0.9
    let aggrBias = (bot.aggression - 50) / 50;
    let tradeBias = (bot.tradeRate - 50) / 50;

    if (bestCp >= 150) {
      // Winning: simplify cleanly
      tradeBias = clamp(tradeBias + 0.35, -1, 1);
    } else if (bestCp <= -150 && spiritBias > 0) {
      // Losing with high fighting spirit: avoid trades, keep queens, seek tactical chaos!
      tradeBias = clamp(tradeBias - 0.55 * spiritBias, -1, 1);
      aggrBias = clamp(aggrBias + 0.45 * spiritBias, -1, 1);
    }

    const isGambitOpening = isCountedGambitOpening(openingFamily, firstMoveSan);
    const sharpBias = clamp((bot.sharpness - 50) / 50 + (isGambitOpening ? 0.25 : 0), -1, 1);
    const bishopBias = (bot.bishopAffinity - 50) / 50;
    const castleBias = (bot.castleUrgency - 50) / 50;
    const kingActBias = (bot.endgameKing - 50) / 50;
    const contemptBias = (bot.contempt - 50) / 50;
    const prophBias = (bot.prophylaxis - 50) / 50;
    const pawnDiscBias = (bot.pawnDiscipline - 50) / 50;
    const sacBias = clamp(Math.max(0, ((bot.sacrificeRate ?? 50) - 50) / 50) + (isGambitOpening ? 0.25 : 0), 0, 1);

    const turnColor = baseEngine.turn;
    const enemyColor = turnColor === 'w' ? 'b' : 'w';
    const myKingBefore = baseEngine.findKing(turnColor);
    const enemyKingSq = baseEngine.findKing(enemyColor);
    const enemyKingCol = enemyKingSq !== -1 ? enemyKingSq % 8 : 4;
    const pawnDefectsBefore = countPawnDefects(baseEngine.board, turnColor);

    // Heatmap max for normalizing square bonus (prefer color+opening-specific heatmap when available)
    const colorHmKey = openingFamily
      ? `${openingFamily} (${turnColor === 'w' ? 'White' : 'Black'})`
      : null;
    const hm =
      colorHmKey && bot.openingHeatmaps && bot.openingHeatmaps[colorHmKey]
        ? bot.openingHeatmaps[colorHmKey]
        : openingFamily && bot.openingHeatmaps && bot.openingHeatmaps[openingFamily]
        ? bot.openingHeatmaps[openingFamily]
        : bot.pieceHeatmap;
    const hmMaxByPiece = {};
    if (hm) {
      for (const pt of ['n', 'b', 'r', 'q']) {
        const arr = hm[pt];
        hmMaxByPiece[pt] = Array.isArray(arr) ? Math.max(1, ...arr) : 1;
      }
    }

    // Early-opening repertoire preference boost for MultiPV
    const prefMap = baseEngine.fullMoves <= 12 ? getBotPrefMap(bot) : new Map();
    const prefHere = prefMap.get(posKey3FromFen(fen)) || [];

    const weights = [];
    for (const cand of scored) {
      const evalLoss = Math.max(0, bestCp - cand.cpVal);
      let rawBonus = 0;

      const prefMatch = prefHere.find((p) => p.uci === cand.bestMoveUci);
      if (prefMatch) {
        rawBonus += prefMatch.soft ? 22 : 42;
      }

      try {
        const sim = new ChessApp.ChessEngine(fen);
        const uci = cand.bestMoveUci;
        const m = sim.makeMove({
          from: uci.slice(0, 2),
          to: uci.slice(2, 4),
          promotion: uci.length > 4 ? uci[4] : null
        });

        if (m) {
          const toRow = Math.floor(m.to / 8);
          const toCol = m.to % 8;
          const inEnemyHalf = turnColor === 'w' ? toRow <= 3 : toRow >= 4;

          if (m.inCheck) rawBonus += 26 * aggrBias;
          if (inEnemyHalf && m.piece !== 'k') rawBonus += 15 * aggrBias;

          if (m.piece === 'p' && (toCol <= 1 || toCol >= 6)) {
            rawBonus += 20 * sharpBias;
            if (Math.abs(toCol - enemyKingCol) <= 2 && inEnemyHalf) {
              rawBonus += 14 * sharpBias;
            }
          }
          if (m.piece === 'q' && baseEngine.fullMoves <= 10) {
            rawBonus += 16 * sharpBias;
          }

          if (m.captured) {
            const moverVal = PIECE_VAL[m.piece] || 0;
            const capVal = PIECE_VAL[m.captured] || 0;
            if (moverVal >= 3 && moverVal === capVal) {
              rawBonus += 30 * tradeBias;
              if (m.piece === 'q' && m.captured === 'q') {
                rawBonus += 22 * tradeBias;
              }
              if (m.piece === 'b' && m.captured === 'n') {
                rawBonus -= 26 * bishopBias;
              } else if (m.piece === 'n' && m.captured === 'b') {
                rawBonus += 24 * bishopBias;
              }
            } else {
              rawBonus += 12 * aggrBias + 10 * sharpBias;
            }
          } else {
            rawBonus -= 8 * aggrBias + 6 * sharpBias;
            if (m.piece === 'b') rawBonus += 9 * bishopBias;
            else if (m.piece === 'n') rawBonus -= 9 * bishopBias;

            // Prophylaxis: quiet preventive pawn/king/rook moves
            const pAlg = ChessApp.sqToAlgebraic(m.to);
            if (
              (m.piece === 'p' && (pAlg === 'h3' || pAlg === 'a3' || pAlg === 'h6' || pAlg === 'a6')) ||
              (m.piece === 'k' && (pAlg === 'h1' || pAlg === 'h8')) ||
              (m.piece === 'r' && (pAlg === 'e1' || pAlg === 'd1' || pAlg === 'e8' || pAlg === 'd8'))
            ) {
              rawBonus += 18 * prophBias;
            }
          }

          // Pawn Structure Discipline: penalize creating new doubled/isolated pawns
          const pawnDefectsAfter = countPawnDefects(sim.board, turnColor);
          if (pawnDefectsAfter > pawnDefectsBefore) {
            rawBonus -= 18 * pawnDiscBias * (pawnDefectsAfter - pawnDefectsBefore);
          }

          // Contempt: avoid near-0.00 drawish simplifications when contempt is high
          if (Math.abs(cand.cpVal) <= 12 && m.captured && contemptBias > 0) {
            rawBonus -= 16 * contemptBias;
          }

          // Castling Urgency & Preferred Side
          if (m.flags.includes('k')) {
            rawBonus += 24 * castleBias + ((bot.castleKingsidePct || 60) >= 50 ? 12 : 0);
          } else if (m.flags.includes('q')) {
            rawBonus += 24 * castleBias + ((bot.castleQueensidePct || 10) >= 20 ? 22 : 0) + 12 * sharpBias;
          }

          // Endgame King Activity
          if (isEndgame && m.piece === 'k' && myKingBefore !== -1) {
            const distDelta = centerDistance(myKingBefore) - centerDistance(m.to);
            rawBonus += distDelta * 20 * kingActBias;
          }

          // Piece-Square Heatmap affinity (gentle +0..+14 cp tie-breaker toward favorite squares)
          if (hm && hm[m.piece] && hmMaxByPiece[m.piece] > 0) {
            const normRow = turnColor === 'w' ? toRow : 7 - toRow;
            const normSq = normRow * 8 + toCol;
            const heatRatio = (hm[m.piece][normSq] || 0) / hmMaxByPiece[m.piece];
            rawBonus += heatRatio * 14;
          }

          // Sound Sacrifice / Gambit bonus (only when player tends to sacrifice and move is sound)
          if (sacBias > 0 && evalLoss <= 45) {
            const moverVal = PIECE_VAL[m.piece] || 0;
            const capVal = m.captured ? (PIECE_VAL[m.captured] || 0) : 0;
            const attackedByEnemy =
              ChessApp.ChessEngine &&
              ChessApp.ChessEngine.isSquareAttackedOnBoard(sim.board, m.to, enemyColor);
            if (
              attackedByEnemy &&
              ((m.captured && moverVal > capVal) || (!m.captured && moverVal >= 3))
            ) {
              rawBonus += (28 + (m.inCheck ? 10 : 0)) * sacBias;
            }
          }
        }
      } catch (_) {}

      const styleBonus = clamp(rawBonus, -55, 55);
      let maiaBonus = 0;
      if (maiaProbs && typeof maiaProbs === 'object') {
        const p = maiaProbs[cand.bestMoveUci] || 0;
        maiaBonus = clamp((Math.log(Math.max(p, 0.005)) + 3.0) * 12, -35, 35);
        // Blunder guardrail: do not let Maia human probability promote a major tactical blunder
        const maxSafeLoss = Math.max(160, sigmaCp * 2.4);
        if (evalLoss > maxSafeLoss && weights.length > 0) {
          weights.push(0);
          continue;
        }
      }
      const logit = clamp((-evalLoss + styleBonus + maiaBonus) / sigmaCp, -14, 6);
      weights.push(Math.exp(logit));
    }

    const totalW = weights.reduce((a, b) => a + b, 0);
    if (totalW <= 0) {
      return { uci: scored[0].bestMoveUci, fromBook: false };
    }

    let r = Math.random() * totalW;
    for (let i = 0; i < scored.length; i++) {
      r -= weights[i];
      if (r <= 0) {
        return { uci: scored[i].bestMoveUci, fromBook: false };
      }
    }

    return { uci: scored[0].bestMoveUci, fromBook: false };
  }

  function getDefaultStarterBots() {
    return [
      normalizeBotFields({
        id: 'starter_attacker',
        name: 'Club Tactician',
        source: 'preset',
        elo: 1550,
        aggression: 86,
        tradeRate: 24,
        sharpness: 84,
        bishopAffinity: 68,
        castleUrgency: 42,
        volatility: 76,
        endgameKing: 52,
        sacrificeRate: 74,
        castleKingsidePct: 52,
        castleQueensidePct: 34,
        favoriteWhite: ['Italian Game', "King's Gambit"],
        favoriteBlack: ['Sicilian Defense'],
        book: {},
        openingPrefs: {
          whitePrimary: 'italian',
          whiteResponses: { vsE5: 'italian' },
          blackVsE4: 'sicilian',
          blackVsD4: 'kid',
          boostMode: 'high'
        }
      }),
      normalizeBotFields({
        id: 'starter_grinder',
        name: 'Endgame Grinder',
        source: 'preset',
        elo: 1750,
        aggression: 28,
        tradeRate: 88,
        sharpness: 25,
        bishopAffinity: 42,
        castleUrgency: 86,
        volatility: 22,
        endgameKing: 88,
        sacrificeRate: 25,
        castleKingsidePct: 84,
        castleQueensidePct: 6,
        favoriteWhite: ['London System', 'English Opening'],
        favoriteBlack: ['Caro-Kann Defense', 'French Defense'],
        book: {},
        openingPrefs: {
          whitePrimary: 'london',
          blackVsE4: 'caro_kann',
          blackVsD4: 'qgd',
          boostMode: 'high'
        }
      })
    ];
  }

  function loadSavedBots() {
    const store = ChessApp.AppStorage;
    try {
      const parsed = store
        ? store.getJson(STORAGE_KEY, null)
        : (global.localStorage ? JSON.parse(global.localStorage.getItem(STORAGE_KEY) || 'null') : null);
      if (Array.isArray(parsed) && parsed.length > 0) {
        return parsed.map(normalizeBotFields);
      }
    } catch (_) {}
    const defaults = getDefaultStarterBots();
    saveBotsList(defaults);
    return defaults;
  }

  function saveBotsList(bots) {
    const store = ChessApp.AppStorage;
    if (store) {
      store.setJson(STORAGE_KEY, bots);
      return;
    }
    try {
      if (global.localStorage) {
        global.localStorage.setItem(STORAGE_KEY, JSON.stringify(bots));
      }
    } catch (_) {}
  }

  ChessApp.BotCreator = {
    REPERTOIRE_PRESETS,
    normalizeBotFields,
    normalizeOpeningPrefs,
    hasAnyOpeningPref,
    summarizeOpeningPrefs,
    getPreferredMovesMap,
    gameMatchesOpeningPrefs,
    getStyleArchetype,
    STYLE_TRAIT_KEYS,
    classifyOpeningBucket,
    resolveEffectiveStyleBot,
    isMaiaEligibleElo,
    getStockfishContempt,
    fetchLichessPgn,
    fetchChessComPgn,
    buildBotFromPgn,
    createManualBot,
    pickBookMove,
    computeBookMoveDelayMs,
    detectCriticalPosition,
    pickStyleBiasedCandidate,
    loadSavedBots,
    saveBotsList,
    splitMultiGamePgn,
    extractHeader,
    parsePgnMovesWithClocks,
    classifyTimeControl,
    detectPrimaryPlayer,
    summarizePlayers,
    getOpeningLookup
  };
})(window);
