/**
 * Chess Training Studio • Guess the Elo Engine & Live Game Provider
 *
 * Features:
 *  - GeoGuessr-style dual-player Elo scoring (0–2500 per player, 0–5000 per round)
 *  - Hint generators (Opening & ±200 Elo bracket) with score penalties
 *  - Persistent localStorage statistics (avg error, streak, best 5-round score)
 *  - Hybrid game provider: bundled wide-Elo pool (Lichess, Chess.com, FIDE/OTB)
 *    + live fetching from Lichess standard arenas & Chess.com club players
 */
(function (global) {
  'use strict';

  const ChessApp = (global.ChessApp = global.ChessApp || {});

  const MIN_ELO = 400;
  const MAX_ELO = 2850;
  const ELO_STEP = 25;
  const MAX_PLAYER_SCORE = 2500;
  const MAX_ROUND_SCORE = 5000;
  const CHALLENGE_ROUNDS = 5;
  const HINT_COSTS = {
    opening: 250,
    bracket: 500
  };
  const STATS_STORAGE_KEY = 'chess_guess_elo_stats';

  const CHESSCOM_CLUBS = [
    'chess-com-developer-community',
    'team-usa',
    'chess-com-official'
  ];

  function parseEloInput(val) {
    if (val === null || val === undefined) return null;
    const str = String(val).trim();
    if (!str) return null;
    const num = Number(str);
    if (!Number.isFinite(num)) return null;
    return clampElo(num);
  }

  function clampElo(val) {
    const num = Math.round(Number(val));
    if (!Number.isFinite(num)) return 1500;
    return Math.max(MIN_ELO, Math.min(MAX_ELO, num));
  }

  function scoreSingleElo(guess, actual) {
    const err = Math.abs(Math.round(guess) - Math.round(actual));
    if (err <= 15) return MAX_PLAYER_SCORE;
    return Math.max(0, Math.round(MAX_PLAYER_SCORE * Math.exp(-Math.pow((err - 15) / 260, 1.35))));
  }

  function getGrade(totalScore) {
    if (totalScore >= 4500) return { label: '🎯 Bullseye!', cls: 'grade-bullseye' };
    if (totalScore >= 3800) return { label: '🔥 Sharp Read', cls: 'grade-sharp' };
    if (totalScore >= 2800) return { label: '👍 Solid Guess', cls: 'grade-solid' };
    if (totalScore >= 1800) return { label: '🤏 Close-ish', cls: 'grade-close' };
    return { label: '💨 Way Off', cls: 'grade-off' };
  }

  function evaluateGuess(game, whiteGuessRaw, blackGuessRaw, hintsUsed = {}) {
    const whiteGuess = clampElo(whiteGuessRaw);
    const blackGuess = clampElo(blackGuessRaw);
    const whiteActual = Math.round(game.whiteElo);
    const blackActual = Math.round(game.blackElo);

    const whiteDiff = whiteGuess - whiteActual;
    const blackDiff = blackGuess - blackActual;
    const whiteErr = Math.abs(whiteDiff);
    const blackErr = Math.abs(blackDiff);
    const avgErr = Math.round((whiteErr + blackErr) / 2);

    const whiteScore = scoreSingleElo(whiteGuess, whiteActual);
    const blackScore = scoreSingleElo(blackGuess, blackActual);
    const penalty =
      (hintsUsed.opening ? HINT_COSTS.opening : 0) +
      (hintsUsed.bracket ? HINT_COSTS.bracket : 0);
    const rawScore = whiteScore + blackScore;
    const totalScore = Math.max(0, rawScore - penalty);

    return {
      whiteGuess,
      blackGuess,
      whiteActual,
      blackActual,
      whiteDiff,
      blackDiff,
      whiteErr,
      blackErr,
      avgErr,
      whiteScore,
      blackScore,
      penalty,
      rawScore,
      totalScore,
      grade: getGrade(totalScore),
      isStreakHit: avgErr <= 200
    };
  }

  function generateBracketHint(game) {
    const side = Math.random() < 0.5 ? 'w' : 'b';
    const sideLabel = side === 'w' ? 'White' : 'Black';
    const actual = side === 'w' ? game.whiteElo : game.blackElo;
    // Random offset so the midpoint isn't always the exact rating
    const offsetChoices = [-150, -100, -50, 0, 50, 100, 150];
    const offset = offsetChoices[Math.floor(Math.random() * offsetChoices.length)];
    const center = Math.round((actual + offset) / 50) * 50;
    let lo = Math.max(MIN_ELO, center - 200);
    let hi = Math.min(MAX_ELO, lo + 400);
    if (hi === MAX_ELO) lo = Math.max(MIN_ELO, hi - 400);
    // Guarantee actual is strictly inside [lo, hi]
    if (actual < lo) {
      lo = Math.max(MIN_ELO, Math.floor(actual / 50) * 50 - 50);
      hi = Math.min(MAX_ELO, lo + 400);
    } else if (actual > hi) {
      hi = Math.min(MAX_ELO, Math.ceil(actual / 50) * 50 + 50);
      lo = Math.max(MIN_ELO, hi - 400);
    }
    return {
      side,
      sideLabel,
      lo,
      hi,
      text: `${sideLabel} is rated between ${lo} and ${hi}`
    };
  }

  function defaultStats() {
    return {
      played: 0,
      totalScore: 0,
      totalWhiteErr: 0,
      totalBlackErr: 0,
      currentStreak: 0,
      bestStreak: 0,
      bestChallengeScore: 0
    };
  }

  function loadStats() {
    try {
      const raw = localStorage.getItem(STATS_STORAGE_KEY);
      if (!raw) return defaultStats();
      const parsed = JSON.parse(raw);
      return {
        played: Math.max(0, parseInt(parsed.played, 10) || 0),
        totalScore: Math.max(0, parseInt(parsed.totalScore, 10) || 0),
        totalWhiteErr: Math.max(0, parseInt(parsed.totalWhiteErr, 10) || 0),
        totalBlackErr: Math.max(0, parseInt(parsed.totalBlackErr, 10) || 0),
        currentStreak: Math.max(0, parseInt(parsed.currentStreak, 10) || 0),
        bestStreak: Math.max(0, parseInt(parsed.bestStreak, 10) || 0),
        bestChallengeScore: Math.max(0, parseInt(parsed.bestChallengeScore, 10) || 0)
      };
    } catch (_) {
      return defaultStats();
    }
  }

  function saveStats(stats) {
    try {
      localStorage.setItem(STATS_STORAGE_KEY, JSON.stringify(stats));
    } catch (_) {}
  }

  function recordResult(stats, evaluation, challengeTotalOpt = null) {
    const next = { ...defaultStats(), ...(stats || {}) };
    next.played += 1;
    next.totalScore += evaluation.totalScore;
    next.totalWhiteErr += evaluation.whiteErr;
    next.totalBlackErr += evaluation.blackErr;
    if (evaluation.isStreakHit) {
      next.currentStreak += 1;
      if (next.currentStreak > next.bestStreak) next.bestStreak = next.currentStreak;
    } else {
      next.currentStreak = 0;
    }
    if (typeof challengeTotalOpt === 'number' && challengeTotalOpt > next.bestChallengeScore) {
      next.bestChallengeScore = challengeTotalOpt;
    }
    saveStats(next);
    return next;
  }

  function buildGamePgn(game) {
    const safe = (v) => String(v || '?').replace(/"/g, "'");
    const tags = [
      ['Event', safe(game.event || 'Guess the Elo Game')],
      ['Site', safe(game.site || game.platformLabel || '?')],
      ['Date', safe((game.date || '????.??.??').replace(/-/g, '.'))],
      ['White', safe(game.white || 'White')],
      ['Black', safe(game.black || 'Black')],
      ['Result', safe(game.result || '*')],
      ['WhiteElo', String(Math.round(game.whiteElo || 1500))],
      ['BlackElo', String(Math.round(game.blackElo || 1500))]
    ];
    if (game.eco) tags.push(['ECO', safe(game.eco)]);
    if (game.opening) tags.push(['Opening', safe(game.opening)]);
    if (game.timeControl) tags.push(['TimeControl', safe(game.timeControl)]);
    if (game.termination) tags.push(['Termination', safe(game.termination)]);

    const hdr = tags.map(([k, v]) => `[${k} "${v}"]`).join('\n');
    const tokens = (game.moves || '').trim().split(/\s+/).filter(Boolean);
    const parts = [];
    for (let i = 0; i < tokens.length; i += 2) {
      const moveNo = Math.floor(i / 2) + 1;
      if (i + 1 < tokens.length) {
        parts.push(`${moveNo}. ${tokens[i]} ${tokens[i + 1]}`);
      } else {
        parts.push(`${moveNo}. ${tokens[i]}`);
      }
    }
    parts.push(game.result || '*');
    return `${hdr}\n\n${parts.join(' ')}\n`;
  }

  function formatTimeClass(tc) {
    switch (tc) {
      case 'bullet':
        return '⚡ Bullet';
      case 'blitz':
        return '🔥 Blitz';
      case 'rapid':
        return '⏱ Rapid';
      case 'classical':
        return '🏛 Classical';
      default:
        return '♟ Standard';
    }
  }

  function formatResultLabel(result, termination) {
    const resLabel = result === '1/2-1/2' ? '½-½' : result || '*';
    const termLabel = termination && termination !== 'Normal' ? termination : '';
    return termLabel ? `${resLabel} • ${termLabel}` : resLabel;
  }

  function formatPlatformBadge(game) {
    if (game.source === 'lichess') return { label: 'Lichess', cls: 'platform-lichess' };
    if (game.source === 'chesscom') return { label: 'Chess.com', cls: 'platform-chesscom' };
    return { label: 'FIDE / OTB', cls: 'platform-otb' };
  }

  function countFullMoves(movesStr) {
    const plies = (movesStr || '').trim().split(/\s+/).filter(Boolean).length;
    return Math.ceil(plies / 2);
  }

  // ---------- PGN & Live Fetch Helpers ----------
  function cleanMovetextJs(raw) {
    let text = String(raw || '').replace(/\{[^}]*\}/g, ' ');
    let prev;
    do {
      prev = text;
      text = text.replace(/\([^()]*\)/g, ' ');
    } while (text !== prev);
    text = text.replace(/\$\d+/g, ' ');
    text = text.replace(/\s*(1-0|0-1|1\/2-1\/2|\*)\s*$/, '');

    const out = [];
    for (const rawTok of text.trim().split(/\s+/)) {
      if (!rawTok) continue;
      if (rawTok === '1-0' || rawTok === '0-1' || rawTok === '1/2-1/2' || rawTok === '*') break;
      let tok = rawTok.replace(/^\d+\.(\.\.)?/, '').replace(/[!?]+$/, '');
      if (!tok) continue;
      if (tok === '1-0' || tok === '0-1' || tok === '1/2-1/2' || tok === '*') break;
      if (!/^(O-O(-O)?|[KQRBN]?[a-h]?[1-8]?x?[a-h][1-8](=[QRBN])?)[+#]?$/.test(tok)) {
        return '';
      }
      out.push(tok);
    }
    return out.join(' ');
  }

  function parsePgnBlocks(pgnText) {
    const games = [];
    const lines = String(pgnText || '').split(/\r?\n/);
    let headers = {};
    let moveLines = [];
    let inMoves = false;

    for (const line of lines) {
      const s = line.trim();
      const m = /^\[(\w+)\s+"(.*)"\]$/.exec(s);
      if (m) {
        if (inMoves) {
          if (Object.keys(headers).length && moveLines.length) {
            games.push({ headers, movetext: moveLines.join(' ') });
          }
          headers = {};
          moveLines = [];
          inMoves = false;
        }
        headers[m[1]] = m[2];
      } else if (s) {
        inMoves = true;
        moveLines.push(s);
      }
    }
    if (Object.keys(headers).length && moveLines.length) {
      games.push({ headers, movetext: moveLines.join(' ') });
    }
    return games;
  }

  function inferTimeControl(tcStr) {
    if (!tcStr || tcStr === '-' || tcStr === '?') return { timeClass: 'classical', timeControl: 'OTB' };
    const m = /^(\d+)\+(\d+)$/.exec(String(tcStr).trim());
    let est = 0;
    let disp = String(tcStr).trim();
    if (m) {
      const base = parseInt(m[1], 10);
      const inc = parseInt(m[2], 10);
      est = base + 40 * inc;
      const baseLabel = base % 60 === 0 ? String(base / 60) : (base / 60).toFixed(1).replace(/\.0$/, '');
      disp = `${baseLabel}+${inc}`;
    } else if (/^\d+$/.test(disp)) {
      const base = parseInt(disp, 10);
      if (base >= 86400) return { timeClass: 'classical', timeControl: 'Daily' };
      est = base;
      disp = base % 60 === 0 ? `${base / 60}+0` : `${base}s`;
    } else {
      return { timeClass: 'rapid', timeControl: disp };
    }
    if (est < 180) return { timeClass: 'bullet', timeControl: disp };
    if (est < 480) return { timeClass: 'blitz', timeControl: disp };
    if (est < 1500) return { timeClass: 'rapid', timeControl: disp };
    return { timeClass: 'classical', timeControl: disp };
  }

  function mapTermination(rawTerm, result, moves) {
    const tokens = (moves || '').trim().split(/\s+/);
    const last = tokens[tokens.length - 1] || '';
    if (last.endsWith('#')) return 'Checkmate';
    if (result === '1/2-1/2') return 'Draw';
    const low = String(rawTerm || '').toLowerCase();
    if (low.includes('time') || low.includes('flag')) return 'Time forfeit';
    if (low.includes('mate')) return 'Checkmate';
    return 'Resignation';
  }

  function mapChessComResult(g) {
    const wRes = String((g.white && g.white.result) || '').toLowerCase();
    const bRes = String((g.black && g.black.result) || '').toLowerCase();
    if (wRes === 'win') {
      return {
        result: '1-0',
        termination:
          bRes === 'checkmated' ? 'Checkmate' : bRes === 'timeout' ? 'Time forfeit' : 'Resignation'
      };
    }
    if (bRes === 'win') {
      return {
        result: '0-1',
        termination:
          wRes === 'checkmated' ? 'Checkmate' : wRes === 'timeout' ? 'Time forfeit' : 'Resignation'
      };
    }
    return { result: '1/2-1/2', termination: 'Draw' };
  }

  function validateMovesLegal(moves) {
    if (!moves) return false;
    const plies = moves.split(/\s+/).filter(Boolean).length;
    if (plies < 16 || plies > 160) return false;
    if (typeof ChessApp.ChessEngine !== 'function') return true;
    try {
      const test = new ChessApp.ChessEngine();
      const res = test.loadPGN(moves);
      return !!(res && res.ok && test.timeline.length >= 17);
    } catch (_) {
      return false;
    }
  }

  function shuffleArray(arr) {
    const copy = arr.slice();
    for (let i = copy.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    return copy;
  }

  function pickRandom(arr) {
    return arr[Math.floor(Math.random() * arr.length)];
  }

  function createGameProvider() {
    const seenIds = new Set();
    const liveQueues = {
      lichess: [],
      chesscom: []
    };
    const clubMembersCache = new Map();
    let activeAbort = null;

    function cancelPending() {
      if (activeAbort) {
        try {
          activeAbort.abort();
        } catch (_) {}
        activeAbort = null;
      }
    }

    function createLinkedSignal(outerSignal, timeoutMs) {
      const controller = new AbortController();
      const timer = setTimeout(() => {
        try {
          controller.abort();
        } catch (_) {}
      }, timeoutMs);
      if (outerSignal) {
        outerSignal.addEventListener(
          'abort',
          () => {
            try {
              controller.abort();
            } catch (_) {}
          },
          { once: true }
        );
      }
      return {
        signal: controller.signal,
        abort: () => controller.abort(),
        cleanup: () => clearTimeout(timer)
      };
    }

    async function readStreamLimit(resp, maxBytes, controller) {
      if (!resp.body || typeof resp.body.getReader !== 'function') {
        const txt = await resp.text();
        return { text: txt.slice(0, maxBytes), truncated: txt.length > maxBytes };
      }
      const reader = resp.body.getReader();
      const decoder = new TextDecoder('utf-8');
      let result = '';
      let received = 0;
      let truncated = false;
      try {
        while (received < maxBytes) {
          const { done, value } = await reader.read();
          if (done) break;
          received += value.byteLength;
          result += decoder.decode(value, { stream: true });
          if (received >= maxBytes) {
            truncated = true;
            try {
              controller.abort();
            } catch (_) {}
            break;
          }
        }
        result += decoder.decode();
      } catch (err) {
        if (!result) throw err;
        truncated = true;
      } finally {
        try {
          reader.releaseLock();
        } catch (_) {}
      }
      return { text: result, truncated };
    }

    async function fetchLiveLichessBatch(timeClass, outerSignal) {
      const linked = createLinkedSignal(outerSignal, 8000);
      try {
        const tourneyResp = await fetch('https://lichess.org/api/tournament', {
          signal: linked.signal,
          headers: { Accept: 'application/json' }
        });
        if (!tourneyResp.ok) return [];
        const data = await tourneyResp.json();
        const arenas = [];
        for (const bucket of ['finished', 'started']) {
          const list = Array.isArray(data[bucket]) ? data[bucket] : [];
          for (const t of list) {
            const variant = t && t.variant && t.variant.key;
            const perf = t && t.perf && t.perf.key;
            if (variant !== 'standard') continue;
            if (!['bullet', 'blitz', 'rapid', 'classical'].includes(perf)) continue;
            if (timeClass !== 'all' && perf !== timeClass) continue;
            if (!t.id) continue;
            arenas.push({
              id: t.id,
              name: t.fullName || 'Lichess Arena',
              perf,
              capped: !!(t.maxRating && t.maxRating.rating)
            });
          }
        }
        if (!arenas.length) return [];

        const capped = arenas.filter((a) => a.capped);
        const chosen =
          capped.length && Math.random() < 0.65 ? pickRandom(capped) : pickRandom(arenas);

        const streamLinked = createLinkedSignal(outerSignal, 7000);
        try {
          const gamesResp = await fetch(
            `https://lichess.org/api/tournament/${encodeURIComponent(chosen.id)}/games?opening=true&clocks=false&evals=false`,
            {
              signal: streamLinked.signal,
              headers: { Accept: 'application/x-chess-pgn' }
            }
          );
          if (!gamesResp.ok) return [];
          const { text: pgnText, truncated } = await readStreamLimit(gamesResp, 46000, streamLinked);
          const rawBlocks = parsePgnBlocks(pgnText);
          // Discard trailing block if stream was cut mid-game
          if (truncated && rawBlocks.length > 0) rawBlocks.pop();
          const blocks = shuffleArray(rawBlocks);
          const added = [];
          for (const { headers: h, movetext } of blocks) {
            if ((h.Variant || 'Standard').toLowerCase() !== 'standard') continue;
            if (h.FEN || h.SetUp) continue;
            const result = h.Result || '';
            if (!['1-0', '0-1', '1/2-1/2'].includes(result)) continue;
            const whiteElo = parseInt(h.WhiteElo || '0', 10);
            const blackElo = parseInt(h.BlackElo || '0', 10);
            if (
              !Number.isFinite(whiteElo) ||
              !Number.isFinite(blackElo) ||
              whiteElo < 400 ||
              whiteElo > 2850 ||
              blackElo < 400 ||
              blackElo > 2850
            ) {
              continue;
            }
            const moves = cleanMovetextJs(movetext);
            if (!validateMovesLegal(moves)) continue;
            const site = h.Site || '';
            const id = `li-live-${h.GameId || site.split('/').pop() || `${whiteElo}-${blackElo}-${moves.slice(0, 12)}`}`;
            if (seenIds.has(id)) continue;
            const tcInfo = inferTimeControl(h.TimeControl || '');
            added.push({
              id,
              source: 'lichess',
              platformLabel: 'Lichess',
              timeClass: chosen.perf || tcInfo.timeClass,
              timeControl: tcInfo.timeControl,
              result,
              termination: mapTermination(h.Termination, result, moves),
              white: h.White || 'Anonymous',
              black: h.Black || 'Anonymous',
              whiteElo,
              blackElo,
              eco: h.ECO || '',
              opening: h.Opening || '',
              event: h.Event || chosen.name,
              date: h.UTCDate || h.Date || '',
              site: site.startsWith('http') ? site : '',
              moves,
              isLive: true
            });
            if (added.length >= 6) break;
          }
          return added;
        } finally {
          streamLinked.cleanup();
        }
      } catch (_) {
        return [];
      } finally {
        linked.cleanup();
      }
    }

    async function getChessComMembers(outerSignal) {
      const club = pickRandom(CHESSCOM_CLUBS);
      if (clubMembersCache.has(club)) {
        return clubMembersCache.get(club);
      }
      const linked = createLinkedSignal(outerSignal, 6000);
      try {
        const resp = await fetch(`https://api.chess.com/pub/club/${club}/members`, {
          signal: linked.signal
        });
        if (!resp.ok) return [];
        const data = await resp.json();
        const names = [];
        for (const bucket of ['weekly', 'monthly']) {
          const list = Array.isArray(data[bucket]) ? data[bucket] : [];
          for (const m of list.slice(0, 120)) {
            if (m && m.username) names.push(m.username);
          }
        }
        const unique = Array.from(new Set(names));
        if (unique.length) clubMembersCache.set(club, unique);
        return unique;
      } catch (_) {
        return [];
      } finally {
        linked.cleanup();
      }
    }

    async function fetchLiveChessComBatch(timeClass, outerSignal) {
      const members = await getChessComMembers(outerSignal);
      if (!members.length) return [];
      const picks = shuffleArray(members).slice(0, 3);
      const added = [];

      for (const user of picks) {
        if (added.length >= 5) break;
        const linked = createLinkedSignal(outerSignal, 6000);
        try {
          const archResp = await fetch(
            `https://api.chess.com/pub/player/${encodeURIComponent(user.toLowerCase())}/games/archives`,
            { signal: linked.signal }
          );
          if (!archResp.ok) continue;
          const archData = await archResp.json();
          const archives = Array.isArray(archData.archives) ? archData.archives : [];
          if (!archives.length) continue;

          const monthResp = await fetch(archives[archives.length - 1], { signal: linked.signal });
          if (!monthResp.ok) continue;
          const contentLen = parseInt(monthResp.headers.get('Content-Length') || '0', 10);
          if (contentLen > 1.5 * 1024 * 1024) continue;
          const monthData = await monthResp.json();
          const games = shuffleArray(Array.isArray(monthData.games) ? monthData.games : []);

          let perUser = 0;
          for (const g of games) {
            if (added.length >= 5 || perUser >= 2) break;
            if (!g || g.rules !== 'chess' || !g.rated || !g.pgn) continue;
            if (g.pgn.includes('[FEN ') || g.pgn.includes('[SetUp ')) continue;
            const rawTc = g.time_class || '';
            const tc = rawTc === 'daily' ? 'classical' : rawTc;
            if (!['bullet', 'blitz', 'rapid', 'classical'].includes(tc)) continue;
            if (timeClass !== 'all' && tc !== timeClass) continue;
            const whiteElo = parseInt((g.white && g.white.rating) || '0', 10);
            const blackElo = parseInt((g.black && g.black.rating) || '0', 10);
            if (
              whiteElo < 400 ||
              whiteElo > 2850 ||
              blackElo < 400 ||
              blackElo > 2850
            ) {
              continue;
            }
            const parsed = parsePgnBlocks(g.pgn);
            if (!parsed.length) continue;
            const { headers: h, movetext } = parsed[0];
            const moves = cleanMovetextJs(movetext);
            if (!validateMovesLegal(moves)) continue;
            const url = g.url || '';
            const id = `cc-live-${url.split('/').pop() || `${whiteElo}-${blackElo}-${moves.slice(0, 12)}`}`;
            if (seenIds.has(id)) continue;
            const { result, termination } = mapChessComResult(g);
            const tcInfo = inferTimeControl(String(g.time_control || ''));
            let opening = '';
            const ecoUrl = g.eco || h.ECOUrl || '';
            if (ecoUrl) {
              opening = ecoUrl
                .replace(/\/+$/, '')
                .split('/')
                .pop()
                .replace(/-/g, ' ')
                .replace(/\s+\d+.*$/, '')
                .trim();
            }
            added.push({
              id,
              source: 'chesscom',
              platformLabel: 'Chess.com',
              timeClass: tc,
              timeControl: tcInfo.timeControl,
              result,
              termination,
              white: (g.white && g.white.username) || 'Player',
              black: (g.black && g.black.username) || 'Player',
              whiteElo,
              blackElo,
              eco: h.ECO || '',
              opening,
              event: `Rated ${tc.charAt(0).toUpperCase() + tc.slice(1)} game`,
              date: h.Date || '',
              site: url.startsWith('http') ? url : '',
              moves,
              isLive: true
            });
            perUser += 1;
          }
        } catch (_) {
          continue;
        } finally {
          linked.cleanup();
        }
      }
      return added;
    }

    function popFromLiveQueue(source, timeClass) {
      const queues = source === 'all' ? shuffleArray(['lichess', 'chesscom']) : [source];
      for (const key of queues) {
        const q = liveQueues[key];
        if (!q || !q.length) continue;
        const idx = q.findIndex(
          (g) => !seenIds.has(g.id) && (timeClass === 'all' || g.timeClass === timeClass)
        );
        if (idx !== -1) {
          const [picked] = q.splice(idx, 1);
          seenIds.add(picked.id);
          return picked;
        }
      }
      return null;
    }

    function pickFromBundled(source, timeClass) {
      const pool = Array.isArray(ChessApp.GUESS_ELO_GAMES) ? ChessApp.GUESS_ELO_GAMES : [];
      if (!pool.length) return { game: null, notice: '' };

      const strict = pool.filter(
        (g) =>
          (source === 'all' || g.source === source) &&
          (timeClass === 'all' || g.timeClass === timeClass)
      );
      let candidates = strict;
      let notice = '';

      if (!candidates.length && timeClass !== 'all') {
        candidates = pool.filter((g) => source === 'all' || g.source === source);
        if (candidates.length) {
          notice = `No bundled ${timeClass} games for that source — picked another speed.`;
        }
      }
      if (!candidates.length) {
        candidates = pool;
        notice = 'No matching bundled games — picked from all pools.';
      }

      let unseen = candidates.filter((g) => !seenIds.has(g.id));
      if (!unseen.length) {
        // Reset seen IDs for this filtered subset so players can keep playing endlessly
        for (const g of candidates) seenIds.delete(g.id);
        unseen = candidates;
      }

      const chosen = pickRandom(unseen);
      seenIds.add(chosen.id);
      return { game: chosen, notice };
    }

    async function getNextGame({ source = 'all', timeClass = 'all', preferLive = true, onStatus } = {}) {
      cancelPending();
      const abortController = new AbortController();
      activeAbort = abortController;

      const canTryLive = preferLive && source !== 'otb';
      const tryLiveThisRound =
        canTryLive && (source !== 'all' || Math.random() < 0.65);

      if (tryLiveThisRound) {
        const queued = popFromLiveQueue(source, timeClass);
        if (queued) {
          activeAbort = null;
          return { game: queued, origin: 'live', notice: '' };
        }

        const tryOrder =
          source === 'all' ? shuffleArray(['lichess', 'chesscom']) : [source];
        for (const targetSrc of tryOrder) {
          if (onStatus) {
            onStatus(
              `Fetching live ${targetSrc === 'lichess' ? 'Lichess' : 'Chess.com'} game…`
            );
          }

          const batch =
            targetSrc === 'lichess'
              ? await fetchLiveLichessBatch(timeClass, abortController.signal)
              : await fetchLiveChessComBatch(timeClass, abortController.signal);

          if (abortController.signal.aborted) {
            return { game: null, cancelled: true, notice: '' };
          }

          if (batch.length) {
            liveQueues[targetSrc].push(...batch);
            const picked = popFromLiveQueue(targetSrc, timeClass);
            if (picked) {
              activeAbort = null;
              return { game: picked, origin: 'live', notice: '' };
            }
          }
        }
      }

      activeAbort = null;
      const { game, notice } = pickFromBundled(source, timeClass);
      const fallbackNote =
        tryLiveThisRound && !notice ? 'Live fetch unavailable — using bundled game.' : notice;
      return { game, origin: 'bundled', notice: fallbackNote };
    }

    return {
      getNextGame,
      cancelPending,
      resetSeen: () => seenIds.clear()
    };
  }

  ChessApp.GuessElo = {
    MIN_ELO,
    MAX_ELO,
    ELO_STEP,
    MAX_PLAYER_SCORE,
    MAX_ROUND_SCORE,
    CHALLENGE_ROUNDS,
    HINT_COSTS,
    parseEloInput,
    clampElo,
    scoreSingleElo,
    evaluateGuess,
    generateBracketHint,
    loadStats,
    saveStats,
    recordResult,
    buildGamePgn,
    formatTimeClass,
    formatResultLabel,
    formatPlatformBadge,
    countFullMoves,
    createGameProvider
  };
})(window);
