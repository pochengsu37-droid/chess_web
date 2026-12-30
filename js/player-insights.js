/**
 * Player Insights & Mistake Analyzer
 * - Aggregates imported games (Lichess, Chess.com, PGN) over any user-selected time range.
 * - Uses Lichess [%eval] tags immediately when present, and supports batch local Stockfish WASM
 *   evaluation for un-evaluated games (Chess.com, PGN, or un-analyzed Lichess games).
 * - Computes:
 *   1. Opening performance (win/loss/draw & ACPL by ECO/opening & color)
 *   2. Phase accuracy & mistakes (ACPL, inaccuracies, mistakes, blunders in Opening/Middlegame/Endgame)
 *   3. Time-trouble blunder correlation (using [%clk] annotations)
 *   4. Playable blunder puzzles for interactive board training
 */
(function (global) {
  'use strict';

  const ChessApp = (global.ChessApp = global.ChessApp || {});

  function parseClkSeconds(comment) {
    if (!comment) return null;
    const m = /\[%clk\s+(\d+):(\d+):(\d+(?:\.\d+)?)\]/.exec(comment);
    if (!m) return null;
    return parseInt(m[1], 10) * 3600 + parseInt(m[2], 10) * 60 + parseFloat(m[3]);
  }

  function parseEvalComment(comment) {
    if (!comment) return null;
    const m = /\[%eval\s+(#?-?\d+(?:\.\d+)?)\]/.exec(comment);
    if (!m) return null;
    const raw = m[1];
    if (raw.startsWith('#')) {
      const mate = parseInt(raw.slice(1), 10);
      if (Number.isNaN(mate)) return null;
      return { whiteCp: mate > 0 ? 1500 : -1500, whiteMate: mate };
    }
    const pawns = parseFloat(raw);
    if (Number.isNaN(pawns)) return null;
    const cp = Math.max(-1500, Math.min(1500, Math.round(pawns * 100)));
    return { whiteCp: cp, whiteMate: null };
  }

  function parsePgnMovesWithEvalAndClocks(pgn) {
    const body = pgn.replace(/^(?:\[[A-Za-z0-9_]+\s+"(?:\\.|[^"])*"\]\s*\r?\n)+/, '');
    const tokens = [];
    let i = 0;
    const n = body.length;

    while (i < n) {
      const ch = body[i];
      if (ch === '{') {
        const end = body.indexOf('}', i + 1);
        const comment = end === -1 ? body.slice(i + 1) : body.slice(i + 1, end);
        const clk = parseClkSeconds(comment);
        const ev = parseEvalComment(comment);
        if (tokens.length > 0) {
          if (clk !== null) tokens[tokens.length - 1].clk = clk;
          if (ev !== null) tokens[tokens.length - 1].evalData = ev;
        }
        i = end === -1 ? n : end + 1;
      } else if (ch === '(') {
        let depth = 1;
        i++;
        while (i < n && depth > 0) {
          if (body[i] === '(') depth++;
          else if (body[i] === ')') depth--;
          else if (body[i] === '{') {
            const end = body.indexOf('}', i + 1);
            i = end === -1 ? n - 1 : end;
          }
          i++;
        }
      } else if (ch === ';') {
        const nl = body.indexOf('\n', i);
        i = nl === -1 ? n : nl + 1;
      } else if (ch === '$') {
        i++;
        while (i < n && /\d/.test(body[i])) i++;
      } else if (/\s/.test(ch)) {
        i++;
      } else {
        let j = i;
        while (j < n && !/[\s{}();$]/.test(body[j])) j++;
        const tok = body.slice(i, j);
        i = j;
        if (/^\d+\.+$/.test(tok)) continue;
        if (tok === '1-0' || tok === '0-1' || tok === '1/2-1/2' || tok === '*') continue;
        const cleanSan = tok.replace(/^\d+\.+/, '').replace(/[!?]+$/, '');
        if (cleanSan) tokens.push({ san: cleanSan, clk: null, evalData: null });
      }
    }
    return tokens;
  }

  function countNonKingNonPawnPieces(engine) {
    let count = 0;
    let hasQueen = false;
    for (let sq = 0; sq < 64; sq++) {
      const p = engine.board[sq];
      if (!p) continue;
      if (p.type !== 'k' && p.type !== 'p') count++;
      if (p.type === 'q') hasQueen = true;
    }
    return { minorMajorCount: count, hasQueen };
  }

  function classifyPhase(plyIndex, engine) {
    if (plyIndex < 20) return 'opening';
    const { minorMajorCount, hasQueen } = countNonKingNonPawnPieces(engine);
    if (minorMajorCount <= 4 || (!hasQueen && plyIndex >= 36)) return 'endgame';
    return 'middlegame';
  }

  function evalToPlayerCp(evalData, playerColor) {
    if (!evalData) return null;
    const wCp =
      typeof evalData.whiteMate === 'number' && evalData.whiteMate !== 0
        ? evalData.whiteMate > 0
          ? 1500
          : -1500
        : Math.max(-1500, Math.min(1500, evalData.whiteCp || 0));
    return playerColor === 'w' ? wCp : -wCp;
  }

  function parseGameDateBounds(pgn) {
    const BC = ChessApp.BotCreator;
    const dateStr = BC.extractHeader(pgn, 'UTCDate') || BC.extractHeader(pgn, 'Date');
    if (!dateStr || dateStr.includes('?')) return null;
    const parts = dateStr.split('.');
    if (parts.length !== 3) return null;
    const y = parseInt(parts[0], 10);
    const m = parseInt(parts[1], 10);
    const d = parseInt(parts[2], 10);
    if (!y || !m || !d) return null;

    const timeStr = BC.extractHeader(pgn, 'UTCTime') || '';
    const tParts = timeStr.split(':');
    if (tParts.length === 3 && !timeStr.includes('?')) {
      const hh = parseInt(tParts[0], 10);
      const mm = parseInt(tParts[1], 10);
      const ss = parseInt(tParts[2], 10);
      if (!Number.isNaN(hh) && !Number.isNaN(mm) && !Number.isNaN(ss)) {
        const exact = Date.UTC(y, m - 1, d, hh, mm, ss);
        return { startMs: exact, endMs: exact };
      }
    }
    return {
      startMs: Date.UTC(y, m - 1, d, 0, 0, 0, 0),
      endMs: Date.UTC(y, m - 1, d, 23, 59, 59, 999)
    };
  }

  function cpToWinPercent(cp) {
    return 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * cp)) - 1);
  }

  function calcMoveAccuracy(beforeCp, afterCp) {
    const winBefore = cpToWinPercent(beforeCp);
    const winAfter = cpToWinPercent(afterCp);
    const winLoss = Math.max(0, winBefore - winAfter);
    const raw = 103.1668 * Math.exp(-0.04354 * winLoss) - 3.1669;
    return Math.max(0, Math.min(100, raw));
  }

  function formatVariationName(famName, varName) {
    const v = (varName || '').trim();
    if (!v) return famName;
    return `${famName}: ${v}`;
  }

  function getEcoNameLookup() {
    if (getEcoNameLookup._cache) return getEcoNameLookup._cache;
    const bestByEco = new Map();
    const catalog = Array.isArray(ChessApp.OPENINGS_CATALOG) ? ChessApp.OPENINGS_CATALOG : [];
    for (const fam of catalog) {
      if (!fam || !Array.isArray(fam.variations)) continue;
      for (const v of fam.variations) {
        if (!v || !v.eco) continue;
        const eco = String(v.eco).trim().toUpperCase();
        const count = typeof v.n === 'number' ? v.n : 0;
        const prev = bestByEco.get(eco);
        if (!prev || count > prev.n) {
          bestByEco.set(eco, { n: count, name: formatVariationName(fam.name, v.v) });
        }
      }
    }
    const map = new Map();
    for (const [eco, entry] of bestByEco.entries()) {
      map.set(eco, entry.name);
    }
    getEcoNameLookup._cache = map;
    return map;
  }

  function getSanOpeningLookup() {
    if (getSanOpeningLookup._cache) return getSanOpeningLookup._cache;
    const map = new Map();
    const catalog = Array.isArray(ChessApp.OPENINGS_CATALOG) ? ChessApp.OPENINGS_CATALOG : [];
    for (const fam of catalog) {
      if (!fam || !Array.isArray(fam.variations)) continue;
      for (const v of fam.variations) {
        if (!v || !v.pgn) continue;
        const key = v.pgn.replace(/\d+\.(\.\.)?\s*/g, '').trim().replace(/\s+/g, ' ');
        if (!key || map.has(key)) continue;
        const eco = (v.eco || '').trim().toUpperCase();
        map.set(key, { eco, name: formatVariationName(fam.name, v.v) });
      }
    }
    getSanOpeningLookup._cache = map;
    return map;
  }

  function resolveFormalOpening(rawEco, rawOpeningName, sanSeq) {
    let ecoCode = (rawEco || '').trim().toUpperCase();
    const cleanedRaw = (rawOpeningName || '').trim();
    const isPlaceholder =
      !cleanedRaw ||
      cleanedRaw === '?' ||
      /^(?:eco\s*)?[a-e]\d{2}$/i.test(cleanedRaw) ||
      /^unclassified/i.test(cleanedRaw);

    let sanMatch = null;
    if (Array.isArray(sanSeq) && sanSeq.length > 0) {
      const sanLookup = getSanOpeningLookup();
      for (let len = Math.min(sanSeq.length, 20); len >= 1; len--) {
        const hit = sanLookup.get(sanSeq.slice(0, len).join(' '));
        if (hit) {
          sanMatch = hit;
          break;
        }
      }
    }

    if (!ecoCode && sanMatch && sanMatch.eco) {
      ecoCode = sanMatch.eco;
    }

    let openingName = '';
    if (!isPlaceholder) {
      openingName = cleanedRaw;
    } else if (sanMatch && sanMatch.name) {
      openingName = sanMatch.name;
    } else if (ecoCode) {
      const ecoLookup = getEcoNameLookup();
      openingName = ecoLookup.has(ecoCode) ? ecoLookup.get(ecoCode) : `ECO ${ecoCode}`;
    } else {
      openingName = 'Unclassified Opening';
    }

    return { eco: ecoCode, openingName };
  }

  /**
   * Parse PGN collection into structured game records for Player Insights.
   */
  function parseGamesForInsights({ pgnText, targetPlayer = '', timeFormat = 'all', sinceMs = null, untilMs = null }) {
    const BC = ChessApp.BotCreator;
    const rawGames = BC.splitMultiGamePgn(pgnText);
    if (rawGames.length === 0) {
      throw new Error('No valid PGN games found.');
    }

    let playerToTrack = (targetPlayer || '').trim();
    if (!playerToTrack) {
      playerToTrack = BC.detectPrimaryPlayer(rawGames);
    }
    const targetLower = playerToTrack.toLowerCase();
    const simEngine = new ChessApp.ChessEngine();

    const parsedGames = [];

    for (let gi = 0; gi < rawGames.length; gi++) {
      const gPgn = rawGames[gi];
      const variant = BC.extractHeader(gPgn, 'Variant');
      if (variant && variant.toLowerCase() !== 'standard') continue;
      const customFen = BC.extractHeader(gPgn, 'FEN');
      if (customFen && customFen.trim() !== ChessApp.DEFAULT_FEN) continue;

      const termination = BC.extractHeader(gPgn, 'Termination').toLowerCase();
      if (termination.includes('unterminated')) continue;

      const tcHeader = BC.extractHeader(gPgn, 'TimeControl');
      const tcClass = BC.classifyTimeControl(tcHeader);
      if (timeFormat && timeFormat !== 'all' && tcClass !== 'unknown') {
        if (!timeFormat.split(',').includes(tcClass)) continue;
      }

      const gameDateBounds = parseGameDateBounds(gPgn);
      if (sinceMs && gameDateBounds && gameDateBounds.endMs < sinceMs) continue;
      if (untilMs && gameDateBounds && gameDateBounds.startMs > untilMs) continue;

      const whiteName = BC.extractHeader(gPgn, 'White');
      const blackName = BC.extractHeader(gPgn, 'Black');
      const wLower = whiteName.toLowerCase();
      const bLower = blackName.toLowerCase();
      let playerColor = null;
      if (!targetLower) {
        playerColor = 'w';
      } else if (wLower === targetLower) {
        playerColor = 'w';
      } else if (bLower === targetLower) {
        playerColor = 'b';
      } else if (wLower.includes(targetLower)) {
        playerColor = 'w';
      } else if (bLower.includes(targetLower)) {
        playerColor = 'b';
      } else {
        continue;
      }

      const moves = parsePgnMovesWithEvalAndClocks(gPgn);
      const endsInCheckmate = moves.length > 0 && moves[moves.length - 1].san.endsWith('#');
      if (!endsInCheckmate && (moves.length < 10 || (termination.includes('abandoned') && moves.length < 16))) {
        continue;
      }
      if (moves.length < 4) continue;

      const resultStr = BC.extractHeader(gPgn, 'Result');
      let outcome = 'draw';
      if (resultStr === '1-0') outcome = playerColor === 'w' ? 'win' : 'loss';
      else if (resultStr === '0-1') outcome = playerColor === 'b' ? 'win' : 'loss';
      else if (resultStr !== '1/2-1/2') outcome = 'unknown';

      const wElo = parseInt(BC.extractHeader(gPgn, 'WhiteElo'), 10);
      const bElo = parseInt(BC.extractHeader(gPgn, 'BlackElo'), 10);
      const playerElo = playerColor === 'w' ? (wElo || null) : (bElo || null);

      const eco = BC.extractHeader(gPgn, 'ECO') || '';
      let openingName = BC.extractHeader(gPgn, 'Opening') || '';
      const dateLabel = BC.extractHeader(gPgn, 'UTCDate') || BC.extractHeader(gPgn, 'Date') || '';
      const opponent = playerColor === 'w' ? blackName : whiteName;
      const siteUrl = BC.extractHeader(gPgn, 'Site') || '';

      // Replay moves to capture FENs, phase, and opening fallback
      simEngine.reset();
      const plyRecords = [];
      const sanSeq = [];
      let evalCount = 0;

      for (let p = 0; p < moves.length; p++) {
        const m = moves[p];
        const side = simEngine.turn;
        const fenBefore = simEngine.getFEN();
        const phase = classifyPhase(p, simEngine);
        const mv = simEngine.makeMove(m.san);
        if (!mv) break;

        sanSeq.push(mv.san || m.san);
        const fenAfter = simEngine.getFEN();
        const isTerminalAfter = simEngine.getGameStatus().isGameOver;

        if (m.evalData) evalCount++;
        plyRecords.push({
          ply: p,
          moveNumber: Math.floor(p / 2) + 1,
          side,
          san: m.san,
          uci: mv.uci || '',
          fenBefore,
          fenAfter,
          isTerminalAfter,
          phase,
          clk: m.clk,
          evalData: m.evalData,
          bestMoveUci: null
        });
      }

      if (plyRecords.length < 4) continue;

      const resolvedOpening = resolveFormalOpening(eco, openingName, sanSeq);

      parsedGames.push({
        id: `g_${gi}_${Date.now()}`,
        playerColor,
        opponent: opponent || 'Opponent',
        playerElo,
        outcome,
        tcClass,
        dateLabel,
        siteUrl,
        eco: resolvedOpening.eco,
        openingName: resolvedOpening.openingName,
        hasEvals: evalCount >= Math.max(4, Math.floor(plyRecords.length * 0.4)),
        plies: plyRecords
      });
    }

    if (parsedGames.length === 0) {
      throw new Error('No qualifying standard games found for that player and time range.');
    }

    return {
      playerName: playerToTrack,
      games: parsedGames
    };
  }

  /**
   * Compute full insights report from parsed games.
   */
  function computeInsightsReport(dataset) {
    const games = dataset.games || [];
    let wins = 0;
    let draws = 0;
    let losses = 0;
    let whiteWins = 0;
    let whiteGames = 0;
    let blackWins = 0;
    let blackGames = 0;
    let eloSum = 0;
    let eloCount = 0;
    let minElo = null;
    let maxElo = null;
    let evaluatedGamesCount = 0;

    const colorStats = {
      w: { games: 0, wins: 0, draws: 0, losses: 0, evalMoves: 0, cpLossSum: 0, accSum: 0, blunders: 0, mistakes: 0, inaccuracies: 0 },
      b: { games: 0, wins: 0, draws: 0, losses: 0, evalMoves: 0, cpLossSum: 0, accSum: 0, blunders: 0, mistakes: 0, inaccuracies: 0 }
    };
    const gamesList = [];

    const openingsMap = new Map();

    const phaseStats = {
      opening: { moves: 0, cpLossSum: 0, accSum: 0, inaccuracies: 0, mistakes: 0, blunders: 0 },
      middlegame: { moves: 0, cpLossSum: 0, accSum: 0, inaccuracies: 0, mistakes: 0, blunders: 0 },
      endgame: { moves: 0, cpLossSum: 0, accSum: 0, inaccuracies: 0, mistakes: 0, blunders: 0 }
    };

    const timeTrouble = {
      severe: { label: '≤ 30s left', moves: 0, blunders: 0, mistakes: 0, cpLossSum: 0, accSum: 0 },
      low: { label: '31s – 60s left', moves: 0, blunders: 0, mistakes: 0, cpLossSum: 0, accSum: 0 },
      normal: { label: '> 60s left', moves: 0, blunders: 0, mistakes: 0, cpLossSum: 0, accSum: 0 }
    };

    const blunderPuzzles = [];

    for (const g of games) {
      if (g.outcome === 'win') wins++;
      else if (g.outcome === 'draw') draws++;
      else if (g.outcome === 'loss') losses++;

      if (g.playerColor === 'w') {
        whiteGames++;
        if (g.outcome === 'win') whiteWins++;
      } else {
        blackGames++;
        if (g.outcome === 'win') blackWins++;
      }

      const cs = colorStats[g.playerColor];
      if (cs) {
        cs.games++;
        if (g.outcome === 'win') cs.wins++;
        else if (g.outcome === 'draw') cs.draws++;
        else if (g.outcome === 'loss') cs.losses++;
      }

      if (g.playerElo) {
        eloSum += g.playerElo;
        eloCount++;
        if (minElo === null || g.playerElo < minElo) minElo = g.playerElo;
        if (maxElo === null || g.playerElo > maxElo) maxElo = g.playerElo;
      }

      const normOpening = ChessApp.OpeningIndex
        ? ChessApp.OpeningIndex.normalizeOpeningName(g.openingName, g.eco)
        : g.openingName;
      const opKey = `${g.playerColor}:${normOpening}`;
      if (!openingsMap.has(opKey)) {
        openingsMap.set(opKey, {
          key: opKey,
          color: g.playerColor,
          eco: g.eco,
          name: normOpening,
          games: 0,
          wins: 0,
          draws: 0,
          losses: 0,
          evalMoves: 0,
          cpLossSum: 0,
          accSum: 0
        });
      }
      const opEntry = openingsMap.get(opKey);
      if (!opEntry.eco && g.eco) opEntry.eco = g.eco;
      opEntry.games++;
      if (g.outcome === 'win') opEntry.wins++;
      else if (g.outcome === 'draw') opEntry.draws++;
      else if (g.outcome === 'loss') opEntry.losses++;

      let gameHasEvalMoves = false;
      let gameEvalMoves = 0;
      let gameCpLossSum = 0;
      let gameAccSum = 0;
      let gameBlunders = 0;
      let gameMistakes = 0;
      let gameInaccuracies = 0;

      for (let i = 0; i < g.plies.length; i++) {
        const ply = g.plies[i];
        if (ply.side !== g.playerColor) continue;

        const prevEval = i === 0 ? { whiteCp: 20, whiteMate: null } : g.plies[i - 1].evalData;
        const currEval = ply.evalData;
        if (!prevEval || !currEval) continue;

        gameHasEvalMoves = true;
        const beforeCp = evalToPlayerCp(prevEval, g.playerColor);
        const afterCp = evalToPlayerCp(currEval, g.playerColor);
        if (beforeCp === null || afterCp === null) continue;

        const cpLoss = Math.max(0, beforeCp - afterCp);
        const winLoss = Math.max(0, cpToWinPercent(beforeCp) - cpToWinPercent(afterCp));
        const moveAcc = calcMoveAccuracy(beforeCp, afterCp);
        const ps = phaseStats[ply.phase];
        ps.moves++;
        ps.cpLossSum += cpLoss;
        ps.accSum += moveAcc;

        opEntry.evalMoves++;
        opEntry.cpLossSum += cpLoss;
        opEntry.accSum += moveAcc;

        // Classify using win-probability loss so +12 -> +9.5 isn't flagged as a blunder
        const isInaccuracy = winLoss >= 5 && winLoss < 10;
        const isMistake = winLoss >= 10 && winLoss < 20;
        const isBlunder = winLoss >= 20;

        if (isInaccuracy) ps.inaccuracies++;
        if (isMistake) ps.mistakes++;
        if (isBlunder) ps.blunders++;

        gameEvalMoves++;
        gameCpLossSum += cpLoss;
        gameAccSum += moveAcc;
        if (isInaccuracy) gameInaccuracies++;
        if (isMistake) gameMistakes++;
        if (isBlunder) gameBlunders++;

        if (cs) {
          cs.evalMoves++;
          cs.cpLossSum += cpLoss;
          cs.accSum += moveAcc;
          if (isInaccuracy) cs.inaccuracies++;
          if (isMistake) cs.mistakes++;
          if (isBlunder) cs.blunders++;
        }

        if (typeof ply.clk === 'number') {
          const bucket =
            ply.clk <= 30 ? timeTrouble.severe : ply.clk <= 60 ? timeTrouble.low : timeTrouble.normal;
          bucket.moves++;
          bucket.cpLossSum += cpLoss;
          bucket.accSum += moveAcc;
          if (isBlunder) bucket.blunders++;
          if (isMistake) bucket.mistakes++;
        }

        if (winLoss >= 12 && ply.fenBefore && (!ply.bestMoveUci || ply.bestMoveUci !== ply.uci)) {
          blunderPuzzles.push({
            id: `${g.id}_p${ply.ply}`,
            fen: ply.fenBefore,
            playerColor: g.playerColor,
            playedSan: ply.san,
            playedUci: ply.uci,
            bestMoveUci: ply.bestMoveUci || null,
            cpLoss,
            severity: isBlunder ? 'Blunder' : 'Mistake',
            phase: ply.phase,
            moveNumber: ply.moveNumber,
            opening: g.openingName,
            opponent: g.opponent,
            date: g.dateLabel,
            rating: g.playerElo || 1500
          });
        }
      }

      if (gameHasEvalMoves) evaluatedGamesCount++;

      gamesList.push({
        id: g.id,
        dateLabel: g.dateLabel,
        opponent: g.opponent,
        playerColor: g.playerColor,
        playerElo: g.playerElo,
        outcome: g.outcome,
        tcClass: g.tcClass,
        eco: g.eco,
        openingName: g.openingName,
        siteUrl: g.siteUrl,
        moveCount: Math.ceil(g.plies.length / 2),
        hasEvals: gameHasEvalMoves,
        evalMoves: gameEvalMoves,
        acpl: gameEvalMoves > 0 ? Math.round(gameCpLossSum / gameEvalMoves) : null,
        accuracy: gameEvalMoves > 0 ? Math.round((gameAccSum / gameEvalMoves) * 10) / 10 : null,
        blunders: gameBlunders,
        mistakes: gameMistakes,
        inaccuracies: gameInaccuracies
      });
    }

    // Overall ACPL & Accuracy %
    const totalEvalMoves =
      phaseStats.opening.moves + phaseStats.middlegame.moves + phaseStats.endgame.moves;
    const totalCpLoss =
      phaseStats.opening.cpLossSum + phaseStats.middlegame.cpLossSum + phaseStats.endgame.cpLossSum;
    const totalAccSum =
      phaseStats.opening.accSum + phaseStats.middlegame.accSum + phaseStats.endgame.accSum;
    const overallAcpl = totalEvalMoves > 0 ? Math.round(totalCpLoss / totalEvalMoves) : null;
    const overallAccuracy = totalEvalMoves > 0 ? Math.round((totalAccSum / totalEvalMoves) * 10) / 10 : null;
    const totalBlunders =
      phaseStats.opening.blunders + phaseStats.middlegame.blunders + phaseStats.endgame.blunders;
    const totalMistakes =
      phaseStats.opening.mistakes + phaseStats.middlegame.mistakes + phaseStats.endgame.mistakes;
    const totalInaccuracies =
      phaseStats.opening.inaccuracies +
      phaseStats.middlegame.inaccuracies +
      phaseStats.endgame.inaccuracies;

    const openings = Array.from(openingsMap.values()).map((o) => ({
      ...o,
      winRate: o.games > 0 ? Math.round((o.wins / o.games) * 100) : 0,
      acpl: o.evalMoves > 0 ? Math.round(o.cpLossSum / o.evalMoves) : null,
      accuracy: o.evalMoves > 0 ? Math.round((o.accSum / o.evalMoves) * 10) / 10 : null
    }));
    openings.sort((a, b) => b.games - a.games);

    // Sort puzzles by highest cpLoss first, keep top 40
    blunderPuzzles.sort((a, b) => b.cpLoss - a.cpLoss);
    const topPuzzles = blunderPuzzles.slice(0, 40);

    // Generate Strengths & Weaknesses bullets
    const strengths = [];
    const weaknesses = [];

    if (whiteGames >= 3 && blackGames >= 3) {
      const wWr = Math.round((whiteWins / whiteGames) * 100);
      const bWr = Math.round((blackWins / blackGames) * 100);
      if (wWr - bWr >= 12) {
        strengths.push(`Stronger with White (${wWr}% win rate vs ${bWr}% as Black).`);
        weaknesses.push(`Lower win rate as Black (${bWr}% across ${blackGames} games).`);
      } else if (bWr - wWr >= 12) {
        strengths.push(`Dangerous as Black (${bWr}% win rate vs ${wWr}% as White).`);
      }
    }

    const qualifiedOpenings = openings.filter((o) => o.games >= 2);
    if (qualifiedOpenings.length > 0) {
      const bestOp = qualifiedOpenings.slice().sort((a, b) => b.winRate - a.winRate || b.games - a.games)[0];
      const worstOp = qualifiedOpenings.slice().sort((a, b) => a.winRate - b.winRate || b.games - a.games)[0];
      if (bestOp && bestOp.winRate >= 55) {
        strengths.push(
          `Top opening (${bestOp.color === 'w' ? 'White' : 'Black'}): ${bestOp.name} — ${bestOp.winRate}% win rate over ${bestOp.games} games.`
        );
      }
      if (worstOp && worstOp.winRate <= 42 && worstOp.key !== bestOp.key) {
        weaknesses.push(
          `Struggling opening (${worstOp.color === 'w' ? 'White' : 'Black'}): ${worstOp.name} — ${worstOp.winRate}% win rate over ${worstOp.games} games.`
        );
      }
    }

    if (totalEvalMoves >= 20) {
      const phases = ['opening', 'middlegame', 'endgame']
        .map((p) => ({
          name: p,
          moves: phaseStats[p].moves,
          accuracy: phaseStats[p].moves > 0 ? Math.round((phaseStats[p].accSum / phaseStats[p].moves) * 10) / 10 : null
        }))
        .filter((p) => p.moves >= 10 && p.accuracy !== null);

      if (phases.length >= 2) {
        phases.sort((a, b) => b.accuracy - a.accuracy);
        const bestPhase = phases[0];
        const worstPhase = phases[phases.length - 1];
        strengths.push(`Most accurate in the ${bestPhase.name} (${bestPhase.accuracy.toFixed(1)}% accuracy).`);
        if (bestPhase.accuracy - worstPhase.accuracy >= 4) {
          weaknesses.push(`Lowest accuracy in the ${worstPhase.name} (${worstPhase.accuracy.toFixed(1)}% accuracy).`);
        }
      }
    }

    if (timeTrouble.normal.moves >= 15 && timeTrouble.severe.moves >= 8) {
      const normRate = (timeTrouble.normal.blunders / timeTrouble.normal.moves) * 100;
      const sevRate = (timeTrouble.severe.blunders / timeTrouble.severe.moves) * 100;
      if (sevRate >= normRate * 1.6 && sevRate >= 6) {
        weaknesses.push(
          `Time trouble spikes blunders: ${sevRate.toFixed(1)}% blunder rate with ≤30s left (vs ${normRate.toFixed(1)}% with >60s).`
        );
      } else if (sevRate <= normRate * 1.1 && timeTrouble.severe.moves >= 12) {
        strengths.push(`Handles time scrambles well (${sevRate.toFixed(1)}% blunder rate under 30s).`);
      }
    }

    for (const c of ['w', 'b']) {
      const st = colorStats[c];
      st.winRate = st.games > 0 ? Math.round((st.wins / st.games) * 100) : 0;
      st.acpl = st.evalMoves > 0 ? Math.round(st.cpLossSum / st.evalMoves) : null;
      st.accuracy = st.evalMoves > 0 ? Math.round((st.accSum / st.evalMoves) * 10) / 10 : null;
    }

    for (const p of ['opening', 'middlegame', 'endgame']) {
      const ps = phaseStats[p];
      ps.accuracy = ps.moves > 0 ? Math.round((ps.accSum / ps.moves) * 10) / 10 : null;
    }

    for (const b of ['severe', 'low', 'normal']) {
      const tb = timeTrouble[b];
      tb.accuracy = tb.moves > 0 ? Math.round((tb.accSum / tb.moves) * 10) / 10 : null;
    }

    return {
      playerName: dataset.playerName,
      totalGames: games.length,
      evaluatedGamesCount,
      unevaluatedGamesCount: games.length - evaluatedGamesCount,
      wins,
      draws,
      losses,
      winRate: games.length > 0 ? Math.round((wins / games.length) * 100) : 0,
      avgElo: eloCount > 0 ? Math.round(eloSum / eloCount) : null,
      minElo,
      maxElo,
      eloCount,
      colorStats,
      gamesList,
      overallAcpl,
      overallAccuracy,
      totalEvalMoves,
      totalInaccuracies,
      totalMistakes,
      totalBlunders,
      phaseStats,
      timeTrouble,
      openings,
      blunderPuzzles: topPuzzles,
      strengths,
      weaknesses
    };
  }

  function evaluateSinglePosition(sfClient, fen, turn, depth = 10, signal = null, timeoutMs = 15000) {
    return new Promise((resolve, reject) => {
      if (signal && signal.aborted) {
        reject(new DOMException('Aborted', 'AbortError'));
        return;
      }
      if (!sfClient || sfClient.state === 'OFFLINE') {
        reject(new Error('Stockfish engine is offline.'));
        return;
      }
      let lastEval = null;
      let settled = false;

      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        if (signal) signal.removeEventListener('abort', onAbort);
        sfClient.stop();
        resolve({
          evalData: lastEval || { whiteCp: 0, whiteMate: null },
          bestMoveUci: lastEval && lastEval.bestMoveUci ? lastEval.bestMoveUci : null
        });
      }, timeoutMs);

      function onAbort() {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        sfClient.stop();
        reject(new DOMException('Aborted', 'AbortError'));
      }
      if (signal) signal.addEventListener('abort', onAbort, { once: true });

      sfClient.requestAnalysis({
        fen,
        turn,
        depth,
        onEval: (ev) => {
          lastEval = ev;
        },
        onBestMove: (bestMoveUci) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          if (signal) signal.removeEventListener('abort', onAbort);
          const cleanUci = bestMoveUci && bestMoveUci !== '(none)' ? bestMoveUci : null;
          resolve({
            evalData: lastEval || { whiteCp: 0, whiteMate: null },
            bestMoveUci: cleanUci
          });
        }
      });
    });
  }

  /**
   * Run local Stockfish WASM over un-evaluated games in batches.
   * Mutates game.plies in place and calls onGameDone() after each game.
   */
  async function analyzeGamesWithStockfish({
    dataset,
    sfClient,
    maxGamesToAnalyze = 15,
    depth = 9,
    signal = null,
    onProgress = null,
    onGameDone = null
  }) {
    const targets = dataset.games.filter((g) => !g.hasEvals).slice(0, maxGamesToAnalyze);
    if (targets.length === 0) return 0;

    let completed = 0;
    for (let gi = 0; gi < targets.length; gi++) {
      if (signal && signal.aborted) {
        throw new DOMException('Analysis stopped.', 'AbortError');
      }
      const g = targets[gi];
      const plies = g.plies;
      // Skip opening book first 6 plies to save time; start evaluating from ply 6
      const startPly = Math.min(6, Math.max(0, plies.length - 2));
      let prevWhiteEval = null;

      for (let pi = startPly; pi < plies.length; pi++) {
        if (signal && signal.aborted) {
          throw new DOMException('Analysis stopped.', 'AbortError');
        }
        const ply = plies[pi];
        const isPlayersMove = ply.side === g.playerColor;

        // Evaluate fenBefore when it's the player's move (or if we don't have prevWhiteEval yet)
        if (isPlayersMove || prevWhiteEval === null) {
          if (onProgress) {
            onProgress(
              `Stockfish analyzing game ${gi + 1}/${targets.length} (move ${ply.moveNumber})…`
            );
          }
          const resBefore = await evaluateSinglePosition(
            sfClient,
            ply.fenBefore,
            ply.side,
            depth,
            signal
          );
          if (pi > 0 && !plies[pi - 1].evalData) {
            plies[pi - 1].evalData = resBefore.evalData;
          }
          ply.bestMoveUci = resBefore.bestMoveUci;
          prevWhiteEval = resBefore.evalData;
        }

        // If it was the player's move, we also need the eval *after* their move
        if (isPlayersMove) {
          if (ply.san.endsWith('#')) {
            const mateVal = ply.side === 'w' ? 1 : -1;
            ply.evalData = { whiteCp: ply.side === 'w' ? 1500 : -1500, whiteMate: mateVal };
            prevWhiteEval = ply.evalData;
          } else if (ply.isTerminalAfter) {
            // Stalemate / draw terminal position (captures winning->draw blunder!)
            ply.evalData = { whiteCp: 0, whiteMate: 0, terminal: true, winner: null };
            prevWhiteEval = ply.evalData;
          } else {
            const nextFen =
              pi + 1 < plies.length ? plies[pi + 1].fenBefore : (!ply.isTerminalAfter ? ply.fenAfter : null);
            if (nextFen) {
              const nextSide = ply.side === 'w' ? 'b' : 'w';
              const resAfter = await evaluateSinglePosition(
                sfClient,
                nextFen,
                nextSide,
                depth,
                signal
              );
              ply.evalData = resAfter.evalData;
              if (pi + 1 < plies.length) {
                plies[pi + 1].bestMoveUci = resAfter.bestMoveUci;
              }
              prevWhiteEval = resAfter.evalData;
            }
          }
        }
      }

      g.hasEvals = true;
      completed++;
      if (onGameDone) onGameDone(completed, targets.length);
    }

    return completed;
  }

  ChessApp.PlayerInsights = {
    parseGamesForInsights,
    computeInsightsReport,
    analyzeGamesWithStockfish,
    evaluateSinglePosition
  };
})(window);
