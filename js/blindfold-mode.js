/**
 * Blindfold Practice Mode Controller
 * Orchestrates all 5 sub-modes:
 *   1. Game vs Bot (Stockfish 1-8, Maia, Custom Bots + 4 visibility tiers + Progressive Fade)
 *   2. Visualization & Blindfold Tactics (Memory Flash, Frozen-Board Calculation, Piece-List)
 *   3. Board Vision Drills (Square Color, Coordinate Click, Line/Diagonal, Knight Path, Piece Attack)
 *   4. Position Recall / Memory (Full Reconstruction w/ Visual Diff + 5-Question Rapid Quiz)
 *   5. Blindfold Endgame Drills (3-tier curated curriculum vs Stockfish w/ badges)
 */
(function (global) {
  'use strict';

  const ChessApp = (global.ChessApp = global.ChessApp || {});

  const PREFS_STORAGE_KEY = 'chess_blindfold_prefs_v1';
  const PEEK_DURATION_MS = 2500;

  const DEFAULT_PREFS = {
    subMode: 'game', // 'game' | 'tactics' | 'vision' | 'recall' | 'endgame'
    visibilityMode: 'empty', // 'empty' | 'progressive' | 'silhouette' | 'hidden'
    progressiveStyle: 'after-move', // 'after-move' | 'per-piece'
    progressiveMoveN: 5,
    peekBudget: 'limited', // 'unlimited' | 'limited' | 'strict'
    peekLimit: 3,
    showCoordinates: true,
    showLastMove: false,
    strict3Strikes: false,
    moveLogMode: 'full', // 'full' | 'last' | 'hidden'
    ttsEnabled: true,
    ttsRate: 1.0,

    // Game settings
    gameOpponentType: 'stockfish', // 'stockfish' | 'maia' | 'custom'
    gameSfLevel: 3,
    gameMaiaElo: 1500,
    gameCustomBotId: '',
    gameSide: 'w', // 'w' | 'b' | 'random'
    gameStartType: 'standard', // 'standard' | 'opening' | 'fen'
    gameOpeningPgn: '1. e4 e5 2. Nf3 Nc6 3. Bb5',
    gameCustomFen: '',

    // Tactics settings
    tacticStyle: 'flash', // 'flash' | 'frozen' | 'piecelist'
    tacticDiff: 'all',
    tacticTheme: 'all',
    tacticFlashSec: 10,

    // Vision settings
    visionDrill: 'color', // 'color' | 'coord' | 'line' | 'knight' | 'attack'
    visionPacing: 'sprint', // 'sprint' | 'endless'
    visionPerspective: 'w', // 'w' | 'b' | 'random'

    // Recall settings
    recallMode: 'reconstruct', // 'reconstruct' | 'quiz'
    recallTier: 'beginner', // 'beginner' | 'intermediate' | 'advanced' | 'full'
    recallStudySec: 10,

    // Endgame settings
    endgameSfLevel: 5,
    endgameStartFlow: 'study' // 'study' | 'piecelist'
  };

  function escapeHtml(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function createBlindfoldController(deps) {
    const engine = deps.engine;
    const boardUI = deps.boardUI;
    const sound = deps.sound;
    const stockfish = deps.stockfish;
    const maiaClient = deps.maiaClient;
    const safeStorage = deps.safeStorage;
    const Data = ChessApp.BlindfoldData;
    const Speech = ChessApp.BlindfoldSpeech;
    const Stats = ChessApp.BlindfoldStats;

    // Load preferences safely with type/range validation
    let prefs = Object.assign({}, DEFAULT_PREFS);
    try {
      const savedRaw = safeStorage ? safeStorage.getItem(PREFS_STORAGE_KEY) : null;
      if (savedRaw) {
        const parsed = JSON.parse(savedRaw);
        if (parsed && typeof parsed === 'object') {
          Object.assign(prefs, parsed);
          if (!['game', 'tactics', 'vision', 'recall', 'endgame'].includes(prefs.subMode)) prefs.subMode = 'game';
          prefs.tacticFlashSec = Math.max(0, Math.min(60, Number(prefs.tacticFlashSec) || 0));
          prefs.peekLimit = Math.max(1, Math.min(20, Number(prefs.peekLimit) || 3));
          prefs.ttsRate = Math.max(0.6, Math.min(2.0, Number(prefs.ttsRate) || 1.0));
          prefs.recallStudySec = Math.max(0, Math.min(120, Number(prefs.recallStudySec) || 10));
        }
      }
    } catch (_) {}

    function savePrefs() {
      try {
        if (safeStorage) safeStorage.setItem(PREFS_STORAGE_KEY, JSON.stringify(prefs));
      } catch (_) {}
    }

    // DOM References
    const sectionEl = document.getElementById('blindfold-only-section');
    const consoleStageEl = document.getElementById('blindfold-console-stage');
    const statsBarEl = document.getElementById('bf-stats-summary');
    const settingsToggleBtn = document.getElementById('btn-bf-toggle-settings');
    const settingsBodyEl = document.getElementById('bf-settings-body');
    const inputBarEl = document.getElementById('bf-input-bar');
    const sanInputEl = document.getElementById('bf-san-input');
    const btnSubmitSan = document.getElementById('btn-bf-submit-san');
    const btnVoice = document.getElementById('btn-bf-voice');
    const btnRepeatSpeech = document.getElementById('btn-bf-repeat');
    const btnPeek = document.getElementById('btn-bf-peek');
    const inputFeedbackEl = document.getElementById('bf-input-feedback');
    const moveLogWrapEl = document.getElementById('bf-movelog-wrap');
    const moveLogBodyEl = document.getElementById('bf-movelog-body');
    const gameOverCardEl = document.getElementById('bf-gameover-card');

    // Runtime state
    let active = false;
    let sessionSeq = 0;
    let isPeeking = false;
    let peekTimer = null;
    let peekCountdownInterval = null;
    let peekRemainingMs = 0;
    let peeksUsed = 0;
    let illegalAttempts = 0;
    let lastSpokenText = '';
    let lastAnnouncedMoveText = '';
    let setupCollapsed = false;

    // Timers
    let studyInterval = null;
    let studyEndsAt = 0;
    let studyTotalMs = 0;
    let tacticReplyTimer = null;
    let visionSprintInterval = null;
    let visionFeedbackTimer = null;
    let botThinking = false;

    // Sub-mode 1: Game state
    let gameState = {
      active: false,
      finished: false,
      playerColor: 'w',
      botColor: 'b',
      resultLabel: '',
      resultDetail: '',
      opponentLabel: 'Stockfish Lv.3',
      movedSquares: new Set(),
      openingName: ''
    };

    // Sub-mode 2: Tactics state
    let tacticState = {
      puzzle: null,
      phase: 'idle', // 'idle' | 'study' | 'playing' | 'solved' | 'failed'
      playerColor: 'w',
      moveIndex: 0,
      frozenBoard: null,
      hintLevel: 0,
      feedback: '',
      feedbackKind: '', // '' | 'ok' | 'err' | 'info'
      autoReplying: false
    };

    // Sub-mode 3: Vision state
    let visionState = {
      running: false,
      secondsLeft: 60,
      score: 0,
      streak: 0,
      bestStreak: 0,
      attempts: 0,
      correct: 0,
      reactionSumMs: 0,
      promptShownAt: 0,
      question: null,
      knightCurrentSq: -1,
      knightTrail: [],
      knightSteps: 0,
      lastFeedback: '',
      lastFeedbackKind: '',
      summaryText: '',
      highlightMap: new Map(),
      badgeMap: new Map()
    };

    // Sub-mode 4: Recall state
    let recallState = {
      position: null,
      phase: 'idle', // 'idle' | 'study' | 'testing' | 'graded'
      targetBoard: null,
      userBoard: null,
      selectedBrush: 'wP', // 'wK','wQ','wR','wB','wN','wP','bK',...,'erase'
      gradeResult: null,
      quizQuestions: [],
      quizIndex: 0,
      quizCorrect: 0,
      quizAnswered: false,
      quizLastChoice: '',
      showRevealDuringGrade: false
    };

    // Sub-mode 5: Endgame state
    let endgameState = {
      drill: null,
      phase: 'idle', // 'idle' | 'study' | 'playing' | 'won' | 'draw-held' | 'failed'
      playerColor: 'w',
      botColor: 'b',
      startMovesPlayed: 0,
      movesPlayedByPlayer: 0,
      feedback: '',
      resultLabel: '',
      resultDetail: '',
      movedSquares: new Set()
    };

    // Build flattened opening list lazily so openings-data.js can load on demand
    const allOpenings = [];
    function ensureAllOpeningsPopulated() {
      if (allOpenings.length > 0) return allOpenings;
      if (Array.isArray(ChessApp.OPENINGS_CATALOG)) {
        for (const fam of ChessApp.OPENINGS_CATALOG) {
          if (!fam || !Array.isArray(fam.variations)) continue;
          for (const v of fam.variations.slice(0, 6)) {
            if (v && v.pgn) {
              allOpenings.push({
                label: `${fam.name}: ${v.v} (${v.eco})`,
                eco: v.eco || '',
                pgn: v.pgn
              });
            }
          }
        }
      }
      return allOpenings;
    }
    ensureAllOpeningsPopulated();

    // -------------------------------------------------------------------------
    // Utility & Timer Cleanup
    // -------------------------------------------------------------------------

    function clearTimers() {
      if (peekTimer) { clearTimeout(peekTimer); peekTimer = null; }
      if (peekCountdownInterval) { clearInterval(peekCountdownInterval); peekCountdownInterval = null; }
      if (studyInterval) { clearInterval(studyInterval); studyInterval = null; }
      if (tacticReplyTimer) { clearTimeout(tacticReplyTimer); tacticReplyTimer = null; }
      if (visionSprintInterval) { clearInterval(visionSprintInterval); visionSprintInterval = null; }
      if (visionFeedbackTimer) { clearTimeout(visionFeedbackTimer); visionFeedbackTimer = null; }
      isPeeking = false;
      peekRemainingMs = 0;
    }

    function stopAsyncWork() {
      clearTimers();
      botThinking = false;
      tacticState.autoReplying = false;
      visionState.running = false;
      Speech.cancel();
      Speech.stopListening();
      if (btnVoice) btnVoice.classList.remove('listening');
      if (stockfish && typeof stockfish.stop === 'function') stockfish.stop();
      if (maiaClient && typeof maiaClient.stop === 'function') maiaClient.stop();
    }

    function speakText(text, force = false) {
      if (!text) return;
      lastSpokenText = text;
      if (!force && !prefs.ttsEnabled) return;
      Speech.speak(text, { enabled: true, rate: prefs.ttsRate });
    }

    function setInputFeedback(msg, kind = '') {
      if (!inputFeedbackEl) return;
      if (!msg) {
        inputFeedbackEl.textContent = '';
        inputFeedbackEl.className = 'bf-input-feedback hidden';
        return;
      }
      inputFeedbackEl.textContent = msg;
      inputFeedbackEl.className = `bf-input-feedback ${kind ? 'bf-fb-' + kind : ''}`;
    }

    function getPeekMaxCount() {
      if (prefs.peekBudget === 'strict') return 0;
      if (prefs.peekBudget === 'unlimited') return Infinity;
      return Math.max(1, Number(prefs.peekLimit) || 3);
    }

    function canPeekNow() {
      if (isPeeking) return false;
      if (prefs.subMode === 'vision' || prefs.subMode === 'recall') return false;
      const inPlayable =
        (prefs.subMode === 'game' && gameState.active && !gameState.finished) ||
        (prefs.subMode === 'tactics' && tacticState.phase === 'playing') ||
        (prefs.subMode === 'endgame' && endgameState.phase === 'playing');
      if (!inPlayable) return false;
      const maxP = getPeekMaxCount();
      return maxP === Infinity || peeksUsed < maxP;
    }

    function updatePeekButton() {
      if (!btnPeek) return;
      const showPeek = prefs.subMode === 'game' || prefs.subMode === 'tactics' || prefs.subMode === 'endgame';
      btnPeek.classList.toggle('hidden', !showPeek);
      if (!showPeek) return;

      if (isPeeking) {
        const secs = Math.max(0.1, peekRemainingMs / 1000).toFixed(1);
        btnPeek.textContent = `👁 Peeking (${secs}s)`;
        btnPeek.disabled = true;
        btnPeek.classList.add('peeking');
        return;
      }
      btnPeek.classList.remove('peeking');
      if (prefs.peekBudget === 'strict') {
        btnPeek.textContent = '🔒 Strict (0 Peeks)';
        btnPeek.disabled = true;
      } else if (prefs.peekBudget === 'unlimited') {
        btnPeek.textContent = `👁 Peek (${peeksUsed} used)`;
        btnPeek.disabled = !canPeekNow();
      } else {
        const maxP = getPeekMaxCount();
        const left = Math.max(0, maxP - peeksUsed);
        btnPeek.textContent = `👁 Peek (${left}/${maxP})`;
        btnPeek.disabled = !canPeekNow();
      }
    }

    function triggerPeek() {
      if (!canPeekNow()) {
        setInputFeedback(
          prefs.peekBudget === 'strict'
            ? 'Peeking is disabled in Strict mode.'
            : 'No peeks remaining.',
          'err'
        );
        return;
      }
      peeksUsed++;
      isPeeking = true;
      peekRemainingMs = PEEK_DURATION_MS;
      if (peekTimer) clearTimeout(peekTimer);
      if (peekCountdownInterval) clearInterval(peekCountdownInterval);

      syncAllBlindfoldUI();
      peekCountdownInterval = setInterval(() => {
        peekRemainingMs = Math.max(0, peekRemainingMs - 100);
        updatePeekButton();
      }, 100);

      peekTimer = setTimeout(() => {
        peekTimer = null;
        if (peekCountdownInterval) {
          clearInterval(peekCountdownInterval);
          peekCountdownInterval = null;
        }
        isPeeking = false;
        peekRemainingMs = 0;
        syncAllBlindfoldUI();
      }, PEEK_DURATION_MS);
    }

    function getEffectiveVisibilityMode() {
      if (prefs.subMode === 'game') {
        if (!gameState.active || gameState.finished) return 'none';
        return prefs.visibilityMode;
      }
      if (prefs.subMode === 'tactics') {
        if (tacticState.phase === 'study' || tacticState.phase === 'solved' || tacticState.phase === 'failed') {
          return 'none';
        }
        if (tacticState.phase === 'playing') {
          if (prefs.tacticStyle === 'piecelist') return 'hidden';
          if (prefs.tacticStyle === 'frozen') return 'none';
          return prefs.visibilityMode === 'progressive' ? 'empty' : prefs.visibilityMode;
        }
        return 'none';
      }
      if (prefs.subMode === 'endgame') {
        if (endgameState.phase === 'study' || endgameState.phase === 'won' || endgameState.phase === 'draw-held' || endgameState.phase === 'failed') {
          return 'none';
        }
        if (endgameState.phase === 'playing') {
          if (prefs.endgameStartFlow === 'piecelist') {
            return prefs.visibilityMode === 'progressive' ? 'hidden' : prefs.visibilityMode;
          }
          return prefs.visibilityMode === 'progressive' ? 'empty' : prefs.visibilityMode;
        }
        return 'none';
      }
      if (prefs.subMode === 'vision') {
        if (prefs.visionDrill === 'coord' || prefs.visionDrill === 'knight') {
          return 'empty';
        }
        return 'hidden';
      }
      if (prefs.subMode === 'recall') {
        if (recallState.phase === 'study') return 'none';
        if (recallState.phase === 'testing' && prefs.recallMode === 'quiz') return 'hidden';
        if (recallState.phase === 'graded' && prefs.recallMode === 'quiz') return 'none';
        return 'none';
      }
      return 'none';
    }

    function usesConsoleStage() {
      if (isPeeking) return false;
      if (prefs.subMode === 'game') {
        return gameState.active && !gameState.finished && prefs.visibilityMode === 'hidden';
      }
      if (prefs.subMode === 'tactics') {
        return tacticState.phase === 'playing' && prefs.tacticStyle === 'piecelist';
      }
      if (prefs.subMode === 'vision') {
        return prefs.visionDrill !== 'coord' && prefs.visionDrill !== 'knight';
      }
      if (prefs.subMode === 'recall') {
        return recallState.phase === 'testing' && prefs.recallMode === 'quiz';
      }
      if (prefs.subMode === 'endgame') {
        return (
          endgameState.phase === 'playing' &&
          (prefs.visibilityMode === 'hidden' ||
            (prefs.endgameStartFlow === 'piecelist' && prefs.visibilityMode === 'progressive'))
        );
      }
      return false;
    }

    function isMaterialHidden() {
      if (isPeeking) return false;
      if (prefs.subMode === 'game') return gameState.active && !gameState.finished;
      if (prefs.subMode === 'tactics') return tacticState.phase === 'playing';
      if (prefs.subMode === 'endgame') return endgameState.phase === 'playing';
      if (prefs.subMode === 'vision' || prefs.subMode === 'recall') return true;
      return false;
    }

    function computeProgressiveProps(movedSet) {
      const fullMovesCompleted = Math.floor(Math.max(0, engine.timeline.length - 1) / 2);
      if (prefs.progressiveStyle === 'per-piece') {
        return { pieceOpacity: 1, fadedSquares: movedSet };
      }
      const targetN = Math.max(1, Number(prefs.progressiveMoveN) || 5);
      if (fullMovesCompleted >= targetN) {
        return { pieceOpacity: 0, fadedSquares: null };
      }
      const rem = targetN - fullMovesCompleted;
      if (rem === 1) return { pieceOpacity: 0.28, fadedSquares: null };
      if (rem === 2) return { pieceOpacity: 0.62, fadedSquares: null };
      return { pieceOpacity: 1, fadedSquares: null };
    }

    function buildBoardConfig() {
      const effMode = getEffectiveVisibilityMode();

      if (prefs.subMode === 'vision') {
        return {
          mode: 'empty',
          showCoordinates: false,
          showLastMove: false,
          showCheck: false,
          showLegalHints: false,
          antiLeakClick: false,
          isPeeking: false,
          customHighlights: visionState.highlightMap,
          squareBadges: visionState.badgeMap,
          onSquareClick: (sq) => handleVisionSquareClick(sq)
        };
      }

      if (prefs.subMode === 'recall') {
        if (recallState.phase === 'study') {
          return {
            mode: 'none',
            customBoard: recallState.targetBoard,
            showCoordinates: prefs.showCoordinates,
            showLastMove: false,
            showCheck: false,
            showLegalHints: false,
            antiLeakClick: false,
            isPeeking: false
          };
        }
        if (recallState.phase === 'testing' && prefs.recallMode === 'reconstruct') {
          return {
            mode: 'none',
            customBoard: recallState.userBoard,
            showCoordinates: prefs.showCoordinates,
            showLastMove: false,
            showCheck: false,
            showLegalHints: false,
            antiLeakClick: false,
            isPeeking: false,
            onSquareClick: (sq) => handleRecallSquareClick(sq)
          };
        }
        if (recallState.phase === 'graded') {
          if (prefs.recallMode === 'quiz' || !recallState.gradeResult) {
            return {
              mode: 'none',
              customBoard: recallState.targetBoard,
              showCoordinates: prefs.showCoordinates,
              showLastMove: false,
              showCheck: false,
              showLegalHints: false,
              antiLeakClick: false,
              isPeeking: false
            };
          }
          return {
            mode: 'none',
            customBoard: recallState.showRevealDuringGrade
              ? recallState.targetBoard
              : recallState.userBoard,
            diffOverlays: recallState.showRevealDuringGrade
              ? null
              : recallState.gradeResult.diffMap,
            showCoordinates: prefs.showCoordinates,
            showLastMove: false,
            showCheck: false,
            showLegalHints: false,
            antiLeakClick: false,
            isPeeking: false
          };
        }
        return {
          mode: 'none',
          showCoordinates: prefs.showCoordinates,
          showLastMove: false,
          showCheck: false,
          showLegalHints: false,
          antiLeakClick: false,
          isPeeking: false
        };
      }

      // Game, Tactics, or Endgame
      const isTacticFrozen =
        prefs.subMode === 'tactics' &&
        tacticState.phase === 'playing' &&
        prefs.tacticStyle === 'frozen' &&
        tacticState.frozenBoard;

      const prog =
        effMode === 'progressive'
          ? computeProgressiveProps(
              prefs.subMode === 'endgame' ? endgameState.movedSquares : gameState.movedSquares
            )
          : { pieceOpacity: 1, fadedSquares: null };

      const antiLeak =
        !isPeeking &&
        effMode !== 'none' &&
        ((prefs.subMode === 'game' && gameState.active && !gameState.finished) ||
          (prefs.subMode === 'tactics' && tacticState.phase === 'playing') ||
          (prefs.subMode === 'endgame' && endgameState.phase === 'playing'));

      return {
        mode: isTacticFrozen ? 'none' : effMode,
        frozenBoard: isTacticFrozen ? tacticState.frozenBoard : null,
        pieceOpacity: prog.pieceOpacity,
        fadedSquares: prog.fadedSquares,
        showCoordinates: prefs.showCoordinates,
        showLastMove: isPeeking || prefs.showLastMove,
        showCheck: isPeeking,
        showLegalHints: isPeeking,
        antiLeakClick: antiLeak,
        isPeeking,
        onBlindMoveAttempt: () => handleIllegalAttempt('Illegal move — try again.')
      };
    }

    function handleIllegalAttempt(reasonText) {
      illegalAttempts++;
      if (sound) sound.playIllegal();
      const maxStrikes = 3;
      if (prefs.strict3Strikes) {
        const msg = `${reasonText} (Strike ${illegalAttempts}/${maxStrikes})`;
        setInputFeedback(msg, 'err');
        speakText(`Illegal move, strike ${illegalAttempts}`);
        if (illegalAttempts >= maxStrikes) {
          if (prefs.subMode === 'game' && gameState.active && !gameState.finished) {
            finishBlindfoldGame('loss', 'Lost by 3-strikes rule (3 illegal moves).');
            return;
          }
          if (prefs.subMode === 'tactics' && tacticState.phase === 'playing') {
            tacticState.phase = 'failed';
            tacticState.feedback = 'Failed: 3 illegal moves (Strict 3-Strikes).';
            tacticState.feedbackKind = 'err';
            Stats.recordTacticResult(false, safeStorage);
            syncAllBlindfoldUI();
            return;
          }
          if (prefs.subMode === 'endgame' && endgameState.phase === 'playing') {
            finishEndgameDrill('failed', 'Failed', '3 illegal moves (Strict 3-Strikes).');
            return;
          }
        }
      } else {
        setInputFeedback(`${reasonText} (Illegal #${illegalAttempts})`, 'err');
      }
      renderStatsSummary();
    }

    // -------------------------------------------------------------------------
    // Move Log Rendering (Respects Full / Last Only / Hidden)
    // -------------------------------------------------------------------------

    function renderMoveLog() {
      if (!moveLogWrapEl || !moveLogBodyEl) return;
      const showLog =
        prefs.subMode === 'game' || prefs.subMode === 'tactics' || prefs.subMode === 'endgame';
      moveLogWrapEl.classList.toggle('hidden', !showLog);
      if (!showLog) return;

      if (prefs.moveLogMode === 'hidden') {
        moveLogBodyEl.innerHTML =
          '<div class="bf-muted-line">Move log is hidden (change in Settings to reveal).</div>';
        return;
      }

      const moves = [];
      for (let i = 1; i < engine.timeline.length; i++) {
        const snap = engine.timeline[i];
        if (snap && snap.move) moves.push(snap.move);
      }

      if (moves.length === 0) {
        moveLogBodyEl.innerHTML = '<div class="bf-muted-line">No moves played yet.</div>';
        return;
      }

      if (prefs.moveLogMode === 'last') {
        const last = moves[moves.length - 1];
        const fullNo = Math.ceil(moves.length / 2);
        const sideDot = moves.length % 2 === 1 ? '.' : '...';
        moveLogBodyEl.innerHTML = `<div class="bf-last-move-pill">Last: <strong>${fullNo}${sideDot} ${escapeHtml(last.san)}</strong></div>`;
        return;
      }

      // Full SAN log (only up to currentIndex so undone/reverted moves never appear)
      const rows = [];
      const maxMoves = Math.min(moves.length, engine.currentIndex);
      for (let i = 0; i < maxMoves; i += 2) {
        const num = i / 2 + 1;
        const wSan = moves[i] ? escapeHtml(moves[i].san) : '';
        const bSan = i + 1 < maxMoves && moves[i + 1] ? escapeHtml(moves[i + 1].san) : '';
        rows.push(
          `<span class="bf-move-pair"><span class="bf-mn">${num}.</span> <span>${wSan}</span>${
            bSan ? ` <span>${bSan}</span>` : ''
          }</span>`
        );
      }
      moveLogBodyEl.innerHTML = `<div class="bf-move-pairs">${rows.join(' ')}</div>`;
      moveLogBodyEl.scrollTop = moveLogBodyEl.scrollHeight;
    }

    // -------------------------------------------------------------------------
    // Console Stage Renderer (Pure Notation, Piece-List, Vision Mental, Quiz)
    // -------------------------------------------------------------------------

    function renderConsoleStage() {
      if (!consoleStageEl) return;
      const showConsole = usesConsoleStage();
      consoleStageEl.classList.toggle('hidden', !showConsole);
      if (!showConsole) return;

      // 1. Pure Notation Game or Endgame
      if (prefs.subMode === 'game' || prefs.subMode === 'endgame') {
        const lastMove = engine.getLastMove();
        const moveCount = Math.max(0, engine.timeline.length - 1);
        const turnText = engine.turn === 'w' ? 'White to move' : 'Black to move';
        const isYourTurn =
          prefs.subMode === 'game'
            ? engine.turn === gameState.playerColor && !botThinking
            : engine.turn === endgameState.playerColor && !botThinking;

        let pieceListHtml = '';
        if (prefs.subMode === 'endgame' && prefs.endgameStartFlow === 'piecelist' && moveCount < 6) {
          const pl = Data.formatPositionPieceList(engine.getFEN());
          pieceListHtml = `
            <div class="bf-console-piecelist">
              <div class="bf-pl-row"><span class="color-swatch swatch-w"></span> <strong>${escapeHtml(pl.whiteText)}</strong></div>
              <div class="bf-pl-row"><span class="color-swatch swatch-b"></span> <strong>${escapeHtml(pl.blackText)}</strong></div>
            </div>`;
        }

        const headline = lastMove ? lastMove.san : 'Start';
        const subline = botThinking
          ? 'Opponent is thinking…'
          : lastMove
          ? `${lastAnnouncedMoveText || 'Move played'} • ${turnText}`
          : turnText;

        consoleStageEl.innerHTML = `
          <div class="bf-console-card">
            <div class="bf-console-eyebrow">${
              prefs.subMode === 'endgame' && endgameState.drill
                ? escapeHtml(endgameState.drill.title)
                : 'Pure Notation Blindfold'
            }</div>
            <div class="bf-console-headline">${escapeHtml(headline)}</div>
            <div class="bf-console-sub">${escapeHtml(subline)}</div>
            ${pieceListHtml}
            <div class="bf-console-badges">
              <span class="bf-pill ${isYourTurn ? 'bf-pill-accent' : ''}">${isYourTurn ? 'Your turn' : 'Waiting'}</span>
              <span class="bf-pill">Move ${Math.floor(moveCount / 2) + 1}</span>
              <span class="bf-pill">Peeks: ${peeksUsed}</span>
              <span class="bf-pill">Illegal: ${illegalAttempts}</span>
            </div>
            <p class="bf-console-hint">Type a move in SAN/UCI on the right (e.g. <code>Nf3</code>, <code>exd5</code>, <code>O-O</code>) or use Voice/Peek.</p>
          </div>`;
        return;
      }

      // 2. Tactics Piece-List Blindfold
      if (prefs.subMode === 'tactics' && tacticState.puzzle) {
        const pl = Data.formatPositionPieceList(engine.getFEN());
        const lastMove = engine.getLastMove();
        consoleStageEl.innerHTML = `
          <div class="bf-console-card">
            <div class="bf-console-eyebrow">Piece-List Blindfold Tactic • ${escapeHtml(tacticState.puzzle.title || 'Puzzle')}</div>
            <div class="bf-console-sub">
              ${lastMove ? `Opponent played <strong>${escapeHtml(lastMove.san)}</strong> &bull; ` : ''}
              <strong>${tacticState.playerColor === 'w' ? 'White' : 'Black'} to move</strong>
              (Rating ${tacticState.puzzle.rating || '—'})
            </div>
            <div class="bf-console-piecelist">
              <div class="bf-pl-row"><span class="color-swatch swatch-w"></span> <strong>${escapeHtml(pl.whiteText)}</strong></div>
              <div class="bf-pl-row"><span class="color-swatch swatch-b"></span> <strong>${escapeHtml(pl.blackText)}</strong></div>
            </div>
            <div class="bf-console-actions">
              <button type="button" id="bf-console-read-pos" class="btn btn-sm">🔊 Read Position</button>
            </div>
            <p class="bf-console-hint">Enter the winning move in SAN/UCI on the right (e.g. <code>Qh7#</code>, <code>Rxd5</code>).</p>
          </div>`;
        const readBtn = document.getElementById('bf-console-read-pos');
        if (readBtn) {
          readBtn.addEventListener('click', () => speakText(pl.spokenText, true));
        }
        return;
      }

      // 3. Vision Pure Mental Drills
      if (prefs.subMode === 'vision') {
        if (!visionState.question) {
          consoleStageEl.innerHTML = `
            <div class="bf-console-card">
              <div class="bf-console-eyebrow">Board Vision Drills</div>
              <div class="bf-console-headline">Ready</div>
              <div class="bf-console-sub">Pick a drill and press <strong>Start</strong> in the side panel.</div>
            </div>`;
          return;
        }
        const q = visionState.question;
        const perspLabel =
          prefs.visionPerspective === 'w'
            ? 'White View'
            : prefs.visionPerspective === 'b'
            ? 'Black View'
            : 'Random View';
        const fbHtml = visionState.lastFeedback
          ? `<div class="bf-vision-flash bf-flash-${visionState.lastFeedbackKind}">${escapeHtml(visionState.lastFeedback)}</div>`
          : '';

        if (prefs.visionDrill === 'color') {
          consoleStageEl.innerHTML = `
            <div class="bf-console-card">
              <div class="bf-console-eyebrow">Square Color &bull; ${perspLabel}</div>
              <div class="bf-console-giant">${escapeHtml(q.alg)}</div>
              <div class="bf-console-sub">Is <strong>${escapeHtml(q.alg)}</strong> a Light or Dark square?</div>
              <div class="bf-vision-btn-row">
                <button type="button" class="btn bf-vision-ans-btn bf-btn-light" data-bf-vision-ans="light">☀ Light <kbd>L</kbd></button>
                <button type="button" class="btn bf-vision-ans-btn bf-btn-dark" data-bf-vision-ans="dark">🌑 Dark <kbd>D</kbd></button>
              </div>
              ${fbHtml}
            </div>`;
        } else if (prefs.visionDrill === 'line') {
          consoleStageEl.innerHTML = `
            <div class="bf-console-card">
              <div class="bf-console-eyebrow">Same Diagonal / Line &bull; ${perspLabel}</div>
              <div class="bf-console-giant">${escapeHtml(q.algA)} &nbsp;&amp;&nbsp; ${escapeHtml(q.algB)}</div>
              <div class="bf-console-sub">How do these two squares relate?</div>
              <div class="bf-vision-btn-row">
                <button type="button" class="btn bf-vision-ans-btn" data-bf-vision-ans="diagonal">╱ Diagonal <kbd>1</kbd></button>
                <button type="button" class="btn bf-vision-ans-btn" data-bf-vision-ans="line">┼ File/Rank <kbd>2</kbd></button>
                <button type="button" class="btn bf-vision-ans-btn" data-bf-vision-ans="none">✕ Neither <kbd>3</kbd></button>
              </div>
              ${fbHtml}
            </div>`;
        } else if (prefs.visionDrill === 'attack') {
          const pieceSvg = ChessApp.getPieceSVG ? ChessApp.getPieceSVG('w', q.pieceType) : '';
          consoleStageEl.innerHTML = `
            <div class="bf-console-card">
              <div class="bf-console-eyebrow">1-Move Reach &bull; ${perspLabel}</div>
              <div class="bf-attack-hero">
                <span class="bf-attack-piece">${pieceSvg}</span>
                <span class="bf-console-giant-sm">${escapeHtml(q.pieceName)} on ${escapeHtml(q.fromAlg)} → ${escapeHtml(q.targetAlg)}</span>
              </div>
              <div class="bf-console-sub">Can this ${escapeHtml(q.pieceName)} reach <strong>${escapeHtml(q.targetAlg)}</strong> in 1 move on an empty board?</div>
              <div class="bf-vision-btn-row">
                <button type="button" class="btn bf-vision-ans-btn btn-primary" data-bf-vision-ans="yes">✓ Yes <kbd>Y</kbd></button>
                <button type="button" class="btn bf-vision-ans-btn" data-bf-vision-ans="no">✕ No <kbd>N</kbd></button>
              </div>
              ${fbHtml}
            </div>`;
        }

        consoleStageEl.querySelectorAll('[data-bf-vision-ans]').forEach((btn) => {
          btn.addEventListener('click', () => handleVisionAnswer(btn.dataset.bfVisionAns));
        });
        return;
      }

      // 4. Recall Rapid Memory Quiz
      if (prefs.subMode === 'recall' && recallState.phase === 'testing' && prefs.recallMode === 'quiz') {
        const q = recallState.quizQuestions[recallState.quizIndex];
        if (!q) return;
        const total = recallState.quizQuestions.length;
        const optsHtml = q.options
          .map((opt) => {
            let cls = 'btn bf-quiz-opt';
            if (recallState.quizAnswered) {
              if (opt === q.answer) cls += ' bf-quiz-correct';
              else if (opt === recallState.quizLastChoice) cls += ' bf-quiz-wrong';
            }
            return `<button type="button" class="${cls}" data-bf-quiz-opt="${escapeHtml(opt)}" ${
              recallState.quizAnswered ? 'disabled' : ''
            }>${escapeHtml(opt)}</button>`;
          })
          .join('');
        consoleStageEl.innerHTML = `
          <div class="bf-console-card">
            <div class="bf-console-eyebrow">Memory Quiz &bull; Question ${recallState.quizIndex + 1} / ${total}</div>
            <div class="bf-console-quiz-q">${escapeHtml(q.prompt)}</div>
            <div class="bf-quiz-opts">${optsHtml}</div>
            ${
              recallState.quizAnswered
                ? `<div class="bf-console-actions"><button type="button" id="bf-quiz-next-btn" class="btn btn-primary">${
                    recallState.quizIndex + 1 < total ? 'Next Question →' : 'See Final Score'
                  }</button></div>`
                : ''
            }
          </div>`;
        consoleStageEl.querySelectorAll('[data-bf-quiz-opt]').forEach((btn) => {
          btn.addEventListener('click', () => handleRecallQuizAnswer(btn.dataset.bfQuizOpt));
        });
        const nextBtn = document.getElementById('bf-quiz-next-btn');
        if (nextBtn) {
          nextBtn.addEventListener('click', () => advanceRecallQuiz());
        }
      }
    }

    // -------------------------------------------------------------------------
    // Shared Stats Summary Banner
    // -------------------------------------------------------------------------

    function renderStatsSummary() {
      if (!statsBarEl) return;
      const st = Stats.load(safeStorage);
      if (prefs.subMode === 'game') {
        statsBarEl.innerHTML = `
          <div class="puzzle-stat-pill"><span class="puzzle-stat-label">Played</span><strong>${st.games.played}</strong></div>
          <div class="puzzle-stat-pill"><span class="puzzle-stat-label">W-D-L</span><strong>${st.games.wins}-${st.games.draws}-${st.games.losses}</strong></div>
          <div class="puzzle-stat-pill"><span class="puzzle-stat-label">Clean Wins</span><strong>${st.games.cleanWins}</strong></div>
        `;
      } else if (prefs.subMode === 'tactics') {
        statsBarEl.innerHTML = `
          <div class="puzzle-stat-pill"><span class="puzzle-stat-label">Solved</span><strong>${st.tactics.solved}</strong></div>
          <div class="puzzle-stat-pill"><span class="puzzle-stat-label">Streak</span><strong>${st.tactics.streak}</strong></div>
          <div class="puzzle-stat-pill"><span class="puzzle-stat-label">Best</span><strong>${st.tactics.bestStreak}</strong></div>
        `;
      } else if (prefs.subMode === 'vision') {
        const d = prefs.visionDrill;
        const att = st.vision.attempts[d] || 0;
        const cor = st.vision.correct[d] || 0;
        const acc = att ? Math.round((cor / att) * 100) : 0;
        statsBarEl.innerHTML = `
          <div class="puzzle-stat-pill"><span class="puzzle-stat-label">Best 60s</span><strong>${st.vision.bestSprint[d] || 0}</strong></div>
          <div class="puzzle-stat-pill"><span class="puzzle-stat-label">Streak</span><strong>${visionState.streak}</strong></div>
          <div class="puzzle-stat-pill"><span class="puzzle-stat-label">Acc</span><strong>${acc}%</strong></div>
        `;
      } else if (prefs.subMode === 'recall') {
        const tier = prefs.recallTier;
        statsBarEl.innerHTML = `
          <div class="puzzle-stat-pill"><span class="puzzle-stat-label">Runs</span><strong>${st.recall.attempts}</strong></div>
          <div class="puzzle-stat-pill"><span class="puzzle-stat-label">Best F1</span><strong>${st.recall.bestAccuracy[tier] || 0}%</strong></div>
          <div class="puzzle-stat-pill"><span class="puzzle-stat-label">Best Quiz</span><strong>${st.recall.quizBest[tier] || 0}/5</strong></div>
        `;
      } else {
        const completed = Object.values(st.endgames).filter((e) => e && e.completed).length;
        const clean = Object.values(st.endgames).filter((e) => e && e.clean).length;
        statsBarEl.innerHTML = `
          <div class="puzzle-stat-pill"><span class="puzzle-stat-label">Cleared</span><strong>${completed}/${Data.ENDGAME_DRILLS.length}</strong></div>
          <div class="puzzle-stat-pill"><span class="puzzle-stat-label">0-Peek ★</span><strong>${clean}</strong></div>
          <div class="puzzle-stat-pill"><span class="puzzle-stat-label">Illegal</span><strong>${illegalAttempts}</strong></div>
        `;
      }
    }

    // -------------------------------------------------------------------------
    // Game Over / Review Handoff Card
    // -------------------------------------------------------------------------

    function renderGameOverCard() {
      if (!gameOverCardEl) return;
      const show =
        (prefs.subMode === 'game' && gameState.finished) ||
        (prefs.subMode === 'endgame' &&
          (endgameState.phase === 'won' ||
            endgameState.phase === 'draw-held' ||
            endgameState.phase === 'failed'));
      gameOverCardEl.classList.toggle('hidden', !show);
      if (!show) return;

      if (prefs.subMode === 'game') {
        gameOverCardEl.innerHTML = `
          <div class="bf-summary-title">${escapeHtml(gameState.resultLabel)}</div>
          <div class="bf-summary-sub">${escapeHtml(gameState.resultDetail)} &bull; Peeks: ${peeksUsed} &bull; Illegal: ${illegalAttempts}</div>
          <div class="bf-summary-actions">
            <button type="button" id="bf-go-review" class="btn btn-sm btn-primary">🔍 Game Review</button>
            <button type="button" id="bf-go-analyze" class="btn btn-sm">📊 Analyze</button>
            <button type="button" id="bf-go-new" class="btn btn-sm">⟳ New Game</button>
          </div>`;
        const bRev = document.getElementById('bf-go-review');
        const bAna = document.getElementById('bf-go-analyze');
        const bNew = document.getElementById('bf-go-new');
        if (bRev) bRev.addEventListener('click', () => deps.openInGameReview && deps.openInGameReview(gameState.playerColor));
        if (bAna) bAna.addEventListener('click', () => deps.openInAnalysis && deps.openInAnalysis());
        if (bNew) bNew.addEventListener('click', () => startBlindfoldGame());
        return;
      }

      const d = endgameState.drill;
      const idx = d ? Data.ENDGAME_DRILLS.findIndex((x) => x.id === d.id) : -1;
      const nextDrill = idx >= 0 && idx + 1 < Data.ENDGAME_DRILLS.length ? Data.ENDGAME_DRILLS[idx + 1] : null;
      gameOverCardEl.innerHTML = `
        <div class="bf-summary-title">${escapeHtml(endgameState.resultLabel)}</div>
        <div class="bf-summary-sub">${escapeHtml(endgameState.resultDetail)} &bull; Your moves: ${endgameState.movesPlayedByPlayer} &bull; Peeks: ${peeksUsed}</div>
        <div class="bf-summary-actions">
          <button type="button" id="bf-eg-retry" class="btn btn-sm">⟳ Retry</button>
          ${nextDrill ? '<button type="button" id="bf-eg-next" class="btn btn-sm btn-primary">Next Drill →</button>' : ''}
          <button type="button" id="bf-eg-analyze" class="btn btn-sm">📊 Analyze</button>
        </div>`;
      const bRetry = document.getElementById('bf-eg-retry');
      const bNext = document.getElementById('bf-eg-next');
      const bAna = document.getElementById('bf-eg-analyze');
      if (bRetry && d) bRetry.addEventListener('click', () => startEndgameDrill(d.id));
      if (bNext && nextDrill) bNext.addEventListener('click', () => startEndgameDrill(nextDrill.id));
      if (bAna) bAna.addEventListener('click', () => deps.openInAnalysis && deps.openInAnalysis());
    }

    // -------------------------------------------------------------------------
    // SUB-MODE 1: Blindfold Game vs Bot
    // -------------------------------------------------------------------------

    function renderGamePanel() {
      const container = document.getElementById('bf-pane-game');
      if (!container) return;
      const savedBots = typeof deps.getSavedBots === 'function' ? deps.getSavedBots() : [];
      const maiaReady = maiaClient && typeof maiaClient.isReady === 'function' && maiaClient.isReady();

      const customBotOpts = savedBots.length
        ? savedBots
            .map(
              (b) =>
                `<option value="${escapeHtml(b.id)}" ${
                  b.id === prefs.gameCustomBotId ? 'selected' : ''
                }>${escapeHtml(b.name)} (~${b.elo || 1500})</option>`
            )
            .join('')
        : '<option value="">No saved bots yet</option>';

      const bannerHtml =
        gameState.active && !gameState.finished
          ? `<div class="bot-active-banner bf-active-banner">
               <span class="bot-active-summary">Playing vs ${escapeHtml(gameState.opponentLabel)} (${gameState.playerColor === 'w' ? 'White' : 'Black'})</span>
               <button type="button" id="bf-game-toggle-setup" class="btn btn-xs">${setupCollapsed ? '⚙ Setup' : '▲ Hide'}</button>
             </div>`
          : '';

      ensureAllOpeningsPopulated();
      const openingFilterVal = container.dataset.openingSearch || '';
      const filteredOpenings = openingFilterVal
        ? allOpenings
            .filter(
              (o) =>
                o.label.toLowerCase().includes(openingFilterVal.toLowerCase()) ||
                o.eco.toLowerCase().includes(openingFilterVal.toLowerCase())
            )
            .slice(0, 60)
        : allOpenings.slice(0, 60);

      const openingOpts = filteredOpenings
        .map(
          (o) =>
            `<option value="${escapeHtml(o.pgn)}" ${
              o.pgn === prefs.gameOpeningPgn ? 'selected' : ''
            }>${escapeHtml(o.label)}</option>`
        )
        .join('');

      const sfOptions = [1, 2, 3, 4, 5, 6, 7, 8]
        .map((lv) => {
          const info = ChessApp.STOCKFISH_LEVELS && ChessApp.STOCKFISH_LEVELS[lv];
          return `<option value="${lv}" ${prefs.gameSfLevel === lv ? 'selected' : ''}>Lv.${lv} ${
            info ? `${info.label} (~${info.elo})` : ''
          }</option>`;
        })
        .join('');

      const maiaOptions = [1100, 1300, 1500, 1700, 1900, 2100]
        .map(
          (elo) =>
            `<option value="${elo}" ${prefs.gameMaiaElo === elo ? 'selected' : ''}>Maia ${elo}</option>`
        )
        .join('');

      container.innerHTML = `
        ${bannerHtml}
        <div class="bf-setup-box ${setupCollapsed && gameState.active && !gameState.finished ? 'hidden' : ''}">
          <div class="bf-field">
            <label class="bf-label">Opponent</label>
            <div class="bf-seg-row">
              <button type="button" class="bf-seg-btn ${prefs.gameOpponentType === 'stockfish' ? 'active' : ''}" data-bf-opp="stockfish">Stockfish</button>
              <button type="button" class="bf-seg-btn ${prefs.gameOpponentType === 'maia' ? 'active' : ''}" data-bf-opp="maia">Maia</button>
              <button type="button" class="bf-seg-btn ${prefs.gameOpponentType === 'custom' ? 'active' : ''}" data-bf-opp="custom">Custom</button>
            </div>
          </div>

          ${
            prefs.gameOpponentType === 'stockfish'
              ? `<div class="bf-field">
                   <select id="bf-game-sf-level" class="opening-select">${sfOptions}</select>
                 </div>`
              : prefs.gameOpponentType === 'maia'
              ? `<div class="bf-field">
                   <select id="bf-game-maia-elo" class="opening-select">${maiaOptions}</select>
                   ${
                     !maiaReady
                       ? `<div class="bf-inline-warn">Maia 2 model not loaded yet. <button type="button" id="bf-go-maia-download" class="btn btn-xs">Open Maia Setup</button></div>`
                       : ''
                   }
                 </div>`
              : `<div class="bf-field">
                   <select id="bf-game-custom-bot" class="opening-select">${customBotOpts}</select>
                 </div>`
          }

          <div class="bf-field">
            <label class="bf-label">Play As</label>
            <div class="bf-seg-row">
              <button type="button" class="bf-seg-btn ${prefs.gameSide === 'w' ? 'active' : ''}" data-bf-side="w">♔ White</button>
              <button type="button" class="bf-seg-btn ${prefs.gameSide === 'b' ? 'active' : ''}" data-bf-side="b">♚ Black</button>
              <button type="button" class="bf-seg-btn ${prefs.gameSide === 'random' ? 'active' : ''}" data-bf-side="random">🎲 Random</button>
            </div>
          </div>

          <div class="bf-field">
            <label class="bf-label">Start Position</label>
            <div class="bf-seg-row">
              <button type="button" class="bf-seg-btn ${prefs.gameStartType === 'standard' ? 'active' : ''}" data-bf-start="standard">Standard</button>
              <button type="button" class="bf-seg-btn ${prefs.gameStartType === 'opening' ? 'active' : ''}" data-bf-start="opening">Opening</button>
              <button type="button" class="bf-seg-btn ${prefs.gameStartType === 'fen' ? 'active' : ''}" data-bf-start="fen">Custom FEN</button>
            </div>
          </div>

          ${
            prefs.gameStartType === 'opening'
              ? `<div class="bf-field">
                   <input type="text" id="bf-game-opening-search" class="code-input" placeholder="Search opening (e.g. Sicilian, Ruy)…" value="${escapeHtml(openingFilterVal)}" />
                   <select id="bf-game-opening-select" class="opening-select" style="margin-top:4px;">${openingOpts}</select>
                 </div>`
              : prefs.gameStartType === 'fen'
              ? `<div class="bf-field">
                   <input type="text" id="bf-game-fen-input" class="code-input" placeholder="Paste FEN string…" value="${escapeHtml(prefs.gameCustomFen)}" />
                 </div>`
              : ''
          }

          <div class="bf-action-row">
            <button type="button" id="bf-btn-start-game" class="btn btn-primary" style="flex:1;">▶ Start Blindfold Game</button>
            ${
              gameState.active && !gameState.finished
                ? '<button type="button" id="bf-btn-resign-game" class="btn btn-danger">⚑ Resign</button>'
                : ''
            }
          </div>
        </div>
        ${
          setupCollapsed && gameState.active && !gameState.finished
            ? `<div class="bf-action-row" style="margin-top:6px;">
                 <button type="button" id="bf-btn-resign-game-mini" class="btn btn-sm btn-danger">⚑ Resign</button>
                 <button type="button" id="bf-btn-new-game-mini" class="btn btn-sm">⟳ New Game</button>
               </div>`
            : ''
        }
      `;

      const toggleBtn = document.getElementById('bf-game-toggle-setup');
      if (toggleBtn) {
        toggleBtn.addEventListener('click', () => {
          setupCollapsed = !setupCollapsed;
          renderGamePanel();
        });
      }
      container.querySelectorAll('[data-bf-opp]').forEach((b) =>
        b.addEventListener('click', () => {
          prefs.gameOpponentType = b.dataset.bfOpp;
          if (prefs.gameOpponentType === 'custom' && !prefs.gameCustomBotId && savedBots[0]) {
            prefs.gameCustomBotId = savedBots[0].id;
          }
          savePrefs();
          renderGamePanel();
        })
      );
      container.querySelectorAll('[data-bf-side]').forEach((b) =>
        b.addEventListener('click', () => {
          prefs.gameSide = b.dataset.bfSide;
          savePrefs();
          renderGamePanel();
        })
      );
      container.querySelectorAll('[data-bf-start]').forEach((b) =>
        b.addEventListener('click', () => {
          prefs.gameStartType = b.dataset.bfStart;
          savePrefs();
          renderGamePanel();
        })
      );
      const sfSel = document.getElementById('bf-game-sf-level');
      if (sfSel) sfSel.addEventListener('change', () => { prefs.gameSfLevel = parseInt(sfSel.value, 10) || 3; savePrefs(); });
      const maiaSel = document.getElementById('bf-game-maia-elo');
      if (maiaSel) maiaSel.addEventListener('change', () => { prefs.gameMaiaElo = parseInt(maiaSel.value, 10) || 1500; savePrefs(); });
      const cbSel = document.getElementById('bf-game-custom-bot');
      if (cbSel) cbSel.addEventListener('change', () => { prefs.gameCustomBotId = cbSel.value; savePrefs(); });
      const goMaiaBtn = document.getElementById('bf-go-maia-download');
      if (goMaiaBtn) goMaiaBtn.addEventListener('click', () => deps.openMaiaSetup && deps.openMaiaSetup());

      const opSearch = document.getElementById('bf-game-opening-search');
      if (opSearch) {
        opSearch.addEventListener('input', () => {
          container.dataset.openingSearch = opSearch.value;
          const sel = document.getElementById('bf-game-opening-select');
          if (!sel) return;
          const q = opSearch.value.trim().toLowerCase();
          const list = q
            ? allOpenings.filter((o) => o.label.toLowerCase().includes(q) || o.eco.toLowerCase().includes(q)).slice(0, 60)
            : allOpenings.slice(0, 60);
          sel.innerHTML = list
            .map((o) => `<option value="${escapeHtml(o.pgn)}">${escapeHtml(o.label)}</option>`)
            .join('');
          if (list[0]) {
            prefs.gameOpeningPgn = list[0].pgn;
            savePrefs();
          }
        });
      }
      const opSel = document.getElementById('bf-game-opening-select');
      if (opSel) opSel.addEventListener('change', () => { prefs.gameOpeningPgn = opSel.value; savePrefs(); });
      const fenInp = document.getElementById('bf-game-fen-input');
      if (fenInp) fenInp.addEventListener('input', () => { prefs.gameCustomFen = fenInp.value.trim(); savePrefs(); });

      const startBtn = document.getElementById('bf-btn-start-game');
      if (startBtn) startBtn.addEventListener('click', () => startBlindfoldGame());
      const resignBtn = document.getElementById('bf-btn-resign-game');
      if (resignBtn) resignBtn.addEventListener('click', () => finishBlindfoldGame('loss', 'You resigned.'));
      const resignMini = document.getElementById('bf-btn-resign-game-mini');
      if (resignMini) resignMini.addEventListener('click', () => finishBlindfoldGame('loss', 'You resigned.'));
      const newMini = document.getElementById('bf-btn-new-game-mini');
      if (newMini) newMini.addEventListener('click', () => startBlindfoldGame());
    }

    function startBlindfoldGame() {
      stopAsyncWork();
      sessionSeq++;
      peeksUsed = 0;
      illegalAttempts = 0;
      lastAnnouncedMoveText = '';
      setInputFeedback('');

      // Check Maia / Custom availability
      const savedBots = typeof deps.getSavedBots === 'function' ? deps.getSavedBots() : [];
      if (prefs.gameOpponentType === 'maia' && (!maiaClient || !maiaClient.isReady())) {
        setInputFeedback('Load the Maia 2 model first or choose Stockfish.', 'err');
        return;
      }
      if (prefs.gameOpponentType === 'custom' && savedBots.length === 0) {
        setInputFeedback('No saved Custom Bots found. Choose Stockfish or build a bot first.', 'err');
        return;
      }

      // Load starting position
      if (prefs.gameStartType === 'opening' && prefs.gameOpeningPgn) {
        const res = engine.loadPGN(prefs.gameOpeningPgn);
        if (!res || !res.ok) {
          engine.reset();
        }
      } else if (prefs.gameStartType === 'fen' && prefs.gameCustomFen) {
        const res = engine.loadFEN(prefs.gameCustomFen);
        if (!res || !res.ok) {
          setInputFeedback((res && res.error) || 'Invalid FEN string.', 'err');
          return;
        }
      } else {
        engine.reset();
      }

      // Guard against already-terminal custom FENs
      const startStatus = engine.getGameStatus();
      if (startStatus && startStatus.isGameOver) {
        setInputFeedback(`Loaded position is already over (${startStatus.title}: ${startStatus.detail}).`, 'err');
        return;
      }

      const pColor =
        prefs.gameSide === 'random'
          ? Math.random() < 0.5
            ? 'w'
            : 'b'
          : prefs.gameSide;
      const bColor = pColor === 'w' ? 'b' : 'w';

      let oppLabel = `Stockfish Lv.${prefs.gameSfLevel}`;
      if (prefs.gameOpponentType === 'maia') oppLabel = `Maia ${prefs.gameMaiaElo}`;
      if (prefs.gameOpponentType === 'custom') {
        const cb = savedBots.find((b) => b.id === prefs.gameCustomBotId) || savedBots[0];
        if (cb) {
          prefs.gameCustomBotId = cb.id;
          oppLabel = cb.name;
        }
      }

      gameState = {
        active: true,
        finished: false,
        playerColor: pColor,
        botColor: bColor,
        resultLabel: '',
        resultDetail: '',
        opponentLabel: oppLabel,
        movedSquares: new Set(),
        openingName: ''
      };
      setupCollapsed = true;
      boardUI.setOrientation(pColor);
      if (sound) sound.playGameStart();
      speakText(`Blindfold game started against ${oppLabel}. You play ${pColor === 'w' ? 'White' : 'Black'}.`);
      syncAllBlindfoldUI();
      syncEngineTasks();
    }

    function finishBlindfoldGame(outcome, detail) {
      stopAsyncWork();
      gameState.active = false;
      gameState.finished = true;
      gameState.resultLabel =
        outcome === 'win' ? 'Victory!' : outcome === 'draw' ? 'Draw' : 'Game Over';
      gameState.resultDetail = detail || '';
      Stats.recordGameResult(outcome, peeksUsed, safeStorage);
      speakText(`${gameState.resultLabel}. ${detail || ''}`);
      syncAllBlindfoldUI();
    }

    function handleGameMovePlayed(move, status) {
      if (move && typeof move.to === 'number') {
        gameState.movedSquares.add(move.to);
        if (typeof move.from === 'number') gameState.movedSquares.delete(move.from);
      }
      const sideWord = engine.turn === 'b' ? 'White' : 'Black'; // turn already switched
      const spoken = Data.sanToSpokenText(move.san, sideWord);
      lastAnnouncedMoveText = `${sideWord}: ${move.san}`;
      speakText(spoken);
      setInputFeedback(`Played ${move.san}`, 'ok');

      if (status && status.isGameOver) {
        if (status.outcome === 'checkmate') {
          const won = status.winner === gameState.playerColor;
          finishBlindfoldGame(won ? 'win' : 'loss', `Checkmate (${status.winner === 'w' ? 'White' : 'Black'} wins).`);
        } else {
          finishBlindfoldGame('draw', status.detail || 'Drawn game.');
        }
        return;
      }
      syncAllBlindfoldUI();
      syncEngineTasks();
    }

    function triggerGameBotMove() {
      if (!active || !gameState.active || gameState.finished) return;
      if (engine.turn !== gameState.botColor) return;
      if (botThinking) return;

      const expectedSeq = sessionSeq;
      const expectedFen = engine.getFEN();
      const currentTurn = engine.turn;
      botThinking = true;
      if (deps.syncAllUI) deps.syncAllUI();

      const applyReply = (uci) => {
        if (
          !active ||
          prefs.subMode !== 'game' ||
          sessionSeq !== expectedSeq ||
          !gameState.active ||
          gameState.finished ||
          engine.getFEN() !== expectedFen
        ) {
          return;
        }
        botThinking = false;
        if (!uci) return;
        const move = engine.makeMove({
          from: uci.slice(0, 2),
          to: uci.slice(2, 4),
          promotion: uci.length > 4 ? uci[4] : null
        });
        if (!move) return;
        if (typeof move.to === 'number') {
          gameState.movedSquares.add(move.to);
          if (typeof move.from === 'number') gameState.movedSquares.delete(move.from);
        }
        const status = engine.getGameStatus();
        if (sound) sound.playForMove(move, status);
        const sideWord = gameState.botColor === 'w' ? 'White' : 'Black';
        lastAnnouncedMoveText = `${sideWord}: ${move.san}`;
        speakText(Data.sanToSpokenText(move.san, sideWord));

        if (status && status.isGameOver) {
          if (status.outcome === 'checkmate') {
            const won = status.winner === gameState.playerColor;
            finishBlindfoldGame(won ? 'win' : 'loss', `Checkmate (${status.winner === 'w' ? 'White' : 'Black'} wins).`);
          } else {
            finishBlindfoldGame('draw', status.detail || 'Drawn game.');
          }
          return;
        }
        syncAllBlindfoldUI();
      };

      if (prefs.gameOpponentType === 'maia' && maiaClient && maiaClient.isReady()) {
        maiaClient.requestMove({
          fen: expectedFen,
          maiaElo: prefs.gameMaiaElo,
          opponentElo: prefs.gameMaiaElo,
          onBestMove: applyReply,
          onError: (err) => {
            botThinking = false;
            setInputFeedback((err && err.message) || 'Maia error.', 'err');
            syncAllBlindfoldUI();
          }
        });
        return;
      }

      if (prefs.gameOpponentType === 'custom' && typeof deps.computeCustomBotMove === 'function') {
        const savedBots = typeof deps.getSavedBots === 'function' ? deps.getSavedBots() : [];
        const cBot = savedBots.find((b) => b.id === prefs.gameCustomBotId) || savedBots[0];
        if (cBot) {
          deps.computeCustomBotMove({
            cBot,
            fen: expectedFen,
            turn: currentTurn,
            isFresh: engine.timeline.length <= 2,
            onBestMove: applyReply,
            onError: (err) => {
              botThinking = false;
              setInputFeedback((err && err.message) || 'Custom bot error.', 'err');
              syncAllBlindfoldUI();
            }
          });
          return;
        }
      }

      // Default: Stockfish
      stockfish.requestBotMove({
        fen: expectedFen,
        turn: currentTurn,
        level: prefs.gameSfLevel,
        isNewGame: engine.timeline.length <= 2,
        onBestMove: applyReply
      });
    }

    // -------------------------------------------------------------------------
    // SUB-MODE 2: Visualization & Blindfold Tactics
    // -------------------------------------------------------------------------

    function getTacticThemes() {
      const set = new Set();
      const puzzles = Array.isArray(ChessApp.PUZZLES_CATALOG)
        ? ChessApp.PUZZLES_CATALOG
        : Array.isArray(ChessApp.PUZZLES)
        ? ChessApp.PUZZLES
        : [];
      for (const p of puzzles) {
        if (p && Array.isArray(p.themes)) {
          for (const t of p.themes) set.add(t);
        }
      }
      return Array.from(set).sort();
    }

    function pickNextTacticPuzzle() {
      const puzzles = Array.isArray(ChessApp.PUZZLES_CATALOG)
        ? ChessApp.PUZZLES_CATALOG
        : Array.isArray(ChessApp.PUZZLES)
        ? ChessApp.PUZZLES
        : [];
      const curId = tacticState.puzzle ? tacticState.puzzle.id : '';
      let pool = puzzles.filter((p) => p && p.fen && Array.isArray(p.moves) && p.moves.length > 0 && p.id !== curId);

      if (prefs.tacticDiff !== 'all') {
        const byDiff = pool.filter((p) => p.difficulty === prefs.tacticDiff);
        if (byDiff.length > 0) pool = byDiff;
      }
      if (prefs.tacticTheme !== 'all') {
        const byTheme = pool.filter((p) => Array.isArray(p.themes) && p.themes.includes(prefs.tacticTheme));
        if (byTheme.length > 0) pool = byTheme;
      }
      if (prefs.tacticStyle === 'piecelist') {
        const low = pool.filter((p) => Data.countPiecesInFen(p.fen) <= 10);
        if (low.length > 0) pool = low;
      } else if (prefs.tacticStyle === 'frozen') {
        const multi = pool.filter((p) => p.moves.length >= 3);
        if (multi.length > 0) pool = multi;
      }
      if (pool.length === 0) return puzzles[0] || null;
      return pool[Math.floor(Math.random() * pool.length)];
    }

    function startStudyCountdown(seconds, onComplete) {
      if (studyInterval) clearInterval(studyInterval);
      if (!seconds || seconds <= 0) {
        studyTotalMs = 0;
        studyEndsAt = 0;
        return;
      }
      studyTotalMs = seconds * 1000;
      studyEndsAt = Date.now() + studyTotalMs;
      studyInterval = setInterval(() => {
        const rem = Math.max(0, studyEndsAt - Date.now());
        updateStudyProgressDom(rem);
        if (rem <= 0) {
          clearInterval(studyInterval);
          studyInterval = null;
          onComplete();
        }
      }, 100);
    }

    function updateStudyProgressDom(remainingMs) {
      const fill = document.querySelector('.bf-study-progress-fill');
      const txt = document.querySelector('.bf-study-countdown-txt');
      if (fill && studyTotalMs > 0) {
        fill.style.width = `${Math.max(0, Math.min(100, (remainingMs / studyTotalMs) * 100))}%`;
      }
      if (txt) {
        txt.textContent = `${Math.ceil(remainingMs / 1000)}s`;
      }
    }

    function loadTacticPuzzle(puzzle) {
      if (!puzzle) return;
      stopAsyncWork();
      sessionSeq++;
      peeksUsed = 0;
      illegalAttempts = 0;
      setInputFeedback('');

      tacticState = {
        puzzle,
        phase: 'playing',
        playerColor: 'w',
        moveIndex: 0,
        frozenBoard: null,
        hintLevel: 0,
        feedback: '',
        feedbackKind: 'info',
        autoReplying: false
      };

      if (prefs.tacticStyle === 'frozen') {
        engine.loadFEN(puzzle.fen);
        tacticState.frozenBoard = engine.board.map((p) => (p ? { color: p.color, type: p.type } : null));
        const setupMove = puzzle.setup ? engine.makeMove(puzzle.setup) : null;
        tacticState.playerColor = engine.turn;
        boardUI.setOrientation(tacticState.playerColor);
        const oppWord = tacticState.playerColor === 'w' ? 'Black' : 'White';
        tacticState.feedback = setupMove
          ? `Frozen board! ${oppWord} played ${setupMove.san}. Find ${tacticState.playerColor === 'w' ? 'White' : 'Black'}'s winning line!`
          : `Frozen board! Find ${tacticState.playerColor === 'w' ? 'White' : 'Black'}'s winning line!`;
        lastAnnouncedMoveText = setupMove ? `${oppWord}: ${setupMove.san}` : '';
        if (setupMove) speakText(Data.sanToSpokenText(setupMove.san, oppWord));
      } else if (prefs.tacticStyle === 'piecelist') {
        engine.loadFEN(puzzle.fen);
        const setupMove = puzzle.setup ? engine.makeMove(puzzle.setup) : null;
        tacticState.playerColor = engine.turn;
        boardUI.setOrientation(tacticState.playerColor);
        const pl = Data.formatPositionPieceList(engine.getFEN());
        tacticState.feedback = setupMove
          ? `Opponent played ${setupMove.san}. ${tacticState.playerColor === 'w' ? 'White' : 'Black'} to win!`
          : `${tacticState.playerColor === 'w' ? 'White' : 'Black'} to win!`;
        speakText(pl.spokenText);
      } else {
        // Memory Flash
        engine.loadFEN(puzzle.fen);
        const setupMove = puzzle.setup ? engine.makeMove(puzzle.setup) : null;
        tacticState.playerColor = engine.turn;
        tacticState.phase = 'study';
        boardUI.setOrientation(tacticState.playerColor);
        tacticState.feedback = setupMove
          ? `Study this position (after ${setupMove.san}). Memorize it before solving blind!`
          : 'Memorize this position before solving blind!';
        const secs = Number(prefs.tacticFlashSec) || 0;
        if (secs > 0) {
          startStudyCountdown(secs, () => {
            if (!active || prefs.subMode !== 'tactics' || tacticState.phase !== 'study') return;
            tacticState.phase = 'playing';
            tacticState.feedback = `Pieces hidden! Find ${tacticState.playerColor === 'w' ? 'White' : 'Black'}'s best move.`;
            tacticState.feedbackKind = 'info';
            speakText('Solve now.');
            syncAllBlindfoldUI();
          });
        }
      }
      syncAllBlindfoldUI();
    }

    function handleTacticMovePlayed(move) {
      const p = tacticState.puzzle;
      if (!p || tacticState.phase !== 'playing' || tacticState.autoReplying) return;
      const expectedUci = p.moves[tacticState.moveIndex];
      const matches =
        move.uci === expectedUci ||
        (expectedUci && move.uci.slice(0, 4) === expectedUci.slice(0, 4) && !expectedUci[4]);

      if (!matches) {
        engine.undoMove();
        tacticState.feedback = `Not quite (${move.san}). Try another move!`;
        tacticState.feedbackKind = 'err';
        if (sound) sound.playIllegal();
        speakText('Incorrect, try again.');
        syncAllBlindfoldUI();
        return;
      }

      tacticState.moveIndex++;
      tacticState.hintLevel = 0;

      if (tacticState.moveIndex >= p.moves.length) {
        tacticState.phase = 'solved';
        tacticState.feedback = `Solved! (${move.san}) — ${p.title || 'Tactic complete'}`;
        tacticState.feedbackKind = 'ok';
        Stats.recordTacticResult(true, safeStorage);
        speakText('Puzzle solved!');
        syncAllBlindfoldUI();
        return;
      }

      // Auto-play opponent reply
      const replyUci = p.moves[tacticState.moveIndex];
      tacticState.autoReplying = true;
      tacticState.feedback = `Correct (${move.san})! Waiting for opponent reply…`;
      tacticState.feedbackKind = 'ok';
      syncAllBlindfoldUI();

      const expectedSeq = sessionSeq;
      tacticReplyTimer = setTimeout(() => {
        tacticReplyTimer = null;
        if (!active || prefs.subMode !== 'tactics' || sessionSeq !== expectedSeq || tacticState.phase !== 'playing') {
          return;
        }
        const replyMove = engine.makeMove({
          from: replyUci.slice(0, 2),
          to: replyUci.slice(2, 4),
          promotion: replyUci.length > 4 ? replyUci[4] : null
        });
        tacticState.autoReplying = false;
        tacticState.moveIndex++;
        if (replyMove) {
          if (sound) sound.playForMove(replyMove, engine.getGameStatus());
          const oppWord = tacticState.playerColor === 'w' ? 'Black' : 'White';
          lastAnnouncedMoveText = `${oppWord}: ${replyMove.san}`;
          tacticState.feedback = `Opponent replies ${replyMove.san}. Your move!`;
          tacticState.feedbackKind = 'info';
          speakText(Data.sanToSpokenText(replyMove.san, oppWord));
        }
        syncAllBlindfoldUI();
      }, 650);
    }

    function giveTacticHint() {
      const p = tacticState.puzzle;
      if (!p || tacticState.phase !== 'playing') return;
      const uci = p.moves[tacticState.moveIndex];
      if (!uci) return;
      const fromAlg = uci.slice(0, 2);
      const fromSq = ChessApp.algebraicToSq(fromAlg);
      const piece = engine.board[fromSq];
      tacticState.hintLevel++;
      if (tacticState.hintLevel === 1) {
        const name = piece ? Data.PIECE_NAMES[piece.type] : 'Piece';
        tacticState.feedback = `Hint 1: Move your ${name}.`;
      } else {
        tacticState.feedback = `Hint 2: Move from ${fromAlg}.`;
      }
      tacticState.feedbackKind = 'info';
      speakText(tacticState.feedback);
      renderTacticsPanel();
    }

    function renderTacticsPanel() {
      const container = document.getElementById('bf-pane-tactics');
      if (!container) return;
      const themes = getTacticThemes().slice(0, 40);
      const themeOpts = ['all']
        .concat(themes)
        .map((t) => `<option value="${escapeHtml(t)}" ${prefs.tacticTheme === t ? 'selected' : ''}>${t === 'all' ? 'All Themes' : escapeHtml(t)}</option>`)
        .join('');

      const studyBarHtml =
        tacticState.phase === 'study'
          ? `<div class="bf-study-box">
               <div class="bf-study-row">
                 <span>Memorizing position…</span>
                 <strong class="bf-study-countdown-txt">${prefs.tacticFlashSec > 0 ? prefs.tacticFlashSec + 's' : 'Manual'}</strong>
               </div>
               ${prefs.tacticFlashSec > 0 ? '<div class="bf-study-progress"><div class="bf-study-progress-fill" style="width:100%;"></div></div>' : ''}
               <button type="button" id="bf-tactic-ready-btn" class="btn btn-primary btn-sm" style="margin-top:6px;">Ready — Hide Board</button>
             </div>`
          : '';

      const p = tacticState.puzzle;
      container.innerHTML = `
        <div class="bf-setup-box">
          <div class="bf-field">
            <label class="bf-label">Visualization Style</label>
            <div class="bf-seg-row">
              <button type="button" class="bf-seg-btn ${prefs.tacticStyle === 'flash' ? 'active' : ''}" data-bf-tstyle="flash">Flash</button>
              <button type="button" class="bf-seg-btn ${prefs.tacticStyle === 'frozen' ? 'active' : ''}" data-bf-tstyle="frozen">Frozen</button>
              <button type="button" class="bf-seg-btn ${prefs.tacticStyle === 'piecelist' ? 'active' : ''}" data-bf-tstyle="piecelist">Piece List</button>
            </div>
          </div>

          <div class="bf-grid-2">
            <select id="bf-tactic-diff" class="opening-select" aria-label="Puzzle difficulty">
              <option value="all" ${prefs.tacticDiff === 'all' ? 'selected' : ''}>All Ratings</option>
              <option value="easy" ${prefs.tacticDiff === 'easy' ? 'selected' : ''}>Easy</option>
              <option value="medium" ${prefs.tacticDiff === 'medium' ? 'selected' : ''}>Medium</option>
              <option value="hard" ${prefs.tacticDiff === 'hard' ? 'selected' : ''}>Hard</option>
              <option value="master" ${prefs.tacticDiff === 'master' ? 'selected' : ''}>Master</option>
            </select>
            <select id="bf-tactic-theme" class="opening-select" aria-label="Puzzle theme">${themeOpts}</select>
          </div>

          ${
            prefs.tacticStyle === 'flash'
              ? `<div class="bf-field">
                   <label class="bf-label">Study Timer</label>
                   <div class="bf-seg-row">
                     ${[5, 10, 20, 0]
                       .map(
                         (s) =>
                           `<button type="button" class="bf-seg-btn ${Number(prefs.tacticFlashSec) === s ? 'active' : ''}" data-bf-tflash="${s}">${s === 0 ? 'Manual' : s + 's'}</button>`
                       )
                       .join('')}
                   </div>
                 </div>`
              : ''
          }
        </div>

        ${studyBarHtml}

        ${
          p
            ? `<div class="bf-feedback-card bf-fbcard-${tacticState.feedbackKind || 'info'}">
                 <div class="bf-fb-meta">
                   <strong>${escapeHtml(p.title || 'Tactic')}</strong>
                   <span class="bf-pill">${p.rating || '—'}</span>
                   <span class="bf-pill">${tacticState.playerColor === 'w' ? 'White' : 'Black'}</span>
                 </div>
                 <div class="bf-fb-text">${escapeHtml(tacticState.feedback)}</div>
                 <div class="bf-action-row" style="margin-top:8px;">
                   <button type="button" id="bf-tactic-hint" class="btn btn-sm" ${tacticState.phase !== 'playing' ? 'disabled' : ''}>💡 Hint</button>
                   <button type="button" id="bf-tactic-retry" class="btn btn-sm">⟳ Retry</button>
                   <button type="button" id="bf-tactic-next" class="btn btn-sm btn-primary">Next →</button>
                 </div>
               </div>`
            : `<button type="button" id="bf-tactic-load-first" class="btn btn-primary">▶ Load Blindfold Tactic</button>`
        }
      `;

      container.querySelectorAll('[data-bf-tstyle]').forEach((b) =>
        b.addEventListener('click', () => {
          prefs.tacticStyle = b.dataset.bfTstyle;
          savePrefs();
          loadTacticPuzzle(pickNextTacticPuzzle());
        })
      );
      container.querySelectorAll('[data-bf-tflash]').forEach((b) =>
        b.addEventListener('click', () => {
          prefs.tacticFlashSec = parseInt(b.dataset.bfTflash, 10) || 0;
          savePrefs();
          renderTacticsPanel();
        })
      );
      const diffSel = document.getElementById('bf-tactic-diff');
      if (diffSel) diffSel.addEventListener('change', () => { prefs.tacticDiff = diffSel.value; savePrefs(); });
      const themeSel = document.getElementById('bf-tactic-theme');
      if (themeSel) themeSel.addEventListener('change', () => { prefs.tacticTheme = themeSel.value; savePrefs(); });
      const readyBtn = document.getElementById('bf-tactic-ready-btn');
      if (readyBtn) {
        readyBtn.addEventListener('click', () => {
          if (studyInterval) { clearInterval(studyInterval); studyInterval = null; }
          tacticState.phase = 'playing';
          tacticState.feedback = `Pieces hidden! Find ${tacticState.playerColor === 'w' ? 'White' : 'Black'}'s best move.`;
          tacticState.feedbackKind = 'info';
          syncAllBlindfoldUI();
        });
      }
      const hintBtn = document.getElementById('bf-tactic-hint');
      if (hintBtn) hintBtn.addEventListener('click', () => giveTacticHint());
      const retryBtn = document.getElementById('bf-tactic-retry');
      if (retryBtn && p) retryBtn.addEventListener('click', () => loadTacticPuzzle(p));
      const nextBtn = document.getElementById('bf-tactic-next');
      if (nextBtn) nextBtn.addEventListener('click', () => loadTacticPuzzle(pickNextTacticPuzzle()));
      const loadFirst = document.getElementById('bf-tactic-load-first');
      if (loadFirst) loadFirst.addEventListener('click', () => loadTacticPuzzle(pickNextTacticPuzzle()));
    }

    // -------------------------------------------------------------------------
    // SUB-MODE 3: Board Vision Drills (5 Drills)
    // -------------------------------------------------------------------------

    function pickVisionOrientation() {
      if (prefs.visionPerspective === 'random') return Math.random() < 0.5 ? 'w' : 'b';
      return prefs.visionPerspective;
    }

    function startVisionSession() {
      stopAsyncWork();
      sessionSeq++;
      visionState.running = true;
      visionState.secondsLeft = 60;
      visionState.score = 0;
      visionState.streak = 0;
      visionState.bestStreak = 0;
      visionState.attempts = 0;
      visionState.correct = 0;
      visionState.reactionSumMs = 0;
      visionState.summaryText = '';
      visionState.lastFeedback = '';
      visionState.highlightMap.clear();
      visionState.badgeMap.clear();

      boardUI.setOrientation(pickVisionOrientation());
      nextVisionQuestion();

      if (prefs.visionPacing === 'sprint') {
        visionSprintInterval = setInterval(() => {
          visionState.secondsLeft = Math.max(0, visionState.secondsLeft - 1);
          const timerEl = document.getElementById('bf-vision-timer');
          if (timerEl) timerEl.textContent = `${visionState.secondsLeft}s`;
          if (visionState.secondsLeft <= 0) {
            finishVisionSprint();
          }
        }, 1000);
      }
      syncAllBlindfoldUI();
    }

    function finishVisionSprint() {
      if (visionSprintInterval) { clearInterval(visionSprintInterval); visionSprintInterval = null; }
      visionState.running = false;
      const avgMs = visionState.attempts ? Math.round(visionState.reactionSumMs / visionState.attempts) : 0;
      Stats.recordVisionSprint(prefs.visionDrill, visionState.score, safeStorage);
      visionState.summaryText = `Sprint Over! Score: ${visionState.score} • Acc: ${
        visionState.attempts ? Math.round((visionState.correct / visionState.attempts) * 100) : 0
      }% • Avg: ${avgMs}ms`;
      speakText(`Time is up. Final score ${visionState.score}.`);
      syncAllBlindfoldUI();
    }

    function nextVisionQuestion() {
      const prevSq = visionState.question && typeof visionState.question.sq === 'number' ? visionState.question.sq : -1;
      visionState.highlightMap.clear();
      visionState.badgeMap.clear();

      if (prefs.visionPerspective === 'random') {
        boardUI.setOrientation(Math.random() < 0.5 ? 'w' : 'b');
      }

      if (prefs.visionDrill === 'color') {
        visionState.question = Data.generateSquareColorQuestion(prevSq);
      } else if (prefs.visionDrill === 'coord') {
        visionState.question = Data.generateCoordinateQuestion(prevSq);
        speakText(visionState.question.alg);
      } else if (prefs.visionDrill === 'line') {
        visionState.question = Data.generateLineQuestion();
      } else if (prefs.visionDrill === 'knight') {
        const task = Data.generateKnightPathTask(2, 5);
        visionState.question = task;
        visionState.knightCurrentSq = task.startSq;
        visionState.knightTrail = [task.startSq];
        visionState.knightSteps = 0;
        visionState.highlightMap.set(task.startSq, 'start');
        visionState.highlightMap.set(task.targetSq, 'target');
        visionState.badgeMap.set(task.startSq, 'N');
        visionState.badgeMap.set(task.targetSq, '★');
      } else if (prefs.visionDrill === 'attack') {
        visionState.question = Data.generatePieceAttackQuestion();
      }
      visionState.promptShownAt = Date.now();
    }

    function recordVisionResult(isCorrect, feedbackMsg) {
      const dt = Math.max(0, Date.now() - visionState.promptShownAt);
      visionState.attempts++;
      visionState.reactionSumMs += dt;
      if (isCorrect) {
        visionState.correct++;
        visionState.score++;
        visionState.streak++;
        if (visionState.streak > visionState.bestStreak) visionState.bestStreak = visionState.streak;
        visionState.lastFeedback = feedbackMsg || `✓ Correct (${dt}ms)`;
        visionState.lastFeedbackKind = 'ok';
        if (sound) sound.playSelect();
      } else {
        visionState.streak = 0;
        visionState.lastFeedback = feedbackMsg || '✕ Wrong';
        visionState.lastFeedbackKind = 'err';
        if (sound) sound.playIllegal();
      }
      Stats.recordVisionAttempt(prefs.visionDrill, isCorrect, safeStorage);
      renderStatsSummary();
    }

    function handleVisionAnswer(answer) {
      if (!visionState.running || !visionState.question) return;
      const q = visionState.question;
      let isCorrect = false;
      let fb = '';

      if (prefs.visionDrill === 'color') {
        isCorrect = answer === q.answer;
        fb = isCorrect ? `✓ ${q.alg} is ${q.answer}` : `✕ ${q.alg} is ${q.answer}`;
      } else if (prefs.visionDrill === 'line') {
        isCorrect = answer === q.relation;
        const relLabel = q.relation === 'diagonal' ? 'Diagonal' : q.relation === 'line' ? 'File/Rank' : 'Neither';
        fb = isCorrect ? `✓ ${relLabel}` : `✕ Actually ${relLabel}`;
      } else if (prefs.visionDrill === 'attack') {
        const expected = q.canReachInOne ? 'yes' : 'no';
        isCorrect = answer === expected;
        fb = isCorrect ? `✓ ${q.canReachInOne ? 'Reachable' : 'Not reachable'}` : `✕ Actually ${q.canReachInOne ? 'YES' : 'NO'}`;
      } else {
        return;
      }

      recordVisionResult(isCorrect, fb);
      nextVisionQuestion();
      renderVisionPanel();
      renderConsoleStage();
    }

    function handleVisionSquareClick(sq) {
      if (!visionState.running || !visionState.question || visionFeedbackTimer) return;
      const q = visionState.question;

      if (prefs.visionDrill === 'coord') {
        const isCorrect = sq === q.sq;
        const clickedAlg = ChessApp.sqToAlgebraic(sq);
        recordVisionResult(isCorrect, isCorrect ? `✓ ${q.alg}` : `✕ That was ${clickedAlg} (target ${q.alg})`);
        visionState.highlightMap.clear();
        visionState.highlightMap.set(q.sq, 'correct');
        if (!isCorrect) visionState.highlightMap.set(sq, 'error');
        boardUI.setBlindfoldConfig(buildBoardConfig());
        renderVisionPanel();

        if (visionFeedbackTimer) clearTimeout(visionFeedbackTimer);
        visionFeedbackTimer = setTimeout(() => {
          visionFeedbackTimer = null;
          if (!active || prefs.subMode !== 'vision' || !visionState.running) return;
          nextVisionQuestion();
          boardUI.setBlindfoldConfig(buildBoardConfig());
          renderVisionPanel();
        }, isCorrect ? 220 : 520);
        return;
      }

      if (prefs.visionDrill === 'knight') {
        const canJump = Data.canPieceAttackInOne('n', visionState.knightCurrentSq, sq);
        if (!canJump) {
          if (sound) sound.playIllegal();
          visionState.lastFeedback = `Not a legal knight move from ${ChessApp.sqToAlgebraic(visionState.knightCurrentSq)}!`;
          visionState.lastFeedbackKind = 'err';
          renderVisionPanel();
          return;
        }
        visionState.knightCurrentSq = sq;
        visionState.knightSteps++;
        visionState.knightTrail.push(sq);
        visionState.highlightMap.clear();
        visionState.badgeMap.clear();
        visionState.knightTrail.forEach((tSq, idx) => {
          visionState.highlightMap.set(tSq, idx === 0 ? 'start' : 'trail');
          visionState.badgeMap.set(tSq, idx === 0 ? 'S' : String(idx));
        });
        visionState.highlightMap.set(q.targetSq, sq === q.targetSq ? 'correct' : 'target');
        if (sq === q.targetSq) {
          const isOptimal = visionState.knightSteps === q.optimalLength;
          recordVisionResult(
            isOptimal,
            isOptimal
              ? `✓ Optimal! ${visionState.knightSteps} hops`
              : `Reached in ${visionState.knightSteps} (optimal was ${q.optimalLength})`
          );
          boardUI.setBlindfoldConfig(buildBoardConfig());
          renderVisionPanel();
          if (visionFeedbackTimer) clearTimeout(visionFeedbackTimer);
          visionFeedbackTimer = setTimeout(() => {
            visionFeedbackTimer = null;
            if (!active || prefs.subMode !== 'vision' || !visionState.running) return;
            nextVisionQuestion();
            boardUI.setBlindfoldConfig(buildBoardConfig());
            renderVisionPanel();
          }, isOptimal ? 450 : 900);
        } else {
          if (sound) sound.playSelect();
          visionState.lastFeedback = `Step ${visionState.knightSteps} → ${ChessApp.sqToAlgebraic(sq)} (optimal: ${q.optimalLength})`;
          visionState.lastFeedbackKind = 'info';
          boardUI.setBlindfoldConfig(buildBoardConfig());
          renderVisionPanel();
        }
      }
    }

    function renderVisionPanel() {
      const container = document.getElementById('bf-pane-vision');
      if (!container) return;
      const drills = [
        { id: 'color', label: 'Color' },
        { id: 'coord', label: 'Coords' },
        { id: 'line', label: 'Line' },
        { id: 'knight', label: 'Knight' },
        { id: 'attack', label: 'Reach' }
      ];
      const q = visionState.question;
      const avgMs = visionState.attempts ? Math.round(visionState.reactionSumMs / visionState.attempts) : 0;

      let promptBoxHtml = '';
      if (visionState.running && q) {
        if (prefs.visionDrill === 'coord') {
          promptBoxHtml = `<div class="bf-vision-prompt-box"><div class="bf-label">Click this square (${boardUI.orientation === 'w' ? 'White' : 'Black'} view)</div><div class="bf-vision-big-target">${escapeHtml(q.alg)}</div></div>`;
        } else if (prefs.visionDrill === 'knight') {
          promptBoxHtml = `<div class="bf-vision-prompt-box"><div class="bf-label">Knight Path (Optimal: ${q.optimalLength} hops)</div><div class="bf-vision-big-target">${escapeHtml(q.startAlg)} → ${escapeHtml(q.targetAlg)}</div><div class="bf-muted-line">Click squares or type next square (e.g. <code>c3</code>) below.</div></div>`;
        } else {
          promptBoxHtml = `<div class="bf-vision-prompt-box"><div class="bf-muted-line">Answer on the center stage or press the keyboard shortcuts.</div></div>`;
        }
      }

      container.innerHTML = `
        <div class="bf-setup-box">
          <div class="bf-field">
            <label class="bf-label">Drill Type</label>
            <div class="bf-seg-row bf-seg-5">
              ${drills.map((d) => `<button type="button" class="bf-seg-btn ${prefs.visionDrill === d.id ? 'active' : ''}" data-bf-vdrill="${d.id}">${d.label}</button>`).join('')}
            </div>
          </div>
          <div class="bf-grid-2">
            <select id="bf-vision-pacing" class="opening-select" aria-label="Drill pacing">
              <option value="sprint" ${prefs.visionPacing === 'sprint' ? 'selected' : ''}>60s Sprint</option>
              <option value="endless" ${prefs.visionPacing === 'endless' ? 'selected' : ''}>Endless Streak</option>
            </select>
            <select id="bf-vision-persp" class="opening-select" aria-label="Board perspective">
              <option value="w" ${prefs.visionPerspective === 'w' ? 'selected' : ''}>White View</option>
              <option value="b" ${prefs.visionPerspective === 'b' ? 'selected' : ''}>Black View</option>
              <option value="random" ${prefs.visionPerspective === 'random' ? 'selected' : ''}>Random</option>
            </select>
          </div>
          <div class="bf-action-row">
            ${
              visionState.running
                ? `<button type="button" id="bf-vision-stop" class="btn btn-danger" style="flex:1;">⏹ Stop (${prefs.visionPacing === 'sprint' ? `<span id="bf-vision-timer">${visionState.secondsLeft}s</span>` : 'Endless'})</button>`
                : `<button type="button" id="bf-vision-start" class="btn btn-primary" style="flex:1;">▶ Start Drill</button>`
            }
          </div>
        </div>

        ${promptBoxHtml}

        <div class="bf-vision-metrics">
          <div class="puzzle-stat-pill"><span class="puzzle-stat-label">Score</span><strong>${visionState.score}</strong></div>
          <div class="puzzle-stat-pill"><span class="puzzle-stat-label">Avg Time</span><strong>${avgMs}ms</strong></div>
          <div class="puzzle-stat-pill"><span class="puzzle-stat-label">Best Run</span><strong>${visionState.bestStreak}</strong></div>
        </div>

        ${
          visionState.lastFeedback
            ? `<div class="bf-feedback-card bf-fbcard-${visionState.lastFeedbackKind || 'info'}"><div class="bf-fb-text">${escapeHtml(visionState.lastFeedback)}</div></div>`
            : ''
        }
        ${
          visionState.summaryText
            ? `<div class="bf-feedback-card bf-fbcard-ok"><div class="bf-fb-text"><strong>${escapeHtml(visionState.summaryText)}</strong></div></div>`
            : ''
        }
      `;

      container.querySelectorAll('[data-bf-vdrill]').forEach((b) =>
        b.addEventListener('click', () => {
          prefs.visionDrill = b.dataset.bfVdrill;
          savePrefs();
          if (visionSprintInterval) { clearInterval(visionSprintInterval); visionSprintInterval = null; }
          visionState.running = false;
          visionState.question = null;
          visionState.highlightMap.clear();
          visionState.badgeMap.clear();
          syncAllBlindfoldUI();
        })
      );
      const pSel = document.getElementById('bf-vision-pacing');
      if (pSel) pSel.addEventListener('change', () => { prefs.visionPacing = pSel.value; savePrefs(); });
      const viewSel = document.getElementById('bf-vision-persp');
      if (viewSel) {
        viewSel.addEventListener('change', () => {
          prefs.visionPerspective = viewSel.value;
          savePrefs();
          boardUI.setOrientation(pickVisionOrientation());
        });
      }
      const startBtn = document.getElementById('bf-vision-start');
      if (startBtn) startBtn.addEventListener('click', () => startVisionSession());
      const stopBtn = document.getElementById('bf-vision-stop');
      if (stopBtn) {
        stopBtn.addEventListener('click', () => {
          if (visionSprintInterval) { clearInterval(visionSprintInterval); visionSprintInterval = null; }
          visionState.running = false;
          syncAllBlindfoldUI();
        });
      }
    }

    // -------------------------------------------------------------------------
    // SUB-MODE 4: Position Recall / Memory
    // -------------------------------------------------------------------------

    function startRecallSession() {
      stopAsyncWork();
      sessionSeq++;
      const pos = Data.pickRecallPosition(prefs.recallTier, recallState.position ? recallState.position.id : '');
      const tempEng = new ChessApp.ChessEngine(pos.fen);
      const targetBoard = tempEng.board.map((p) => (p ? { color: p.color, type: p.type } : null));

      recallState = {
        position: pos,
        phase: 'study',
        targetBoard,
        userBoard: new Array(64).fill(null),
        selectedBrush: 'wP',
        gradeResult: null,
        quizQuestions: [],
        quizIndex: 0,
        quizCorrect: 0,
        quizAnswered: false,
        quizLastChoice: '',
        showRevealDuringGrade: false
      };

      const secs = Number(prefs.recallStudySec) || 0;
      if (secs > 0) {
        startStudyCountdown(secs, () => {
          if (!active || prefs.subMode !== 'recall' || recallState.phase !== 'study') return;
          beginRecallTest();
        });
      }
      syncAllBlindfoldUI();
    }

    function beginRecallTest() {
      if (studyInterval) { clearInterval(studyInterval); studyInterval = null; }
      recallState.phase = 'testing';
      if (prefs.recallMode === 'quiz' && recallState.position) {
        recallState.quizQuestions = Data.generateRecallQuiz(recallState.position.fen, 5);
        recallState.quizIndex = 0;
        recallState.quizCorrect = 0;
        recallState.quizAnswered = false;
      }
      speakText(prefs.recallMode === 'quiz' ? 'Answer the memory quiz.' : 'Reconstruct the position.');
      syncAllBlindfoldUI();
    }

    function handleRecallSquareClick(sq) {
      if (recallState.phase !== 'testing' || prefs.recallMode !== 'reconstruct') return;
      const brush = recallState.selectedBrush;
      if (brush === 'erase') {
        recallState.userBoard[sq] = null;
      } else {
        const color = brush[0];
        const type = brush[1].toLowerCase();
        const cur = recallState.userBoard[sq];
        if (cur && cur.color === color && cur.type === type) {
          recallState.userBoard[sq] = null;
        } else {
          recallState.userBoard[sq] = { color, type };
        }
      }
      if (sound) sound.playSelect();
      boardUI.setBlindfoldConfig(buildBoardConfig());
    }

    function checkRecallReconstruction() {
      if (!recallState.targetBoard || !recallState.userBoard) return;
      const res = Data.gradeReconstruction(recallState.targetBoard, recallState.userBoard);
      recallState.gradeResult = res;
      recallState.phase = 'graded';
      recallState.showRevealDuringGrade = false;
      Stats.recordRecallResult(prefs.recallTier, 'reconstruct', res.accuracyPct, safeStorage);
      speakText(`Accuracy ${res.accuracyPct} percent.`);
      syncAllBlindfoldUI();
    }

    function handleRecallQuizAnswer(choice) {
      if (recallState.quizAnswered) return;
      const q = recallState.quizQuestions[recallState.quizIndex];
      if (!q) return;
      recallState.quizAnswered = true;
      recallState.quizLastChoice = choice;
      if (choice === q.answer) {
        recallState.quizCorrect++;
        if (sound) sound.playSelect();
      } else {
        if (sound) sound.playIllegal();
      }
      renderConsoleStage();
    }

    function advanceRecallQuiz() {
      if (recallState.quizIndex + 1 < recallState.quizQuestions.length) {
        recallState.quizIndex++;
        recallState.quizAnswered = false;
        recallState.quizLastChoice = '';
        renderConsoleStage();
      } else {
        recallState.phase = 'graded';
        Stats.recordRecallResult(prefs.recallTier, 'quiz', recallState.quizCorrect, safeStorage);
        speakText(`You scored ${recallState.quizCorrect} out of ${recallState.quizQuestions.length}.`);
        syncAllBlindfoldUI();
      }
    }

    function renderRecallPanel() {
      const container = document.getElementById('bf-pane-recall');
      if (!container) return;

      const paletteTypes = ['K', 'Q', 'R', 'B', 'N', 'P'];
      const buildPaletteRow = (color) =>
        paletteTypes
          .map((t) => {
            const key = color + t;
            const svg = ChessApp.getPieceSVG ? ChessApp.getPieceSVG(color, t.toLowerCase()) : key;
            return `<button type="button" class="bf-palette-btn ${recallState.selectedBrush === key ? 'active' : ''}" data-bf-brush="${key}" title="${color === 'w' ? 'White' : 'Black'} ${Data.PIECE_NAMES[t.toLowerCase()]}">${svg}</button>`;
          })
          .join('');

      let bodyHtml = '';
      if (recallState.phase === 'study') {
        bodyHtml = `
          <div class="bf-study-box">
            <div class="bf-study-row">
              <span>Study ${recallState.position ? `${recallState.position.pieceCount} pieces` : 'position'}</span>
              <strong class="bf-study-countdown-txt">${prefs.recallStudySec > 0 ? prefs.recallStudySec + 's' : 'Manual'}</strong>
            </div>
            ${prefs.recallStudySec > 0 ? '<div class="bf-study-progress"><div class="bf-study-progress-fill" style="width:100%;"></div></div>' : ''}
            <button type="button" id="bf-recall-hide-now" class="btn btn-primary btn-sm" style="margin-top:6px;">Hide &amp; Test Now</button>
          </div>`;
      } else if (recallState.phase === 'testing' && prefs.recallMode === 'reconstruct') {
        bodyHtml = `
          <div class="bf-palette-card">
            <div class="bf-label">Click a piece, then click squares on the board</div>
            <div class="bf-palette-grid">${buildPaletteRow('w')}</div>
            <div class="bf-palette-grid">${buildPaletteRow('b')}</div>
            <div class="bf-action-row" style="margin-top:6px;">
              <button type="button" class="btn btn-xs ${recallState.selectedBrush === 'erase' ? 'btn-primary' : ''}" data-bf-brush="erase">⌫ Eraser</button>
              <button type="button" id="bf-recall-clear" class="btn btn-xs">Clear Board</button>
              <button type="button" id="bf-recall-check" class="btn btn-sm btn-primary" style="flex:1;">✓ Check</button>
            </div>
          </div>`;
      } else if (recallState.phase === 'graded') {
        if (prefs.recallMode === 'quiz') {
          bodyHtml = `
            <div class="bf-feedback-card bf-fbcard-ok">
              <div class="bf-summary-title">Quiz Score: ${recallState.quizCorrect} / ${recallState.quizQuestions.length}</div>
              <div class="bf-fb-text">The original position is now revealed on the board.</div>
              <button type="button" id="bf-recall-next" class="btn btn-sm btn-primary" style="margin-top:8px;">Next Position →</button>
            </div>`;
        } else if (recallState.gradeResult) {
          const g = recallState.gradeResult;
          bodyHtml = `
            <div class="bf-feedback-card ${g.accuracyPct >= 80 ? 'bf-fbcard-ok' : 'bf-fbcard-info'}">
              <div class="bf-summary-title">Accuracy: ${g.accuracyPct}% (F1)</div>
              <div class="bf-recall-diff-grid">
                <span class="bf-diff-pill diff-exact">✓ Exact: ${g.exact}</span>
                <span class="bf-diff-pill diff-wrong">~ Wrong: ${g.wrongPiece}</span>
                <span class="bf-diff-pill diff-missing">○ Missing: ${g.missing}</span>
                <span class="bf-diff-pill diff-extra">+ Extra: ${g.extra}</span>
              </div>
              <div class="bf-action-row" style="margin-top:8px;">
                <button type="button" id="bf-recall-toggle-diff" class="btn btn-sm">${recallState.showRevealDuringGrade ? 'Show Diff' : 'Show Original'}</button>
                <button type="button" id="bf-recall-next" class="btn btn-sm btn-primary">Next →</button>
              </div>
            </div>`;
        }
      }

      container.innerHTML = `
        <div class="bf-setup-box">
          <div class="bf-field">
            <label class="bf-label">Recall Mode</label>
            <div class="bf-seg-row">
              <button type="button" class="bf-seg-btn ${prefs.recallMode === 'reconstruct' ? 'active' : ''}" data-bf-rmode="reconstruct">Reconstruct</button>
              <button type="button" class="bf-seg-btn ${prefs.recallMode === 'quiz' ? 'active' : ''}" data-bf-rmode="quiz">Rapid Quiz (5)</button>
            </div>
          </div>
          <div class="bf-grid-2">
            <select id="bf-recall-tier" class="opening-select" aria-label="Piece count tier">
              ${Object.values(Data.RECALL_TIERS)
                .map((t) => `<option value="${t.id}" ${prefs.recallTier === t.id ? 'selected' : ''}>${escapeHtml(t.label)}</option>`)
                .join('')}
            </select>
            <select id="bf-recall-timer" class="opening-select" aria-label="Study timer">
              ${[5, 10, 15, 30, 0]
                .map((s) => `<option value="${s}" ${Number(prefs.recallStudySec) === s ? 'selected' : ''}>${s === 0 ? 'Manual' : s + 's Study'}</option>`)
                .join('')}
            </select>
          </div>
          <button type="button" id="bf-recall-start" class="btn btn-primary" style="width:100%;">▶ New Position</button>
        </div>
        ${bodyHtml}
      `;

      container.querySelectorAll('[data-bf-rmode]').forEach((b) =>
        b.addEventListener('click', () => {
          prefs.recallMode = b.dataset.bfRmode;
          savePrefs();
          if (recallState.phase === 'testing' && prefs.recallMode === 'quiz' && (!recallState.quizQuestions || recallState.quizQuestions.length === 0) && recallState.position) {
            recallState.quizQuestions = Data.generateRecallQuizQuestions
              ? Data.generateRecallQuizQuestions(recallState.position.fen)
              : [];
            recallState.quizIndex = 0;
            recallState.quizCorrect = 0;
            recallState.quizAnswered = false;
          }
          syncAllBlindfoldUI();
        })
      );
      const tSel = document.getElementById('bf-recall-tier');
      if (tSel) tSel.addEventListener('change', () => { prefs.recallTier = tSel.value; savePrefs(); renderStatsSummary(); });
      const sSel = document.getElementById('bf-recall-timer');
      if (sSel) sSel.addEventListener('change', () => { prefs.recallStudySec = parseInt(sSel.value, 10) || 0; savePrefs(); });
      const startBtn = document.getElementById('bf-recall-start');
      if (startBtn) startBtn.addEventListener('click', () => startRecallSession());
      const hideBtn = document.getElementById('bf-recall-hide-now');
      if (hideBtn) hideBtn.addEventListener('click', () => beginRecallTest());

      container.querySelectorAll('[data-bf-brush]').forEach((b) =>
        b.addEventListener('click', () => {
          recallState.selectedBrush = b.dataset.bfBrush;
          renderRecallPanel();
        })
      );
      const clearBtn = document.getElementById('bf-recall-clear');
      if (clearBtn) {
        clearBtn.addEventListener('click', () => {
          recallState.userBoard = new Array(64).fill(null);
          boardUI.setBlindfoldConfig(buildBoardConfig());
        });
      }
      const checkBtn = document.getElementById('bf-recall-check');
      if (checkBtn) checkBtn.addEventListener('click', () => checkRecallReconstruction());
      const togBtn = document.getElementById('bf-recall-toggle-diff');
      if (togBtn) {
        togBtn.addEventListener('click', () => {
          recallState.showRevealDuringGrade = !recallState.showRevealDuringGrade;
          boardUI.setBlindfoldConfig(buildBoardConfig());
          renderRecallPanel();
        });
      }
      const nextBtn = document.getElementById('bf-recall-next');
      if (nextBtn) nextBtn.addEventListener('click', () => startRecallSession());
    }

    // -------------------------------------------------------------------------
    // SUB-MODE 5: Blindfold Endgame Drills (3 Tiers, 12 Drills)
    // -------------------------------------------------------------------------

    function startEndgameDrill(drillId) {
      const drill = Data.ENDGAME_DRILLS.find((d) => d.id === drillId);
      if (!drill) return;
      stopAsyncWork();
      sessionSeq++;
      peeksUsed = 0;
      illegalAttempts = 0;
      setInputFeedback('');

      const fen = drill.generateFen();
      engine.loadFEN(fen);

      // Guard against already-terminal custom FENs
      const startStatus = engine.getGameStatus();
      if (startStatus && startStatus.isGameOver) {
        setInputFeedback(`Loaded position is already over (${startStatus.title}: ${startStatus.detail}).`, 'err');
        return;
      }

      const pColor = drill.playerColor || 'w';
      const bColor = pColor === 'w' ? 'b' : 'w';
      endgameState = {
        drill,
        phase: prefs.endgameStartFlow === 'study' ? 'study' : 'playing',
        playerColor: pColor,
        botColor: bColor,
        startMovesPlayed: engine.timeline.length - 1,
        movesPlayedByPlayer: 0,
        feedback: drill.tip,
        resultLabel: '',
        resultDetail: '',
        movedSquares: new Set()
      };

      boardUI.setOrientation(pColor);
      if (prefs.endgameStartFlow === 'piecelist') {
        const pl = Data.formatPositionPieceList(fen);
        speakText(`${drill.title}. ${pl.spokenText}`);
      } else {
        speakText(`${drill.title}. Study the position, then hide to begin.`);
      }
      syncAllBlindfoldUI();
      if (endgameState.phase === 'playing') {
        syncEngineTasks();
      }
    }

    function finishEndgameDrill(phase, label, detail) {
      stopAsyncWork();
      endgameState.phase = phase;
      endgameState.resultLabel = label;
      endgameState.resultDetail = detail;
      if ((phase === 'won' || phase === 'draw-held') && endgameState.drill) {
        Stats.recordEndgameClear(endgameState.drill.id, endgameState.movesPlayedByPlayer, peeksUsed, safeStorage);
      }
      speakText(`${label}. ${detail}`);
      syncAllBlindfoldUI();
    }

    function evaluateEndgameStatus(status) {
      const d = endgameState.drill;
      if (!d) return false;

      if (status && status.isGameOver) {
        if (d.goalType === 'draw') {
          if (status.outcome === 'checkmate' && status.winner !== endgameState.playerColor) {
            finishEndgameDrill('failed', 'Lost', 'Opponent delivered checkmate.');
          } else {
            finishEndgameDrill('draw-held', 'Draw Held! ✓', status.detail || 'Successfully defended the endgame.');
          }
          return true;
        }
        if (status.outcome === 'checkmate' && status.winner === endgameState.playerColor) {
          finishEndgameDrill('won', 'Drill Cleared! ✓', `Checkmate in ${endgameState.movesPlayedByPlayer} moves!`);
        } else if (status.outcome === 'checkmate') {
          finishEndgameDrill('failed', 'Failed', 'You were checkmated.');
        } else {
          finishEndgameDrill('failed', 'Draw (Retry)', status.detail || 'Draw — try converting for checkmate.');
        }
        return true;
      }

      if (d.goalType === 'draw' && d.drawTargetMoves && endgameState.movesPlayedByPlayer >= d.drawTargetMoves) {
        finishEndgameDrill('draw-held', 'Draw Held! ✓', `Survived ${endgameState.movesPlayedByPlayer} moves safely!`);
        return true;
      }
      return false;
    }

    function handleEndgameMovePlayed(move, status) {
      endgameState.movesPlayedByPlayer++;
      if (move && typeof move.to === 'number') {
        endgameState.movedSquares.add(move.to);
        if (typeof move.from === 'number') endgameState.movedSquares.delete(move.from);
      }
      const sideWord = endgameState.playerColor === 'w' ? 'White' : 'Black';
      lastAnnouncedMoveText = `${sideWord}: ${move.san}`;
      speakText(Data.sanToSpokenText(move.san, sideWord));
      if (evaluateEndgameStatus(status)) return;
      syncAllBlindfoldUI();
      syncEngineTasks();
    }

    function triggerEndgameBotMove() {
      if (!active || endgameState.phase !== 'playing') return;
      if (engine.turn !== endgameState.botColor || botThinking) return;
      const expectedSeq = sessionSeq;
      const expectedFen = engine.getFEN();
      botThinking = true;
      if (deps.syncAllUI) deps.syncAllUI();

      stockfish.requestBotMove({
        fen: expectedFen,
        turn: engine.turn,
        level: prefs.endgameSfLevel,
        isNewGame: engine.timeline.length <= 2,
        onBestMove: (uci) => {
          if (
            !active ||
            prefs.subMode !== 'endgame' ||
            sessionSeq !== expectedSeq ||
            endgameState.phase !== 'playing' ||
            engine.getFEN() !== expectedFen
          ) {
            return;
          }
          botThinking = false;
          if (!uci) return;
          const move = engine.makeMove({
            from: uci.slice(0, 2),
            to: uci.slice(2, 4),
            promotion: uci.length > 4 ? uci[4] : null
          });
          if (!move) return;
          const status = engine.getGameStatus();
          if (sound) sound.playForMove(move, status);
          const oppWord = endgameState.botColor === 'w' ? 'White' : 'Black';
          lastAnnouncedMoveText = `${oppWord}: ${move.san}`;
          speakText(Data.sanToSpokenText(move.san, oppWord));
          if (evaluateEndgameStatus(status)) return;
          syncAllBlindfoldUI();
        }
      });
    }

    function renderEndgamePanel() {
      const container = document.getElementById('bf-pane-endgame');
      if (!container) return;
      const st = Stats.load(safeStorage);

      const studyHtml =
        endgameState.phase === 'study' && endgameState.drill
          ? `<div class="bf-study-box">
               <div class="bf-study-row"><strong>${escapeHtml(endgameState.drill.title)}</strong><span>${escapeHtml(endgameState.drill.goal)}</span></div>
               <div class="bf-muted-line">${escapeHtml(endgameState.drill.tip)}</div>
               <button type="button" id="bf-eg-hide-start" class="btn btn-primary btn-sm" style="margin-top:6px;">Hide Pieces &amp; Start</button>
             </div>`
          : '';

      const piecelistHtml =
        endgameState.phase === 'playing' && prefs.endgameStartFlow === 'piecelist' && endgameState.drill
          ? (() => {
              const pl = Data.formatPositionPieceList(engine.getFEN());
              return `<div class="bf-piecelist-mini">
                        <div><strong>${escapeHtml(pl.whiteText)}</strong></div>
                        <div><strong>${escapeHtml(pl.blackText)}</strong></div>
                      </div>`;
            })()
          : '';

      const tiersHtml = Data.ENDGAME_TIERS.map((tier) => {
        const drills = Data.ENDGAME_DRILLS.filter((d) => d.tier === tier.id);
        const cards = drills
          .map((d) => {
            const rec = st.endgames[d.id];
            const isActive = endgameState.drill && endgameState.drill.id === d.id;
            const badges = `${rec && rec.completed ? '<span class="bf-badge-ok" title="Completed">✓</span>' : ''}${
              rec && rec.clean ? '<span class="bf-badge-star" title="Clean (0 Peeks)">★</span>' : ''
            }`;
            return `<button type="button" class="bf-endgame-card ${isActive ? 'active' : ''}" data-bf-endgame="${d.id}">
                      <div class="bf-eg-card-top"><strong>${escapeHtml(d.title)}</strong><span class="bf-eg-badges">${badges}</span></div>
                      <div class="bf-eg-card-sub">${escapeHtml(d.goal)} &bull; Par ${d.parMoves}${rec && rec.bestMoves ? ` &bull; Best ${rec.bestMoves}` : ''}</div>
                    </button>`;
          })
          .join('');
        return `<div class="bf-eg-tier"><div class="bf-label">${escapeHtml(tier.label)}</div>${cards}</div>`;
      }).join('');

      container.innerHTML = `
        <div class="bf-setup-box">
          <div class="bf-grid-2">
            <select id="bf-eg-sf" class="opening-select" aria-label="Stockfish defense strength">
              <option value="3" ${prefs.endgameSfLevel === 3 ? 'selected' : ''}>Defense: Club (Lv.3)</option>
              <option value="5" ${prefs.endgameSfLevel === 5 ? 'selected' : ''}>Defense: Strong (Lv.5)</option>
              <option value="8" ${prefs.endgameSfLevel === 8 ? 'selected' : ''}>Defense: Max (Lv.8)</option>
            </select>
            <select id="bf-eg-flow" class="opening-select" aria-label="Start flow">
              <option value="study" ${prefs.endgameStartFlow === 'study' ? 'selected' : ''}>Study then Hide</option>
              <option value="piecelist" ${prefs.endgameStartFlow === 'piecelist' ? 'selected' : ''}>Piece-List Start</option>
            </select>
          </div>
        </div>
        ${studyHtml}
        ${piecelistHtml}
        <div class="bf-eg-list">${tiersHtml}</div>
      `;

      const sfSel = document.getElementById('bf-eg-sf');
      if (sfSel) sfSel.addEventListener('change', () => { prefs.endgameSfLevel = parseInt(sfSel.value, 10) || 5; savePrefs(); });
      const flowSel = document.getElementById('bf-eg-flow');
      if (flowSel) flowSel.addEventListener('change', () => { prefs.endgameStartFlow = flowSel.value; savePrefs(); });
      const hideStart = document.getElementById('bf-eg-hide-start');
      if (hideStart) {
        hideStart.addEventListener('click', () => {
          endgameState.phase = 'playing';
          speakText('Blindfold started. Make your move.');
          syncAllBlindfoldUI();
          syncEngineTasks();
        });
      }
      container.querySelectorAll('[data-bf-endgame]').forEach((btn) =>
        btn.addEventListener('click', () => startEndgameDrill(btn.dataset.bfEndgame))
      );
    }

    // -------------------------------------------------------------------------
    // Shared Settings Drawer (Visibility, Peek, Anti-Leak, Audio, Move Log)
    // -------------------------------------------------------------------------

    function renderSettingsBody() {
      if (!settingsBodyEl) return;
      const ttsOk = Speech.isTtsSupported();
      const voiceOk = Speech.isVoiceSupported();

      settingsBodyEl.innerHTML = `
        <div class="bf-field">
          <label class="bf-label">Visibility Mode</label>
          <div class="bf-seg-row bf-seg-4">
            <button type="button" class="bf-seg-btn ${prefs.visibilityMode === 'empty' ? 'active' : ''}" data-bf-vis="empty">Empty</button>
            <button type="button" class="bf-seg-btn ${prefs.visibilityMode === 'progressive' ? 'active' : ''}" data-bf-vis="progressive">Fade</button>
            <button type="button" class="bf-seg-btn ${prefs.visibilityMode === 'silhouette' ? 'active' : ''}" data-bf-vis="silhouette">Dots</button>
            <button type="button" class="bf-seg-btn ${prefs.visibilityMode === 'hidden' ? 'active' : ''}" data-bf-vis="hidden">Notation</button>
          </div>
        </div>

        ${
          prefs.visibilityMode === 'progressive'
            ? `<div class="bf-grid-2">
                 <select id="bf-set-prog-style" class="opening-select">
                   <option value="after-move" ${prefs.progressiveStyle === 'after-move' ? 'selected' : ''}>Hide All After Move N</option>
                   <option value="per-piece" ${prefs.progressiveStyle === 'per-piece' ? 'selected' : ''}>Fade Piece After Move</option>
                 </select>
                 <select id="bf-set-prog-n" class="opening-select" ${prefs.progressiveStyle === 'per-piece' ? 'disabled' : ''}>
                   ${[3, 5, 8, 10, 15].map((n) => `<option value="${n}" ${Number(prefs.progressiveMoveN) === n ? 'selected' : ''}>After Move ${n}</option>`).join('')}
                 </select>
               </div>`
            : ''
        }

        <div class="bf-grid-2">
          <select id="bf-set-peek" class="opening-select" aria-label="Peek budget">
            <option value="unlimited" ${prefs.peekBudget === 'unlimited' ? 'selected' : ''}>Peeks: Unlimited</option>
            <option value="limited" ${prefs.peekBudget === 'limited' ? 'selected' : ''}>Peeks: Limited (${prefs.peekLimit})</option>
            <option value="strict" ${prefs.peekBudget === 'strict' ? 'selected' : ''}>Peeks: Strict (0)</option>
          </select>
          <select id="bf-set-movelog" class="opening-select" aria-label="Move log mode">
            <option value="full" ${prefs.moveLogMode === 'full' ? 'selected' : ''}>Log: Full</option>
            <option value="last" ${prefs.moveLogMode === 'last' ? 'selected' : ''}>Log: Last Only</option>
            <option value="hidden" ${prefs.moveLogMode === 'hidden' ? 'selected' : ''}>Log: Hidden</option>
          </select>
        </div>

        <div class="bf-toggle-grid">
          <label class="bf-chk"><input type="checkbox" id="bf-set-coords" ${prefs.showCoordinates ? 'checked' : ''} /> Coordinates</label>
          <label class="bf-chk"><input type="checkbox" id="bf-set-lastmove" ${prefs.showLastMove ? 'checked' : ''} /> Last-Move Flash</label>
          <label class="bf-chk"><input type="checkbox" id="bf-set-3strike" ${prefs.strict3Strikes ? 'checked' : ''} /> Strict 3-Strikes</label>
          <label class="bf-chk"><input type="checkbox" id="bf-set-tts" ${prefs.ttsEnabled ? 'checked' : ''} ${ttsOk ? '' : 'disabled'} /> Spoken Moves (TTS)</label>
        </div>

        ${
          ttsOk
            ? `<div class="bf-field bf-rate-row">
                 <span class="bf-label" style="margin:0;">Speech Rate: <strong>${Number(prefs.ttsRate).toFixed(1)}×</strong></span>
                 <input type="range" id="bf-set-tts-rate" min="0.7" max="1.6" step="0.1" value="${prefs.ttsRate}" />
               </div>`
            : '<div class="bf-muted-line">TTS unavailable in this browser.</div>'
        }
        ${!voiceOk ? '<div class="bf-muted-line">Voice mic input unavailable in this browser (type SAN/UCI instead).</div>' : ''}
      `;

      settingsBodyEl.querySelectorAll('[data-bf-vis]').forEach((b) =>
        b.addEventListener('click', () => {
          prefs.visibilityMode = b.dataset.bfVis;
          savePrefs();
          renderSettingsBody();
          syncAllBlindfoldUI();
        })
      );
      const pStyle = document.getElementById('bf-set-prog-style');
      if (pStyle) pStyle.addEventListener('change', () => { prefs.progressiveStyle = pStyle.value; savePrefs(); renderSettingsBody(); syncAllBlindfoldUI(); });
      const pN = document.getElementById('bf-set-prog-n');
      if (pN) pN.addEventListener('change', () => { prefs.progressiveMoveN = parseInt(pN.value, 10) || 5; savePrefs(); syncAllBlindfoldUI(); });
      const peekSel = document.getElementById('bf-set-peek');
      if (peekSel) peekSel.addEventListener('change', () => { prefs.peekBudget = peekSel.value; savePrefs(); updatePeekButton(); });
      const logSel = document.getElementById('bf-set-movelog');
      if (logSel) logSel.addEventListener('change', () => { prefs.moveLogMode = logSel.value; savePrefs(); renderMoveLog(); });
      const cChk = document.getElementById('bf-set-coords');
      if (cChk) cChk.addEventListener('change', () => { prefs.showCoordinates = cChk.checked; savePrefs(); boardUI.setBlindfoldConfig(buildBoardConfig()); });
      const lChk = document.getElementById('bf-set-lastmove');
      if (lChk) lChk.addEventListener('change', () => { prefs.showLastMove = lChk.checked; savePrefs(); boardUI.setBlindfoldConfig(buildBoardConfig()); });
      const sChk = document.getElementById('bf-set-3strike');
      if (sChk) sChk.addEventListener('change', () => { prefs.strict3Strikes = sChk.checked; savePrefs(); });
      const ttsChk = document.getElementById('bf-set-tts');
      if (ttsChk) ttsChk.addEventListener('change', () => { prefs.ttsEnabled = ttsChk.checked; savePrefs(); });
      const rateEl = document.getElementById('bf-set-tts-rate');
      if (rateEl) {
        rateEl.addEventListener('input', () => {
          prefs.ttsRate = parseFloat(rateEl.value) || 1.0;
          savePrefs();
          const strong = settingsBodyEl.querySelector('.bf-rate-row strong');
          if (strong) strong.textContent = `${prefs.ttsRate.toFixed(1)}×`;
        });
      }
    }

    // -------------------------------------------------------------------------
    // SAN / UCI Text Input & Voice Recognition Submission
    // -------------------------------------------------------------------------

    function submitTextMove(rawText) {
      const cleaned = String(rawText || '').trim();
      if (!cleaned) return;

      // In Vision Knight Path, accept a target square directly
      if (prefs.subMode === 'vision' && prefs.visionDrill === 'knight' && visionState.running) {
        const sq = ChessApp.algebraicToSq(cleaned);
        if (sq === -1) {
          setInputFeedback(`Enter a square like c3 or f5.`, 'err');
          return;
        }
        if (sanInputEl) sanInputEl.value = '';
        handleVisionSquareClick(sq);
        return;
      }

      const canMove =
        (prefs.subMode === 'game' && gameState.active && !gameState.finished && engine.turn === gameState.playerColor && !botThinking) ||
        (prefs.subMode === 'tactics' && tacticState.phase === 'playing' && !tacticState.autoReplying) ||
        (prefs.subMode === 'endgame' && endgameState.phase === 'playing' && engine.turn === endgameState.playerColor && !botThinking);

      if (!canMove) {
        setInputFeedback('Not waiting for a move right now.', 'info');
        return;
      }

      const played = engine.makeMove(cleaned);
      if (!played) {
        handleIllegalAttempt(`Invalid move "${cleaned}".`);
        return;
      }
      if (sanInputEl) sanInputEl.value = '';
      const status = engine.getGameStatus();
      if (sound) sound.playForMove(played, status);
      boardUI.clearSelection();
      handleBoardMovePlayed(played, status);
    }

    function toggleVoiceInput() {
      if (!Speech.isVoiceSupported()) {
        setInputFeedback('Voice recognition is not supported in this browser.', 'err');
        return;
      }
      if (Speech.isListening()) {
        Speech.stopListening();
        if (btnVoice) btnVoice.classList.remove('listening');
        return;
      }
      if (btnVoice) btnVoice.classList.add('listening');
      setInputFeedback('Listening… speak your move (e.g. "Knight takes f6")', 'info');
      Speech.startListening({
        onResult: (primary, all) => {
          if (btnVoice) btnVoice.classList.remove('listening');
          const list = Array.isArray(all) && all.length ? all : [primary];
          if (prefs.subMode === 'vision' && prefs.visionDrill === 'knight') {
            for (const tr of list) {
              const sqMatch = String(tr || '').toLowerCase().match(/\b([a-h])\s*([1-8])\b/);
              if (sqMatch) {
                const alg = `${sqMatch[1]}${sqMatch[2]}`;
                setInputFeedback(`Heard "${tr}" → ${alg}`, 'ok');
                submitTextMove(alg);
                return;
              }
            }
          }
          for (const tr of list) {
            const parsed = Data.parseSpokenMove(tr, engine);
            if (parsed) {
              setInputFeedback(`Heard "${tr}" → ${parsed.san}`, 'ok');
              submitTextMove(parsed.uci);
              return;
            }
          }
          setInputFeedback(`Heard "${primary}" — could not match a legal move.`, 'err');
        },
        onError: (err) => {
          if (btnVoice) btnVoice.classList.remove('listening');
          setInputFeedback(`Voice error: ${err}`, 'err');
        },
        onEnd: () => {
          if (btnVoice) btnVoice.classList.remove('listening');
        }
      });
    }

    // -------------------------------------------------------------------------
    // Sub-Mode Switching & Master Sync
    // -------------------------------------------------------------------------

    function setSubMode(nextSub) {
      if (!['game', 'tactics', 'vision', 'recall', 'endgame'].includes(nextSub)) return;
      stopAsyncWork();
      sessionSeq++;
      prefs.subMode = nextSub;
      savePrefs();
      peeksUsed = 0;
      illegalAttempts = 0;
      setupCollapsed = false;
      setInputFeedback('');

      if (nextSub === 'tactics' && !tacticState.puzzle) {
        loadTacticPuzzle(pickNextTacticPuzzle());
        return;
      }
      if (nextSub === 'recall' && !recallState.position) {
        startRecallSession();
        return;
      }
      if (nextSub === 'endgame' && !endgameState.drill) {
        engine.reset();
      }
      syncAllBlindfoldUI();
    }

    function syncEngineTasks() {
      if (!active) return;
      if (prefs.subMode === 'game' && gameState.active && !gameState.finished) {
        triggerGameBotMove();
      } else if (prefs.subMode === 'endgame' && endgameState.phase === 'playing') {
        triggerEndgameBotMove();
      }
    }

    function handleBoardMovePlayed(move, status) {
      if (!active) return;
      if (prefs.subMode === 'game' && gameState.active && !gameState.finished) {
        handleGameMovePlayed(move, status);
      } else if (prefs.subMode === 'tactics' && tacticState.phase === 'playing') {
        handleTacticMovePlayed(move);
      } else if (prefs.subMode === 'endgame' && endgameState.phase === 'playing') {
        handleEndgameMovePlayed(move, status);
      }
    }

    function syncAllBlindfoldUI() {
      if (!active || !sectionEl) return;

      // Tabs
      sectionEl.querySelectorAll('[data-bf-submode]').forEach((btn) => {
        const isSel = btn.dataset.bfSubmode === prefs.subMode;
        btn.classList.toggle('active', isSel);
        btn.setAttribute('aria-selected', isSel ? 'true' : 'false');
      });
      ['game', 'tactics', 'vision', 'recall', 'endgame'].forEach((id) => {
        const pane = document.getElementById(`bf-pane-${id}`);
        if (pane) pane.classList.toggle('hidden', prefs.subMode !== id);
      });

      const showInputBar =
        prefs.subMode === 'game' ||
        prefs.subMode === 'tactics' ||
        prefs.subMode === 'endgame' ||
        (prefs.subMode === 'vision' && prefs.visionDrill === 'knight');
      if (inputBarEl) inputBarEl.classList.toggle('hidden', !showInputBar);
      if (btnVoice) {
        btnVoice.classList.toggle('hidden', !Speech.isVoiceSupported());
      }

      if (prefs.subMode === 'game') renderGamePanel();
      else if (prefs.subMode === 'tactics') renderTacticsPanel();
      else if (prefs.subMode === 'vision') renderVisionPanel();
      else if (prefs.subMode === 'recall') renderRecallPanel();
      else if (prefs.subMode === 'endgame') renderEndgamePanel();

      renderStatsSummary();
      updatePeekButton();
      renderMoveLog();
      renderGameOverCard();
      boardUI.setBlindfoldConfig(buildBoardConfig());
      renderConsoleStage();

      if (deps.syncAllUI) deps.syncAllUI();
    }

    // Attach static listeners inside #blindfold-only-section once
    function bindStaticEvents() {
      if (!sectionEl) return;
      sectionEl.querySelectorAll('[data-bf-submode]').forEach((btn) => {
        btn.addEventListener('click', () => setSubMode(btn.dataset.bfSubmode));
      });
      if (settingsToggleBtn && settingsBodyEl) {
        settingsToggleBtn.addEventListener('click', () => {
          const isHidden = settingsBodyEl.classList.toggle('hidden');
          settingsToggleBtn.textContent = isHidden ? '⚙ Blindfold Settings' : '▲ Hide Settings';
          if (!isHidden) renderSettingsBody();
        });
      }
      if (btnSubmitSan && sanInputEl) {
        btnSubmitSan.addEventListener('click', () => submitTextMove(sanInputEl.value));
        sanInputEl.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            submitTextMove(sanInputEl.value);
          }
        });
      }
      if (btnVoice) btnVoice.addEventListener('click', () => toggleVoiceInput());
      if (btnPeek) btnPeek.addEventListener('click', () => triggerPeek());
      if (btnRepeatSpeech) {
        btnRepeatSpeech.addEventListener('click', () => {
          if (prefs.subMode === 'tactics' && prefs.tacticStyle === 'piecelist' && tacticState.puzzle) {
            speakText(Data.formatPositionPieceList(engine.getFEN()).spokenText, true);
          } else if (lastSpokenText) {
            speakText(lastSpokenText, true);
          } else if (engine.getLastMove()) {
            speakText(Data.sanToSpokenText(engine.getLastMove().san), true);
          }
        });
      }
    }

    bindStaticEvents();

    // -------------------------------------------------------------------------
    // Public Controller API (called by app.js)
    // -------------------------------------------------------------------------

    return {
      activate() {
        active = true;
        sessionSeq++;
        boardUI.setEngineArrow(null);
        boardUI.clearAnnotations();
        if (prefs.subMode === 'tactics' && !tacticState.puzzle) {
          loadTacticPuzzle(pickNextTacticPuzzle());
          return;
        }
        if (prefs.subMode === 'recall' && !recallState.position) {
          startRecallSession();
          return;
        }
        renderSettingsBody();
        syncAllBlindfoldUI();
        syncEngineTasks();
      },

      deactivate() {
        active = false;
        stopAsyncWork();
        sessionSeq++;
        boardUI.setBlindfoldConfig(null);
        if (consoleStageEl) consoleStageEl.classList.add('hidden');
      },

      usesConsoleStage() {
        return active && usesConsoleStage();
      },

      isMaterialHidden() {
        return active && isMaterialHidden();
      },

      updateBoardInteractivity() {
        if (!active) return;
        if (prefs.subMode === 'game') {
          const allow = gameState.active && !gameState.finished && !botThinking && engine.turn === gameState.playerColor;
          boardUI.setAllowedColors({ w: allow && engine.turn === 'w', b: allow && engine.turn === 'b' });
        } else if (prefs.subMode === 'tactics') {
          const allow = tacticState.phase === 'playing' && !tacticState.autoReplying;
          boardUI.setAllowedColors({
            w: allow && tacticState.playerColor === 'w',
            b: allow && tacticState.playerColor === 'b'
          });
        } else if (prefs.subMode === 'endgame') {
          const allow = endgameState.phase === 'playing' && !botThinking && engine.turn === endgameState.playerColor;
          boardUI.setAllowedColors({ w: allow && engine.turn === 'w', b: allow && engine.turn === 'b' });
        } else {
          boardUI.setAllowedColors({ w: false, b: false });
        }
      },

      getPlayerLabels() {
        if (prefs.subMode === 'game') {
          return {
            w: gameState.playerColor === 'w' ? 'You (White)' : gameState.opponentLabel,
            b: gameState.playerColor === 'b' ? 'You (Black)' : gameState.opponentLabel
          };
        }
        if (prefs.subMode === 'endgame' && endgameState.drill) {
          return {
            w: endgameState.playerColor === 'w' ? 'You (White)' : `Stockfish Lv.${prefs.endgameSfLevel}`,
            b: endgameState.playerColor === 'b' ? 'You (Black)' : `Stockfish Lv.${prefs.endgameSfLevel}`
          };
        }
        if (prefs.subMode === 'tactics') {
          return { w: 'White', b: 'Black' };
        }
        return { w: 'Blindfold', b: 'Blindfold' };
      },

      getStatusSummary() {
        const titles = {
          game: 'Blindfold Game',
          tactics: 'Blindfold Tactics',
          vision: 'Board Vision Drills',
          recall: 'Position Recall',
          endgame: 'Endgame Drills'
        };
        let detail = `Move ${Math.floor((engine.timeline.length - 1) / 2) + 1}`;
        let badge = 'Blindfold';
        if (prefs.subMode === 'game') {
          detail = gameState.finished
            ? gameState.resultLabel
            : gameState.active
            ? botThinking
              ? `${gameState.opponentLabel} thinking…`
              : `${engine.turn === 'w' ? 'White' : 'Black'} to move`
            : 'Configure & press Start';
          badge = gameState.finished ? 'Done' : isPeeking ? 'Peeking' : 'Blind';
        } else if (prefs.subMode === 'tactics') {
          detail = tacticState.phase === 'study' ? 'Memorize Position' : tacticState.phase === 'solved' ? 'Solved!' : prefs.tacticStyle.toUpperCase();
          badge = tacticState.phase === 'solved' ? 'Solved' : 'Tactic';
        } else if (prefs.subMode === 'vision') {
          detail = visionState.running ? `Score: ${visionState.score} • Streak: ${visionState.streak}` : 'Pick a drill & Start';
          badge = visionState.running ? 'Live' : 'Vision';
        } else if (prefs.subMode === 'recall') {
          detail = recallState.phase === 'study' ? 'Memorizing…' : recallState.phase === 'testing' ? (prefs.recallMode === 'quiz' ? 'Memory Quiz' : 'Reconstruct') : 'Recall Memory';
          badge = 'Recall';
        } else if (prefs.subMode === 'endgame') {
          detail = endgameState.drill ? endgameState.drill.title : 'Pick an endgame drill';
          badge = endgameState.phase === 'playing' ? 'Drill' : 'Endgame';
        }
        return { title: titles[prefs.subMode] || 'Blindfold Practice', detail, badge };
      },

      syncEngineTasks,

      handleBoardMovePlayed,

      handleKeydown(e) {
        if (!active) return false;
        if (e.ctrlKey || e.metaKey || e.altKey) return false;
        if (prefs.subMode !== 'vision' || !visionState.running) return false;

        const key = e.key.toLowerCase();
        if (prefs.visionDrill === 'color') {
          if (key === 'l' || e.key === 'ArrowLeft') { e.preventDefault(); handleVisionAnswer('light'); return true; }
          if (key === 'd' || e.key === 'ArrowRight') { e.preventDefault(); handleVisionAnswer('dark'); return true; }
        } else if (prefs.visionDrill === 'line') {
          if (key === '1') { e.preventDefault(); handleVisionAnswer('diagonal'); return true; }
          if (key === '2') { e.preventDefault(); handleVisionAnswer('line'); return true; }
          if (key === '3') { e.preventDefault(); handleVisionAnswer('none'); return true; }
        } else if (prefs.visionDrill === 'attack') {
          if (key === 'y' || e.key === 'ArrowLeft') { e.preventDefault(); handleVisionAnswer('yes'); return true; }
          if (key === 'n' || e.key === 'ArrowRight') { e.preventDefault(); handleVisionAnswer('no'); return true; }
        }
        return false;
      }
    };
  }

  ChessApp.createBlindfoldController = createBlindfoldController;
})(window);
