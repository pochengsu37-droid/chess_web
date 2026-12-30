
/**
 * Chess Training Studio • Application Controller
 * Strict Mode Separation:
 *  - Original Left Pop-Up Menu switches modes and sets board preferences.
 *  - Analyze Mode: Eval Bar, Engine PV, Best Arrow, Move Stepper, FEN/PGN.
 *  - Play vs Stockfish Mode: Calibrated Levels 1?? & 3,865 Openings.
 *  - Friend / Custom Bot Mode: Clone any Lichess, Chess.com, or PGN player into a
 *    Personal Opening Book + Style-Biased Stockfish MultiPV opponent.
 *  - Puzzle Mode: Endless tactical puzzles by difficulty (Easy, Medium, Hard, Master, Adaptive).
 */
(function (global) {
  'use strict';

  const ChessApp = (global.ChessApp = global.ChessApp || {});

  const DEFAULT_BOARD_STATE = {
    name: 'Standard Starting Position',
    fen: ChessApp.DEFAULT_FEN,
    orientation: 'w'
  };

  // Safe localStorage/AppStorage wrapper (falls back to in-memory Map when storage is blocked/full,
  // and always reads back keys that fell back to memory so quota failures don't return stale values)
  const _memStorage = new Map();
  const safeStorage = {
    getItem(key) {
      if (_memStorage.has(key)) {
        return _memStorage.get(key);
      }
      if (ChessApp.AppStorage && ChessApp.AppStorage.HEAVY_KEYS && ChessApp.AppStorage.HEAVY_KEYS.includes(key)) {
        return ChessApp.AppStorage.getItem(key);
      }
      try {
        if (global.localStorage) return global.localStorage.getItem(key);
      } catch (_) {}
      return null;
    },
    setItem(key, value) {
      const strVal = String(value);
      if (ChessApp.AppStorage && ChessApp.AppStorage.HEAVY_KEYS && ChessApp.AppStorage.HEAVY_KEYS.includes(key)) {
        _memStorage.delete(key);
        ChessApp.AppStorage.setItem(key, strVal);
        return true;
      }
      try {
        if (global.localStorage) {
          global.localStorage.setItem(key, strVal);
          _memStorage.delete(key);
          return true;
        }
      } catch (_) {}
      _memStorage.set(key, strVal);
      return false;
    },
    removeItem(key) {
      _memStorage.delete(key);
      if (ChessApp.AppStorage && ChessApp.AppStorage.HEAVY_KEYS && ChessApp.AppStorage.HEAVY_KEYS.includes(key)) {
        ChessApp.AppStorage.removeItem(key);
        return;
      }
      try {
        if (global.localStorage) global.localStorage.removeItem(key);
      } catch (_) {}
    }
  };

  function tr(text) {
    return ChessApp.I18n && typeof ChessApp.I18n.t === 'function' ? ChessApp.I18n.t(text) : text;
  }

  function formatPvToSan(fen, pvUci, maxPlies = 8) {
    if (!pvUci || pvUci.length === 0) return '';
    let temp;
    try {
      temp = new ChessApp.ChessEngine(fen);
    } catch (_) {
      return '';
    }

    const tokens = [];
    const limit = Math.min(pvUci.length, maxPlies);
    for (let i = 0; i < limit; i++) {
      const uci = pvUci[i];
      if (!uci || uci.length < 4) break;
      const moveNum = temp.fullMoves;
      const turnBefore = temp.turn;
      const from = uci.slice(0, 2);
      const to = uci.slice(2, 4);
      const promotion = uci.length > 4 ? uci[4] : null;

      const played = temp.makeMove({ from, to, promotion });
      if (!played) break;

      if (turnBefore === 'w') {
        tokens.push(`${moveNum}. ${played.san}`);
      } else if (i === 0) {
        tokens.push(`${moveNum}... ${played.san}`);
      } else {
        tokens.push(played.san);
      }
    }
    return tokens.join(' ');
  }

  document.addEventListener('DOMContentLoaded', () => {
    const engine = new ChessApp.ChessEngine();
    const sound = new ChessApp.SoundManager();
    const BotCreator = ChessApp.BotCreator;
    const maiaClient = new ChessApp.MaiaClient();

    // App Mode & Bot State
    let appMode = 'analyze'; // 'analyze' | 'play' | 'maia' | 'custom' | 'puzzle'
    let analyzeSubTab = 'moves'; // 'moves' | 'explorer' | 'fen'
    let customSubTab = 'play'; // 'play' | 'build'
    let creatorSource = 'lichess'; // 'lichess' | 'chesscom' | 'pgn' | 'manual'

    let botLevel = parseInt(safeStorage.getItem('chess_bot_level') || '3', 10);
    if (botLevel < 1 || botLevel > 8) botLevel = 3;
    let maiaElo = parseInt(safeStorage.getItem('chess_maia_elo') || '1500', 10);
    if (![1100, 1300, 1500, 1700, 1900, 2100].includes(maiaElo)) maiaElo = 1500;
    let selectedSideChoice = 'w'; // 'w' | 'b' | 'random'
    let maiaSideChoice = 'w'; // 'w' | 'b' | 'random'
    let customSideChoice = 'w'; // 'w' | 'b' | 'random'
    let customThinkSpeed = safeStorage.getItem('chess_custom_speed') || 'balanced'; // 'fast' | 'balanced' | 'deep'
    if (!['fast', 'balanced', 'deep'].includes(customThinkSpeed)) customThinkSpeed = 'balanced';
    let builderMoveEngine = 'stockfish'; // 'stockfish' | 'maia-stockfish'
    let activeStyleBucket = 'overall'; // 'overall' | 'aggressive' | 'subtle'
    let playerColor = 'w';
    let botColor = 'b';
    let isBotThinking = false;
    let isFreshBotGame = true;
    let customSearchSeq = 0;
    let analysisMultiPv = parseInt(safeStorage.getItem('chess_analysis_multipv') || '3', 10);
    if (![1, 2, 3, 5].includes(analysisMultiPv)) analysisMultiPv = 3;
    let analysisDepth = parseInt(safeStorage.getItem('chess_analysis_depth') || '18', 10);
    if (![14, 18, 22, 26, 0].includes(analysisDepth)) analysisDepth = 18;
    let cloudEvalEnabled = safeStorage.getItem('chess_cloud_eval') !== 'false';
let engineHashMb = parseInt(safeStorage.getItem('chess_engine_hash') || '64', 10);
if (![32, 64, 128, 256].includes(engineHashMb)) engineHashMb = 64;
let studyDepth = parseInt(safeStorage.getItem('chess_study_depth') || '14', 10);
if (![10, 12, 14, 18, 22].includes(studyDepth)) studyDepth = 14;
let studyMoveTime = parseInt(safeStorage.getItem('chess_study_time') || '2500', 10);
if (![0, 1000, 2500, 5000].includes(studyMoveTime)) studyMoveTime = 2500;
    const cloudEvalCache = new Map();
    let cloudEvalAbortController = null;
    let evalRenderRafId = null;
    let latestEvalData = null;
    let bookMoveTimer = null;
    let lastCustomBotNote = '';
    let lastCustomBotEvalCp = null;
    let humanPacingEnabled = safeStorage.getItem('chess_human_pacing') !== 'false';

    // Puzzle Mode State
    const puzzleManager = new ChessApp.EndlessPuzzleManager();
    let puzzleDifficulty = safeStorage.getItem('chess_puzzle_diff') || 'easy';
    if (!ChessApp.PUZZLE_DIFFICULTIES[puzzleDifficulty]) puzzleDifficulty = 'easy';
    let puzzleTheme = safeStorage.getItem('chess_puzzle_theme') || 'all';
    let puzzleSubMode = 'endless'; // 'endless' | 'rush' | 'survival'
    let puzzleRating = parseInt(safeStorage.getItem('chess_puzzle_rating') || '1200', 10);
    if (Number.isNaN(puzzleRating) || puzzleRating < 400) puzzleRating = 1200;
    let puzzleStreak = parseInt(safeStorage.getItem('chess_puzzle_streak') || '0', 10);
    if (Number.isNaN(puzzleStreak) || puzzleStreak < 0) puzzleStreak = 0;
    let puzzleSolvedCount = parseInt(safeStorage.getItem('chess_puzzle_solved') || '0', 10);
    if (Number.isNaN(puzzleSolvedCount) || puzzleSolvedCount < 0) puzzleSolvedCount = 0;
    let puzzleMissedIds = [];
    try {
      const parsedMissed = JSON.parse(safeStorage.getItem('chess_puzzle_missed') || '[]');
      if (Array.isArray(parsedMissed)) puzzleMissedIds = parsedMissed;
    } catch (_) {
      puzzleMissedIds = [];
    }
    let puzzleBestRush = parseInt(safeStorage.getItem('chess_puzzle_best_rush') || '0', 10) || 0;
    let puzzleBestSurvival = parseInt(safeStorage.getItem('chess_puzzle_best_survival') || '0', 10) || 0;
    let puzzleRushActive = false;
    let puzzleRushScore = 0;
    let puzzleRushLives = 3;
    let puzzleRushSeconds = 180;
    let puzzleRushInterval = null;
    let activePuzzle = null;
    let puzzleMoveIndex = 0;
    let puzzlePlayerColor = 'w';
    let puzzleState = 'playing'; // 'playing' | 'solved' | 'gameover'
    let puzzleAutoReplying = false;
    let puzzleShowingSolution = false;
    let puzzleHintLevel = 0;
    let puzzleHintUsed = false;
    let puzzleFailedThisTry = false;
    let puzzleWrongTimer = null;
    let puzzleReplyTimer = null;
    let puzzleSetupTimer = null;
    let puzzleSolutionTimer = null;
    let puzzleAutoNext = safeStorage.getItem('chess_puzzle_auto_next') !== 'false';
    let puzzleAutoNextTimer = null;

    // Course Mode State
    let courseSubMode = 'study'; // 'study' | 'drill'
    let courseDrillSide = 'w'; // 'w' | 'b' | 'both'
    let courseDrillDone = false;
    let activeCourseId = safeStorage.getItem('chess_active_course_id') || '';
    let activeChapterIndex = 0;
    let activeCourseNodeId = 'root';
    let courseDrillStepsDone = 0;
    let courseDrillStepsTotal = 0;
    let courseDrillTimer = null;

    // Saved Custom / Friend Bots
    let savedBots = BotCreator.loadSavedBots();
    let activeCustomBotId = savedBots[0] ? savedBots[0].id : '';
    let uploadedPgnBuffer = '';

    // Left Pop-Up Menu DOM References
    const btnOpenMenu = document.getElementById('btn-open-menu');
    const btnCloseMenu = document.getElementById('btn-close-menu');
    const leftDrawer = document.getElementById('left-drawer');
    const leftDrawerBackdrop = document.getElementById('left-drawer-backdrop');
    const engineReadyPill = document.getElementById('engine-ready-pill');
    const headerModeLabel = document.getElementById('header-mode-label');

    // Mode Sections on Right Panel
    const analyzeOnlySection = document.getElementById('analyze-only-section');
    const playOnlySection = document.getElementById('play-only-section');
    const maiaOnlySection = document.getElementById('maia-only-section');
    const customOnlySection = document.getElementById('custom-only-section');
    const puzzleOnlySection = document.getElementById('puzzle-only-section');
    const courseOnlySection = document.getElementById('course-only-section');
    const studyOnlySection = document.getElementById('study-only-section');
    const reviewOnlySection = document.getElementById('review-only-section');
    const guessEloOnlySection = document.getElementById('guess-elo-only-section');
    const blindfoldOnlySection = document.getElementById('blindfold-only-section');
    const blindfoldConsoleStage = document.getElementById('blindfold-console-stage');
    const guessSubTabsEl = document.getElementById('guess-sub-tabs');
    const guessActiveBanner = document.getElementById('guess-active-banner');
    const guessActiveSummaryEl = document.getElementById('guess-active-summary');
    const btnGuessToggleSetup = document.getElementById('btn-guess-toggle-setup');
    const guessSetupWrap = document.getElementById('guess-setup-wrap');
    const btnGuessStart = document.getElementById('btn-guess-start');
    const guessEloBoxEl = document.getElementById('guess-elo-box');
    let guessSubTab = 'guess'; // 'guess' | 'moves'
    let guessSetupCollapsed = false;
    const btnGuessAutoplay = document.getElementById('btn-guess-autoplay');
    const customPlayPane = document.getElementById('custom-play-pane');
    const customBuildPane = document.getElementById('custom-build-pane');
    const movesResizer = document.getElementById('moves-resizer');
    const movesPane = document.getElementById('moves-pane');
    let userResizedMovesPane = false;
    const fenPane = document.getElementById('fen-pane');
    const explorerPane = document.getElementById('explorer-pane');
    const openingExplorer =
      explorerPane && typeof ChessApp.createOpeningExplorer === 'function'
        ? ChessApp.createOpeningExplorer(explorerPane, {
            onPlayMove: (uci) => playPvFirstMove(uci)
          })
        : null;
    const analyzeNavBar = document.getElementById('analyze-nav-bar');
    const boardActionsBar = document.getElementById('board-actions-bar');

    // Analyze Mode Elements
    const evalBarEl = document.getElementById('eval-bar');
    const evalFillWhite = document.getElementById('eval-fill-white');
    const evalBarScore = document.getElementById('eval-bar-score');
    const analysisScorePill = document.getElementById('analysis-score-pill');
    const analysisDepthLabel = document.getElementById('analysis-depth-label');
    const analysisPvLines = document.getElementById('analysis-pv-lines');
    const chkEvalBar = document.getElementById('chk-eval-bar');
    const chkBestArrow = document.getElementById('chk-best-arrow');

    // Unified Bot Mode Tabs & Collapsible Setup
    const botUnifiedBar = document.getElementById('bot-unified-bar');
    const botActiveBanner = document.getElementById('bot-active-banner');
    const botActiveSummary = document.getElementById('bot-active-summary');
    const btnBotToggleSetup = document.getElementById('btn-bot-toggle-setup');
    let botSetupCollapsed = false;
    let botActiveSummaryText = 'Playing vs Bot';

    // Play vs Stockfish Mode Elements
    const gameStartToast = document.getElementById('game-start-toast');
    let gameStartToastTimer = null;
    const botLevelDesc = document.getElementById('bot-level-desc');
    const btnNewBotGame = document.getElementById('btn-new-bot-game');
    const btnPlayFromHere = document.getElementById('btn-play-from-here');

    // Play vs Maia Mode Elements
    const maiaDownloadBox = document.getElementById('maia-download-box');
    const maiaControlsBox = document.getElementById('maia-controls-box');
    const btnDownloadMaia = document.getElementById('btn-download-maia');
    const maiaProgressWrap = document.getElementById('maia-progress-wrap');
    const maiaProgressFill = document.getElementById('maia-progress-fill');
    const maiaDownloadStatus = document.getElementById('maia-download-status');
    const maiaLevelDesc = document.getElementById('maia-level-desc');
    const btnNewMaiaGame = document.getElementById('btn-new-maia-game');
    const btnMaiaFromHere = document.getElementById('btn-maia-from-here');
    const maiaCacheStatus = document.getElementById('maia-cache-status');
    const btnDeleteMaia = document.getElementById('btn-delete-maia');
    const openingSearchInput = document.getElementById('opening-search-input');
    const openingMatchCount = document.getElementById('opening-match-count');
    const openingFamilySelect = document.getElementById('opening-family-select');
    const openingVariationSelect = document.getElementById('opening-variation-select');
    const openingPgnPreview = document.getElementById('opening-pgn-preview');
    const btnRandomOpening = document.getElementById('btn-random-opening');

    // Puzzle Mode Elements
    const puzzleDiffDesc = document.getElementById('puzzle-diff-desc');
    const puzzleEndlessFilters = document.getElementById('puzzle-endless-filters');
    const puzzleThemeSelect = document.getElementById('puzzle-theme-select');
    const puzzleRushBar = document.getElementById('puzzle-rush-bar');
    const puzzleRushTimerEl = document.getElementById('puzzle-rush-timer');
    const puzzleRushLivesEl = document.getElementById('puzzle-rush-lives');
    const puzzleRushScoreEl = document.getElementById('puzzle-rush-score');
    const puzzleRushBestEl = document.getElementById('puzzle-rush-best');
    const btnPuzzleRushStart = document.getElementById('btn-puzzle-rush-start');
    const puzzleRatingVal = document.getElementById('puzzle-rating-val');
    const puzzleStreakVal = document.getElementById('puzzle-streak-val');
    const puzzleSolvedVal = document.getElementById('puzzle-solved-val');
    const puzzleTitleEl = document.getElementById('puzzle-title');
    const puzzleEloBadge = document.getElementById('puzzle-elo-badge');
    const puzzleThemesEl = document.getElementById('puzzle-themes');
    const puzzleFeedbackEl = document.getElementById('puzzle-feedback');
    const btnPuzzleHint = document.getElementById('btn-puzzle-hint');
    const btnPuzzleSolution = document.getElementById('btn-puzzle-solution');
    const btnPuzzleRetry = document.getElementById('btn-puzzle-retry');
    const btnPuzzleNext = document.getElementById('btn-puzzle-next');
    const puzzleInsightsBackBar = document.getElementById('puzzle-insights-back-bar');
    const btnPuzzleBackInsights = document.getElementById('btn-puzzle-back-insights');

    // Custom / Friend Bot Mode Elements
    const savedBotSelect = document.getElementById('saved-bot-select');
    const btnDeleteBot = document.getElementById('btn-delete-bot');
    const botProfileName = document.getElementById('bot-profile-name');
    const botArchetypeBadge = document.getElementById('bot-archetype-badge');
    const botProfileBadge = document.getElementById('bot-profile-badge');
    const botProfileMeta = document.getElementById('bot-profile-meta');
    const btnEditRepertoire = document.getElementById('btn-edit-repertoire');
    const btnViewHeatmap = document.getElementById('btn-view-heatmap');
    const btnTraitsHelp = document.getElementById('btn-traits-help');

    const lblTuneElo = document.getElementById('lbl-tune-elo');
    const rngTuneElo = document.getElementById('rng-tune-elo');
    const lblTuneAggr = document.getElementById('lbl-tune-aggr');
    const rngTuneAggr = document.getElementById('rng-tune-aggr');
    const lblTuneTrade = document.getElementById('lbl-tune-trade');
    const rngTuneTrade = document.getElementById('rng-tune-trade');
    const lblTuneSharp = document.getElementById('lbl-tune-sharp');
    const rngTuneSharp = document.getElementById('rng-tune-sharp');
    const lblTuneBishop = document.getElementById('lbl-tune-bishop');
    const rngTuneBishop = document.getElementById('rng-tune-bishop');
    const lblTuneCastle = document.getElementById('lbl-tune-castle');
    const rngTuneCastle = document.getElementById('rng-tune-castle');
    const lblTuneVol = document.getElementById('lbl-tune-vol');
    const rngTuneVol = document.getElementById('rng-tune-vol');
    const lblTuneKing = document.getElementById('lbl-tune-king');
    const rngTuneKing = document.getElementById('rng-tune-king');
    const lblTuneEgSkill = document.getElementById('lbl-tune-egskill');
    const rngTuneEgSkill = document.getElementById('rng-tune-egskill');
    const lblTuneSpirit = document.getElementById('lbl-tune-spirit');
    const rngTuneSpirit = document.getElementById('rng-tune-spirit');
    const lblTuneContempt = document.getElementById('lbl-tune-contempt');
    const rngTuneContempt = document.getElementById('rng-tune-contempt');
    const lblTuneProph = document.getElementById('lbl-tune-proph');
    const rngTuneProph = document.getElementById('rng-tune-proph');
    const lblTunePawn = document.getElementById('lbl-tune-pawn');
    const rngTunePawn = document.getElementById('rng-tune-pawn');
    const lblTuneSac = document.getElementById('lbl-tune-sac');
    const rngTuneSac = document.getElementById('rng-tune-sac');

    // Piece Heatmap Modal Elements
    const heatmapModal = document.getElementById('heatmap-modal');
    const heatmapBackdrop = document.getElementById('heatmap-backdrop');
    const heatmapTitle = document.getElementById('heatmap-title');
    const heatmapSubtitle = document.getElementById('heatmap-subtitle');
    const heatmapGrid = document.getElementById('heatmap-grid');
    const hmOpeningSelect = document.getElementById('hm-opening-select');
    const hmArchetypeValue = document.getElementById('hm-archetype-value');
    const hmTopSquares = document.getElementById('hm-top-squares');
    const hmTraitSummary = document.getElementById('hm-trait-summary');
    const btnCloseHeatmap = document.getElementById('btn-close-heatmap');
    let activeHeatmapPiece = 'all';
    let activeHeatmapOpening = '';

    // Repertoire Modal Elements
    const repertoireModal = document.getElementById('repertoire-modal');
    const repertoireBackdrop = document.getElementById('repertoire-backdrop');
    const repertoireSubtitle = document.getElementById('repertoire-subtitle');
    const btnCloseRepertoire = document.getElementById('btn-close-repertoire');
    const btnResetRepertoire = document.getElementById('btn-reset-repertoire');
    const btnSaveRepertoire = document.getElementById('btn-save-repertoire');
    const creatorRepBadge = document.getElementById('creator-rep-badge');

    const btnStartCustomGame = document.getElementById('btn-start-custom-game');
    const btnOpenCreator = document.getElementById('btn-open-creator');
    const btnOpenTune = document.getElementById('btn-open-tune');
    const botCreatorModal = document.getElementById('bot-creator-modal');
    const botCreatorBackdrop = document.getElementById('bot-creator-backdrop');
    const btnCloseBotCreator = document.getElementById('btn-close-bot-creator');
    const botTuneModal = document.getElementById('bot-tune-modal');
    const botTuneBackdrop = document.getElementById('bot-tune-backdrop');
    const btnCloseBotTune = document.getElementById('btn-close-bot-tune');
    const btnPlayMaiaHybrid = document.getElementById('btn-play-maia-hybrid');
    const customMaiaDownloadBox = document.getElementById('custom-maia-download-box');
    const customMaiaProgressWrap = document.getElementById('custom-maia-progress-wrap');
    const customMaiaProgressFill = document.getElementById('custom-maia-progress-fill');
    const customMaiaDownloadStatus = document.getElementById('custom-maia-download-status');
    const btnDownloadMaiaCustom = document.getElementById('btn-download-maia-custom');
    const btnBuilderMaiaHybrid = document.getElementById('btn-builder-maia-hybrid');
    const builderMaiaEloNote = document.getElementById('builder-maia-elo-note');
    const botBucketHint = document.getElementById('bot-bucket-hint');

    const creatorFeedback = document.getElementById('creator-feedback');
    const creatorSampleGroup = document.getElementById('creator-sample-group');
    const creatorTimeFormat = document.getElementById('creator-time-format');
    const creatorSampleSize = document.getElementById('creator-sample-size');
    const creatorTimeRange = document.getElementById('creator-time-range');
    const creatorCustomDates = document.getElementById('creator-custom-dates');
    const creatorDateFrom = document.getElementById('creator-date-from');
    const creatorDateTo = document.getElementById('creator-date-to');

    // Player Insights Mode Elements
    const boardViewWrap = document.getElementById('board-view-wrap');
    const insightsStageWrap = document.getElementById('insights-stage-wrap');
    const insightsEmptyStage = document.getElementById('insights-empty-stage');
    const insightsOnlySection = document.getElementById('insights-only-section');
    const insightsStatusPill = document.getElementById('insights-status-pill');
    const insightsTimeFormat = document.getElementById('insights-time-format');
    const insightsSampleSize = document.getElementById('insights-sample-size');
    const insightsTimeRange = document.getElementById('insights-time-range');
    const insightsCustomDates = document.getElementById('insights-custom-dates');
    const insightsDateFrom = document.getElementById('insights-date-from');
    const insightsDateTo = document.getElementById('insights-date-to');
    const insightsOnlineFields = document.getElementById('insights-online-fields');
    const insightsPgnFields = document.getElementById('insights-pgn-fields');
    const insightsUserLabel = document.getElementById('insights-user-label');
    const insightsUsername = document.getElementById('insights-username');
    const btnInsightsFetch = document.getElementById('btn-insights-fetch');
    const btnInsightsCancel = document.getElementById('btn-insights-cancel');
    const insightsPgnPlayer = document.getElementById('insights-pgn-player');

    // Game Review Mode Elements & State
    const reviewSubTabsEl = document.getElementById('review-sub-tabs');
    const reviewBoxEl = document.getElementById('review-box');
    let reviewSubTab = 'review'; // 'review' | 'moves'
    const reviewSourceTabsEl = document.getElementById('review-source-tabs');
    const btnReviewToggleImport = document.getElementById('btn-review-toggle-import');
    let reviewImportCollapsed = false;
    const reviewDepthSelect = document.getElementById('review-depth-select');
    const reviewWhiteElo = document.getElementById('review-white-elo');
    const reviewBlackElo = document.getElementById('review-black-elo');
    const btnRunReview = document.getElementById('btn-run-review');
    const btnCancelReview = document.getElementById('btn-cancel-review');
    const reviewPgnInput = document.getElementById('review-pgn-input');
    const reviewPgnFile = document.getElementById('review-pgn-file');
    const btnLoadReviewPgn = document.getElementById('btn-load-review-pgn');
    const reviewUsernameInput = document.getElementById('review-username-input');
    const btnFetchReviewGames = document.getElementById('btn-fetch-review-games');
    const reviewOnlineStatus = document.getElementById('review-online-status');
    const reviewOnlineList = document.getElementById('review-online-list');
    const reviewProgressWrap = document.getElementById('review-progress-wrap');
    const reviewProgressFill = document.getElementById('review-progress-fill');
    const reviewProgressText = document.getElementById('review-progress-text');
    const reviewResultsWrap = document.getElementById('review-results-wrap');
    const reviewStatWhite = document.getElementById('review-stat-white');
    const reviewStatBlack = document.getElementById('review-stat-black');
    const reviewAccWhite = document.getElementById('review-acc-white');
    const reviewAccBlack = document.getElementById('review-acc-black');
    const reviewEloWhite = document.getElementById('review-elo-white');
    const reviewEloBlack = document.getElementById('review-elo-black');
    const reviewOpeningPill = document.getElementById('review-opening-pill');
    const reviewEvalCanvas = document.getElementById('review-eval-canvas');
    const reviewMoveBadge = document.getElementById('review-move-badge');
    const reviewMoveTitle = document.getElementById('review-move-title');
    const reviewMoveEval = document.getElementById('review-move-eval');
    const reviewCoachText = document.getElementById('review-coach-text');
    const reviewBestLine = document.getElementById('review-best-line');
    const reviewRetryBanner = document.getElementById('review-retry-banner');
    const btnReviewShowBest = document.getElementById('btn-review-show-best');
    const btnReviewRetry = document.getElementById('btn-review-retry');
    const btnReviewBackToGame = document.getElementById('btn-review-back-to-game');
    const btnReviewNextMistake = document.getElementById('btn-review-next-mistake');
    const reviewClassGrid = document.getElementById('review-class-grid');

    let reviewSourceTab = 'current';
    let reviewOnlinePlatform = 'lichess';
    let reviewPerspective = 'both'; // 'both' | 'w' | 'b'
    let reviewRunning = false;
    let reviewCancelled = false;
    let reviewProgressHideTimer = null;
    let cloudEvalDebounceTimer = null;
    let cloudEvalRateLimitedUntil = 0;
    let lastFocusedBeforeOverlay = null;
    let studyManager = null;
    let studyView = 'hub'; // 'hub' | 'workspace'
    let studyEngineEnabled = safeStorage.getItem('chess_study_engine') === 'true';
    let isApplyingStudyAnnotations = false;
    let guessSubMode = 'endless'; // 'endless' | 'challenge'
    let activeGuessGame = null;
    let guessChallenge = { round: 1, rounds: [], finished: false };
    let activeReviewResult = null; // { moveReviews, posEvals, summary, opening, timelineLen, timelineSnapshot }
    let reviewRetryState = null; // { ply, fenBefore, bestUci, bestSan, color, epBefore }
    let reviewOriginalTimeline = null;
    let reviewOriginalIndex = 0;
    let reviewExploring = false;
    let reviewExploreReturnIdx = 0;
    let reviewExploreEval = null;
    let reviewShowBestTimer = null;
    const insightsPgnFile = document.getElementById('insights-pgn-file');
    const insightsPgnText = document.getElementById('insights-pgn-text');
    const btnInsightsAnalyzePgn = document.getElementById('btn-insights-analyze-pgn');
    const insightsFeedback = document.getElementById('insights-feedback');
    const insightsReportPane = document.getElementById('insights-report-pane');
    const insightsKpis = document.getElementById('insights-kpis');
    const insightsSfCard = document.getElementById('insights-sf-card');
    const insightsSfMeta = document.getElementById('insights-sf-meta');
    const btnInsightsRunSf = document.getElementById('btn-insights-run-sf');
    const btnInsightsStopSf = document.getElementById('btn-insights-stop-sf');
    const insightsSummaryLists = document.getElementById('insights-summary-lists');
    const insightsPhaseBody = document.getElementById('insights-phase-body');
    const insightsClockBody = document.getElementById('insights-clock-body');
    const insightsOpeningsBody = document.getElementById('insights-openings-body');
    const insightsPuzzlesCount = document.getElementById('insights-puzzles-count');
    const insightsPuzzlesBody = document.getElementById('insights-puzzles-body');
    const creatorOnlineFields = document.getElementById('creator-online-fields');
    const creatorPgnFields = document.getElementById('creator-pgn-fields');
    const creatorManualFields = document.getElementById('creator-manual-fields');
    const creatorUserLabel = document.getElementById('creator-user-label');
    const creatorUsername = document.getElementById('creator-username');
    const creatorBotNickname = document.getElementById('creator-bot-nickname');
    const btnCloneOnline = document.getElementById('btn-clone-online');
    const creatorPgnFile = document.getElementById('creator-pgn-file');
    const creatorPgnFolder = document.getElementById('creator-pgn-folder');
    const creatorPgnPlayer = document.getElementById('creator-pgn-player');
    const creatorPgnColor = document.getElementById('creator-pgn-color');
    const creatorPgnPlayerPickGroup = document.getElementById('creator-pgn-player-pick-group');
    const creatorPgnPlayerPick = document.getElementById('creator-pgn-player-pick');
    const creatorPgnText = document.getElementById('creator-pgn-text');
    const btnClonePgn = document.getElementById('btn-clone-pgn');
    const manualBotName = document.getElementById('manual-bot-name');

    const lblManElo = document.getElementById('lbl-man-elo');
    const rngManElo = document.getElementById('rng-man-elo');
    const lblManAggr = document.getElementById('lbl-man-aggr');
    const rngManAggr = document.getElementById('rng-man-aggr');
    const lblManTrade = document.getElementById('lbl-man-trade');
    const rngManTrade = document.getElementById('rng-man-trade');
    const lblManSharp = document.getElementById('lbl-man-sharp');
    const rngManSharp = document.getElementById('rng-man-sharp');
    const lblManBishop = document.getElementById('lbl-man-bishop');
    const rngManBishop = document.getElementById('rng-man-bishop');
    const lblManCastle = document.getElementById('lbl-man-castle');
    const rngManCastle = document.getElementById('rng-man-castle');
    const lblManVol = document.getElementById('lbl-man-vol');
    const rngManVol = document.getElementById('rng-man-vol');
    const lblManKing = document.getElementById('lbl-man-king');
    const rngManKing = document.getElementById('rng-man-king');
    const lblManSac = document.getElementById('lbl-man-sac');
    const rngManSac = document.getElementById('rng-man-sac');
    const btnCreateManual = document.getElementById('btn-create-manual');

    // User Manual Overlay Elements
    const manualModal = document.getElementById('manual-modal');
    const manualBackdrop = document.getElementById('manual-backdrop');
    const btnCloseManual = document.getElementById('btn-close-manual');

    // Settings Page Overlay Elements
    const settingsModal = document.getElementById('settings-modal');
    const settingsBackdrop = document.getElementById('settings-backdrop');
    const btnHeaderSettings = document.getElementById('btn-header-settings');
    const btnIosPanelSettings = document.getElementById('btn-ios-panel-settings');
    const btnCloseSettings = document.getElementById('btn-close-settings');
    const setCoords = document.getElementById('set-coords');
    const setHints = document.getElementById('set-hints');
    const setEvalBar = document.getElementById('set-eval-bar');
    const setBestArrow = document.getElementById('set-best-arrow');
    const setTouchDraw = document.getElementById('set-touch-draw');
    const btnSetFlip = document.getElementById('btn-set-flip');
    const btnSetClearArrows = document.getElementById('btn-set-clear-arrows');
    const btnSetReviewGame = document.getElementById('btn-set-review-game');
    const setSound = document.getElementById('set-sound');
    const setPuzzleAutoNext = document.getElementById('set-puzzle-auto-next');
    const setHumanPacing = document.getElementById('set-human-pacing');
    const setCustomSpeed = document.getElementById('set-custom-speed');
    const setAnalysisMultiPv = document.getElementById('set-analysis-multipv');
    const setAnalysisDepth = document.getElementById('set-analysis-depth');
    const setCloudEval = document.getElementById('set-cloud-eval');
const setHashSize = document.getElementById('set-hash-size');
const setStudyDepth = document.getElementById('set-study-depth');
const setStudyTime = document.getElementById('set-study-time');
    const setStudyEngine = document.getElementById('set-study-engine');

    // Player Bars & Status Card
    const topPlayerBar = document.getElementById('top-player-bar');
    const bottomPlayerBar = document.getElementById('bottom-player-bar');
    const topSwatch = document.getElementById('top-color-swatch');
    const bottomSwatch = document.getElementById('bottom-color-swatch');
    const topName = document.getElementById('top-player-name');
    const bottomName = document.getElementById('bottom-player-name');
    const topTurnPill = document.getElementById('top-turn-pill');
    const bottomTurnPill = document.getElementById('bottom-turn-pill');
    const topCaptured = document.getElementById('top-captured');
    const bottomCaptured = document.getElementById('bottom-captured');
    const topMatBadge = document.getElementById('top-material-badge');
    const bottomMatBadge = document.getElementById('bottom-material-badge');

    const statusTitle = document.getElementById('status-title');
    const statusDetail = document.getElementById('status-detail');
    const statusBadge = document.getElementById('status-badge');
    const openingDetectedTag = document.getElementById('opening-detected-tag');

    // Move List & Controls
    const moveListContainer = document.getElementById('move-list');
    const btnFirst = document.getElementById('btn-first');
    const btnPrev = document.getElementById('btn-prev');
    const btnNext = document.getElementById('btn-next');
    const btnLast = document.getElementById('btn-last');
    const btnFlip = document.getElementById('btn-flip');
    const btnUndo = document.getElementById('btn-undo');
    const btnReset = document.getElementById('btn-reset');
    const btnClearArrows = document.getElementById('btn-clear-arrows');
    const btnReviewThisGame = document.getElementById('btn-review-this-game');

    // FEN / PGN Analytic Elements
    const fenInput = document.getElementById('fen-input');
    const pgnInput = document.getElementById('pgn-input');
    const btnLoadFen = document.getElementById('btn-load-fen');
    const btnCopyFen = document.getElementById('btn-copy-fen');
    const btnLoadPgn = document.getElementById('btn-load-pgn');
    const btnCopyPgn = document.getElementById('btn-copy-pgn');
    const ioFeedback = document.getElementById('io-feedback');

    // Initialize Board UI
    const boardContainer = document.getElementById('chessboard');
    const boardUI = new ChessApp.ChessBoardUI({
      container: boardContainer,
      engine,
      sound,
      onMovePlayed: (move, status) => {
        stockfishBootAllowed = true;
        if (!Array.isArray(ChessApp.OPENINGS_CATALOG) && ChessApp.ensureOpeningsData) {
          ChessApp.ensureOpeningsData().then(() => refreshOpeningsCatalog()).catch(() => {});
        }
        lastCustomBotNote = '';
        if (appMode === 'blindfold') {
          if (blindfoldCtrl) blindfoldCtrl.handleBoardMovePlayed(move, status);
          return;
        }
        if (appMode === 'puzzle') {
          handlePuzzleMove(move, status);
          return;
        }
        if (appMode === 'course') {
          handleCourseDrillMove(move);
          return;
        }
        if (appMode === 'study') {
          handleStudyMovePlayed(move);
          return;
        }
        if (appMode === 'review') {
          if (reviewRetryState) {
            handleReviewRetryMove(move);
            return;
          }
          enterReviewExploration(Math.max(0, engine.currentIndex - 1));
          reviewExploreEval = null;
          syncAllUI();
          return;
        }
        syncAllUI();
      },
      onAnnotationsChanged: () => {
        updateClearArrowsButton();
        if (appMode === 'study' && !isApplyingStudyAnnotations) {
          saveCurrentStudyBoardAnnotations();
        }
      }
    });
    ChessApp.boardUI = boardUI;

    // Defer heavy 7.1 MB Stockfish WASM download on mobile until first move, tap, or mode switch
    const isMobileUi =
      document.documentElement &&
      (document.documentElement.dataset.deviceUi === 'iphone' ||
        document.documentElement.dataset.deviceUi === 'ipad');
    let stockfishBootAllowed = !isMobileUi;

    // Initialize Stockfish UCI Client (SF 17.1 Lite NNUE)
    const stockfish = new ChessApp.StockfishClient({
      lazyBoot: isMobileUi,
      onStatusChange: (st) => {
        if (st.ready) {
          engineReadyPill.textContent = `Stockfish Ready (${st.backend})`;
          syncEngineTasks();
        } else if (st.standby) {
          engineReadyPill.textContent = 'SF 17 NNUE (Standby)';
        } else if (st.booting) {
          engineReadyPill.textContent = 'Loading SF 17 NNUE…';
        } else if (st.error) {
          engineReadyPill.textContent = 'Engine Offline';
          setPvPlaceholder(st.error);
        }
      }
    });

    stockfish.setHashSize(engineHashMb);

    function wakeStockfishFromStandby() {
      if (!stockfishBootAllowed) {
        stockfishBootAllowed = true;
        if (stockfish && typeof stockfish.ensureStarted === 'function') {
          stockfish.ensureStarted();
        }
        syncEngineTasks();
      }
    }
    ['analyze-only-section', 'analysis-pv-lines', 'btn-load-fen', 'btn-load-pgn'].forEach((id) => {
      const el = document.getElementById(id);
      if (el) {
        el.addEventListener('pointerdown', wakeStockfishFromStandby, { once: true, passive: true });
      }
    });

    // Hydrate IndexedDB asynchronously after first paint so Safari never blocks drawing the chessboard
    if (ChessApp.AppStorage && typeof ChessApp.AppStorage.hydrate === 'function') {
      ChessApp.AppStorage.hydrate().then(() => {
        try {
          const freshBots = BotCreator.loadSavedBots();
          if (Array.isArray(freshBots) && freshBots.length > 0) {
            savedBots = freshBots;
            if (typeof renderSavedBotsDropdown === 'function') renderSavedBotsDropdown();
          }
          if (studyManager && typeof studyManager._load === 'function') {
            studyManager._load();
            if (appMode === 'study') {
              if (typeof renderStudyHub === 'function') renderStudyHub();
              if (typeof renderStudySelect === 'function') renderStudySelect();
            }
          }
          if (typeof populateCourseSelectors === 'function') populateCourseSelectors();
          if (typeof ChessApp._refreshSavedInsights === 'function') ChessApp._refreshSavedInsights();
        } catch (_) {}
      }).catch(() => {});
    }

    let blindfoldBookTimer = null;
    function computeBlindfoldCustomBotMove({ cBot, fen, turn, isFresh, onBestMove, onError }) {
      try {
        if (blindfoldBookTimer) {
          clearTimeout(blindfoldBookTimer);
          blindfoldBookTimer = null;
        }
        const bookChoice = BotCreator.pickBookMove(cBot, engine);
        if (bookChoice && bookChoice.uci) {
          blindfoldBookTimer = setTimeout(() => {
            blindfoldBookTimer = null;
            if (appMode !== 'blindfold') return;
            onBestMove(bookChoice.uci);
          }, 260);
          return;
        }
        const useMaiaHybrid = isCustomBotUsingMaia(cBot) && maiaClient && maiaClient.isReady();
        const curOpening = detectCurrentOpening();
        const firstMoveSan =
          engine.timeline[1] && engine.timeline[1].move ? engine.timeline[1].move.san : null;
        const effectiveBot = BotCreator.resolveEffectiveStyleBot(
          cBot,
          curOpening ? curOpening.family : null,
          firstMoveSan,
          curOpening ? curOpening.variation : ''
        );
        const maiaPromise = useMaiaHybrid
          ? maiaClient.predictDistribution(fen, effectiveBot.elo, effectiveBot.elo)
          : Promise.resolve(null);
        const sfPromise = new Promise((resolve) => {
          stockfish.requestStyleBotCandidates({
            fen,
            turn,
            elo: effectiveBot.elo,
            speed: customThinkSpeed,
            contempt: BotCreator.getStockfishContempt(effectiveBot),
            isNewGame: !!isFresh,
            onComplete: (bestMoveUci, candidates) => resolve({ bestMoveUci, candidates })
          });
        });
        Promise.all([sfPromise, maiaPromise])
          .then(([sfRes, maiaProbs]) => {
            const bestMoveUci = sfRes && sfRes.bestMoveUci;
            const candidates = (sfRes && sfRes.candidates) || [];
            const chosen = BotCreator.pickStyleBiasedCandidate(
              effectiveBot,
              fen,
              bestMoveUci,
              candidates,
              curOpening ? curOpening.family : null,
              firstMoveSan,
              maiaProbs
            );
            onBestMove((chosen && chosen.uci) || bestMoveUci || null);
          })
          .catch((err) => {
            if (onError) onError(err);
          });
      } catch (err) {
        if (onError) onError(err);
      }
    }

    const blindfoldCtrl =
      typeof ChessApp.createBlindfoldController === 'function'
        ? ChessApp.createBlindfoldController({
            engine,
            boardUI,
            sound,
            stockfish,
            maiaClient,
            BotCreator,
            safeStorage,
            getSavedBots: () => savedBots,
            computeCustomBotMove: computeBlindfoldCustomBotMove,
            syncAllUI: () => syncAllUI(),
            showFeedback: (msg, isErr) => showFeedback(msg, isErr),
            openMaiaSetup: () => setAppMode('maia'),
            openInAnalysis: () => {
              setAppMode('analyze');
            },
            openInGameReview: (pColor) => {
              if (pColor === 'w' || pColor === 'b') {
                setReviewPerspective(pColor);
              }
              setReviewSourceTab('current');
              setAppMode('review');
              startGameReview();
            }
          })
        : null;

    function cancelPuzzleTimers() {
      if (puzzleWrongTimer) {
        clearTimeout(puzzleWrongTimer);
        puzzleWrongTimer = null;
      }
      if (puzzleReplyTimer) {
        clearTimeout(puzzleReplyTimer);
        puzzleReplyTimer = null;
      }
      if (puzzleSetupTimer) {
        clearTimeout(puzzleSetupTimer);
        puzzleSetupTimer = null;
      }
      if (puzzleSolutionTimer) {
        clearTimeout(puzzleSolutionTimer);
        puzzleSolutionTimer = null;
      }
      if (puzzleAutoNextTimer) {
        clearTimeout(puzzleAutoNextTimer);
        puzzleAutoNextTimer = null;
      }
      puzzleAutoReplying = false;
      puzzleShowingSolution = false;
    }

    function stopPuzzleRushTimer() {
      if (puzzleRushInterval) {
        clearInterval(puzzleRushInterval);
        puzzleRushInterval = null;
      }
    }

    function cancelAllBotSearches() {
      customSearchSeq++;
      stockfish.stop();
      maiaClient.stop();
      if (bookMoveTimer) {
        clearTimeout(bookMoveTimer);
        bookMoveTimer = null;
      }
      isBotThinking = false;
      cancelPuzzleTimers();
    }

    function isBotMatchMode() {
      return appMode === 'play' || appMode === 'maia' || appMode === 'custom';
    }

    function getActiveCustomBot() {
      return savedBots.find((b) => b.id === activeCustomBotId) || savedBots[0] || null;
    }

    // Build fast ECO opening lookup map (rebuilt automatically when lazy openings-data.js loads)
    let openingsCatalog = Array.isArray(ChessApp.OPENINGS_CATALOG) ? ChessApp.OPENINGS_CATALOG : [];
    const openingByMoves = new Map();
    let totalCatalogLines = 0;

    function normalizePgnToMoveKey(pgnStr) {
      return pgnStr
        .replace(/\d+\.(\.\.)?\s*/g, '')
        .trim()
        .replace(/\s+/g, ' ');
    }

    let filteredCatalog = openingsCatalog;

    function refreshOpeningsCatalog() {
      openingsCatalog = Array.isArray(ChessApp.OPENINGS_CATALOG) ? ChessApp.OPENINGS_CATALOG : [];
      openingByMoves.clear();
      totalCatalogLines = 0;
      for (const fam of openingsCatalog) {
        if (!fam || !Array.isArray(fam.variations)) continue;
        for (const item of fam.variations) {
          totalCatalogLines++;
          const key = normalizePgnToMoveKey(item.pgn);
          if (key && !openingByMoves.has(key)) {
            openingByMoves.set(key, {
              eco: item.eco,
              family: fam.name,
              variation: item.v
            });
          }
        }
      }
      filteredCatalog = openingsCatalog;
      if (typeof populateFamilySelect === 'function' && openingFamilySelect) {
        populateFamilySelect(openingsCatalog, openingFamilySelect.value || '');
      }
      if (ChessApp.OpeningIndex && typeof ChessApp.OpeningIndex.invalidate === 'function') {
        ChessApp.OpeningIndex.invalidate();
      }
    }
    refreshOpeningsCatalog();
    // openings-data.js (489 KB) is now loaded strictly on demand (first move or opening-dependent modes)

    function detectCurrentOpening() {
      if (engine.initialFen !== ChessApp.DEFAULT_FEN || engine.currentIndex === 0) {
        return null;
      }
      const plies = [];
      for (let i = 1; i <= engine.currentIndex; i++) {
        const m = engine.timeline[i].move;
        if (m && m.san) plies.push(m.san);
      }
      for (let len = plies.length; len >= 1; len--) {
        const key = plies.slice(0, len).join(' ');
        if (openingByMoves.has(key)) {
          return openingByMoves.get(key);
        }
      }
      return null;
    }

    function populateFamilySelect(catalogList, keepSelectedName = '') {
      openingFamilySelect.innerHTML = '';

      const defaultOpt = document.createElement('option');
      defaultOpt.value = '';
      defaultOpt.textContent = 'Standard Start (From Move 1)';
      openingFamilySelect.appendChild(defaultOpt);

      const popularFams = catalogList.filter((f) => f.popular);
      const otherFams = catalogList.filter((f) => !f.popular);

      const appendGroup = (label, list) => {
        if (list.length === 0) return;
        const grp = document.createElement('optgroup');
        grp.label = label;
        for (const f of list) {
          const opt = document.createElement('option');
          opt.value = f.name;
          opt.textContent = `${f.name} (${f.variations.length})`;
          grp.appendChild(opt);
        }
        openingFamilySelect.appendChild(grp);
      };

      appendGroup('• Most Popular Online', popularFams);
      appendGroup('Other Openings (by Popularity)', otherFams);

      if (keepSelectedName && catalogList.some((f) => f.name === keepSelectedName)) {
        openingFamilySelect.value = keepSelectedName;
      } else {
        openingFamilySelect.value = '';
      }
    }

    function populateVariationSelect(familyName, preferredVariationIdx = 0) {
      const fam = filteredCatalog.find((f) => f.name === familyName);
      if (!fam || fam.variations.length === 0) {
        openingVariationSelect.innerHTML = '';
        openingVariationSelect.classList.add('hidden');
        openingPgnPreview.classList.add('hidden');
        btnNewBotGame.textContent = '• Play with Stockfish';
        return;
      }

      openingVariationSelect.innerHTML = '';

      if (fam.variations.length > 1) {
        const randOpt = document.createElement('option');
        randOpt.value = '__random__';
        randOpt.textContent = `🎲 Random ${fam.name} Variation (${fam.variations.length})`;
        openingVariationSelect.appendChild(randOpt);
      }

      fam.variations.forEach((v, idx) => {
        const opt = document.createElement('option');
        opt.value = String(idx);
        let popTag = '';
        if (typeof v.pct === 'number' && v.pct >= 0.1) {
          popTag = v.pct >= 10 ? ` • ${Math.round(v.pct)}%` : ` • ${v.pct.toFixed(1)}%`;
        } else if (v.n > 0) {
          popTag = ' • <0.1%';
        }
        opt.textContent = `[${v.eco}] ${v.v}${popTag}`;
        openingVariationSelect.appendChild(opt);
      });

      const safeIdx = Math.max(0, Math.min(preferredVariationIdx, fam.variations.length - 1));
      openingVariationSelect.value = String(safeIdx);
      openingVariationSelect.classList.remove('hidden');
      btnNewBotGame.textContent = '• Play Opening vs Bot';
      updateOpeningPreview();
    }

    function getSelectedOpeningVariation(resolveRandom = false) {
      const famName = openingFamilySelect.value;
      if (!famName) return null;
      const fam = filteredCatalog.find((f) => f.name === famName);
      if (!fam || fam.variations.length === 0) return null;

      const val = openingVariationSelect.value;
      if (val === '__random__') {
        if (!resolveRandom) {
          return {
            random: true,
            family: fam.name,
            count: fam.variations.length
          };
        }
        const pick = fam.variations[Math.floor(Math.random() * fam.variations.length)];
        return { family: fam.name, eco: pick.eco, v: pick.v, pgn: pick.pgn, pct: pick.pct, n: pick.n };
      }

      const idx = parseInt(val, 10);
      const item = fam.variations[idx] || fam.variations[0];
      return { family: fam.name, eco: item.eco, v: item.v, pgn: item.pgn, pct: item.pct, n: item.n };
    }

    function updateOpeningPreview() {
      const sel = getSelectedOpeningVariation(false);
      if (!sel) {
        openingPgnPreview.classList.add('hidden');
        return;
      }
      if (sel.random) {
        openingPgnPreview.textContent = `Will pick 1 of ${sel.count} variations when game starts.`;
        openingPgnPreview.title = openingPgnPreview.textContent;
      } else {
        openingPgnPreview.textContent = `[${sel.eco}] ${sel.pgn}`;
        const popNote = sel.pct >= 0.1 ? ` (${sel.pct}% of online games)` : '';
        openingPgnPreview.title = `${sel.family}: ${sel.v}${popNote} • ${sel.pgn}`;
      }
      openingPgnPreview.classList.remove('hidden');
    }

    function applyOpeningSearch(query) {
      const q = (query || '').trim().toLowerCase();
      if (!q) {
        filteredCatalog = openingsCatalog;
        openingMatchCount.textContent = `${totalCatalogLines.toLocaleString()} lines`;
        const prevFam = openingFamilySelect.value;
        populateFamilySelect(filteredCatalog, prevFam);
        populateVariationSelect(openingFamilySelect.value, 0);
        return;
      }

      const terms = q.split(/\s+/).filter(Boolean);
      const matched = [];
      let matchTotal = 0;

      for (const fam of openingsCatalog) {
        const matchingVars = fam.variations.filter((item) => {
          const hay = `${fam.name} ${item.v} ${item.eco} ${item.pgn}`.toLowerCase();
          return terms.every((t) => hay.includes(t));
        });
        if (matchingVars.length > 0) {
          matched.push({
            name: fam.name,
            popular: fam.popular,
            variations: matchingVars
          });
          matchTotal += matchingVars.length;
        }
      }

      filteredCatalog = matched;
      openingMatchCount.textContent =
        matchTotal === 0 ? '0 matches' : `${matchTotal.toLocaleString()} match${matchTotal === 1 ? '' : 'es'}`;

      if (matched.length > 0) {
        populateFamilySelect(matched, matched[0].name);
        populateVariationSelect(matched[0].name, 0);
      } else {
        populateFamilySelect([], '');
        populateVariationSelect('', 0);
      }
    }

    // Custom / Friend Bot UI Renderers
    function formatTimeFormatLabel(tf) {
      if (!tf || tf === 'all') return '';
      if (tf === 'rapid,classical') return 'Rapid+';
      return tf.charAt(0).toUpperCase() + tf.slice(1);
    }

    function renderSavedBotsDropdown() {
      savedBotSelect.innerHTML = '';
      for (const b of savedBots) {
        const opt = document.createElement('option');
        opt.value = b.id;
        const srcTag =
          b.source === 'lichess'
            ? 'Lichess'
            : b.source === 'chesscom'
            ? 'Chess.com'
            : b.source === 'pgn'
            ? 'PGN'
            : 'Custom';
        const tfTag = formatTimeFormatLabel(b.timeFormat);
        const metaStr = tfTag ? `${tfTag} • ${srcTag}` : srcTag;
        opt.textContent = `${b.name} (~${b.elo} • ${metaStr})`;
        savedBotSelect.appendChild(opt);
      }
      if (!savedBots.some((b) => b.id === activeCustomBotId) && savedBots[0]) {
        activeCustomBotId = savedBots[0].id;
      }
      savedBotSelect.value = activeCustomBotId;
      btnDeleteBot.disabled = savedBots.length <= 1;
      renderActiveCustomBotProfile();
    }

    function renderActiveCustomBotProfile() {
      const bot = getActiveCustomBot();
      if (!bot) return;

      botProfileName.textContent = bot.name;
      botProfileBadge.textContent = `~${bot.elo} Elo`;

      const arch = BotCreator.getStyleArchetype(bot);
      botArchetypeBadge.textContent = `${arch.icon} ${arch.label}`;
      botArchetypeBadge.className = `archetype-badge arch-${arch.key}`;
      const hasRep = BotCreator.hasAnyOpeningPref(bot.openingPrefs);
      const repSummary = BotCreator.summarizeOpeningPrefs(bot.openingPrefs);
      btnEditRepertoire.classList.toggle('rep-configured', hasRep);
      btnEditRepertoire.title = `Opening Repertoire: ${repSummary}`;
      btnViewHeatmap.disabled = !bot.pieceHeatmap;
      btnViewHeatmap.title = bot.pieceHeatmap
        ? "View player's 64-square piece heatmap & full profile"
        : 'Heatmap available for imported Lichess, Chess.com, or PGN bots';

      const favs = []
        .concat(bot.favoriteWhite || [])
        .concat(bot.favoriteBlack || [])
        .slice(0, 2);
      const favText = favs.length > 0 ? `Fav: ${favs.join(', ')}` : 'Style-biased Stockfish';
      const repTag = hasRep ? ` • Rep: ${repSummary}` : '';

      if (bot.gamesAnalyzed > 0) {
        const paceStr =
          typeof bot.avgOpenSec === 'number' && typeof bot.avgMidSec === 'number'
            ? ` • ${bot.avgOpenSec}s/${bot.avgMidSec}s pace`
            : '';
        const targetStr =
          bot.preferredOpeningGamesCount > 0 ? ` (${bot.preferredOpeningGamesCount} target)` : '';
        botProfileMeta.textContent = `${bot.gamesAnalyzed} games${targetStr}${paceStr} • ${bot.bookPositionsCount} book pos • ${favText}${repTag}`;
      } else {
        botProfileMeta.textContent = hasRep ? `Rep: ${repSummary} • ${favText}` : `${favText}`;
      }
      botProfileMeta.title = botProfileMeta.textContent;

      const wMode = bot.styleWeightMode === 'split' ? 'split' : 'overall';
      document.querySelectorAll('.weight-mode-btn').forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.wmode === wMode);
      });
      document.querySelectorAll('.bucket-tab-btn').forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.bucketTab === activeStyleBucket);
      });

      const traitSrc = getEditableTraitTarget(bot);
      if (botBucketHint) {
        const splitStatus = wMode === 'split' ? 'Split active' : 'All-Game active';
        if (activeStyleBucket === 'aggressive') {
          const gCount = bot.openingBuckets && bot.openingBuckets.aggressive ? bot.openingBuckets.aggressive.games : 0;
          const gLabel = gCount > 0 ? ` (${gCount} games)` : '';
          botBucketHint.textContent = `⚔ Aggressive Openings${gLabel} • ${splitStatus} • Shared Rating`;
        } else if (activeStyleBucket === 'subtle') {
          const gCount = bot.openingBuckets && bot.openingBuckets.subtle ? bot.openingBuckets.subtle.games : 0;
          const gLabel = gCount > 0 ? ` (${gCount} games)` : '';
          botBucketHint.textContent = `🏛 Subtle Openings${gLabel} • ${splitStatus} • Shared Rating`;
        } else {
          botBucketHint.textContent = `Overall (all-game) weights • ${splitStatus}`;
        }
      }

      const archViewing = BotCreator.getStyleArchetype(traitSrc);
      botArchetypeBadge.textContent = `${archViewing.icon} ${archViewing.label}`;
      botArchetypeBadge.className = `archetype-badge arch-${archViewing.key}`;

      rngTuneElo.value = String(bot.elo);
      lblTuneElo.textContent = String(bot.elo);
      rngTuneAggr.value = String(traitSrc.aggression);
      lblTuneAggr.textContent = `${traitSrc.aggression}%`;
      rngTuneTrade.value = String(traitSrc.tradeRate);
      lblTuneTrade.textContent = `${traitSrc.tradeRate}%`;
      rngTuneSharp.value = String(traitSrc.sharpness ?? 50);
      lblTuneSharp.textContent = `${traitSrc.sharpness ?? 50}%`;
      rngTuneBishop.value = String(traitSrc.bishopAffinity ?? 50);
      lblTuneBishop.textContent = `${traitSrc.bishopAffinity ?? 50}%`;
      rngTuneCastle.value = String(traitSrc.castleUrgency ?? 60);
      lblTuneCastle.textContent = `${traitSrc.castleUrgency ?? 60}%`;
      rngTuneVol.value = String(traitSrc.volatility ?? 45);
      lblTuneVol.textContent = `${traitSrc.volatility ?? 45}%`;
      rngTuneKing.value = String(traitSrc.endgameKing ?? 55);
      lblTuneKing.textContent = `${traitSrc.endgameKing ?? 55}%`;
      rngTuneEgSkill.value = String(traitSrc.endgameSkill ?? 55);
      lblTuneEgSkill.textContent = `${traitSrc.endgameSkill ?? 55}%`;
      rngTuneSpirit.value = String(traitSrc.fightingSpirit ?? 55);
      lblTuneSpirit.textContent = `${traitSrc.fightingSpirit ?? 55}%`;
      rngTuneContempt.value = String(traitSrc.contempt ?? 50);
      lblTuneContempt.textContent = `${traitSrc.contempt ?? 50}%`;
      rngTuneProph.value = String(traitSrc.prophylaxis ?? 50);
      lblTuneProph.textContent = `${traitSrc.prophylaxis ?? 50}%`;
      rngTunePawn.value = String(traitSrc.pawnDiscipline ?? 55);
      lblTunePawn.textContent = `${traitSrc.pawnDiscipline ?? 55}%`;
      rngTuneSac.value = String(traitSrc.sacrificeRate ?? 50);
      lblTuneSac.textContent = `${traitSrc.sacrificeRate ?? 50}%`;

      btnStartCustomGame.textContent = `• Play vs ${bot.name}`;
      refreshCustomBotEngineUI(bot);
    }

    function getEditableTraitTarget(bot) {
      if (!bot) return bot;
      if (activeStyleBucket === 'aggressive' || activeStyleBucket === 'subtle') {
        if (!bot.openingBuckets) {
          const norm = BotCreator.normalizeBotFields(bot);
          bot.openingBuckets = norm.openingBuckets;
        }
        return bot.openingBuckets[activeStyleBucket] || bot;
      }
      return bot;
    }

    function isCustomBotUsingMaia(bot) {
      return !!(
        bot &&
        bot.moveEngine === 'maia-stockfish' &&
        BotCreator.isMaiaEligibleElo(bot.elo)
      );
    }

    let customMaiaCacheChecking = false;
    async function refreshCustomBotEngineUI(bot) {
      const targetBot = bot || getActiveCustomBot();
      if (!targetBot) return;
      const eligible = BotCreator.isMaiaEligibleElo(targetBot.elo);
      if (!eligible && targetBot.moveEngine === 'maia-stockfish') {
        targetBot.moveEngine = 'stockfish';
        BotCreator.saveBotsList(savedBots);
      }

      const usingMaia = isCustomBotUsingMaia(targetBot);
      if (btnPlayMaiaHybrid) {
        btnPlayMaiaHybrid.disabled = !eligible;
        btnPlayMaiaHybrid.title = eligible
          ? 'Maia 2 human moves + Stockfish blunder guard + player style (1100–2100 Elo)'
          : 'Maia + Stockfish requires 1100–2100 Elo';
      }
      document.querySelectorAll('.custom-move-engine-btn').forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.cmoveengine === (usingMaia ? 'maia-stockfish' : 'stockfish'));
      });

      if (!usingMaia || maiaClient.isReady()) {
        if (customMaiaDownloadBox) customMaiaDownloadBox.classList.add('hidden');
        btnStartCustomGame.disabled = false;
        return;
      }

      // Requires Maia download/init before playing
      btnStartCustomGame.disabled = true;
      if (customMaiaDownloadBox) customMaiaDownloadBox.classList.remove('hidden');

      if (!customMaiaCacheChecking) {
        customMaiaCacheChecking = true;
        try {
          const cached = await maiaClient.hasCachedModel();
          if (cached && !maiaClient.isReady() && isCustomBotUsingMaia(getActiveCustomBot())) {
            if (customMaiaProgressWrap) customMaiaProgressWrap.classList.remove('hidden');
            if (customMaiaProgressFill) customMaiaProgressFill.style.width = '100%';
            if (customMaiaDownloadStatus) customMaiaDownloadStatus.textContent = 'Loading cached Maia 2 model…';
            if (btnDownloadMaiaCustom) btnDownloadMaiaCustom.disabled = true;
            await maiaClient.initFromCache((prog) => {
              if (customMaiaDownloadStatus) {
                customMaiaDownloadStatus.textContent = prog.message || 'Initializing…';
              }
            });
            if (customMaiaDownloadBox) customMaiaDownloadBox.classList.add('hidden');
            btnStartCustomGame.disabled = false;
            syncAllUI();
          } else {
            if (customMaiaProgressWrap) customMaiaProgressWrap.classList.add('hidden');
            if (customMaiaProgressFill) customMaiaProgressFill.style.width = '0%';
            if (btnDownloadMaiaCustom) btnDownloadMaiaCustom.disabled = false;
          }
        } catch (err) {
          if (customMaiaDownloadStatus) {
            customMaiaDownloadStatus.textContent = err.message || 'Failed to load cached Maia model.';
          }
          if (btnDownloadMaiaCustom) btnDownloadMaiaCustom.disabled = false;
        } finally {
          customMaiaCacheChecking = false;
        }
      }
    }

    function updateBuilderMoveEngineUI() {
      const manualElo = rngManElo ? parseInt(rngManElo.value, 10) : 1500;
      const manualIneligible =
        creatorSource === 'manual' && !BotCreator.isMaiaEligibleElo(manualElo);
      if (manualIneligible && builderMoveEngine === 'maia-stockfish') {
        builderMoveEngine = 'stockfish';
      }
      if (btnBuilderMaiaHybrid) {
        btnBuilderMaiaHybrid.disabled = manualIneligible;
      }
      if (builderMaiaEloNote) {
        builderMaiaEloNote.classList.toggle('hidden', !manualIneligible);
      }
      document.querySelectorAll('.builder-engine-btn').forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.builderEngine === builderMoveEngine);
      });
    }

    function showCreatorFeedback(msg, isError = false, autoHide = true) {
      creatorFeedback.textContent = msg;
      creatorFeedback.className = `feedback-msg ${isError ? 'show-err' : 'show-ok'}`;
      clearTimeout(showCreatorFeedback._timer);
      if (autoHide) {
        showCreatorFeedback._timer = setTimeout(() => {
          creatorFeedback.className = 'feedback-msg';
        }, 4500);
      }
    }

    // Initialize Opening Picker, Custom Bots & Saved Preferences
    openingMatchCount.textContent = `${totalCatalogLines.toLocaleString()} lines`;
    populateFamilySelect(openingsCatalog, '');
    renderSavedBotsDropdown();

    const savedTheme = safeStorage.getItem('chess_board_theme') || 'wood';
    applyBoardTheme(savedTheme);
    const savedCoords = safeStorage.getItem('chess_show_coords');
    if (savedCoords !== null) boardUI.setShowCoordinates(savedCoords === 'true');
    const savedHints = safeStorage.getItem('chess_show_hints');
    if (savedHints !== null) boardUI.setShowLegalHints(savedHints === 'true');
    updateBotLevelUI();
    document.querySelectorAll('.speed-btn[data-cspeed]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.cspeed === customThinkSpeed);
    });

    function openLeftDrawer() {
      lastFocusedBeforeOverlay = document.activeElement;
      leftDrawer.classList.add('open');
      leftDrawerBackdrop.classList.add('open');
      leftDrawer.setAttribute('aria-hidden', 'false');
      leftDrawer.removeAttribute('inert');
      leftDrawerBackdrop.setAttribute('aria-hidden', 'false');
      btnOpenMenu.setAttribute('aria-expanded', 'true');
      const firstFocusable = leftDrawer.querySelector('button, [href], input, select');
      if (firstFocusable) firstFocusable.focus();
    }

    function closeLeftDrawer() {
      leftDrawer.classList.remove('open');
      leftDrawerBackdrop.classList.remove('open');
      leftDrawer.setAttribute('aria-hidden', 'true');
      leftDrawer.setAttribute('inert', '');
      leftDrawerBackdrop.setAttribute('aria-hidden', 'true');
      btnOpenMenu.setAttribute('aria-expanded', 'false');
      if (lastFocusedBeforeOverlay && typeof lastFocusedBeforeOverlay.focus === 'function') {
        lastFocusedBeforeOverlay.focus();
        lastFocusedBeforeOverlay = null;
      }
    }

    function syncModeVisibility() {
      const isAnalyze = appMode === 'analyze';
      const isPlay = appMode === 'play';
      const isMaia = appMode === 'maia';
      const isCustom = appMode === 'custom';
      const isPuzzle = appMode === 'puzzle';
      const isCourse = appMode === 'course';
      const isStudy = appMode === 'study';
      const isInsights = appMode === 'insights';
      const isReview = appMode === 'review';
      const isGuessElo = appMode === 'guess-elo';
      const isBlindfold = appMode === 'blindfold';

      headerModeLabel.textContent = isAnalyze
        ? 'Analysis Board'
        : isPlay
        ? 'Play vs Stockfish'
        : isMaia
        ? 'Play vs Maia'
        : isPuzzle
        ? 'Puzzle Mode'
        : isCourse
        ? 'Course Mode'
        : isStudy
        ? 'Study Mode'
        : isInsights
        ? 'Player Insights'
        : isReview
        ? 'Game Review'
        : isGuessElo
        ? 'Guess the Elo'
        : isBlindfold
        ? 'Blindfold Practice'
        : 'Friend / Custom Bot';

      const isBotMode = isPlay || isMaia || isCustom;

      document.querySelectorAll('[data-menu-action]').forEach((btn) => {
        const act = btn.dataset.menuAction;
        btn.classList.toggle(
          'active',
          (act === 'mode-analyze' && isAnalyze) ||
            (act === 'mode-play' && isBotMode) ||
            (act === 'mode-puzzle' && isPuzzle) ||
            (act === 'mode-course' && isCourse) ||
            (act === 'mode-study' && isStudy) ||
            (act === 'mode-insights' && isInsights) ||
            (act === 'mode-review' && isReview) ||
            (act === 'mode-guess-elo' && isGuessElo) ||
            (act === 'mode-blindfold' && isBlindfold)
        );
      });

      if (botUnifiedBar) {
        botUnifiedBar.classList.toggle('hidden', !isBotMode);
        document.querySelectorAll('[data-bot-mode-tab]').forEach((btn) => {
          btn.classList.toggle('active', btn.dataset.botModeTab === appMode);
        });
        if (botActiveBanner) {
          botActiveBanner.classList.toggle('hidden', !isBotMode || !botSetupCollapsed);
          if (botActiveSummary) botActiveSummary.textContent = botActiveSummaryText;
          if (btnBotToggleSetup) {
            btnBotToggleSetup.textContent = botSetupCollapsed ? '⚙ Change Setup' : '▲ Hide Setup';
          }
        }
      }

      // Strictly separate the modes on the right panel
      analyzeOnlySection.classList.toggle('hidden', !isAnalyze);
      playOnlySection.classList.toggle('hidden', !isPlay || botSetupCollapsed);
      maiaOnlySection.classList.toggle('hidden', !isMaia || botSetupCollapsed);
      customOnlySection.classList.toggle('hidden', !isCustom || botSetupCollapsed);
      puzzleOnlySection.classList.toggle('hidden', !isPuzzle);
      if (courseOnlySection) courseOnlySection.classList.toggle('hidden', !isCourse);
      const isStudyHub = isStudy && studyView === 'hub';
      const isStudyWorkspace = isStudy && studyView === 'workspace';
      if (studyOnlySection) studyOnlySection.classList.toggle('hidden', !isStudy);
      if (studyHubWrap) studyHubWrap.classList.toggle('hidden', !isStudyHub);
      if (studyHubSidebarPane) studyHubSidebarPane.classList.toggle('hidden', !isStudyHub);
      if (studyWorkspacePane) studyWorkspacePane.classList.toggle('hidden', !isStudyWorkspace);
      if (insightsOnlySection) insightsOnlySection.classList.toggle('hidden', !isInsights);
      if (reviewOnlySection) reviewOnlySection.classList.toggle('hidden', !isReview);
      if (guessEloOnlySection) guessEloOnlySection.classList.toggle('hidden', !isGuessElo);
      if (blindfoldOnlySection) blindfoldOnlySection.classList.toggle('hidden', !isBlindfold);
      const useBfConsole = isBlindfold && blindfoldCtrl && blindfoldCtrl.usesConsoleStage();
      if (blindfoldConsoleStage) blindfoldConsoleStage.classList.toggle('hidden', !useBfConsole);
      if (boardViewWrap) boardViewWrap.classList.toggle('hidden', isInsights || isStudyHub || useBfConsole);
      if (insightsStageWrap) insightsStageWrap.classList.toggle('hidden', !isInsights);

      evalBarEl.classList.toggle(
        'hidden',
        (!isAnalyze && !isReview && !(isStudyWorkspace && studyEngineEnabled)) || !chkEvalBar.checked
      );
      analyzeNavBar.classList.toggle('hidden', !isAnalyze && !isReview && !isGuessElo);
      analyzeNavBar.classList.toggle('has-autoplay', isGuessElo);
      if (btnGuessAutoplay) btnGuessAutoplay.classList.toggle('hidden', !isGuessElo);
      btnClearArrows.classList.toggle('hidden', !isAnalyze && !isReview && !isStudyWorkspace && !isGuessElo);
      if (btnReviewThisGame) {
        const canQuickReview =
          (isAnalyze || isPlay || isMaia || isCustom) && engine.timeline.length > 1;
        btnReviewThisGame.classList.toggle('hidden', !canQuickReview);
      }
      boardActionsBar.classList.toggle('play-mode-actions', !isAnalyze && !isReview && !isGuessElo);
      boardActionsBar.classList.toggle('hidden', isStudyHub || isBlindfold);
      btnUndo.classList.toggle('hidden', isPuzzle || isCourse || isStudy || isInsights || isReview || isGuessElo || isBlindfold);
      btnUndo.textContent = isAnalyze ? '↩ Undo' : '↩ Takeback';
      btnReset.textContent = isAnalyze ? '⟳ Reset' : isPuzzle ? '⟳ Retry' : isCourse || isStudy ? '⟳ Restart' : '⟳ New Game';
      btnReset.classList.toggle('hidden', isReview || isStudyHub || isGuessElo || isBlindfold);

      const isPlayingGame = engine.timeline.length > 1 || isBotThinking;

      if (isReview) {
        const showReviewTabs = !!(activeReviewResult || engine.timeline.length > 1);
        if (!showReviewTabs && reviewSubTab !== 'review') {
          reviewSubTab = 'review';
        }
        if (reviewSubTabsEl) {
          reviewSubTabsEl.classList.toggle('hidden', !showReviewTabs);
          reviewSubTabsEl.querySelectorAll('[data-review-subtab]').forEach((btn) => {
            btn.classList.toggle('active', btn.dataset.reviewSubtab === reviewSubTab);
          });
        }
        const reviewMovesOnly = showReviewTabs && reviewSubTab === 'moves';
        if (reviewOnlySection) {
          reviewOnlySection.classList.toggle('review-moves-active', reviewMovesOnly);
        }
        if (reviewBoxEl) {
          reviewBoxEl.classList.toggle('hidden', reviewMovesOnly);
        }
        movesPane.classList.remove('hidden');
        movesPane.classList.toggle('moves-nav-only', !reviewMovesOnly);
        fenPane.classList.add('hidden');
        if (explorerPane) explorerPane.classList.add('hidden');
      } else if (isGuessElo) {
        const guessMovesOnly = guessSubTab === 'moves';
        if (guessSubTabsEl) {
          guessSubTabsEl.querySelectorAll('[data-guess-subtab]').forEach((btn) => {
            btn.classList.toggle('active', btn.dataset.guessSubtab === guessSubTab);
          });
        }
        if (guessActiveBanner) {
          guessActiveBanner.classList.toggle('hidden', !guessSetupCollapsed);
          if (guessActiveSummaryEl) {
            const modeLabel = guessSubMode === 'challenge'
              ? `5-Round Challenge • R${guessChallenge.round}/5`
              : 'Endless';
            const poolLabel = guessSource === 'all' ? 'All Pools' : guessSource === 'otb' ? 'OTB' : guessSource;
            const speedLabel = guessSpeed === 'all' ? 'All Speeds' : guessSpeed;
            guessActiveSummaryEl.textContent = `${modeLabel} • ${poolLabel} • ${speedLabel}`;
          }
          if (btnGuessToggleSetup) {
            btnGuessToggleSetup.textContent = guessSetupCollapsed ? '⚙ Change Setup' : '▲ Hide Setup';
          }
        }
        if (guessSetupWrap) {
          guessSetupWrap.classList.toggle('hidden', guessSetupCollapsed);
        }
        if (guessEloOnlySection) {
          guessEloOnlySection.classList.toggle('review-moves-active', guessMovesOnly);
        }
        if (guessEloBoxEl) {
          guessEloBoxEl.classList.toggle('hidden', guessMovesOnly);
        }
        movesPane.classList.remove('hidden');
        movesPane.classList.toggle('moves-nav-only', !guessMovesOnly);
        fenPane.classList.add('hidden');
        if (explorerPane) explorerPane.classList.add('hidden');
      } else if (isBlindfold) {
        movesPane.classList.add('hidden');
        fenPane.classList.add('hidden');
        if (explorerPane) explorerPane.classList.add('hidden');
      } else if (isAnalyze) {
        movesPane.classList.remove('moves-nav-only');
        movesPane.classList.toggle('hidden', analyzeSubTab !== 'moves');
        fenPane.classList.toggle('hidden', analyzeSubTab !== 'fen');
        if (explorerPane) explorerPane.classList.toggle('hidden', analyzeSubTab !== 'explorer');
      } else if (isPlay || isMaia) {
        movesPane.classList.remove('moves-nav-only');
        movesPane.classList.toggle('hidden', !isPlayingGame);
        fenPane.classList.add('hidden');
        if (explorerPane) explorerPane.classList.add('hidden');
      } else if (isPuzzle) {
        movesPane.classList.remove('moves-nav-only');
        movesPane.classList.remove('hidden');
        fenPane.classList.add('hidden');
        if (explorerPane) explorerPane.classList.add('hidden');
      } else if (isCourse || isInsights) {
        movesPane.classList.remove('moves-nav-only');
        movesPane.classList.add('hidden');
        fenPane.classList.add('hidden');
        if (explorerPane) explorerPane.classList.add('hidden');
      } else if (isStudy) {
        movesPane.classList.remove('moves-nav-only');
        movesPane.classList.toggle('hidden', !isStudyWorkspace);
        fenPane.classList.add('hidden');
        if (explorerPane) explorerPane.classList.add('hidden');
      } else if (isCustom) {
        movesPane.classList.remove('moves-nav-only');
        fenPane.classList.add('hidden');
        if (explorerPane) explorerPane.classList.add('hidden');
        if (customPlayPane) customPlayPane.classList.remove('hidden');
        movesPane.classList.toggle('hidden', !isPlayingGame);
      }
      if (!isReview) {
        if (reviewOnlySection) reviewOnlySection.classList.remove('review-moves-active');
        if (reviewBoxEl) reviewBoxEl.classList.remove('hidden');
      }
      if (!isGuessElo) {
        if (guessEloOnlySection) guessEloOnlySection.classList.remove('review-moves-active');
        if (guessEloBoxEl) guessEloBoxEl.classList.remove('hidden');
      }
      if (movesResizer) {
        movesResizer.classList.toggle('hidden', movesPane.classList.contains('hidden'));
      }
      if (document.documentElement) {
        document.documentElement.dataset.appMode = appMode;
        document.documentElement.dataset.studyHub = isStudyHub ? '1' : '0';
      }
      const isIphonePortrait =
        document.documentElement &&
        document.documentElement.dataset.deviceUi === 'iphone' &&
        document.documentElement.dataset.orientation === 'portrait';
      if (isIphonePortrait) {
        movesPane.style.flex = '';
      } else if (!userResizedMovesPane) {
        movesPane.style.flex =
          isAnalyze ||
          (isBotMode && botSetupCollapsed) ||
          (isReview && reviewSubTab === 'moves') ||
          (isGuessElo && guessSubTab === 'moves')
            ? ''
            : isReview || isGuessElo
            ? '0 0 auto'
            : isBotMode
            ? '0 0 220px'
            : '0 0 120px';
      }
    }

    if (movesResizer && movesPane) {
      let draggingMoves = false;
      let startY = 0;
      let startHeight = 0;

      movesResizer.addEventListener('pointerdown', (e) => {
        draggingMoves = true;
        userResizedMovesPane = true;
        startY = e.clientY;
        startHeight = movesPane.getBoundingClientRect().height;
        movesResizer.classList.add('dragging');
        if (movesResizer.setPointerCapture) {
          try {
            movesResizer.setPointerCapture(e.pointerId);
          } catch (_) {}
        }
        e.preventDefault();
      });

      window.addEventListener('pointermove', (e) => {
        if (!draggingMoves) return;
        const deltaY = e.clientY - startY;
        const panel = movesPane.parentElement;
        const maxH = panel ? Math.max(160, panel.getBoundingClientRect().height - 160) : 480;
        const nextH = Math.max(96, Math.min(maxH, Math.round(startHeight - deltaY)));
        movesPane.style.flex = `0 0 ${nextH}px`;
      });

      const stopDrag = () => {
        if (!draggingMoves) return;
        draggingMoves = false;
        movesResizer.classList.remove('dragging');
      };
      window.addEventListener('pointerup', stopDrag);
      window.addEventListener('pointercancel', stopDrag);
    }

    function setAnalyzeSubTab(tab) {
      analyzeSubTab = tab === 'fen' ? 'fen' : tab === 'explorer' ? 'explorer' : 'moves';
      document.querySelectorAll('[data-analyze-tab]').forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.analyzeTab === analyzeSubTab);
      });
      syncModeVisibility();
      renderStatusCard();
      if (appMode === 'analyze' && analyzeSubTab === 'explorer' && openingExplorer) {
        openingExplorer.update(engine.getFEN());
      }
    }

    function setCustomSubTab(tab) {
      customSubTab = tab === 'build' ? 'build' : 'play';
      if (botCreatorModal) {
        botCreatorModal.classList.toggle('hidden', customSubTab !== 'build');
      }
      syncModeVisibility();
      renderStatusCard();
    }

    function setCreatorSource(src) {
      creatorSource = src;
      document.querySelectorAll('[data-bot-source]').forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.botSource === src);
      });
      const isOnline = src === 'lichess' || src === 'chesscom';
      creatorSampleGroup.classList.toggle('hidden', src === 'manual');
      creatorOnlineFields.classList.toggle('hidden', !isOnline);
      creatorPgnFields.classList.toggle('hidden', src !== 'pgn');
      creatorManualFields.classList.toggle('hidden', src !== 'manual');
      if (isOnline) {
        creatorUserLabel.textContent =
          src === 'lichess' ? 'Lichess Username' : 'Chess.com Username';
        creatorUsername.placeholder =
          src === 'lichess'
            ? 'e.g. EricRosen or friend\'s Lichess name…'
            : 'e.g. Hikaru or friend\'s Chess.com name…';
      }
      updateBuilderMoveEngineUI();
    }

    function showToast(message, isError = false, durationMs = 3600) {
      let toast = document.getElementById('app-toast');
      if (!toast) {
        toast = document.createElement('div');
        toast.id = 'app-toast';
        toast.className = 'app-toast';
        toast.setAttribute('role', 'status');
        toast.setAttribute('aria-live', 'polite');
        document.body.appendChild(toast);
      }
      toast.textContent = message;
      toast.classList.toggle('is-error', !!isError);
      toast.classList.add('show');
      clearTimeout(showToast._timer);
      showToast._timer = setTimeout(() => {
        toast.classList.remove('show');
      }, durationMs);
    }
    if (ChessApp.AppStorage && typeof ChessApp.AppStorage.onStorageError === 'function') {
      ChessApp.AppStorage.onStorageError((err) => {
        showToast((err && err.message) || 'Storage save failed (quota or browser restriction).', true, 5000);
      });
    }

    function showFeedback(message, isError = false) {
      const fenVisible = fenPane && !fenPane.classList.contains('hidden');
      if (ioFeedback) {
        ioFeedback.textContent = message;
        ioFeedback.className = `feedback-msg ${isError ? 'show-err' : 'show-ok'}`;
        clearTimeout(showFeedback._timer);
        showFeedback._timer = setTimeout(() => {
          ioFeedback.className = 'feedback-msg';
        }, 3800);
      }
      if (!fenVisible) {
        showToast(message, isError);
      }
    }

    function setPvPlaceholder(message) {
      if (!analysisPvLines) return;
      analysisPvLines.innerHTML = '';
      const placeholder = document.createElement('div');
      placeholder.className = 'analysis-pv-placeholder';
      placeholder.textContent = message;
      analysisPvLines.appendChild(placeholder);
    }

    function setEngineArrowFromUci(uci) {
      if (chkBestArrow.checked && uci && uci.length >= 4) {
        const fromSq = ChessApp.algebraicToSq(uci.slice(0, 2));
        const toSq = ChessApp.algebraicToSq(uci.slice(2, 4));
        if (fromSq !== -1 && toSq !== -1) {
          boardUI.setEngineArrow({ from: fromSq, to: toSq });
          return;
        }
      }
      boardUI.setEngineArrow(null);
    }

    function playPvFirstMove(uci) {
      if (appMode !== 'analyze' || !uci || uci.length < 4) return;
      const from = uci.slice(0, 2);
      const to = uci.slice(2, 4);
      const promotion = uci.length > 4 ? uci[4] : null;
      const played = engine.makeMove({ from, to, promotion });
      if (!played) return;
      if (sound && typeof sound.playForMove === 'function') {
        sound.playForMove(played, engine.getGameStatus());
      }
      boardUI.clearSelection();
      syncAllUI();
    }

    function renderEvalUI(evalInfo) {
      evalBarEl.setAttribute('data-orientation', boardUI.orientation);
      const showEval =
        (appMode === 'analyze' || appMode === 'review' || (appMode === 'study' && studyEngineEnabled)) &&
        chkEvalBar.checked;
      evalBarEl.classList.toggle('hidden', !showEval);

      if (appMode !== 'analyze' && appMode !== 'review' && !(appMode === 'study' && studyEngineEnabled)) {
        boardUI.setEngineArrow(null);
        return;
      }

      const disp = ChessApp.computeEvalDisplay(evalInfo);
      evalFillWhite.style.height = `${disp.whitePct.toFixed(1)}%`;
      evalBarScore.textContent = disp.text;
      evalBarScore.className = `eval-score ${
        disp.whitePct >= 50 ? 'score-on-white' : 'score-on-black'
      }`;

      if (appMode === 'review') {
        evalBarEl.title = `Evaluation: ${disp.text}`;
        return;
      }

      if (appMode === 'study') {
        renderStudyEvalPanel(evalInfo, disp);
        if (!evalInfo || evalInfo.stale || evalInfo.terminal) {
          boardUI.setEngineArrow(null);
        } else {
          setEngineArrowFromUci(evalInfo.bestMoveUci);
        }
        return;
      }

      analysisScorePill.textContent = disp.text;
      analysisScorePill.className = `analysis-score-pill${disp.side === 'b' ? ' pill-black' : ''}`;

      const sfLabel = 'SF 17 NNUE';

      if (!evalInfo || evalInfo.stale) {
        analysisDepthLabel.textContent = `${sfLabel} • Calculating…`;
        evalBarEl.title = `${sfLabel} Evaluation`;
        boardUI.setEngineArrow(null);
        return;
      }

      if (evalInfo.terminal) {
        analysisDepthLabel.textContent = 'Game Over';
        evalBarEl.title = `${sfLabel} Evaluation: ${disp.text}`;
        setPvPlaceholder(evalInfo.detail || 'No legal moves.');
        boardUI.setEngineArrow(null);
        return;
      }

      if (evalInfo.source === 'cloud') {
        analysisDepthLabel.textContent = `☁️ Lichess Cloud • Depth ${evalInfo.depth || 0}`;
      } else {
        const infSuffix = analysisDepth === 0 ? ' (∞)' : '';
        analysisDepthLabel.textContent = `${sfLabel} • Depth ${evalInfo.depth || 0}${infSuffix}`;
      }

      const lines =
        Array.isArray(evalInfo.lines) && evalInfo.lines.length > 0
          ? evalInfo.lines
          : [evalInfo];

      const summaryParts = [];
      analysisPvLines.innerHTML = '';

      for (const line of lines) {
        const lineDisp = ChessApp.computeEvalDisplay(line);
        const pvText = formatPvToSan(evalInfo.fen, line.pvUci, 8);
        if (!pvText) continue;

        summaryParts.push(`${lineDisp.text}: ${pvText}`);

        const row = document.createElement('div');
        row.className = 'analysis-pv-row';
        row.title = 'Click to play first move';

        const evalBadge = document.createElement('span');
        evalBadge.className = `analysis-pv-eval${
          lineDisp.side === 'b' ? ' eval-black' : lineDisp.side === 'even' ? ' eval-even' : ''
        }`;
        evalBadge.textContent = lineDisp.text;

        const movesSpan = document.createElement('span');
        movesSpan.className = 'analysis-pv-moves';
        movesSpan.textContent = pvText;

        row.appendChild(evalBadge);
        row.appendChild(movesSpan);

        if (line.bestMoveUci) {
          row.addEventListener('mouseenter', () => {
            if (chkBestArrow.checked) {
              setEngineArrowFromUci(line.bestMoveUci);
            }
          });
          row.addEventListener('mouseleave', () => {
            setEngineArrowFromUci(evalInfo.bestMoveUci);
          });
          row.addEventListener('click', () => playPvFirstMove(line.bestMoveUci));
        }

        analysisPvLines.appendChild(row);
      }

      if (analysisPvLines.children.length === 0) {
        setPvPlaceholder('Calculating best lines…');
      }

      evalBarEl.title =
        summaryParts.length > 0
          ? `Stockfish Evaluation\n${summaryParts.join('\n')}`
          : 'Stockfish Evaluation';

      setEngineArrowFromUci(evalInfo.bestMoveUci);
    }

    function updateBoardInteractivity() {
      if (appMode === 'blindfold') {
        if (blindfoldCtrl) blindfoldCtrl.updateBoardInteractivity();
        return;
      }
      if (appMode === 'analyze' || appMode === 'insights' || appMode === 'study') {
        boardUI.setAllowedColors({ w: true, b: true });
        return;
      }

      if (appMode === 'guess-elo') {
        boardUI.setAllowedColors({ w: false, b: false });
        return;
      }

      if (appMode === 'review') {
        if (reviewRetryState) {
          boardUI.setAllowedColors({
            w: reviewRetryState.color === 'w',
            b: reviewRetryState.color === 'b'
          });
        } else if (reviewRunning) {
          boardUI.setAllowedColors({ w: false, b: false });
        } else {
          boardUI.setAllowedColors({ w: true, b: true });
        }
        return;
      }

      if (appMode === 'puzzle') {
        if (
          puzzleState !== 'playing' ||
          puzzleAutoReplying ||
          puzzleShowingSolution ||
          puzzleWrongTimer ||
          puzzleSetupTimer ||
          ((puzzleSubMode === 'rush' || puzzleSubMode === 'survival') && !puzzleRushActive)
        ) {
          boardUI.setAllowedColors({ w: false, b: false });
        } else {
          boardUI.setAllowedColors({
            w: puzzlePlayerColor === 'w',
            b: puzzlePlayerColor === 'b'
          });
        }
        return;
      }

      if (appMode === 'course') {
        if (courseSubMode !== 'drill' || courseDrillDone) {
          boardUI.setAllowedColors({ w: false, b: false });
        } else {
          const turn = engine.turn;
          const allow = courseDrillSide === 'both' || courseDrillSide === turn;
          boardUI.setAllowedColors({
            w: allow && turn === 'w',
            b: allow && turn === 'b'
          });
        }
        return;
      }

      const atLatest = engine.currentIndex === engine.timeline.length - 1;
      const customMaiaBlocked =
        appMode === 'custom' &&
        customSubTab === 'play' &&
        isCustomBotUsingMaia(getActiveCustomBot()) &&
        !maiaClient.isReady();
      if (!atLatest || isBotThinking || (appMode === 'maia' && !maiaClient.isReady()) || customMaiaBlocked) {
        boardUI.setAllowedColors({ w: false, b: false });
      } else {
        boardUI.setAllowedColors({
          w: playerColor === 'w',
          b: playerColor === 'b'
        });
      }
    }

    function renderPlayerBars() {
      const bottomColor = boardUI.orientation;
      const topColor = bottomColor === 'w' ? 'b' : 'w';
      const status = engine.getGameStatus();
      const mat = engine.getMaterialSummary();
      const lvlInfo = ChessApp.STOCKFISH_LEVELS[botLevel];
      const cBot = getActiveCustomBot();

      const getDisplayName = (color) => {
        if (appMode === 'blindfold' && blindfoldCtrl) {
          const labels = blindfoldCtrl.getPlayerLabels();
          return color === 'w' ? labels.w : labels.b;
        }
        if (appMode === 'guess-elo') {
          if (activeGuessGame && guessRevealed) {
            return color === 'w'
              ? `${activeGuessGame.white} (${activeGuessGame.whiteElo})`
              : `${activeGuessGame.black} (${activeGuessGame.blackElo})`;
          }
          return color === 'w' ? 'Mystery White' : 'Mystery Black';
        }
        if (appMode === 'puzzle') {
          if (color === puzzlePlayerColor) {
            return `You (${color === 'w' ? 'White' : 'Black'})`;
          }
          return 'Opponent';
        }
        if (appMode === 'course') {
          return color === 'w' ? 'Course • White' : 'Course • Black';
        }
        if (appMode === 'study') {
          return color === 'w' ? 'Study • White' : 'Study • Black';
        }
        if (appMode === 'play') {
          if (color === playerColor) {
            return `You (${color === 'w' ? 'White' : 'Black'})`;
          }
          return `Stockfish Lv.${botLevel} (~${lvlInfo.elo})`;
        }
        if (appMode === 'maia') {
          if (color === playerColor) {
            return `You (${color === 'w' ? 'White' : 'Black'})`;
          }
          return `Maia 2 (~${maiaElo} Elo)`;
        }
        if (appMode === 'custom' && cBot) {
          if (color === playerColor) {
            return `You (${color === 'w' ? 'White' : 'Black'})`;
          }
          return `${cBot.name} (~${cBot.elo})`;
        }
        return color === 'w' ? 'White' : 'Black';
      };

      const configureBar = (color, barEl, swatchEl, nameEl, pillEl, capEl, badgeEl) => {
        const isWhite = color === 'w';
        const isActive = !status.isGameOver && engine.turn === color;

        barEl.classList.toggle('active-turn', isActive);
        swatchEl.className = `color-swatch ${isWhite ? 'swatch-w' : 'swatch-b'}`;
        nameEl.textContent = getDisplayName(color);

        if (isActive) {
          let pillText = null;
          if (appMode === 'review') {
            if (reviewRetryState && color === reviewRetryState.color) {
              pillText = 'Your move';
            }
          } else if (appMode === 'course') {
            if (courseSubMode === 'drill' && !courseDrillDone && (courseDrillSide === 'both' || courseDrillSide === color)) {
              pillText = 'Your move';
            }
          } else if (appMode === 'puzzle') {
            if (puzzleState === 'playing' && color === puzzlePlayerColor) {
              pillText = 'Your move';
            }
          } else if (isBotMatchMode()) {
            if (color === botColor && isBotThinking) {
              pillText = 'Thinking…';
            } else if (color === playerColor && !isBotThinking) {
              pillText = 'Your turn';
            }
          } else if (appMode === 'analyze' || (appMode === 'study' && studyView === 'workspace')) {
            pillText = 'Turn';
          }

          if (pillText) {
            pillEl.textContent = pillText;
            pillEl.classList.remove('hidden');
          } else {
            pillEl.classList.add('hidden');
          }
        } else {
          pillEl.classList.add('hidden');
        }

        const hideBlindMaterial =
          appMode === 'blindfold' && blindfoldCtrl && blindfoldCtrl.isMaterialHidden();
        if (hideBlindMaterial) {
          capEl.innerHTML = '';
          badgeEl.style.display = 'none';
        } else {
          const advPieces = isWhite ? mat.capturedByWhite : mat.capturedByBlack;
          const iconColor = isWhite ? 'b' : 'w';
          capEl.innerHTML = advPieces
            .map((type) => `<span class="captured-icon">${ChessApp.getPieceSVG(iconColor, type)}</span>`)
            .join('');

          const netDiff = isWhite ? mat.diff : -mat.diff;
          if (netDiff > 0) {
            badgeEl.textContent = `+${netDiff}`;
            badgeEl.style.display = 'inline-block';
          } else {
            badgeEl.style.display = 'none';
          }
        }
      };

      configureBar(topColor, topPlayerBar, topSwatch, topName, topTurnPill, topCaptured, topMatBadge);
      configureBar(
        bottomColor,
        bottomPlayerBar,
        bottomSwatch,
        bottomName,
        bottomTurnPill,
        bottomCaptured,
        bottomMatBadge
      );
    }

    function renderStatusCard() {
      if (appMode === 'blindfold' && blindfoldCtrl) {
        openingDetectedTag.classList.add('hidden');
        const info = blindfoldCtrl.getStatusSummary();
        statusTitle.textContent = info.title;
        statusDetail.textContent = info.detail;
        statusBadge.textContent = info.badge;
        statusBadge.className = 'status-badge';
        return;
      }

      if (appMode === 'insights') {
        openingDetectedTag.classList.add('hidden');
        statusTitle.textContent = 'Player Insights';
        statusDetail.textContent = 'Game Performance & Mistake Analyzer';
        statusBadge.textContent = 'Insights';
        statusBadge.className = 'status-badge';
        return;
      }

      if (appMode === 'custom' && customSubTab === 'build') {
        openingDetectedTag.classList.add('hidden');
        statusTitle.textContent = 'Build Custom Bot';
        statusDetail.textContent = 'Create a bot from Lichess, Chess.com, or PGN';
        statusBadge.textContent = 'Builder';
        statusBadge.className = 'status-badge';
        return;
      }

      const status = engine.getGameStatus();

      if (appMode === 'puzzle') {
        openingDetectedTag.classList.add('hidden');
        statusTitle.textContent = 'Puzzle Mode';
        statusDetail.textContent = activePuzzle
          ? `${status.title} • Rating ${activePuzzle.rating || '—'}`
          : status.title;
        statusBadge.textContent = engine.turn === 'w' ? 'White' : 'Black';
        statusBadge.className = 'status-badge';
        return;
      }

      if (appMode === 'study') {
        openingDetectedTag.classList.add('hidden');
        if (studyView === 'hub') {
          statusTitle.textContent = 'My Studies';
          statusDetail.textContent = 'Select a study to open on the board';
          statusBadge.textContent = 'Studies';
          statusBadge.className = 'status-badge';
        } else {
          const st = studyManager.getActiveStudy();
          const ch = studyManager.getActiveChapter();
          statusTitle.textContent = st ? st.title : 'Study Mode';
          statusDetail.textContent = ch
            ? `${ch.name} • ${engine.turn === 'w' ? 'White' : 'Black'}'s turn`
            : status.detail;
          statusBadge.textContent = status.isGameOver
            ? status.outcome === 'checkmate' ? 'Mate' : 'Draw'
            : status.inCheck
            ? 'Check'
            : engine.turn === 'w'
            ? 'White'
            : 'Black';
          statusBadge.className = `status-badge${status.isGameOver ? ' badge-over' : status.inCheck ? ' badge-check' : ''}`;
        }
        return;
      }

      if (appMode === 'guess-elo') {
        if (activeGuessGame && (guessRevealed || guessHintsUsed.opening)) {
          const ecoPart = activeGuessGame.eco ? `[${activeGuessGame.eco}] ` : '';
          const openLabel = activeGuessGame.opening || 'Standard Opening';
          openingDetectedTag.textContent = `${ecoPart}${openLabel}`;
          openingDetectedTag.classList.remove('hidden');
        } else {
          openingDetectedTag.classList.add('hidden');
        }
        const totalPlies = Math.max(0, engine.timeline.length - 1);
        statusTitle.textContent = guessLoading
          ? 'Finding a Random Game…'
          : guessRevealed
          ? 'Ratings Revealed'
          : 'Guess the Elo';
        if (activeGuessGame) {
          const speedLabel = ChessApp.GuessElo
            ? ChessApp.GuessElo.formatTimeClass(activeGuessGame.timeClass).replace(/^[^\s]+\s+/, '')
            : activeGuessGame.timeClass;
          statusDetail.textContent = `Move ${engine.currentIndex} of ${totalPlies} • ${activeGuessGame.platformLabel} ${speedLabel}`;
        } else {
          statusDetail.textContent = guessLoading
            ? 'Loading game pool…'
            : 'Pick filters & load a game';
        }
        statusBadge.textContent = guessLoading ? 'Loading' : guessRevealed ? 'Revealed' : 'Guessing';
        statusBadge.className = `status-badge${guessRevealed ? ' badge-over' : ''}`;
        return;
      }

      if (appMode === 'review') {
        openingDetectedTag.classList.add('hidden');
        if (reviewRetryState) {
          statusTitle.textContent = 'Retry Mistake';
          statusDetail.textContent = `Find a better move for ${reviewRetryState.color === 'w' ? 'White' : 'Black'}`;
          statusBadge.textContent = reviewRetryState.color === 'w' ? 'White' : 'Black';
          statusBadge.className = 'status-badge';
        } else if (reviewRunning) {
          statusTitle.textContent = 'Analyzing Game…';
          statusDetail.textContent = 'Evaluating moves with Stockfish';
          statusBadge.textContent = 'Analyzing';
          statusBadge.className = 'status-badge';
        } else {
          statusTitle.textContent = 'Game Review';
          statusDetail.textContent = reviewExploring
            ? `Exploring line • ${engine.turn === 'w' ? 'White' : 'Black'}'s turn`
            : `Move ${engine.currentIndex} of ${Math.max(0, engine.timeline.length - 1)}`;
          statusBadge.textContent = 'Review';
          statusBadge.className = 'status-badge';
        }
        return;
      }

      if (appMode === 'course') {
        openingDetectedTag.classList.add('hidden');
        const ch = getActiveChapter();
        statusTitle.textContent = ch ? (ch.title || ch.name || 'Course Mode') : 'Course Mode';
        statusDetail.textContent =
          courseSubMode === 'drill'
            ? courseDrillDone
              ? 'Chapter drill complete!'
              : `Drill • Play ${courseDrillSide === 'both' ? 'both sides' : courseDrillSide === 'w' ? 'White' : 'Black'}`
            : `Reading • Move ${engine.currentIndex}`;
        statusBadge.textContent = courseSubMode === 'drill' ? 'Drill' : 'Read';
        statusBadge.className = 'status-badge';
        return;
      }

      const detected = detectCurrentOpening();
      if (detected) {
        const suffix =
          detected.variation && detected.variation !== 'Main Line' ? `: ${detected.variation}` : '';
        openingDetectedTag.textContent = `[${detected.eco}] ${detected.family}${suffix}`;
        openingDetectedTag.classList.remove('hidden');
      } else {
        openingDetectedTag.classList.add('hidden');
      }

      if (appMode === 'maia' && !maiaClient.isReady()) {
        statusTitle.textContent = 'Maia 2 Not Downloaded';
        statusDetail.textContent = 'Download Maia (~40.6 MB) in the panel to start playing';
        statusBadge.textContent = 'Setup';
        statusBadge.className = 'status-badge';
        return;
      }

      if (appMode === 'custom' && isCustomBotUsingMaia(getActiveCustomBot()) && !maiaClient.isReady()) {
        const activeCustom = getActiveCustomBot();
        statusTitle.textContent = 'Maia 2 Not Downloaded';
        statusDetail.textContent = `Download Maia (~40.6 MB) in the panel to play vs ${activeCustom ? activeCustom.name : 'this bot'}`;
        statusBadge.textContent = 'Setup';
        statusBadge.className = 'status-badge';
        return;
      }

      if (isBotMatchMode() && !status.isGameOver && isBotThinking && engine.turn === botColor) {
        const cBot = getActiveCustomBot();
        const botName =
          appMode === 'custom' && cBot
            ? cBot.name
            : appMode === 'maia'
            ? `Maia 2 (~${maiaElo})`
            : `Stockfish (Level ${botLevel})`;
        statusTitle.textContent = `${botName} is thinking…`;
        statusDetail.textContent = `Move ${engine.fullMoves}`;
        statusBadge.textContent = 'Bot';
        statusBadge.className = 'status-badge';
        return;
      }

      if (appMode === 'analyze') {
        statusTitle.textContent = status.isGameOver
          ? status.title
          : status.inCheck
          ? 'Check!'
          : 'Analysis Board';
        statusDetail.textContent = status.isGameOver
          ? status.detail
          : `${engine.turn === 'w' ? 'White' : 'Black'}'s turn • ${status.detail}`;
      } else if (isBotMatchMode() && !status.isGameOver) {
        statusTitle.textContent = status.inCheck ? 'Check! Your Turn' : 'Your Turn';
        statusDetail.textContent =
          appMode === 'custom' && lastCustomBotNote
            ? lastCustomBotNote
            : status.detail;
      } else {
        statusTitle.textContent = status.title;
        statusDetail.textContent =
          appMode === 'custom' && lastCustomBotNote && !status.isGameOver
            ? lastCustomBotNote
            : status.detail;
      }

      if (status.isGameOver) {
        statusBadge.textContent = status.outcome === 'checkmate' ? 'Mate' : 'Draw';
        statusBadge.className = 'status-badge badge-over';
      } else if (status.inCheck) {
        statusBadge.textContent = 'Check';
        statusBadge.className = 'status-badge badge-check';
      } else {
        statusBadge.textContent = engine.turn === 'w' ? 'White' : 'Black';
        statusBadge.className = 'status-badge';
      }
    }

    function renderMoveList() {
      if (movesPane && movesPane.classList.contains('hidden')) return;
      if (movesPane && movesPane.classList.contains('moves-nav-only')) return;
      const moves = engine.getMoveHistory();
      if (moves.length === 0) {
        moveListContainer.innerHTML = `
          <div class="move-empty">
            <div>No moves played yet.</div>
            <div>${
              appMode === 'play'
                ? 'Choose level & opening above, then play!'
                : appMode === 'custom'
                ? 'Play vs your cloned friend or create a new bot!'
                : appMode === 'puzzle'
                ? 'Find the winning tactic on the board!'
                : 'Click or drag any piece to analyze.'
            }</div>
          </div>
        `;
        return;
      }

      const startSnap = engine.timeline[0];
      let moveNum = startSnap.fullMoves;
      const rows = [];
      let i = 0;

      if (moves[0].color === 'b') {
        rows.push({
          num: moveNum,
          white: null,
          black: { san: moves[0].san, index: 1 }
        });
        moveNum++;
        i = 1;
      }

      while (i < moves.length) {
        const wMove = moves[i];
        const bMove = i + 1 < moves.length ? moves[i + 1] : null;
        rows.push({
          num: moveNum,
          white: { san: wMove.san, index: i + 1 },
          black: bMove ? { san: bMove.san, index: i + 2 } : null
        });
        moveNum++;
        i += 2;
      }

      const wrapper = document.createElement('div');
      wrapper.className = 'move-rows';

      for (const r of rows) {
        const rowEl = document.createElement('div');
        rowEl.className = 'move-row';

        const numSpan = document.createElement('span');
        numSpan.className = 'move-num';
        numSpan.textContent = `${r.num}.`;
        rowEl.appendChild(numSpan);

        if (r.white) {
          const wBtn = document.createElement('button');
          wBtn.type = 'button';
          wBtn.className = `move-ply-btn${engine.currentIndex === r.white.index ? ' active-ply' : ''}`;
          wBtn.textContent = r.white.san;
          if (!reviewExploring && appMode === 'review' && activeReviewResult && activeReviewResult.moveReviews[r.white.index - 1]) {
            const rev = activeReviewResult.moveReviews[r.white.index - 1];
            const meta = ChessApp.GameReview.CLASSIFICATIONS[rev.classification];
            if (meta && ['brilliant', 'great', 'inaccuracy', 'mistake', 'miss', 'blunder'].includes(rev.classification)) {
              const badge = document.createElement('span');
              badge.className = 'move-ply-badge';
              badge.style.background = meta.color;
              badge.textContent = meta.symbol;
              wBtn.appendChild(badge);
            }
          }
          wBtn.addEventListener('click', () => {
            if (appMode !== 'analyze' && appMode !== 'review' && appMode !== 'guess-elo') return;
            if (appMode === 'guess-elo') stopGuessAutoplay();
            exitReviewRetryIfNeeded();
            engine.goToMove(r.white.index);
            boardUI.clearSelection();
            syncAllUI();
          });
          rowEl.appendChild(wBtn);
        } else {
          const dots = document.createElement('span');
          dots.className = 'move-num';
          dots.textContent = '...';
          rowEl.appendChild(dots);
        }

        if (r.black) {
          const bBtn = document.createElement('button');
          bBtn.type = 'button';
          bBtn.className = `move-ply-btn${engine.currentIndex === r.black.index ? ' active-ply' : ''}`;
          bBtn.textContent = r.black.san;
          if (!reviewExploring && appMode === 'review' && activeReviewResult && activeReviewResult.moveReviews[r.black.index - 1]) {
            const rev = activeReviewResult.moveReviews[r.black.index - 1];
            const meta = ChessApp.GameReview.CLASSIFICATIONS[rev.classification];
            if (meta && ['brilliant', 'great', 'inaccuracy', 'mistake', 'miss', 'blunder'].includes(rev.classification)) {
              const badge = document.createElement('span');
              badge.className = 'move-ply-badge';
              badge.style.background = meta.color;
              badge.textContent = meta.symbol;
              bBtn.appendChild(badge);
            }
          }
          bBtn.addEventListener('click', () => {
            if (appMode !== 'analyze' && appMode !== 'review' && appMode !== 'guess-elo') return;
            if (appMode === 'guess-elo') stopGuessAutoplay();
            exitReviewRetryIfNeeded();
            engine.goToMove(r.black.index);
            boardUI.clearSelection();
            syncAllUI();
          });
          rowEl.appendChild(bBtn);
        } else {
          rowEl.appendChild(document.createElement('span'));
        }

        wrapper.appendChild(rowEl);
      }

      moveListContainer.innerHTML = '';
      moveListContainer.appendChild(wrapper);

      const activeBtn = moveListContainer.querySelector('.active-ply');
      if (activeBtn) {
        const cRect = moveListContainer.getBoundingClientRect();
        const bRect = activeBtn.getBoundingClientRect();
        if (bRect.top < cRect.top) {
          moveListContainer.scrollTop -= cRect.top - bRect.top + 4;
        } else if (bRect.bottom > cRect.bottom) {
          moveListContainer.scrollTop += bRect.bottom - cRect.bottom + 4;
        }
      }
    }

    function updateControlsState() {
      const atStart = engine.currentIndex === 0;
      const atEnd = engine.currentIndex === engine.timeline.length - 1;

      btnFirst.disabled = atStart;
      btnPrev.disabled = atStart;
      btnNext.disabled = atEnd;
      btnLast.disabled = atEnd;

      if (isBotMatchMode()) {
        const hasPlayerMove = engine.getMoveHistory().some((m) => m.color === playerColor);
        btnUndo.disabled = atStart || !hasPlayerMove;
      } else {
        btnUndo.disabled = atStart;
      }

      if (fenPane && !fenPane.classList.contains('hidden')) {
        fenInput.value = engine.getFEN();
        pgnInput.value = engine.exportPGN();
      }
      updateClearArrowsButton();
    }

    function updateClearArrowsButton() {
      const hasNotes = boardUI.highlightedSquares.size > 0 || boardUI.arrows.length > 0;
      btnClearArrows.disabled = !hasNotes;
    }

    function applyUciMoveFromBot(uciStr) {
      if (!uciStr || uciStr.length < 4) return;
      const from = uciStr.slice(0, 2);
      const to = uciStr.slice(2, 4);
      const promotion = uciStr.length > 4 ? uciStr[4] : null;
      const move = engine.makeMove({ from, to, promotion });
      if (move) {
        sound.playForMove(move, engine.getGameStatus());
      }
    }

    function syncEngineTasks() {
      if (appMode === 'blindfold') {
        boardUI.setEngineArrow(null);
        evalBarEl.classList.add('hidden');
        if (blindfoldCtrl) blindfoldCtrl.syncEngineTasks();
        return;
      }
      if (appMode === 'guess-elo') {
        cancelAllBotSearches();
        boardUI.setEngineArrow(null);
        evalBarEl.classList.add('hidden');
        return;
      }
      const status = engine.getGameStatus();
      const currentFen = engine.getFEN();
      const currentTurn = engine.turn;
      if (appMode === 'course') {
        if (courseSubMode !== 'drill' || courseDrillDone) {
          boardUI.setAllowedColors({ w: false, b: false });
        } else {
          const turn = engine.turn;
          const allow = courseDrillSide === 'both' || courseDrillSide === turn;
          boardUI.setAllowedColors({
            w: allow && turn === 'w',
            b: allow && turn === 'b'
          });
        }
        return;
      }

      const atLatest = engine.currentIndex === engine.timeline.length - 1;

      if (status.isGameOver) {
        cancelAllBotSearches();
        latestEvalData = {
          terminal: true,
          winner: status.winner,
          detail: status.detail,
          fen: currentFen
        };
        renderEvalUI(latestEvalData);
        updateBoardInteractivity();
        renderPlayerBars();
        renderStatusCard();
        return;
      }

      // 1. Standard Play vs Stockfish (Levels 1??)
      if (appMode === 'play') {
        boardUI.setEngineArrow(null);
        evalBarEl.classList.add('hidden');

        if (atLatest && currentTurn === botColor) {
          isBotThinking = true;
          updateBoardInteractivity();
          renderPlayerBars();
          renderStatusCard();

          const sendNewGameFlag = isFreshBotGame;
          isFreshBotGame = false;

          stockfish.requestBotMove({
            fen: currentFen,
            turn: currentTurn,
            level: botLevel,
            isNewGame: sendNewGameFlag,
            onBestMove: (bestMoveUci) => {
              if (
                appMode !== 'play' ||
                engine.getFEN() !== currentFen ||
                engine.currentIndex !== engine.timeline.length - 1 ||
                engine.turn !== botColor
              ) {
                return;
              }
              isBotThinking = false;
              applyUciMoveFromBot(bestMoveUci);
              syncAllUI();
            },
            onError: (err) => {
              if (appMode !== 'play') return;
              isBotThinking = false;
              showFeedback((err && err.message) || 'Stockfish failed to compute a move.', true);
              syncAllUI();
            }
          });
        } else {
          cancelAllBotSearches();
        }
        return;
      }

      // 1b. Play vs Maia (Human-like ONNX Neural Net)
      if (appMode === 'maia') {
        boardUI.setEngineArrow(null);
        evalBarEl.classList.add('hidden');

        if (atLatest && currentTurn === botColor && maiaClient.isReady()) {
          isBotThinking = true;
          updateBoardInteractivity();
          renderPlayerBars();
          renderStatusCard();

          maiaClient.requestMove({
            fen: currentFen,
            maiaElo,
            opponentElo: maiaElo,
            onBestMove: (bestMoveUci) => {
              if (
                appMode !== 'maia' ||
                engine.getFEN() !== currentFen ||
                engine.currentIndex !== engine.timeline.length - 1 ||
                engine.turn !== botColor
              ) {
                return;
              }
              isBotThinking = false;
              applyUciMoveFromBot(bestMoveUci);
              syncAllUI();
            },
            onError: (err) => {
              if (appMode !== 'maia') return;
              isBotThinking = false;
              showFeedback((err && err.message) || 'Maia failed to compute a move.', true);
              syncAllUI();
            }
          });
        } else {
          cancelAllBotSearches();
        }
        return;
      }

      // 2. Play vs Cloned Friend / Custom Style Bot
      if (appMode === 'custom') {
        boardUI.setEngineArrow(null);
        evalBarEl.classList.add('hidden');

        // Don't start bot move while user is in the Create Bot form
        if (customSubTab === 'build') {
          cancelAllBotSearches();
          return;
        }

        const cBot = getActiveCustomBot();
        if (cBot && atLatest && currentTurn === botColor) {
          const useMaiaHybrid = isCustomBotUsingMaia(cBot);
          if (useMaiaHybrid && !maiaClient.isReady()) {
            cancelAllBotSearches();
            return;
          }

          isBotThinking = true;
          updateBoardInteractivity();
          renderPlayerBars();
          renderStatusCard();

          // Phase A: Check personal opening repertoire book first!
          const bookChoice = BotCreator.pickBookMove(cBot, engine);
          if (bookChoice) {
            stockfish.stop();
            if (bookMoveTimer) clearTimeout(bookMoveTimer);
            const bookDelay = humanPacingEnabled
              ? BotCreator.computeBookMoveDelayMs(cBot, bookChoice)
              : 240;
            bookMoveTimer = setTimeout(() => {
              bookMoveTimer = null;
              isBotThinking = false;
              if (
                appMode !== 'custom' ||
                customSubTab !== 'play' ||
                engine.getFEN() !== currentFen ||
                engine.turn !== botColor
              ) {
                return;
              }
              if (bookChoice.isPreferredLine && bookChoice.bookCount === 0) {
                lastCustomBotNote = `📚 Preferred opening: ${bookChoice.prefLabel} (${bookChoice.san})`;
              } else if (bookChoice.isPreferredLine) {
                lastCustomBotNote = `📚 ${cBot.name}'s preferred book (${bookChoice.san}, ${bookChoice.bookCount}×)`;
              } else {
                lastCustomBotNote = `📚 ${cBot.name}'s book (${bookChoice.san}, played ${bookChoice.bookCount}×)`;
              }
              applyUciMoveFromBot(bookChoice.uci);
              syncAllUI();
            }, bookDelay);
            return;
          }

          // Phase B: Out of book • Style-Biased Stockfish MultiPV (+ optional Maia 2) + Critical-Position Pacing!
          const sendNewGameFlag = isFreshBotGame;
          isFreshBotGame = false;
          const searchStartedAt = Date.now();
          const searchSeq = ++customSearchSeq;
          const curOpening = detectCurrentOpening();
          const firstMoveSan =
            engine.timeline[1] && engine.timeline[1].move ? engine.timeline[1].move.san : null;
          const effectiveBot = BotCreator.resolveEffectiveStyleBot(
            cBot,
            curOpening ? curOpening.family : null,
            firstMoveSan,
            curOpening ? curOpening.variation : ''
          );

          const maiaPromise = useMaiaHybrid
            ? maiaClient.predictDistribution(currentFen, effectiveBot.elo, effectiveBot.elo)
            : Promise.resolve(null);

          const stockfishPromise = new Promise((resolve) => {
            stockfish.requestStyleBotCandidates({
              fen: currentFen,
              turn: currentTurn,
              elo: effectiveBot.elo,
              speed: customThinkSpeed,
              contempt: BotCreator.getStockfishContempt(effectiveBot),
              isNewGame: sendNewGameFlag,
              onComplete: (bestMoveUci, candidates) => resolve({ bestMoveUci, candidates })
            });
          });

          Promise.all([stockfishPromise, maiaPromise]).then(([sfRes, maiaProbs]) => {
            const bestMoveUci = sfRes && sfRes.bestMoveUci;
            const candidates = (sfRes && sfRes.candidates) || [];
            if (
              searchSeq !== customSearchSeq ||
              appMode !== 'custom' ||
              customSubTab !== 'play' ||
              engine.getFEN() !== currentFen ||
              engine.currentIndex !== engine.timeline.length - 1 ||
              engine.turn !== botColor
            ) {
              return;
            }

            const crit = BotCreator.detectCriticalPosition(
              effectiveBot,
              candidates,
              lastCustomBotEvalCp,
              engine
            );
            if (typeof crit.topCp === 'number') {
              lastCustomBotEvalCp = crit.topCp;
            }

            const chosen = BotCreator.pickStyleBiasedCandidate(
              effectiveBot,
              currentFen,
              bestMoveUci,
              candidates,
              curOpening ? curOpening.family : null,
              firstMoveSan,
              maiaProbs
            );

            const elapsed = Date.now() - searchStartedAt;
            const extraDelay = humanPacingEnabled
              ? Math.max(0, crit.targetDelayMs - elapsed)
              : 0;

            const commitBotMove = () => {
              bookMoveTimer = null;
              isBotThinking = false;
              if (
                searchSeq !== customSearchSeq ||
                appMode !== 'custom' ||
                customSubTab !== 'play' ||
                engine.getFEN() !== currentFen ||
                engine.currentIndex !== engine.timeline.length - 1 ||
                engine.turn !== botColor
              ) {
                return;
              }
              lastCustomBotNote = crit.isCritical && humanPacingEnabled
                ? `• Critical position (${crit.reason})`
                : '';
              applyUciMoveFromBot(chosen.uci || bestMoveUci);
              syncAllUI();
            };

            if (extraDelay > 0) {
              if (crit.isCritical) {
                statusTitle.textContent = `${cBot.name} is thinking deeply…`;
                statusDetail.textContent = `• Critical: ${crit.reason}`;
              }
              if (bookMoveTimer) clearTimeout(bookMoveTimer);
              bookMoveTimer = setTimeout(commitBotMove, extraDelay);
            } else {
              commitBotMove();
            }
          }).catch((err) => {
            if (searchSeq !== customSearchSeq) return;
            isBotThinking = false;
            showFeedback((err && err.message) || 'Bot engine error.', true);
            syncAllUI();
          });
        } else {
          cancelAllBotSearches();
        }
        return;
      }

      // 2b. Puzzle / Course / Insights / inactive Study Engine: Stop background Stockfish & Cloud Eval
      if (
        appMode === 'puzzle' ||
        appMode === 'course' ||
        appMode === 'insights' ||
        (appMode === 'study' && (studyView !== 'workspace' || !studyEngineEnabled))
      ) {
        if (cloudEvalAbortController) {
          cloudEvalAbortController.abort();
          cloudEvalAbortController = null;
        }
        stockfish.stop();
        evalBarEl.classList.add('hidden');
        boardUI.setEngineArrow(null);
        return;
      }

      // 2c. Game Review Mode: Sync eval bar, board move badge, coach card & live exploration
      if (appMode === 'review') {
        syncReviewStepUI();
        if (reviewExploring && !reviewRetryState) {
          if (status.isGameOver) {
            renderEvalUI({ terminal: true, winner: status.winner, detail: status.detail, fen: currentFen });
            return;
          }
          stockfish.requestAnalysis({
            fen: currentFen,
            turn: currentTurn,
            depth: 16,
            multipv: 1,
            onEval: (info) => {
              if (appMode !== 'review' || !reviewExploring || engine.getFEN() !== currentFen) return;
              reviewExploreEval = Object.assign({}, info, { fen: currentFen });
              renderEvalUI(reviewExploreEval);
              updateReviewExploreCoachUI(reviewExploreEval);
            }
          });
        }
        return;
      }

      // 3. Analyze Mode: On mobile initial boot, stay in lightweight standby until first move/tap
      isBotThinking = false;
      if (cloudEvalAbortController) {
        cloudEvalAbortController.abort();
        cloudEvalAbortController = null;
      }

      if (appMode === 'analyze' && !stockfishBootAllowed && engine.timeline.length <= 1) {
        analysisDepthLabel.textContent = 'SF 17 NNUE • Ready on move';
        setPvPlaceholder('Play a move or tap here to start Stockfish 17.1 analysis.');
        boardUI.setEngineArrow(null);
        return;
      }

      const legalCount = Math.max(1, engine.getLegalMoves().length);
      const neededLines = Math.min(analysisMultiPv, legalCount);
      const cloudCacheKey = `${currentFen}|${analysisMultiPv}`;

      if (cloudEvalEnabled && cloudEvalCache.has(cloudCacheKey)) {
        const cached = cloudEvalCache.get(cloudCacheKey);
        if (cached && Array.isArray(cached.lines) && cached.lines.length >= neededLines) {
          stockfish.stop();
          latestEvalData = cached;
          renderEvalUI(latestEvalData);
          return;
        }
      }

      if (!latestEvalData || latestEvalData.fen !== currentFen) {
        analysisDepthLabel.textContent = 'SF 17 NNUE • Calculating…';
        setPvPlaceholder('Calculating best lines…');
        boardUI.setEngineArrow(null);
      }

      if (cloudEvalEnabled && typeof fetch === 'function' && Date.now() >= cloudEvalRateLimitedUntil) {
        clearTimeout(cloudEvalDebounceTimer);
        cloudEvalDebounceTimer = setTimeout(() => {
          cloudEvalDebounceTimer = null;
          if (
            (appMode !== 'analyze' && !(appMode === 'study' && studyView === 'workspace' && studyEngineEnabled)) ||
            !cloudEvalEnabled ||
            engine.getFEN() !== currentFen
          ) {
            return;
          }
          const ac = new AbortController();
          cloudEvalAbortController = ac;
          fetchLichessCloudEval(currentFen, analysisMultiPv, ac.signal)
            .then((cloudRes) => {
              if (!cloudRes || ac.signal.aborted) return;
              if (cloudEvalCache.size >= 200) {
                const firstKey = cloudEvalCache.keys().next().value;
                if (firstKey !== undefined) cloudEvalCache.delete(firstKey);
              }
              cloudEvalCache.set(cloudCacheKey, cloudRes);

              const inAnalyzeOrActiveStudy =
                appMode === 'analyze' ||
                (appMode === 'study' && studyView === 'workspace' && studyEngineEnabled);
              if (
                inAnalyzeOrActiveStudy &&
                cloudEvalEnabled &&
                engine.getFEN() === currentFen &&
                cloudRes.lines.length >= neededLines
              ) {
                stockfish.stop();
                latestEvalData = cloudRes;
                renderEvalUI(latestEvalData);
              }
            })
            .catch(() => {});
        }, 250);
      }

      stockfish.requestAnalysis({
        fen: currentFen,
        turn: currentTurn,
        // Study mode: configurable depth + time cap (whichever first), max 2 lines
        depth: appMode === 'study' ? studyDepth : analysisDepth,
        infinite: appMode === 'study' ? false : analysisDepth === 0,
        movetime: appMode === 'study' && studyMoveTime > 0 ? studyMoveTime : null,
        multipv: appMode === 'study' ? Math.min(analysisMultiPv, 2) : analysisMultiPv,
        onEval: (info, lines) => {
          if ((appMode !== 'analyze' && appMode !== 'study') || engine.getFEN() !== currentFen) return;
          if (latestEvalData && latestEvalData.fen === currentFen && latestEvalData.source === 'cloud') {
            return;
          }
          latestEvalData = Object.assign({}, info, {
            fen: currentFen,
            lines: Array.isArray(lines) && lines.length > 0 ? lines : [info]
          });
          if (!evalRenderRafId) {
            evalRenderRafId = requestAnimationFrame(() => {
              evalRenderRafId = null;
              if ((appMode === 'analyze' || appMode === 'study') && latestEvalData && latestEvalData.fen === engine.getFEN()) {
                renderEvalUI(latestEvalData);
              }
            });
          }
        }
      });
    }

    async function fetchLichessCloudEval(fen, multiPv, signal) {
      const reqAbort = new AbortController();
      const timeoutId = setTimeout(() => reqAbort.abort(), 10000);
      const onOuterAbort = () => reqAbort.abort();
      if (signal) signal.addEventListener('abort', onOuterAbort, { once: true });
      try {
        const url = `https://lichess.org/api/cloud-eval?fen=${encodeURIComponent(fen)}&multiPv=${multiPv}`;
        const resp = await fetch(url, { signal: reqAbort.signal });
        if (resp.status === 429) {
          cloudEvalRateLimitedUntil = Date.now() + 60000;
          return null;
        }
        if (!resp.ok) return null;
        const data = await resp.json();
        if (!data || !Array.isArray(data.pvs) || data.pvs.length === 0) return null;

        const depth = typeof data.depth === 'number' ? data.depth : 0;
        const lines = data.pvs
          .map((pv, idx) => {
            const pvUci = typeof pv.moves === 'string' ? pv.moves.trim().split(/\s+/).filter(Boolean) : [];
            if (!pvUci.length) return null;
            return {
              depth,
              multipv: idx + 1,
              whiteCp: typeof pv.cp === 'number' ? pv.cp : null,
              whiteMate: typeof pv.mate === 'number' ? pv.mate : null,
              bestMoveUci: pvUci[0] || null,
              pvUci
            };
          })
          .filter(Boolean);

        if (!lines.length) return null;
        const primary = lines[0];
        return {
          source: 'cloud',
          fen,
          depth,
          whiteCp: primary.whiteCp,
          whiteMate: primary.whiteMate,
          bestMoveUci: primary.bestMoveUci,
          pvUci: primary.pvUci,
          lines
        };
      } catch (_) {
        return null;
      } finally {
        clearTimeout(timeoutId);
        if (signal) signal.removeEventListener('abort', onOuterAbort);
      }
    }

    function syncAllUI() {
      syncModeVisibility();
      updateBoardInteractivity();
      boardUI.render();

      const currentFen = engine.getFEN();
      let displayEval = null;
      if (latestEvalData) {
        if (latestEvalData.fen === currentFen) {
          displayEval = latestEvalData;
        } else if (!latestEvalData.terminal) {
          displayEval = {
            whiteCp: latestEvalData.whiteCp,
            whiteMate: latestEvalData.whiteMate,
            stale: true
          };
        }
      }
      renderEvalUI(displayEval);
      renderPlayerBars();
      renderStatusCard();
      renderMoveList();
      updateControlsState();
      syncEngineTasks();
      if (appMode === 'analyze' && analyzeSubTab === 'explorer' && openingExplorer) {
        openingExplorer.update(engine.getFEN());
      }
    }

    function setAppMode(newMode) {
      if (
        newMode !== 'analyze' &&
        newMode !== 'play' &&
        newMode !== 'maia' &&
        newMode !== 'custom' &&
        newMode !== 'puzzle' &&
        newMode !== 'course' &&
        newMode !== 'study' &&
        newMode !== 'insights' &&
        newMode !== 'review' &&
        newMode !== 'guess-elo' &&
        newMode !== 'blindfold'
      ) {
        return;
      }
      if (appMode === 'blindfold' && newMode !== 'blindfold' && blindfoldCtrl) {
        if (blindfoldBookTimer) {
          clearTimeout(blindfoldBookTimer);
          blindfoldBookTimer = null;
        }
        blindfoldCtrl.deactivate();
      }
      if (appMode === 'review' && newMode !== 'review') {
        reviewCancelled = true;
        clearTimeout(reviewProgressHideTimer);
        exitReviewRetryIfNeeded();
        exitReviewExploration(false);
        boardUI.setMoveBadge(null);
      }
      if (appMode === 'insights' && newMode !== 'insights' && typeof ChessApp._cancelInsightsWork === 'function') {
        ChessApp._cancelInsightsWork();
      }
      if (appMode === 'course' && newMode !== 'course' && courseDrillTimer) {
        clearTimeout(courseDrillTimer);
        courseDrillTimer = null;
      }
      if (appMode === 'analyze' && newMode !== 'analyze' && openingExplorer && typeof openingExplorer.cancel === 'function') {
        openingExplorer.cancel();
      }
      if (cloudEvalAbortController) {
        cloudEvalAbortController.abort();
        cloudEvalAbortController = null;
      }
      if (appMode === 'guess-elo' && newMode !== 'guess-elo') {
        stopGuessAutoplay();
        if (guessEloProvider) guessEloProvider.cancelPending();
      }
      appMode = newMode;
      if (newMode !== 'analyze') {
        stockfishBootAllowed = true;
      }
      if (document.documentElement) {
        document.documentElement.dataset.appMode = newMode;
      }
      global.dispatchEvent(new CustomEvent('chessapp:modechange', { detail: { mode: newMode } }));
      lastCustomBotNote = '';
      cancelAllBotSearches();
      if (newMode !== 'puzzle') {
        stopPuzzleRushTimer();
        puzzleRushActive = false;
      }
      // Lazy-load large mode-specific data catalogs on demand
      if (newMode === 'puzzle' && ChessApp.ensurePuzzlesData && !Array.isArray(ChessApp.PUZZLES_CATALOG)) {
        ChessApp.ensurePuzzlesData().then(() => {
          if (appMode === 'puzzle') {
            populatePuzzleThemes();
            loadNextPuzzle();
          }
        }).catch(() => {});
      }
      if (newMode === 'blindfold' && ChessApp.ensurePuzzlesData && !Array.isArray(ChessApp.PUZZLES_CATALOG)) {
        ChessApp.ensurePuzzlesData().catch(() => {});
      }
      if ((newMode === 'play' || newMode === 'review' || newMode === 'insights' || newMode === 'blindfold') && ChessApp.ensureOpeningsData && !Array.isArray(ChessApp.OPENINGS_CATALOG)) {
        ChessApp.ensureOpeningsData().then(() => refreshOpeningsCatalog()).catch(() => {});
      }

      if (newMode === 'maia') {
        refreshMaiaPanelState();
      } else if (newMode === 'custom') {
        refreshCustomBotEngineUI(getActiveCustomBot());
      } else if (newMode === 'blindfold') {
        boardUI.setEngineArrow(null);
        boardUI.clearAnnotations();
        if (blindfoldCtrl) blindfoldCtrl.activate();
        return;
      } else if (newMode === 'guess-elo') {
        boardUI.setEngineArrow(null);
        boardUI.clearAnnotations();
        boardUI.setOrientation('w');
        updateGuessStatsUI();
        updateGuessChallengeBarUI();
        const ensurePool = ChessApp.ensureGuessEloData ? ChessApp.ensureGuessEloData() : Promise.resolve();
        if (!activeGuessGame) {
          syncAllUI();
          ensurePool.then(() => {
            if (appMode === 'guess-elo' && !activeGuessGame) loadNextGuessGame();
          }).catch(() => {});
          return;
        }
        // Reload activeGuessGame moves into shared engine so returning never replays another mode's game
        if (activeGuessGame.moves) {
          engine.loadPGN(activeGuessGame.moves);
          engine.goToStart();
        }
        syncAllUI();
        return;
      }

      if (isBotMatchMode()) {
        boardUI.setEngineArrow(null);
        engine.goToEnd();
      } else if (newMode === 'puzzle') {
        boardUI.setEngineArrow(null);
        boardUI.clearAnnotations();
        populatePuzzleThemes();
        updatePuzzleDiffUI();
        updatePuzzleSubModeUI();
        updatePuzzleStatsUI();
        if (!activePuzzle) {
          loadNextPuzzle();
          return;
        }
        loadPuzzle(activePuzzle);
        return;
      } else if (newMode === 'course') {
        boardUI.setEngineArrow(null);
        boardUI.clearAnnotations();
        initCourseModeView();
        return;
      } else if (newMode === 'study') {
        boardUI.setEngineArrow(null);
        initStudyModeView();
        return;
      }

      boardUI.clearSelection();
      syncAllUI();
    }

    function updateMaiaLevelUI() {
      const info = ChessApp.MAIA_LEVELS.find((l) => l.elo === maiaElo) || { elo: maiaElo, label: 'Human' };
      maiaLevelDesc.textContent = `${info.label} (~${maiaElo} Elo)`;
      document.querySelectorAll('.maia-level-btn').forEach((btn) => {
        btn.classList.toggle('active', parseInt(btn.dataset.maiaElo, 10) === maiaElo);
      });
    }

    async function refreshMaiaPanelState() {
      updateMaiaLevelUI();
      if (maiaClient.isReady()) {
        maiaDownloadBox.classList.add('hidden');
        maiaControlsBox.classList.remove('hidden');
        const mb = ((maiaClient.cachedSizeBytes || 42524714) / (1024 * 1024)).toFixed(1);
        maiaCacheStatus.textContent = `Cached locally (~${mb} MB)`;
        return;
      }

      const cached = await maiaClient.hasCachedModel();
      if (cached && appMode === 'maia') {
        maiaDownloadBox.classList.remove('hidden');
        maiaControlsBox.classList.add('hidden');
        maiaProgressWrap.classList.remove('hidden');
        maiaProgressFill.style.width = '100%';
        maiaDownloadStatus.textContent = 'Loading cached Maia 2 model…';
        btnDownloadMaia.disabled = true;
        try {
          await maiaClient.initFromCache((prog) => {
            maiaDownloadStatus.textContent = prog.message || 'Initializing…';
          });
          maiaDownloadBox.classList.add('hidden');
          maiaControlsBox.classList.remove('hidden');
          const mb = ((maiaClient.cachedSizeBytes || 42524714) / (1024 * 1024)).toFixed(1);
          maiaCacheStatus.textContent = `Cached locally (~${mb} MB)`;
          syncAllUI();
        } catch (err) {
          maiaDownloadStatus.textContent = err.message || 'Failed to load cached model.';
        } finally {
          btnDownloadMaia.disabled = false;
        }
      } else {
        maiaDownloadBox.classList.remove('hidden');
        maiaControlsBox.classList.add('hidden');
        maiaProgressWrap.classList.add('hidden');
        maiaProgressFill.style.width = '0%';
        btnDownloadMaia.disabled = false;
      }
    }

    function notifyGameStarted(opponentLabel, detailLabel = '') {
      botSetupCollapsed = true;
      botActiveSummaryText = `Playing vs ${opponentLabel}`;
      syncModeVisibility();
      if (sound && typeof sound.playGameStart === 'function') {
        sound.playGameStart();
      }
      if (!gameStartToast) return;

      const isWhite = playerColor === 'w';
      const sideLabel = isWhite ? 'White' : 'Black';
      const turnLabel = engine.turn === playerColor ? 'Your turn' : 'Opponent to move';
      const subParts = [`vs ${opponentLabel}`];
      if (detailLabel) subParts.push(detailLabel);
      subParts.push(turnLabel);

      gameStartToast.textContent = '';
      const swatch = document.createElement('div');
      swatch.className = `game-start-toast-swatch ${isWhite ? 'is-white' : 'is-black'}`;
      swatch.textContent = isWhite ? '♔' : '♚';

      const body = document.createElement('div');
      body.className = 'game-start-toast-body';

      const titleEl = document.createElement('div');
      titleEl.className = 'game-start-toast-title';
      titleEl.textContent = `Game Started • Playing as ${sideLabel}`;

      const subEl = document.createElement('div');
      subEl.className = 'game-start-toast-sub';
      subEl.textContent = subParts.join(' • ');

      body.appendChild(titleEl);
      body.appendChild(subEl);
      gameStartToast.appendChild(swatch);
      gameStartToast.appendChild(body);

      if (gameStartToastTimer) {
        clearTimeout(gameStartToastTimer);
        gameStartToastTimer = null;
      }

      gameStartToast.classList.remove('hidden', 'show');
      void gameStartToast.offsetWidth;
      gameStartToast.classList.add('show');

      gameStartToastTimer = setTimeout(() => {
        gameStartToast.classList.remove('show');
        gameStartToast.classList.add('hidden');
        gameStartToastTimer = null;
      }, 2500);
    }

    function startNewMaiaGame() {
      cancelAllBotSearches();
      isFreshBotGame = true;
      latestEvalData = null;
      lastCustomBotNote = '';

      playerColor = resolveSide(maiaSideChoice, 'w');
      botColor = playerColor === 'w' ? 'b' : 'w';

      engine.reset(ChessApp.DEFAULT_FEN);
      boardUI.setOrientation(playerColor);
      boardUI.clearSelection();
      boardUI.clearAnnotations();
      boardUI.setEngineArrow(null);

      if (appMode !== 'maia') {
        setAppMode('maia');
      } else {
        syncAllUI();
      }
      notifyGameStarted(`Maia 2 (~${maiaElo})`);
    }

    function playMaiaFromCurrentPosition() {
      cancelAllBotSearches();
      isFreshBotGame = true;

      if (engine.currentIndex < engine.timeline.length - 1) {
        engine.timeline = engine.timeline.slice(0, engine.currentIndex + 1);
      }

      playerColor = resolveSide(maiaSideChoice, engine.turn);
      botColor = playerColor === 'w' ? 'b' : 'w';

      boardUI.setOrientation(playerColor);
      boardUI.clearSelection();
      boardUI.setEngineArrow(null);
      syncAllUI();
      notifyGameStarted(`Maia 2 (~${maiaElo})`, 'From current board');
    }

    function updateBotLevelUI() {
      const cfg = ChessApp.STOCKFISH_LEVELS[botLevel];
      botLevelDesc.textContent = `Level ${cfg.level} • ${cfg.label} (~${cfg.elo})`;
      document.querySelectorAll('.level-btn').forEach((btn) => {
        btn.classList.toggle('active', parseInt(btn.dataset.level, 10) === botLevel);
      });
    }

    function resolveSide(choice) {
      if (choice === 'w' || choice === 'b') return choice;
      return Math.random() < 0.5 ? 'w' : 'b';
    }

    function startNewBotGame() {
      cancelAllBotSearches();
      isFreshBotGame = true;
      latestEvalData = null;
      lastCustomBotNote = '';

      playerColor =
        selectedSideChoice === 'random'
          ? Math.random() < 0.5
            ? 'w'
            : 'b'
          : selectedSideChoice;
      botColor = playerColor === 'w' ? 'b' : 'w';

      const chosenOpening = getSelectedOpeningVariation(true);
      if (chosenOpening && chosenOpening.pgn) {
        const loaded = engine.loadPGN(chosenOpening.pgn);
        if (!loaded.ok) {
          engine.reset(ChessApp.DEFAULT_FEN);
        }
      } else {
        engine.reset(ChessApp.DEFAULT_FEN);
      }

      boardUI.setOrientation(playerColor);
      boardUI.clearSelection();
      boardUI.clearAnnotations();
      boardUI.setEngineArrow(null);

      if (appMode !== 'play') {
        setAppMode('play');
      } else {
        syncAllUI();
      }
      const sfCfg = ChessApp.STOCKFISH_LEVELS[botLevel];
      const sfLabel = sfCfg ? `Stockfish Lv ${sfCfg.level} (~${sfCfg.elo})` : 'Stockfish';
      const openingName = chosenOpening
        ? `${chosenOpening.family || ''}${chosenOpening.v && chosenOpening.v !== 'Main Line' ? ': ' + chosenOpening.v : ''}`
        : '';
      notifyGameStarted(sfLabel, openingName);
    }

    function startNewCustomBotGame() {
      const cBotPrecheck = getActiveCustomBot();
      if (isCustomBotUsingMaia(cBotPrecheck) && !maiaClient.isReady()) {
        showFeedback('Download Maia 2 in the panel before playing with Maia + Stockfish.', true);
        refreshCustomBotEngineUI(cBotPrecheck);
        return;
      }
      cancelAllBotSearches();
      isFreshBotGame = true;
      latestEvalData = null;
      lastCustomBotNote = '';
      lastCustomBotEvalCp = null;

      playerColor =
        customSideChoice === 'random'
          ? Math.random() < 0.5
            ? 'w'
            : 'b'
          : customSideChoice;
      botColor = playerColor === 'w' ? 'b' : 'w';

      engine.reset(ChessApp.DEFAULT_FEN);
      boardUI.setOrientation(playerColor);
      boardUI.clearSelection();
      boardUI.clearAnnotations();
      boardUI.setEngineArrow(null);

      customSubTab = 'play';
      if (botCreatorModal) botCreatorModal.classList.add('hidden');

      if (appMode !== 'custom') {
        setAppMode('custom');
      } else {
        syncAllUI();
      }
      const cBot = getActiveCustomBot();
      const cLabel = cBot ? `${cBot.name} (~${cBot.elo})` : 'Custom Bot';
      notifyGameStarted(cLabel);
    }

    function playBotFromCurrentPosition() {
      cancelAllBotSearches();
      isFreshBotGame = true;

      if (engine.currentIndex < engine.timeline.length - 1) {
        engine.timeline = engine.timeline.slice(0, engine.currentIndex + 1);
      }

      playerColor = resolveSide(selectedSideChoice, engine.turn);
      botColor = playerColor === 'w' ? 'b' : 'w';

      boardUI.setOrientation(playerColor);
      boardUI.clearSelection();
      boardUI.setEngineArrow(null);
      syncAllUI();
      const sfCfg = ChessApp.STOCKFISH_LEVELS[botLevel];
      const sfLabel = sfCfg ? `Stockfish Lv ${sfCfg.level} (~${sfCfg.elo})` : 'Stockfish';
      notifyGameStarted(sfLabel, 'From current board');
    }

    function applyBoardTheme(themeName) {
      document.documentElement.setAttribute('data-board-theme', themeName);
      safeStorage.setItem('chess_board_theme', themeName);
      document.querySelectorAll('[data-theme]').forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.theme === themeName);
      });
    }

    // =========================================================================
    // ENDLESS PUZZLE MODE CONTROLLER
    // =========================================================================
    function savePuzzleProgress() {
      safeStorage.setItem('chess_puzzle_diff', puzzleDifficulty);
      safeStorage.setItem('chess_puzzle_theme', puzzleTheme);
      safeStorage.setItem('chess_puzzle_rating', String(puzzleRating));
      safeStorage.setItem('chess_puzzle_streak', String(puzzleStreak));
      safeStorage.setItem('chess_puzzle_solved', String(puzzleSolvedCount));
      safeStorage.setItem('chess_puzzle_missed', JSON.stringify(puzzleMissedIds));
      safeStorage.setItem('chess_puzzle_best_rush', String(puzzleBestRush));
      safeStorage.setItem('chess_puzzle_best_survival', String(puzzleBestSurvival));
    }

    function recordMissedPuzzle(puzzleId) {
      const cleanId = puzzleId.replace(/-m$/, '');
      if (!puzzleMissedIds.includes(cleanId)) {
        puzzleMissedIds.unshift(cleanId);
        if (puzzleMissedIds.length > 100) puzzleMissedIds.length = 100;
        savePuzzleProgress();
        populatePuzzleThemes();
      }
    }

    function clearMissedPuzzle(puzzleId) {
      const cleanId = puzzleId.replace(/-m$/, '');
      const idx = puzzleMissedIds.indexOf(cleanId);
      if (idx !== -1) {
        puzzleMissedIds.splice(idx, 1);
        savePuzzleProgress();
        populatePuzzleThemes();
      }
    }

    function formatPuzzleThemeLabel(theme) {
      if (!theme) return '';
      const spaced = String(theme)
        .replace(/([a-z])([A-Z])/g, '$1 $2')
        .replace(/([A-Za-z])(\d+)/g, '$1 $2');
      const lowercaseWords = new Set(['in', 'on', 'of', 'the', 'and', 'to']);
      return spaced
        .split(/\s+/)
        .map((word, idx) => {
          const lower = word.toLowerCase();
          if (idx > 0 && lowercaseWords.has(lower)) return lower;
          return lower.charAt(0).toUpperCase() + lower.slice(1);
        })
        .join(' ');
    }

    function populatePuzzleThemes() {
      const themes = puzzleManager.getAvailableThemes();
      const prev = puzzleTheme;
      puzzleThemeSelect.innerHTML = '';

      const optAll = document.createElement('option');
      optAll.value = 'all';
      optAll.textContent = 'All Themes';
      puzzleThemeSelect.appendChild(optAll);

      const optMissed = document.createElement('option');
      optMissed.value = 'missed';
      optMissed.textContent = `Missed Puzzles (${puzzleMissedIds.length})`;
      puzzleThemeSelect.appendChild(optMissed);

      for (const t of themes) {
        const opt = document.createElement('option');
        opt.value = t;
        opt.textContent = formatPuzzleThemeLabel(t);
        puzzleThemeSelect.appendChild(opt);
      }

      if (prev === 'all' || prev === 'missed' || themes.includes(prev)) {
        puzzleThemeSelect.value = prev;
      } else {
        puzzleTheme = 'all';
        puzzleThemeSelect.value = 'all';
      }
    }

    function formatRushTime(sec) {
      const m = Math.floor(sec / 60);
      const s = sec % 60;
      return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
    }

    function updatePuzzleRushHUD() {
      const isRush = puzzleSubMode === 'rush';
      const isSurvival = puzzleSubMode === 'survival';
      puzzleRushTimerEl.classList.toggle('hidden', !isRush);
      puzzleRushTimerEl.textContent = `??${formatRushTime(puzzleRushSeconds)}`;
      puzzleRushLivesEl.textContent =
        puzzleRushLives > 0 ? '❤️'.repeat(puzzleRushLives) : '💔';
      puzzleRushScoreEl.textContent = String(puzzleRushScore);
      puzzleRushBestEl.textContent = String(isRush ? puzzleBestRush : puzzleBestSurvival);
      btnPuzzleRushStart.textContent = puzzleRushActive ? '• Restart' : '• Start';
    }

    function updatePuzzleSubModeUI() {
      const isTimedOrSurv = puzzleSubMode === 'rush' || puzzleSubMode === 'survival';
      document.querySelectorAll('.puzzle-submode-btn').forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.puzzleSubmode === puzzleSubMode);
      });
      puzzleRushBar.classList.toggle('hidden', !isTimedOrSurv);
      puzzleEndlessFilters.classList.toggle('hidden', isTimedOrSurv);
      btnPuzzleHint.classList.toggle('hidden', isTimedOrSurv);
      btnPuzzleSolution.classList.toggle('hidden', isTimedOrSurv);
      if (btnPuzzleNext) btnPuzzleNext.classList.toggle('hidden', isTimedOrSurv);
      updatePuzzleRushHUD();
    }

    function endPuzzleRush(reasonText) {
      stopPuzzleRushTimer();
      puzzleRushActive = false;
      puzzleState = 'gameover';

      if (puzzleSubMode === 'rush' && puzzleRushScore > puzzleBestRush) {
        puzzleBestRush = puzzleRushScore;
      } else if (puzzleSubMode === 'survival' && puzzleRushScore > puzzleBestSurvival) {
        puzzleBestSurvival = puzzleRushScore;
      }
      savePuzzleProgress();
      updatePuzzleRushHUD();
      setPuzzleFeedback(`${reasonText} Final Score: ${puzzleRushScore}`, 'is-err');
      syncAllUI();
    }

    function startPuzzleRush() {
      stopPuzzleRushTimer();
      cancelPuzzleTimers();
      puzzleRushScore = 0;
      puzzleRushLives = 3;
      puzzleRushSeconds = 180;
      puzzleRushActive = true;
      updatePuzzleRushHUD();

      if (puzzleSubMode === 'rush') {
        puzzleRushInterval = setInterval(() => {
          if (appMode !== 'puzzle' || !puzzleRushActive) {
            stopPuzzleRushTimer();
            return;
          }
          puzzleRushSeconds -= 1;
          updatePuzzleRushHUD();
          if (puzzleRushSeconds <= 0) {
            endPuzzleRush('• Time is up!');
          }
        }, 1000);
      }

      loadNextPuzzle();
    }

    function updatePuzzleDiffUI() {
      const meta = ChessApp.PUZZLE_DIFFICULTIES[puzzleDifficulty] || ChessApp.PUZZLE_DIFFICULTIES.easy;
      puzzleDiffDesc.textContent = `${meta.label} • ${meta.range}`;
      document.querySelectorAll('.puzzle-diff-btn').forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.puzzleDiff === puzzleDifficulty);
      });
    }

    function updatePuzzleStatsUI() {
      puzzleRatingVal.textContent = String(puzzleRating);
      puzzleStreakVal.textContent = String(puzzleStreak);
      puzzleSolvedVal.textContent = String(puzzleSolvedCount);
    }

    function setPuzzleFeedback(text, kind = '') {
      puzzleFeedbackEl.textContent = text;
      puzzleFeedbackEl.className = 'puzzle-feedback' + (kind ? ` ${kind}` : '');
    }

    function isBlunderReviewPuzzle(puzzle = activePuzzle) {
      return Boolean(puzzle && Array.isArray(puzzle.themes) && puzzle.themes.includes('blunderReview'));
    }

    function loadPuzzle(puzzle) {
      if (!puzzle) return;
      cancelPuzzleTimers();
      activePuzzle = puzzle;
      puzzleMoveIndex = 0;
      puzzleState = 'playing';
      puzzleAutoReplying = false;
      puzzleShowingSolution = false;
      puzzleHintLevel = 0;
      puzzleHintUsed = false;
      puzzleFailedThisTry = false;

      engine.loadFEN(puzzle.fen);

      puzzleTitleEl.textContent = puzzle.title || 'Tactical Puzzle';
      puzzleEloBadge.textContent = `~${puzzle.rating}`;
      puzzleThemesEl.innerHTML = (puzzle.themes || [])
        .map((t) => `<span class="puzzle-theme-tag">${formatPuzzleThemeLabel(t)}</span>`)
        .join('');

      if (puzzleInsightsBackBar) {
        puzzleInsightsBackBar.classList.toggle('hidden', !isBlunderReviewPuzzle(puzzle));
      }

      boardUI.clearSelection();
      boardUI.clearAnnotations();
      boardUI.setEngineArrow(null);

      btnPuzzleHint.disabled = false;
      btnPuzzleSolution.disabled = false;
      btnPuzzleRetry.disabled = false;

      if (puzzle.setup) {
        // Opponent's move plays after a short visual delay so the player sees the blunder
        puzzlePlayerColor = engine.turn === 'w' ? 'b' : 'w';
        boardUI.setOrientation(puzzlePlayerColor);
        puzzleAutoReplying = true;
        setPuzzleFeedback("Watch opponent's move…");
        syncAllUI();

        puzzleSetupTimer = setTimeout(() => {
          puzzleSetupTimer = null;
          puzzleAutoReplying = false;
          if (appMode !== 'puzzle' || !activePuzzle) return;
          const from = puzzle.setup.slice(0, 2);
          const to = puzzle.setup.slice(2, 4);
          const promotion = puzzle.setup.length > 4 ? puzzle.setup[4] : null;
          const setupMove = engine.makeMove({ from, to, promotion });
          if (setupMove) {
            sound.playForMove(setupMove, engine.getGameStatus());
          }
          const sideWord = puzzlePlayerColor === 'w' ? 'White' : 'Black';
          setPuzzleFeedback(`${sideWord} to move • find the best move!`);
          syncAllUI();
        }, 260);
      } else {
        puzzlePlayerColor = engine.turn;
        boardUI.setOrientation(puzzlePlayerColor);
        const sideWord = puzzlePlayerColor === 'w' ? 'White' : 'Black';
        setPuzzleFeedback(`${sideWord} to move • find the best move!`);
        syncAllUI();
      }
    }

    function loadNextPuzzle() {
      if (puzzleSubMode === 'rush' || puzzleSubMode === 'survival') {
        if (!puzzleRushActive) {
          setPuzzleFeedback('Click • Start to begin your run!');
          syncAllUI();
          return;
        }
        const next = puzzleManager.nextRushPuzzle(puzzleRushScore);
        loadPuzzle(next);
        return;
      }

      const next = puzzleManager.nextPuzzle(
        puzzleDifficulty,
        puzzleRating,
        puzzleTheme,
        puzzleMissedIds
      );
      if (!next) {
        if (puzzleTheme === 'missed') {
          puzzleTheme = 'all';
          savePuzzleProgress();
          populatePuzzleThemes();
          setPuzzleFeedback('Missed queue cleared! Switched to All Themes.', 'is-ok');
          const fallback = puzzleManager.nextPuzzle(puzzleDifficulty, puzzleRating, 'all', []);
          loadPuzzle(fallback);
        }
        return;
      }
      loadPuzzle(next);
    }

    function retryCurrentPuzzle() {
      if (puzzleSubMode === 'rush' || puzzleSubMode === 'survival') {
        startPuzzleRush();
        return;
      }
      if (!activePuzzle) {
        loadNextPuzzle();
        return;
      }
      loadPuzzle(activePuzzle);
    }

    function showPuzzleHint() {
      if (
        !activePuzzle ||
        puzzleState !== 'playing' ||
        puzzleAutoReplying ||
        puzzleShowingSolution ||
        puzzleSubMode === 'rush' ||
        puzzleSubMode === 'survival'
      ) {
        return;
      }
      const expectedUci = activePuzzle.moves[puzzleMoveIndex];
      if (!expectedUci || expectedUci.length < 4) return;

      const fromAlg = expectedUci.slice(0, 2);
      const toAlg = expectedUci.slice(2, 4);
      const fromIdx = ChessApp.algebraicToSq(fromAlg);
      const toIdx = ChessApp.algebraicToSq(toAlg);
      puzzleHintUsed = true;

      if (puzzleHintLevel === 0) {
        puzzleHintLevel = 1;
        boardUI.clearAnnotations();
        if (fromIdx >= 0) boardUI.highlightedSquares.set(fromIdx, 'green');
        boardUI.render();
        setPuzzleFeedback(`Hint: Look at the piece on ${fromAlg}.`);
      } else {
        puzzleHintLevel = 2;
        if (fromIdx >= 0 && toIdx >= 0) {
          boardUI.setEngineArrow({ from: fromIdx, to: toIdx });
        }
        setPuzzleFeedback(`Hint: Play ${fromAlg} • ${toAlg}.`);
      }
    }

    function showPuzzleSolution() {
      if (
        !activePuzzle ||
        puzzleState !== 'playing' ||
        puzzleAutoReplying ||
        puzzleShowingSolution ||
        puzzleSubMode === 'rush' ||
        puzzleSubMode === 'survival'
      ) {
        return;
      }
      puzzleShowingSolution = true;
      puzzleHintUsed = true;
      btnPuzzleHint.disabled = true;
      btnPuzzleSolution.disabled = true;
      boardUI.clearAnnotations();
      boardUI.setEngineArrow(null);
      setPuzzleFeedback('Showing solution…');
      syncAllUI();

      const stepNext = () => {
        if (appMode !== 'puzzle' || !activePuzzle || !puzzleShowingSolution) return;
        if (puzzleMoveIndex >= activePuzzle.moves.length) {
          puzzleShowingSolution = false;
          puzzleState = 'solved';
          setPuzzleFeedback('Solution complete. Click Next to continue.');
          syncAllUI();
          return;
        }
        const uci = activePuzzle.moves[puzzleMoveIndex];
        const from = uci.slice(0, 2);
        const to = uci.slice(2, 4);
        const promotion = uci.length > 4 ? uci[4] : null;
        const m = engine.makeMove({ from, to, promotion });
        if (m) sound.playForMove(m, engine.getGameStatus());
        puzzleMoveIndex++;
        syncAllUI();
        puzzleSolutionTimer = setTimeout(stepNext, 440);
      };

      puzzleSolutionTimer = setTimeout(stepNext, 220);
    }

    function completePuzzleSolve() {
      puzzleState = 'solved';
      btnPuzzleHint.disabled = true;
      btnPuzzleSolution.disabled = true;

      const isBlunderReview = isBlunderReviewPuzzle();
      const shouldAutoNext = puzzleAutoNext && !isBlunderReview;

      if (!isBlunderReview && (puzzleSubMode === 'rush' || puzzleSubMode === 'survival')) {
        puzzleRushScore += 1;
        updatePuzzleRushHUD();
        setPuzzleFeedback(`• Correct! Score: ${puzzleRushScore}`, 'is-ok');
        puzzleAutoNextTimer = setTimeout(() => {
          puzzleAutoNextTimer = null;
          if (appMode === 'puzzle' && puzzleRushActive) loadNextPuzzle();
        }, 450);
        return;
      }

      if (!puzzleFailedThisTry && !puzzleHintUsed) {
        clearMissedPuzzle(activePuzzle.id);
        puzzleStreak += 1;
        puzzleSolvedCount += 1;
        const gain = Math.max(
          8,
          Math.min(24, Math.round(14 + (activePuzzle.rating - puzzleRating) / 60))
        );
        puzzleRating += gain;
        savePuzzleProgress();
        updatePuzzleStatsUI();
        setPuzzleFeedback(
          shouldAutoNext
            ? `✓ Solved! (+${gain} rating • Streak ${puzzleStreak}) Loading next…`
            : isBlunderReview
              ? `✓ Solved! (+${gain} rating • Streak ${puzzleStreak}) Return to Player Insights when ready.`
              : `✓ Solved! (+${gain} rating • Streak ${puzzleStreak})`, 
          'is-ok'
        );
      } else {
        puzzleSolvedCount += 1;
        savePuzzleProgress();
        updatePuzzleStatsUI();
        setPuzzleFeedback(
          shouldAutoNext
            ? '✓ Solved! Loading next puzzle…'
            : isBlunderReview
              ? '✓ Solved! Click Back to Player Insights to continue reviewing.'
              : '• Solved! Click Next Puzzle to continue.',
          'is-ok'
        );
      }

      if (shouldAutoNext) {
        puzzleAutoNextTimer = setTimeout(() => {
          puzzleAutoNextTimer = null;
          if (appMode === 'puzzle') loadNextPuzzle();
        }, 950);
      }
    }

    function handlePuzzleMove(move, status) {
      if (!activePuzzle || puzzleState !== 'playing') return;

      const fromAlg = typeof move.from === 'number' ? ChessApp.sqToAlgebraic(move.from) : move.from;
      const toAlg = typeof move.to === 'number' ? ChessApp.sqToAlgebraic(move.to) : move.to;
      const playedUci = `${fromAlg}${toAlg}${move.promotion || ''}`;
      const expectedUci = activePuzzle.moves[puzzleMoveIndex];
      const isCheckmate = status && status.outcome === 'checkmate';
      const isCorrect = playedUci === expectedUci || isCheckmate;

      if (!isCorrect) {
        if (!isBlunderReviewPuzzle() && (puzzleSubMode === 'rush' || puzzleSubMode === 'survival')) {
          puzzleRushLives -= 1;
          updatePuzzleRushHUD();
          if (puzzleRushLives <= 0) {
            endPuzzleRush('💔 Out of lives!');
            return;
          }
          setPuzzleFeedback(`• Wrong! ${puzzleRushLives} ${puzzleRushLives === 1 ? 'life' : 'lives'} left`, 'is-err');
          syncAllUI();
          puzzleWrongTimer = setTimeout(() => {
            puzzleWrongTimer = null;
            if (appMode === 'puzzle' && puzzleRushActive) loadNextPuzzle();
          }, 420);
          return;
        }

        if (!puzzleFailedThisTry) {
          puzzleFailedThisTry = true;
          puzzleStreak = 0;
          recordMissedPuzzle(activePuzzle.id);
          const loss = Math.max(8, Math.min(18, Math.round(12 + (puzzleRating - activePuzzle.rating) / 80)));
          puzzleRating = Math.max(400, puzzleRating - loss);
          savePuzzleProgress();
          updatePuzzleStatsUI();
        }
        setPuzzleFeedback('• Not the best move • try again!', 'is-err');
        syncAllUI();
        puzzleWrongTimer = setTimeout(() => {
          puzzleWrongTimer = null;
          if (appMode !== 'puzzle') return;
          engine.undoMove();
          boardUI.clearSelection();
          syncAllUI();
        }, 400);
        return;
      }

      // Correct move
      boardUI.clearAnnotations();
      boardUI.setEngineArrow(null);
      puzzleHintLevel = 0;
      puzzleMoveIndex++;

      if (isCheckmate || puzzleMoveIndex >= activePuzzle.moves.length) {
        completePuzzleSolve();
        syncAllUI();
        return;
      }

      // Opponent auto-reply
      puzzleAutoReplying = true;
      setPuzzleFeedback('✓ Good move! Keep going…', 'is-ok');
      syncAllUI();

      puzzleReplyTimer = setTimeout(() => {
        puzzleReplyTimer = null;
        puzzleAutoReplying = false;
        if (appMode !== 'puzzle' || !activePuzzle) return;

        const replyUci = activePuzzle.moves[puzzleMoveIndex];
        if (replyUci && replyUci.length >= 4) {
          const from = replyUci.slice(0, 2);
          const to = replyUci.slice(2, 4);
          const promotion = replyUci.length > 4 ? replyUci[4] : null;
          const replyMove = engine.makeMove({ from, to, promotion });
          if (replyMove) {
            sound.playForMove(replyMove, engine.getGameStatus());
          }
          puzzleMoveIndex++;
        }

        if (puzzleMoveIndex >= activePuzzle.moves.length) {
          completePuzzleSolve();
        } else {
          setPuzzleFeedback('Your turn • find the continuation!');
        }
        syncAllUI();
      }, 320);
    }

    function resetToStandardPosition() {
      cancelAllBotSearches();
      isFreshBotGame = true;
      latestEvalData = null;
      lastCustomBotNote = '';

      engine.loadFEN(DEFAULT_BOARD_STATE.fen);

      if (isBotMatchMode()) {
        const sidePref =
          appMode === 'custom'
            ? customSideChoice
            : appMode === 'maia'
            ? maiaSideChoice
            : selectedSideChoice;
        playerColor = resolveSide(sidePref);
        botColor = playerColor === 'w' ? 'b' : 'w';
        boardUI.setOrientation(playerColor);
      } else {
        boardUI.setOrientation(DEFAULT_BOARD_STATE.orientation);
      }

      boardUI.clearSelection();
      boardUI.clearAnnotations();
      boardUI.setEngineArrow(null);
      syncAllUI();
    }

    // Left Pop-Up Menu Drawer Events
    btnOpenMenu.addEventListener('click', () => {
      if (leftDrawer.classList.contains('open')) closeLeftDrawer();
      else openLeftDrawer();
    });
    btnCloseMenu.addEventListener('click', () => closeLeftDrawer());
    leftDrawerBackdrop.addEventListener('click', () => closeLeftDrawer());

    document.querySelectorAll('[data-menu-action]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const action = btn.dataset.menuAction;
        if (action === 'mode-analyze') {
          setAppMode('analyze');
          closeLeftDrawer();
        } else if (action === 'mode-play') {
          if (selectedSideChoice === 'w' || selectedSideChoice === 'b') {
            playerColor = selectedSideChoice;
            botColor = playerColor === 'w' ? 'b' : 'w';
            boardUI.setOrientation(playerColor);
          }
          setAppMode('play');
          closeLeftDrawer();
        } else if (action === 'mode-maia') {
          if (maiaSideChoice === 'w' || maiaSideChoice === 'b') {
            playerColor = maiaSideChoice;
            botColor = playerColor === 'w' ? 'b' : 'w';
            boardUI.setOrientation(playerColor);
          }
          setAppMode('maia');
          closeLeftDrawer();
        } else if (action === 'mode-custom') {
          if (customSideChoice === 'w' || customSideChoice === 'b') {
            playerColor = customSideChoice;
            botColor = playerColor === 'w' ? 'b' : 'w';
            boardUI.setOrientation(playerColor);
          }
          setAppMode('custom');
          closeLeftDrawer();
        } else if (action === 'mode-puzzle') {
          setAppMode('puzzle');
          closeLeftDrawer();
        } else if (action === 'mode-course') {
          setAppMode('course');
          closeLeftDrawer();
        } else if (action === 'mode-study') {
          setAppMode('study');
          closeLeftDrawer();
        } else if (action === 'mode-insights') {
          setAppMode('insights');
          closeLeftDrawer();
        } else if (action === 'mode-review') {
          setAppMode('review');
          closeLeftDrawer();
        } else if (action === 'mode-guess-elo') {
          setAppMode('guess-elo');
          closeLeftDrawer();
        } else if (action === 'mode-blindfold') {
          setAppMode('blindfold');
          closeLeftDrawer();
        } else if (action === 'open-manual') {
          closeLeftDrawer();
          openManual('overview');
        } else if (action === 'open-settings') {
          closeLeftDrawer();
          openSettings('board');
        }
      });
    });

    // Puzzle Mode Events
    document.querySelectorAll('.puzzle-submode-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextSub = btn.dataset.puzzleSubmode;
        if (!['endless', 'rush', 'survival'].includes(nextSub)) return;
        puzzleSubMode = nextSub;
        stopPuzzleRushTimer();
        puzzleRushActive = false;
        updatePuzzleSubModeUI();
        if (nextSub === 'endless') {
          loadNextPuzzle();
        } else {
          puzzleRushScore = 0;
          puzzleRushLives = 3;
          puzzleRushSeconds = 180;
          updatePuzzleRushHUD();
          setPuzzleFeedback(
            nextSub === 'rush'
              ? '3-Minute Rush: Solve as many as you can! Click • Start.'
              : 'Survival: 3 lives, ramping difficulty! Click • Start.'
          );
          syncAllUI();
        }
      });
    });

    btnPuzzleRushStart.addEventListener('click', () => startPuzzleRush());

    puzzleThemeSelect.addEventListener('change', () => {
      puzzleTheme = puzzleThemeSelect.value || 'all';
      savePuzzleProgress();
      loadNextPuzzle();
    });

    document.querySelectorAll('.puzzle-diff-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        puzzleDifficulty = btn.dataset.puzzleDiff;
        savePuzzleProgress();
        updatePuzzleDiffUI();
        loadNextPuzzle();
      });
    });

    btnPuzzleHint.addEventListener('click', () => showPuzzleHint());
    btnPuzzleSolution.addEventListener('click', () => showPuzzleSolution());
    btnPuzzleRetry.addEventListener('click', () => retryCurrentPuzzle());
    btnPuzzleNext.addEventListener('click', () => loadNextPuzzle());
    if (btnPuzzleBackInsights) {
      btnPuzzleBackInsights.addEventListener('click', () => setAppMode('insights'));
    }

    document.querySelectorAll('[data-theme]').forEach((btn) => {
      btn.addEventListener('click', () => applyBoardTheme(btn.dataset.theme));
    });

    // Unified Bot Mode Tabs & Setup Collapse
    document.querySelectorAll('[data-bot-mode-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextMode = btn.dataset.botModeTab;
        if (!['play', 'maia', 'custom'].includes(nextMode)) return;
        botSetupCollapsed = false;
        setAppMode(nextMode);
      });
    });
    if (btnBotToggleSetup) {
      btnBotToggleSetup.addEventListener('click', () => {
        botSetupCollapsed = !botSetupCollapsed;
        syncModeVisibility();
      });
    }
    document.querySelectorAll('[data-open-settings]').forEach((btn) => {
      btn.addEventListener('click', () => openSettings(btn.dataset.openSettings || 'board'));
    });

    // Analyze Mode Sub-Tabs & Toggles
    document.querySelectorAll('[data-analyze-tab]').forEach((btn) => {
      btn.addEventListener('click', () => setAnalyzeSubTab(btn.dataset.analyzeTab));
    });

    chkEvalBar.addEventListener('change', () => {
      if (setEvalBar) setEvalBar.checked = !!chkEvalBar.checked;
      syncModeVisibility();
    });
    chkBestArrow.addEventListener('change', () => {
      if (setBestArrow) setBestArrow.checked = !!chkBestArrow.checked;
      renderEvalUI(latestEvalData);
    });

    // Play vs Stockfish Mode Events
    document.querySelectorAll('.level-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        botLevel = parseInt(btn.dataset.level, 10);
        safeStorage.setItem('chess_bot_level', String(botLevel));
        updateBotLevelUI();
        renderPlayerBars();
      });
    });

    document.querySelectorAll('.side-btn:not(.custom-side-btn):not(.maia-side-btn)').forEach((btn) => {
      btn.addEventListener('click', () => {
        selectedSideChoice = btn.dataset.side;
        document
          .querySelectorAll('.side-btn:not(.custom-side-btn):not(.maia-side-btn)')
          .forEach((b) => b.classList.toggle('active', b === btn));
      });
    });

    btnNewBotGame.addEventListener('click', () => startNewBotGame());
    btnPlayFromHere.addEventListener('click', () => playBotFromCurrentPosition());

    // Play vs Maia Mode Events
    document.querySelectorAll('.maia-level-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        maiaElo = parseInt(btn.dataset.maiaElo, 10);
        safeStorage.setItem('chess_maia_elo', String(maiaElo));
        updateMaiaLevelUI();
        renderPlayerBars();
      });
    });

    document.querySelectorAll('.maia-side-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        maiaSideChoice = btn.dataset.side;
        document
          .querySelectorAll('.maia-side-btn')
          .forEach((b) => b.classList.toggle('active', b === btn));
      });
    });

    btnDownloadMaia.addEventListener('click', async () => {
      btnDownloadMaia.disabled = true;
      maiaProgressWrap.classList.remove('hidden');
      maiaProgressFill.style.width = '0%';
      maiaDownloadStatus.textContent = 'Starting download…';

      try {
        await maiaClient.downloadAndInit((prog) => {
          if (typeof prog.percent === 'number') {
            maiaProgressFill.style.width = `${prog.percent}%`;
          }
          if (prog.message) {
            maiaDownloadStatus.textContent = prog.message;
          }
        });
        await refreshMaiaPanelState();
        showFeedback('Maia 2 downloaded and ready!');
        syncAllUI();
      } catch (err) {
        maiaDownloadStatus.textContent = err.message || 'Download failed.';
        showFeedback(err.message || 'Failed to download Maia 2.', true);
      } finally {
        btnDownloadMaia.disabled = false;
      }
    });

    btnNewMaiaGame.addEventListener('click', () => startNewMaiaGame());
    btnMaiaFromHere.addEventListener('click', () => playMaiaFromCurrentPosition());

    btnDeleteMaia.addEventListener('click', async () => {
      cancelAllBotSearches();
      try {
        await maiaClient.deleteCachedModel();
        await refreshMaiaPanelState();
        showFeedback('Maia 2 model deleted from browser storage.');
        syncAllUI();
      } catch (err) {
        showFeedback(err.message || 'Failed to delete cached Maia model.', true);
      }
    });

    // Custom / Friend Bot Mode Events
    if (btnOpenCreator) {
      btnOpenCreator.addEventListener('click', () => {
        setCustomSubTab('build');
        syncEngineTasks();
      });
    }
    if (btnCloseBotCreator) btnCloseBotCreator.addEventListener('click', () => setCustomSubTab('play'));
    if (botCreatorBackdrop) botCreatorBackdrop.addEventListener('click', () => setCustomSubTab('play'));

    if (btnOpenTune && botTuneModal) {
      btnOpenTune.addEventListener('click', () => {
        renderActiveCustomBotProfile();
        botTuneModal.classList.remove('hidden');
      });
    }
    if (btnCloseBotTune && botTuneModal) {
      btnCloseBotTune.addEventListener('click', () => botTuneModal.classList.add('hidden'));
    }
    if (botTuneBackdrop && botTuneModal) {
      botTuneBackdrop.addEventListener('click', () => botTuneModal.classList.add('hidden'));
    }

    savedBotSelect.addEventListener('change', () => {
      activeCustomBotId = savedBotSelect.value;
      activeStyleBucket = 'overall';
      renderActiveCustomBotProfile();
      if (appMode === 'custom') {
        syncAllUI();
      } else {
        renderPlayerBars();
      }
    });

    document.querySelectorAll('.weight-mode-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const bot = getActiveCustomBot();
        if (!bot) return;
        bot.styleWeightMode = btn.dataset.wmode === 'split' ? 'split' : 'overall';
        BotCreator.saveBotsList(savedBots);
        renderActiveCustomBotProfile();
      });
    });

    document.querySelectorAll('.bucket-tab-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tab = btn.dataset.bucketTab;
        if (tab !== 'overall' && tab !== 'aggressive' && tab !== 'subtle') return;
        activeStyleBucket = tab;
        renderActiveCustomBotProfile();
      });
    });

    btnDeleteBot.addEventListener('click', () => {
      if (savedBots.length <= 1) return;
      savedBots = savedBots.filter((b) => b.id !== activeCustomBotId);
      activeCustomBotId = savedBots[0].id;
      BotCreator.saveBotsList(savedBots);
      renderSavedBotsDropdown();
      renderPlayerBars();
    });

    const persistActiveBotSliderTune = () => {
      const bot = getActiveCustomBot();
      if (!bot) return;
      const target = getEditableTraitTarget(bot);
      bot.elo = parseInt(rngTuneElo.value, 10);
      target.aggression = parseInt(rngTuneAggr.value, 10);
      target.tradeRate = parseInt(rngTuneTrade.value, 10);
      target.sharpness = parseInt(rngTuneSharp.value, 10);
      target.bishopAffinity = parseInt(rngTuneBishop.value, 10);
      target.castleUrgency = parseInt(rngTuneCastle.value, 10);
      target.volatility = parseInt(rngTuneVol.value, 10);
      target.endgameKing = parseInt(rngTuneKing.value, 10);
      target.endgameSkill = parseInt(rngTuneEgSkill.value, 10);
      target.fightingSpirit = parseInt(rngTuneSpirit.value, 10);
      target.contempt = parseInt(rngTuneContempt.value, 10);
      target.prophylaxis = parseInt(rngTuneProph.value, 10);
      target.pawnDiscipline = parseInt(rngTunePawn.value, 10);
      target.sacrificeRate = parseInt(rngTuneSac.value, 10);

      lblTuneElo.textContent = String(bot.elo);
      lblTuneAggr.textContent = `${target.aggression}%`;
      lblTuneTrade.textContent = `${target.tradeRate}%`;
      lblTuneSharp.textContent = `${target.sharpness}%`;
      lblTuneBishop.textContent = `${target.bishopAffinity}%`;
      lblTuneCastle.textContent = `${target.castleUrgency}%`;
      lblTuneVol.textContent = `${target.volatility}%`;
      lblTuneKing.textContent = `${target.endgameKing}%`;
      lblTuneEgSkill.textContent = `${target.endgameSkill}%`;
      lblTuneSpirit.textContent = `${target.fightingSpirit}%`;
      lblTuneContempt.textContent = `${target.contempt}%`;
      lblTuneProph.textContent = `${target.prophylaxis}%`;
      lblTunePawn.textContent = `${target.pawnDiscipline}%`;
      lblTuneSac.textContent = `${target.sacrificeRate}%`;

      const arch = BotCreator.getStyleArchetype(target);
      botArchetypeBadge.textContent = `${arch.icon} ${arch.label}`;
      botArchetypeBadge.className = `archetype-badge arch-${arch.key}`;
      botProfileBadge.textContent = `~${bot.elo} Elo`;

      BotCreator.saveBotsList(savedBots);
      renderSavedBotsDropdown();
      refreshCustomBotEngineUI(bot);
      renderPlayerBars();
    };

    const bindPercentSlider = (rng, lbl, onCommit) => {
      rng.addEventListener('input', () => {
        lbl.textContent = rng === rngTuneElo || rng === rngManElo ? rng.value : `${rng.value}%`;
      });
      if (onCommit) rng.addEventListener('change', onCommit);
    };

    bindPercentSlider(rngTuneElo, lblTuneElo, persistActiveBotSliderTune);
    bindPercentSlider(rngTuneAggr, lblTuneAggr, persistActiveBotSliderTune);
    bindPercentSlider(rngTuneTrade, lblTuneTrade, persistActiveBotSliderTune);
    bindPercentSlider(rngTuneSharp, lblTuneSharp, persistActiveBotSliderTune);
    bindPercentSlider(rngTuneBishop, lblTuneBishop, persistActiveBotSliderTune);
    bindPercentSlider(rngTuneCastle, lblTuneCastle, persistActiveBotSliderTune);
    bindPercentSlider(rngTuneVol, lblTuneVol, persistActiveBotSliderTune);
    bindPercentSlider(rngTuneKing, lblTuneKing, persistActiveBotSliderTune);
    bindPercentSlider(rngTuneEgSkill, lblTuneEgSkill, persistActiveBotSliderTune);
    bindPercentSlider(rngTuneSpirit, lblTuneSpirit, persistActiveBotSliderTune);
    bindPercentSlider(rngTuneContempt, lblTuneContempt, persistActiveBotSliderTune);
    bindPercentSlider(rngTuneProph, lblTuneProph, persistActiveBotSliderTune);
    bindPercentSlider(rngTunePawn, lblTunePawn, persistActiveBotSliderTune);
    bindPercentSlider(rngTuneSac, lblTuneSac, persistActiveBotSliderTune);

    document.querySelectorAll('.custom-side-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        customSideChoice = btn.dataset.cside;
        document
          .querySelectorAll('.custom-side-btn')
          .forEach((b) => b.classList.toggle('active', b === btn));
      });
    });

    document.querySelectorAll('.speed-btn[data-cspeed]').forEach((btn) => {
      btn.addEventListener('click', () => {
        customThinkSpeed = btn.dataset.cspeed || 'balanced';
        safeStorage.setItem('chess_custom_speed', customThinkSpeed);
        if (setCustomSpeed) setCustomSpeed.value = customThinkSpeed;
        document
          .querySelectorAll('.speed-btn[data-cspeed]')
          .forEach((b) => {
            const active = b === btn;
            b.classList.toggle('active', active);
            b.setAttribute('aria-checked', active ? 'true' : 'false');
          });
      });
    });

    document.querySelectorAll('.custom-move-engine-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const bot = getActiveCustomBot();
        if (!bot) return;
        const chosen = btn.dataset.cmoveengine === 'maia-stockfish' ? 'maia-stockfish' : 'stockfish';
        if (chosen === 'maia-stockfish' && !BotCreator.isMaiaEligibleElo(bot.elo)) {
          showFeedback('Maia + Stockfish is only available for 1100–2100 Elo bots.', true);
          return;
        }
        bot.moveEngine = chosen;
        BotCreator.saveBotsList(savedBots);
        refreshCustomBotEngineUI(bot);
        syncAllUI();
      });
    });

    if (btnDownloadMaiaCustom) {
      btnDownloadMaiaCustom.addEventListener('click', async () => {
        btnDownloadMaiaCustom.disabled = true;
        if (customMaiaProgressWrap) customMaiaProgressWrap.classList.remove('hidden');
        if (customMaiaProgressFill) customMaiaProgressFill.style.width = '0%';
        if (customMaiaDownloadStatus) customMaiaDownloadStatus.textContent = 'Starting download…';

        try {
          await maiaClient.downloadAndInit((prog) => {
            if (customMaiaProgressFill && typeof prog.percent === 'number') {
              customMaiaProgressFill.style.width = `${prog.percent}%`;
            }
            if (customMaiaDownloadStatus && prog.message) {
              customMaiaDownloadStatus.textContent = prog.message;
            }
          });
          await refreshCustomBotEngineUI(getActiveCustomBot());
          showFeedback('Maia 2 downloaded and ready!');
          syncAllUI();
        } catch (err) {
          if (customMaiaDownloadStatus) {
            customMaiaDownloadStatus.textContent = err.message || 'Download failed.';
          }
          showFeedback(err.message || 'Failed to download Maia 2.', true);
        } finally {
          btnDownloadMaiaCustom.disabled = false;
        }
      });
    }

    document.querySelectorAll('.builder-engine-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const chosen = btn.dataset.builderEngine === 'maia-stockfish' ? 'maia-stockfish' : 'stockfish';
        if (
          chosen === 'maia-stockfish' &&
          creatorSource === 'manual' &&
          !BotCreator.isMaiaEligibleElo(rngManElo.value)
        ) {
          return;
        }
        builderMoveEngine = chosen;
        updateBuilderMoveEngineUI();
      });
    });

    rngManElo.addEventListener('input', () => {
      updateBuilderMoveEngineUI();
    });

    btnStartCustomGame.addEventListener('click', () => startNewCustomBotGame());

    // Bot Creator Builder Source & Import Handlers
    document.querySelectorAll('[data-bot-source]').forEach((btn) => {
      btn.addEventListener('click', () => setCreatorSource(btn.dataset.botSource));
    });

    // Piece Heatmap Modal Renderer & Controls
    function renderHeatmapModalContent(bot) {
      if (!bot) return;
      heatmapTitle.textContent = `${bot.name} • Piece Heatmap`;
      const paceStr =
        typeof bot.avgOpenSec === 'number' && typeof bot.avgMidSec === 'number'
          ? ` • Pace ${bot.avgOpenSec}s/${bot.avgMidSec}s`
          : '';
      const opHmMap = bot.openingHeatmaps && typeof bot.openingHeatmaps === 'object' ? bot.openingHeatmaps : null;
      const selectedOpHm = activeHeatmapOpening && opHmMap ? opHmMap[activeHeatmapOpening] : null;
      const gamesLabel = selectedOpHm
        ? `${selectedOpHm.games} game${selectedOpHm.games === 1 ? '' : 's'} in ${activeHeatmapOpening}`
        : `${bot.gamesAnalyzed} games analyzed`;
      heatmapSubtitle.textContent = `${gamesLabel}${paceStr} (Rank 1 = player's back rank)`;

      const arch = BotCreator.getStyleArchetype(bot);
      hmArchetypeValue.textContent = `${arch.icon} ${arch.label} (Tactical Index ${arch.index}/100)`;

      const hm = selectedOpHm || bot.pieceHeatmap;
      const gridData = hm && Array.isArray(hm[activeHeatmapPiece]) ? hm[activeHeatmapPiece] : new Array(64).fill(0);
      const maxVal = Math.max(1, ...gridData);
      const totalMoves = gridData.reduce((a, b) => a + b, 0);

      heatmapGrid.innerHTML = '';
      const indexedCells = [];
      for (let sq = 0; sq < 64; sq++) {
        const r = Math.floor(sq / 8);
        const c = sq % 8;
        const isLight = (r + c) % 2 === 0;
        const alg = ChessApp.sqToAlgebraic(sq);
        const count = gridData[sq] || 0;
        const intensity = totalMoves > 0 ? count / maxVal : 0;
        if (count > 0) indexedCells.push({ alg, count });

        const cell = document.createElement('div');
        cell.className = `hm-cell ${isLight ? 'hm-light' : 'hm-dark'}`;
        cell.title = `${alg}: ${count} move${count === 1 ? '' : 's'}${
          totalMoves > 0 ? ` (${((count / totalMoves) * 100).toFixed(1)}%)` : ''
        }`;

        if (intensity > 0) {
          const overlay = document.createElement('div');
          overlay.className = 'hm-heat-overlay';
          const alpha = (0.14 + intensity * 0.78).toFixed(2);
          const red = 249;
          const green = Math.round(145 - intensity * 90);
          const blue = Math.round(32 - intensity * 20);
          overlay.style.background = `rgba(${red}, ${green}, ${blue}, ${alpha})`;
          cell.appendChild(overlay);
        }

        const coordSpan = document.createElement('span');
        coordSpan.className = 'hm-coord';
        coordSpan.textContent = alg;
        cell.appendChild(coordSpan);

        if (count > 0) {
          const cntSpan = document.createElement('span');
          cntSpan.className = 'hm-count';
          cntSpan.textContent = String(count);
          cell.appendChild(cntSpan);
        }

        heatmapGrid.appendChild(cell);
      }

      indexedCells.sort((a, b) => b.count - a.count);
      const top5 = indexedCells.slice(0, 5);
      hmTopSquares.innerHTML =
        top5.length > 0
          ? top5.map((x) => `<span class="hm-top-pill">${x.alg} (${x.count})</span>`).join('')
          : '<span class="analysis-meta">No piece-square data recorded.</span>';

      const traitsList = [
        ['Rating', `~${bot.elo}`],
        ['Aggression', `${bot.aggression}%`],
        ['Piece Trades', `${bot.tradeRate}%`],
        ['Sharpness', `${bot.sharpness}%`],
        ['Bishop Pref', `${bot.bishopAffinity}%`],
        ['Early Castle', `${bot.castleUrgency}%`],
        ['Volatility', `${bot.volatility}%`],
        ['Endgame King', `${bot.endgameKing}%`],
        ['Endgame Skill', `${bot.endgameSkill}%`],
        ['Fighting Spirit', `${bot.fightingSpirit}%`],
        ['Contempt', `${bot.contempt}%`],
        ['Prophylaxis', `${bot.prophylaxis}%`],
        ['Pawn Disc.', `${bot.pawnDiscipline}%`],
        ['Sacrifice', `${bot.sacrificeRate}%`]
      ];
      hmTraitSummary.innerHTML = traitsList
        .map(([k, v]) => `<div class="hm-trait-row"><span>${k}</span><strong>${v}</strong></div>`)
        .join('');
    }

    function openHeatmapModal(bot, pieceKey = 'all') {
      if (!bot || !bot.pieceHeatmap) return;
      activeHeatmapPiece = pieceKey;
      activeHeatmapOpening = '';
      if (hmOpeningSelect) {
        hmOpeningSelect.innerHTML = '';
        const allOpt = document.createElement('option');
        allOpt.value = '';
        allOpt.textContent = `All Openings (${bot.gamesAnalyzed} games)`;
        hmOpeningSelect.appendChild(allOpt);
        const opHms = bot.openingHeatmaps && typeof bot.openingHeatmaps === 'object' ? bot.openingHeatmaps : null;
        if (opHms) {
          const entries = Object.entries(opHms).sort((a, b) => (b[1].games || 0) - (a[1].games || 0));
          for (const [opName, opData] of entries) {
            const opt = document.createElement('option');
            opt.value = opName;
            opt.textContent = `${opName} (${opData.games} game${opData.games === 1 ? '' : 's'})`;
            hmOpeningSelect.appendChild(opt);
          }
          hmOpeningSelect.disabled = entries.length === 0;
        } else {
          hmOpeningSelect.disabled = true;
        }
        hmOpeningSelect.value = '';
      }
      document.querySelectorAll('[data-hm-piece]').forEach((b) => {
        b.classList.toggle('active', b.dataset.hmPiece === activeHeatmapPiece);
      });
      renderHeatmapModalContent(bot);
      heatmapModal.classList.remove('hidden');
    }

    function closeHeatmapModal() {
      heatmapModal.classList.add('hidden');
    }

    btnViewHeatmap.addEventListener('click', () => openHeatmapModal(getActiveCustomBot(), 'all'));
    btnCloseHeatmap.addEventListener('click', () => closeHeatmapModal());
    heatmapBackdrop.addEventListener('click', () => closeHeatmapModal());
    if (hmOpeningSelect) {
      hmOpeningSelect.addEventListener('change', () => {
        activeHeatmapOpening = hmOpeningSelect.value || '';
        renderHeatmapModalContent(getActiveCustomBot());
      });
    }

    // Opening Repertoire Preferences (Creator Accordion & Bot Edit Modal)
    const REP_RESPONSE_DOM_MAP = [
      ['w-vs-e5', 'vsE5'],
      ['w-vs-sicilian', 'vsSicilian'],
      ['w-vs-french', 'vsFrench'],
      ['w-vs-carokann', 'vsCaroKann'],
      ['w-vs-scandi', 'vsScandi'],
      ['w-vs-pirc', 'vsPircModern'],
      ['w-vs-d5', 'vsD5'],
      ['w-vs-nf6', 'vsNf6']
    ];

    function fillPresetSelect(sel, items) {
      if (!sel || !Array.isArray(items)) return;
      sel.innerHTML = '';
      for (const item of items) {
        const opt = document.createElement('option');
        opt.value = item.id;
        opt.textContent = item.label;
        sel.appendChild(opt);
      }
    }

    function populateRepertoireForm(prefix) {
      const presets = BotCreator.REPERTOIRE_PRESETS;
      fillPresetSelect(document.getElementById(`${prefix}-white-primary`), presets.whitePrimary);
      for (const [domKey, slotKey] of REP_RESPONSE_DOM_MAP) {
        fillPresetSelect(
          document.getElementById(`${prefix}-${domKey}`),
          presets.whiteResponses[slotKey]
        );
      }
      fillPresetSelect(document.getElementById(`${prefix}-black-e4`), presets.blackVsE4);
      fillPresetSelect(document.getElementById(`${prefix}-black-d4`), presets.blackVsD4);
    }

    function readRepertoireForm(prefix) {
      const whiteResponses = {};
      for (const [domKey, slotKey] of REP_RESPONSE_DOM_MAP) {
        const el = document.getElementById(`${prefix}-${domKey}`);
        whiteResponses[slotKey] = el ? el.value : '';
      }
      const wpEl = document.getElementById(`${prefix}-white-primary`);
      const be4El = document.getElementById(`${prefix}-black-e4`);
      const bd4El = document.getElementById(`${prefix}-black-d4`);
      const boostEl = document.getElementById(`${prefix}-boost-mode`);
      return BotCreator.normalizeOpeningPrefs({
        whitePrimary: wpEl ? wpEl.value : '',
        whiteResponses,
        blackVsE4: be4El ? be4El.value : '',
        blackVsD4: bd4El ? bd4El.value : '',
        boostMode: boostEl ? boostEl.value : 'high'
      });
    }

    function writeRepertoireForm(prefix, rawPrefs) {
      const p = BotCreator.normalizeOpeningPrefs(rawPrefs);
      const wpEl = document.getElementById(`${prefix}-white-primary`);
      if (wpEl) wpEl.value = p.whitePrimary;
      for (const [domKey, slotKey] of REP_RESPONSE_DOM_MAP) {
        const el = document.getElementById(`${prefix}-${domKey}`);
        if (el) el.value = p.whiteResponses[slotKey] || '';
      }
      const be4El = document.getElementById(`${prefix}-black-e4`);
      if (be4El) be4El.value = p.blackVsE4;
      const bd4El = document.getElementById(`${prefix}-black-d4`);
      if (bd4El) bd4El.value = p.blackVsD4;
      const boostEl = document.getElementById(`${prefix}-boost-mode`);
      if (boostEl) boostEl.value = p.boostMode;
    }

    function updateCreatorRepBadge() {
      if (!creatorRepBadge) return;
      const prefs = readRepertoireForm('rep');
      creatorRepBadge.textContent = BotCreator.hasAnyOpeningPref(prefs)
        ? BotCreator.summarizeOpeningPrefs(prefs)
        : 'Auto';
    }

    populateRepertoireForm('rep');
    populateRepertoireForm('mrep');
    updateCreatorRepBadge();

    ['white-primary', 'black-e4', 'black-d4', 'boost-mode', ...REP_RESPONSE_DOM_MAP.map(([d]) => d)].forEach(
      (suffix) => {
        const el = document.getElementById(`rep-${suffix}`);
        if (el) el.addEventListener('change', updateCreatorRepBadge);
      }
    );

    function openRepertoireModal(bot) {
      if (!bot) return;
      writeRepertoireForm('mrep', bot.openingPrefs);
      if (repertoireSubtitle) {
        repertoireSubtitle.textContent = `Editing ${bot.name} • boosts matching book lines & early-opening moves`;
      }
      repertoireModal.classList.remove('hidden');
    }

    function closeRepertoireModal() {
      repertoireModal.classList.add('hidden');
    }

    btnEditRepertoire.addEventListener('click', () => openRepertoireModal(getActiveCustomBot()));
    btnCloseRepertoire.addEventListener('click', () => closeRepertoireModal());
    repertoireBackdrop.addEventListener('click', () => closeRepertoireModal());
    btnResetRepertoire.addEventListener('click', () => {
      writeRepertoireForm('mrep', null);
    });
    btnSaveRepertoire.addEventListener('click', () => {
      const bot = getActiveCustomBot();
      if (!bot) return;
      bot.openingPrefs = readRepertoireForm('mrep');
      BotCreator.saveBotsList(savedBots);
      renderSavedBotsDropdown();
      renderStatusCard();
      closeRepertoireModal();
    });
    document.querySelectorAll('[data-hm-piece]').forEach((btn) => {
      btn.addEventListener('click', () => {
        activeHeatmapPiece = btn.dataset.hmPiece || 'all';
        document.querySelectorAll('[data-hm-piece]').forEach((b) => {
          b.classList.toggle('active', b === btn);
        });
        renderHeatmapModalContent(getActiveCustomBot());
      });
    });

    function registerAndActivateNewBot(newBot, showHeatmapAfter = false) {
      savedBots.unshift(newBot);
      activeCustomBotId = newBot.id;
      BotCreator.saveBotsList(savedBots);
      renderSavedBotsDropdown();
      startNewCustomBotGame();
      if (showHeatmapAfter && newBot.pieceHeatmap) {
        openHeatmapModal(newBot, 'all');
      }
    }

    function parseUserDateToUtcMs(rawStr, isEndOfDay) {
      const s = (rawStr || '').trim();
      if (!s) return null;
      let y, m, d;
      // Support YYYY-MM-DD or YYYY/MM/DD
      let match = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/.exec(s);
      if (match) {
        y = parseInt(match[1], 10);
        m = parseInt(match[2], 10);
        d = parseInt(match[3], 10);
      } else {
        // Support DD/MM/YYYY or DD-MM-YYYY
        match = /^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/.exec(s);
        if (!match) return null;
        d = parseInt(match[1], 10);
        m = parseInt(match[2], 10);
        y = parseInt(match[3], 10);
      }
      if (!y || m < 1 || m > 12 || d < 1 || d > 31) return null;
      return isEndOfDay
        ? Date.UTC(y, m - 1, d, 23, 59, 59, 999)
        : Date.UTC(y, m - 1, d, 0, 0, 0, 0);
    }

    function bindEasyDateInput(inputEl) {
      if (!inputEl) return;
      inputEl.addEventListener('input', (e) => {
        const val = inputEl.value;
        // If user is pasting or typing YYYY-MM-DD, leave it alone
        if (/^\d{4}-/.test(val)) return;
        const digits = val.replace(/\D/g, '').slice(0, 8);
        let formatted = digits;
        if (digits.length > 4) {
          formatted = `${digits.slice(0, 2)}/${digits.slice(2, 4)}/${digits.slice(4)}`;
        } else if (digits.length > 2) {
          formatted = `${digits.slice(0, 2)}/${digits.slice(2)}`;
        }
        if (inputEl.value !== formatted) {
          inputEl.value = formatted;
        }
      });
    }

    bindEasyDateInput(creatorDateFrom);
    bindEasyDateInput(creatorDateTo);
    bindEasyDateInput(insightsDateFrom);
    bindEasyDateInput(insightsDateTo);

    function resolveTimeRangeMs(rangeVal, fromInput, toInput) {
      const now = Date.now();
      if (rangeVal === '7d') return { sinceMs: now - 7 * 86400000, untilMs: now };
      if (rangeVal === '30d') return { sinceMs: now - 30 * 86400000, untilMs: now };
      if (rangeVal === '90d') return { sinceMs: now - 90 * 86400000, untilMs: now };
      if (rangeVal === '365d') return { sinceMs: now - 365 * 86400000, untilMs: now };
      if (rangeVal === 'custom') {
        const sinceMs = parseUserDateToUtcMs(fromInput && fromInput.value, false);
        const untilMs = parseUserDateToUtcMs(toInput && toInput.value, true);
        return { sinceMs, untilMs };
      }
      return { sinceMs: null, untilMs: null };
    }

    if (creatorTimeRange && creatorCustomDates) {
      creatorTimeRange.addEventListener('change', () => {
        creatorCustomDates.classList.toggle('hidden', creatorTimeRange.value !== 'custom');
      });
    }

    btnCloneOnline.addEventListener('click', async () => {
      const username = creatorUsername.value.trim();
      const nickname = creatorBotNickname.value.trim();
      if (!username) {
        showCreatorFeedback('Please enter a player username.', true);
        return;
      }

      btnCloneOnline.disabled = true;
      try {
        const rawSample = creatorSampleSize.value;
        const sampleCount = rawSample === 'all' ? 'all' : parseInt(rawSample, 10) || 120;
        const timeFormat = creatorTimeFormat.value || 'all';
        const { sinceMs, untilMs } = resolveTimeRangeMs(
          creatorTimeRange ? creatorTimeRange.value : 'all',
          creatorDateFrom,
          creatorDateTo
        );
        const openingPrefs = readRepertoireForm('rep');
        const fetcher =
          creatorSource === 'chesscom'
            ? BotCreator.fetchChessComPgn
            : BotCreator.fetchLichessPgn;

        const { pgnText, resolvedUsername, source } = await fetcher(
          username,
          sampleCount,
          timeFormat,
          (msg) => showCreatorFeedback(msg, false, false),
          openingPrefs,
          { sinceMs, untilMs }
        );

        const created = await BotCreator.buildBotFromPgn({
          pgnText,
          targetPlayer: resolvedUsername,
          customName: nickname || resolvedUsername,
          source,
          maxGames: sampleCount,
          timeFormat,
          openingPrefs,
          moveEngine: builderMoveEngine,
          onProgress: (msg) => showCreatorFeedback(msg, false, false)
        });

        creatorUsername.value = '';
        creatorBotNickname.value = '';
        creatorFeedback.className = 'feedback-msg';
        registerAndActivateNewBot(created, true);
        if (builderMoveEngine === 'maia-stockfish' && created.moveEngine !== 'maia-stockfish') {
          showFeedback(
            `${created.name} is ~${created.elo} Elo (outside 1100–2100), so Stockfish Only was selected.`
          );
        }
      } catch (err) {
        showCreatorFeedback(err.message || 'Failed to build bot from online games.', true);
      } finally {
        btnCloneOnline.disabled = false;
      }
    });

    function populateDetectedPlayers(pgnText) {
      if (!creatorPgnPlayerPick || !creatorPgnPlayerPickGroup || typeof BotCreator.summarizePlayers !== 'function') {
        return { totalGames: 0, players: [] };
      }
      const summary = BotCreator.summarizePlayers(pgnText, 25);
      creatorPgnPlayerPick.innerHTML = '';
      if (!summary.players || summary.players.length === 0) {
        creatorPgnPlayerPickGroup.classList.add('hidden');
        return summary;
      }
      const placeholder = document.createElement('option');
      placeholder.value = '';
      placeholder.textContent = `Auto-detect (${summary.players[0].name})`;
      creatorPgnPlayerPick.appendChild(placeholder);

      for (const p of summary.players) {
        const opt = document.createElement('option');
        opt.value = p.name;
        opt.textContent = `${p.name} — ${p.total} games (W: ${p.white}, B: ${p.black})`;
        creatorPgnPlayerPick.appendChild(opt);
      }

      creatorPgnPlayerPickGroup.classList.remove('hidden');
      if (!creatorPgnPlayer.value.trim()) {
        creatorPgnPlayer.value = summary.players[0].name;
        creatorPgnPlayerPick.value = summary.players[0].name;
      } else {
        creatorPgnPlayerPick.value = summary.players.some((p) => p.name === creatorPgnPlayer.value.trim())
          ? creatorPgnPlayer.value.trim()
          : '';
      }
      return summary;
    }

    async function loadPgnFilesIntoCreator(fileList, sourceLabel) {
      const files = Array.from(fileList || []).filter((f) => /\.(pgn|txt)$/i.test(f.name));
      if (files.length === 0) {
        showCreatorFeedback(`No .pgn or .txt files found in ${sourceLabel}.`, true);
        return;
      }
      try {
        showCreatorFeedback(`Reading ${files.length} file(s)…`, false, false);
        const chunks = [];
        let totalBytes = 0;
        for (let i = 0; i < files.length; i++) {
          const txt = await files[i].text();
          if (txt && txt.trim()) {
            chunks.push(txt.trim());
            totalBytes += txt.length;
          }
          if (i > 0 && i % 25 === 0) {
            showCreatorFeedback(`Reading file ${i + 1} of ${files.length}…`, false, false);
            await new Promise((r) => setTimeout(r, 0));
          }
        }
        const combined = chunks.join('\n\n');
        if (!combined) {
          showCreatorFeedback(`Selected ${sourceLabel} contained no PGN text.`, true);
          return;
        }
        uploadedPgnBuffer = combined;
        creatorPgnText.value =
          combined.length > 12000 ? combined.slice(0, 12000) + '\n📎 [Full file loaded]' : combined;
        const summary = populateDetectedPlayers(combined);
        const sizeLabel =
          totalBytes >= 1024 * 1024
            ? `${(totalBytes / (1024 * 1024)).toFixed(1)} MB`
            : `${Math.max(1, Math.round(totalBytes / 1024))} KB`;
        const gamesLabel = summary.totalGames > 0 ? `, ~${summary.totalGames.toLocaleString()} game(s)` : '';
        showCreatorFeedback(`Loaded ${chunks.length} file(s) from ${sourceLabel} (${sizeLabel}${gamesLabel}).`);
      } catch (_) {
        showCreatorFeedback(`Could not read PGN files from ${sourceLabel}.`, true);
      }
    }

    creatorPgnFile.addEventListener('change', async () => {
      if (!creatorPgnFile.files || creatorPgnFile.files.length === 0) return;
      const label = creatorPgnFile.files.length === 1 ? `"${creatorPgnFile.files[0].name}"` : 'selected files';
      await loadPgnFilesIntoCreator(creatorPgnFile.files, label);
    });

    if (creatorPgnFolder) {
      creatorPgnFolder.addEventListener('change', async () => {
        if (!creatorPgnFolder.files || creatorPgnFolder.files.length === 0) return;
        const firstPath = creatorPgnFolder.files[0].webkitRelativePath || '';
        const folderName = firstPath.includes('/') ? firstPath.split('/')[0] : 'folder';
        await loadPgnFilesIntoCreator(creatorPgnFolder.files, `"${folderName}"`);
      });
    }

    if (creatorPgnPlayerPick) {
      creatorPgnPlayerPick.addEventListener('change', () => {
        if (creatorPgnPlayerPick.value) {
          creatorPgnPlayer.value = creatorPgnPlayerPick.value;
        }
      });
    }

    btnClonePgn.addEventListener('click', async () => {
      const rawPgn =
        uploadedPgnBuffer && creatorPgnText.value.includes('📎 [Full file loaded]')
          ? uploadedPgnBuffer
          : creatorPgnText.value;

      if (!rawPgn || !rawPgn.trim()) {
        showCreatorFeedback('Please upload a .pgn file/folder or paste PGN games first.', true);
        return;
      }

      btnClonePgn.disabled = true;
      try {
        const rawSample = creatorSampleSize.value;
        const sampleCount = rawSample === 'all' ? 'all' : parseInt(rawSample, 10) || 120;
        const timeFormat = creatorTimeFormat.value || 'all';
        const colorFilter = creatorPgnColor ? creatorPgnColor.value : 'both';
        const target = creatorPgnPlayer.value.trim();
        const openingPrefs = readRepertoireForm('rep');
        const created = await BotCreator.buildBotFromPgn({
          pgnText: rawPgn,
          targetPlayer: target,
          customName: target,
          source: 'pgn',
          maxGames: sampleCount,
          timeFormat,
          colorFilter,
          openingPrefs,
          moveEngine: builderMoveEngine,
          onProgress: (msg) => showCreatorFeedback(msg, false, false)
        });

        uploadedPgnBuffer = '';
        creatorPgnText.value = '';
        creatorPgnPlayer.value = '';
        creatorPgnFile.value = '';
        if (creatorPgnFolder) creatorPgnFolder.value = '';
        if (creatorPgnPlayerPick) creatorPgnPlayerPick.innerHTML = '';
        if (creatorPgnPlayerPickGroup) creatorPgnPlayerPickGroup.classList.add('hidden');
        creatorFeedback.className = 'feedback-msg';
        registerAndActivateNewBot(created, true);
        if (builderMoveEngine === 'maia-stockfish' && created.moveEngine !== 'maia-stockfish') {
          showFeedback(
            `${created.name} is ~${created.elo} Elo (outside 1100–2100), so Stockfish Only was selected.`
          );
        }
      } catch (err) {
        showCreatorFeedback(err.message || 'Failed to analyze PGN.', true);
      } finally {
        btnClonePgn.disabled = false;
      }
    });

    bindPercentSlider(rngManElo, lblManElo, null);
    bindPercentSlider(rngManAggr, lblManAggr, null);
    bindPercentSlider(rngManTrade, lblManTrade, null);
    bindPercentSlider(rngManSharp, lblManSharp, null);
    bindPercentSlider(rngManBishop, lblManBishop, null);
    bindPercentSlider(rngManCastle, lblManCastle, null);
    bindPercentSlider(rngManVol, lblManVol, null);
    bindPercentSlider(rngManKing, lblManKing, null);
    bindPercentSlider(rngManSac, lblManSac, null);

    btnCreateManual.addEventListener('click', () => {
      const name = manualBotName.value.trim() || 'Custom Rival';
      const created = BotCreator.createManualBot({
        name,
        elo: rngManElo.value,
        aggression: rngManAggr.value,
        tradeRate: rngManTrade.value,
        sharpness: rngManSharp.value,
        bishopAffinity: rngManBishop.value,
        castleUrgency: rngManCastle.value,
        volatility: rngManVol.value,
        endgameKing: rngManKing.value,
        sacrificeRate: rngManSac.value,
        openingPrefs: readRepertoireForm('rep'),
        moveEngine: builderMoveEngine
      });
      manualBotName.value = '';
      registerAndActivateNewBot(created);
    });

    // User Manual Overlay Controls
    function activateManualSection(secId) {
      document.querySelectorAll('[data-manual-sec]').forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.manualSec === secId);
      });
      manualModal.querySelectorAll('.manual-section').forEach((sec) => {
        sec.classList.toggle('active', sec.id === `manual-sec-${secId}`);
      });
    }

    function openManual(secId = 'overview') {
      activateManualSection(secId);
      manualModal.classList.remove('hidden');
    }

    function closeManual() {
      manualModal.classList.add('hidden');
    }

    btnTraitsHelp.addEventListener('click', () => openManual('traits'));
    btnCloseManual.addEventListener('click', () => closeManual());
    manualBackdrop.addEventListener('click', () => closeManual());

    document.querySelectorAll('[data-manual-sec]').forEach((btn) => {
      btn.addEventListener('click', () => activateManualSection(btn.dataset.manualSec));
    });

    function syncSettingsUI() {
      if (setCoords) setCoords.checked = !!boardUI.showCoordinates;
      if (setHints) setHints.checked = !!boardUI.showLegalHints;
      if (setEvalBar && chkEvalBar) setEvalBar.checked = !!chkEvalBar.checked;
      if (setBestArrow && chkBestArrow) setBestArrow.checked = !!chkBestArrow.checked;
      if (setTouchDraw) {
        setTouchDraw.checked = !!(
          ChessApp.iosUI &&
          typeof ChessApp.iosUI.isTouchDrawActive === 'function' &&
          ChessApp.iosUI.isTouchDrawActive()
        );
      }
      if (btnSetReviewGame) {
        btnSetReviewGame.disabled = engine.timeline.length <= 1;
      }
      if (setSound) setSound.checked = !!sound.isEnabled();
      if (setPuzzleAutoNext) setPuzzleAutoNext.checked = !!puzzleAutoNext;
      if (setHumanPacing) setHumanPacing.checked = !!humanPacingEnabled;
      if (setCustomSpeed) setCustomSpeed.value = customThinkSpeed;
      if (setAnalysisMultiPv) setAnalysisMultiPv.value = String(analysisMultiPv);
      if (setAnalysisDepth) setAnalysisDepth.value = String(analysisDepth);
      if (setCloudEval) setCloudEval.checked = !!cloudEvalEnabled;
      if (setHashSize) setHashSize.value = String(engineHashMb);
      if (setStudyDepth) setStudyDepth.value = String(studyDepth);
      if (setStudyTime) setStudyTime.value = String(studyMoveTime);
      if (setStudyEngine) setStudyEngine.checked = !!studyEngineEnabled;
    }

    function activateSettingsSection(secId = 'board') {
      document.querySelectorAll('[data-settings-sec]').forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.settingsSec === secId);
      });
      ['board', 'gameplay', 'engine', 'shortcuts'].forEach((id) => {
        const el = document.getElementById(`settings-sec-${id}`);
        if (el) el.classList.toggle('active', id === secId);
      });
    }

    function openSettings(secId = 'board') {
      syncSettingsUI();
      activateSettingsSection(secId);
      if (settingsModal) settingsModal.classList.remove('hidden');
    }

    function closeSettings() {
      if (settingsModal) settingsModal.classList.add('hidden');
    }

    if (btnHeaderSettings) btnHeaderSettings.addEventListener('click', () => openSettings('board'));
    if (btnIosPanelSettings) btnIosPanelSettings.addEventListener('click', () => openSettings('board'));
    if (btnCloseSettings) btnCloseSettings.addEventListener('click', () => closeSettings());
    if (settingsBackdrop) settingsBackdrop.addEventListener('click', () => closeSettings());

    document.querySelectorAll('[data-settings-sec]').forEach((btn) => {
      btn.addEventListener('click', () => activateSettingsSection(btn.dataset.settingsSec));
    });

    if (setCoords) {
      setCoords.addEventListener('change', () => {
        boardUI.setShowCoordinates(setCoords.checked);
        safeStorage.setItem('chess_show_coords', String(setCoords.checked));
      });
    }
    if (setHints) {
      setHints.addEventListener('change', () => {
        boardUI.setShowLegalHints(setHints.checked);
        safeStorage.setItem('chess_show_hints', String(setHints.checked));
      });
    }
    if (setEvalBar) {
      setEvalBar.addEventListener('change', () => {
        if (chkEvalBar) chkEvalBar.checked = setEvalBar.checked;
        syncModeVisibility();
      });
    }
    if (setBestArrow) {
      setBestArrow.addEventListener('change', () => {
        if (chkBestArrow) chkBestArrow.checked = setBestArrow.checked;
        renderEvalUI(latestEvalData);
      });
    }
    if (setTouchDraw) {
      setTouchDraw.addEventListener('change', () => {
        if (ChessApp.iosUI && typeof ChessApp.iosUI.setTouchDrawState === 'function') {
          ChessApp.iosUI.setTouchDrawState(setTouchDraw.checked);
        }
      });
    }
    if (btnSetFlip) {
      btnSetFlip.addEventListener('click', () => {
        boardUI.flip();
        evalBarEl.setAttribute('data-orientation', boardUI.orientation);
        renderPlayerBars();
      });
    }
    if (btnSetClearArrows) {
      btnSetClearArrows.addEventListener('click', () => {
        boardUI.clearAnnotations();
        closeSettings();
      });
    }
    if (btnSetReviewGame) {
      btnSetReviewGame.addEventListener('click', () => {
        closeSettings();
        if (btnReviewThisGame && engine.timeline.length > 1) {
          btnReviewThisGame.click();
        }
      });
    }
    if (setCustomSpeed) {
      setCustomSpeed.addEventListener('change', () => {
        customThinkSpeed = setCustomSpeed.value || 'balanced';
        safeStorage.setItem('chess_custom_speed', customThinkSpeed);
        document.querySelectorAll('.speed-btn[data-cspeed]').forEach((b) => {
          const active = b.dataset.cspeed === customThinkSpeed;
          b.classList.toggle('active', active);
          b.setAttribute('aria-checked', active ? 'true' : 'false');
        });
      });
    }
    if (setSound) {
      setSound.addEventListener('change', () => {
        sound.setEnabled(setSound.checked);
      });
    }
    if (setPuzzleAutoNext) {
      setPuzzleAutoNext.addEventListener('change', () => {
        puzzleAutoNext = setPuzzleAutoNext.checked;
        safeStorage.setItem('chess_puzzle_auto_next', puzzleAutoNext ? 'true' : 'false');
        if (!puzzleAutoNext && puzzleAutoNextTimer) {
          clearTimeout(puzzleAutoNextTimer);
          puzzleAutoNextTimer = null;
        } else if (
          appMode === 'puzzle' &&
          puzzleAutoNext &&
          puzzleState === 'solved' &&
          !isBlunderReviewPuzzle()
        ) {
          loadNextPuzzle();
        }
      });
    }
    if (setHumanPacing) {
      setHumanPacing.addEventListener('change', () => {
        humanPacingEnabled = setHumanPacing.checked;
        safeStorage.setItem('chess_human_pacing', String(humanPacingEnabled));
      });
    }
    if (setAnalysisMultiPv) {
      setAnalysisMultiPv.addEventListener('change', () => {
        const val = parseInt(setAnalysisMultiPv.value, 10);
        analysisMultiPv = [1, 2, 3, 5].includes(val) ? val : 3;
        safeStorage.setItem('chess_analysis_multipv', String(analysisMultiPv));
        latestEvalData = null;
        if (appMode === 'analyze') {
          syncEngineTasks();
        }
      });
    }
    if (setAnalysisDepth) {
      setAnalysisDepth.addEventListener('change', () => {
        const val = parseInt(setAnalysisDepth.value, 10);
        analysisDepth = [14, 18, 22, 26, 0].includes(val) ? val : 18;
        safeStorage.setItem('chess_analysis_depth', String(analysisDepth));
        latestEvalData = null;
        if (appMode === 'analyze') {
          syncEngineTasks();
        }
      });
    }
    if (setCloudEval) {
      setCloudEval.addEventListener('change', () => {
        cloudEvalEnabled = setCloudEval.checked;
        safeStorage.setItem('chess_cloud_eval', String(cloudEvalEnabled));
        latestEvalData = null;
        if (appMode === 'analyze' || appMode === 'study') {
          syncEngineTasks();
        }
      });
    }
    const resyncEngine = () => {
      latestEvalData = null;
      if (appMode === 'analyze' || appMode === 'study') syncEngineTasks();
    };
    if (setHashSize) {
      setHashSize.addEventListener('change', () => {
        const val = parseInt(setHashSize.value, 10);
        engineHashMb = [32, 64, 128, 256].includes(val) ? val : 64;
        safeStorage.setItem('chess_engine_hash', String(engineHashMb));
        stockfish.setHashSize(engineHashMb);
        resyncEngine();
      });
    }
    if (setStudyDepth) {
      setStudyDepth.addEventListener('change', () => {
        const val = parseInt(setStudyDepth.value, 10);
        studyDepth = [10, 12, 14, 18, 22].includes(val) ? val : 14;
        safeStorage.setItem('chess_study_depth', String(studyDepth));
        resyncEngine();
      });
    }
    if (setStudyTime) {
      setStudyTime.addEventListener('change', () => {
        const val = parseInt(setStudyTime.value, 10);
        studyMoveTime = [0, 1000, 2500, 5000].includes(val) ? val : 2500;
        safeStorage.setItem('chess_study_time', String(studyMoveTime));
        resyncEngine();
      });
    }
    if (setStudyEngine) {
      setStudyEngine.addEventListener('change', () => {
        studyEngineEnabled = setStudyEngine.checked;
        safeStorage.setItem('chess_study_engine', studyEngineEnabled ? 'true' : 'false');
        if (!studyEngineEnabled) {
          renderStudyEvalPanel(null, null);
        }
        syncAllUI();
      });
    }

    // Opening & Variation Selector Events
    openingSearchInput.addEventListener('input', () => {
      applyOpeningSearch(openingSearchInput.value);
    });

    openingFamilySelect.addEventListener('change', () => {
      populateVariationSelect(openingFamilySelect.value, 0);
    });

    openingVariationSelect.addEventListener('change', () => {
      updateOpeningPreview();
    });

    btnRandomOpening.addEventListener('click', () => {
      openingSearchInput.value = '';
      filteredCatalog = openingsCatalog;
      openingMatchCount.textContent = `${totalCatalogLines.toLocaleString()} lines`;
      const popularPool = openingsCatalog.filter((f) => f.popular);
      const pool = popularPool.length > 0 ? popularPool : openingsCatalog;
      if (pool.length === 0) return;

      const randomFam = pool[Math.floor(Math.random() * pool.length)];
      const randomVarIdx = Math.floor(Math.random() * randomFam.variations.length);
      populateFamilySelect(openingsCatalog, randomFam.name);
      populateVariationSelect(randomFam.name, randomVarIdx);
    });

    // Transport & Board Action Buttons
    btnFirst.addEventListener('click', () => {
      if (appMode !== 'analyze' && appMode !== 'review' && appMode !== 'guess-elo') return;
      if (appMode === 'guess-elo') stopGuessAutoplay();
      exitReviewRetryIfNeeded();
      engine.goToStart();
      boardUI.clearSelection();
      syncAllUI();
    });

    btnPrev.addEventListener('click', () => {
      if (appMode !== 'analyze' && appMode !== 'review' && appMode !== 'guess-elo') return;
      if (appMode === 'guess-elo') stopGuessAutoplay();
      exitReviewRetryIfNeeded();
      if (engine.stepBack()) {
        boardUI.clearSelection();
        syncAllUI();
      }
    });

    btnNext.addEventListener('click', () => {
      if (appMode !== 'analyze' && appMode !== 'review' && appMode !== 'guess-elo') return;
      if (appMode === 'guess-elo') stopGuessAutoplay();
      exitReviewRetryIfNeeded();
      if (engine.stepForward()) {
        const m = engine.getLastMove();
        if (m) sound.playForMove(m, engine.getGameStatus());
        boardUI.clearSelection();
        syncAllUI();
      }
    });

    btnLast.addEventListener('click', () => {
      if (appMode !== 'analyze' && appMode !== 'review' && appMode !== 'guess-elo') return;
      if (appMode === 'guess-elo') stopGuessAutoplay();
      exitReviewRetryIfNeeded();
      engine.goToEnd();
      boardUI.clearSelection();
      syncAllUI();
    });

    btnFlip.addEventListener('click', () => {
      boardUI.flip();
      evalBarEl.setAttribute('data-orientation', boardUI.orientation);
      renderPlayerBars();
    });

    btnUndo.addEventListener('click', () => {
      if (
        appMode !== 'analyze' &&
        appMode !== 'play' &&
        appMode !== 'maia' &&
        appMode !== 'custom'
      ) {
        return;
      }
      if (isBotMatchMode()) {
        cancelAllBotSearches();
        lastCustomBotNote = '';
        engine.goToEnd();
        if (engine.turn === playerColor && engine.currentIndex >= 2) {
          engine.undoMove();
          engine.undoMove();
        } else if (engine.turn === botColor && engine.currentIndex >= 1) {
          engine.undoMove();
        }
        boardUI.clearSelection();
        syncAllUI();
        return;
      }

      if (engine.undoMove()) {
        boardUI.clearSelection();
        syncAllUI();
      }
    });

    btnReset.addEventListener('click', () => {
      if (appMode === 'play') {
        startNewBotGame();
        return;
      }
      if (appMode === 'maia') {
        startNewMaiaGame();
        return;
      }
      if (appMode === 'custom') {
        startNewCustomBotGame();
        return;
      }
      if (appMode === 'puzzle') {
        retryCurrentPuzzle();
        return;
      }
      if (appMode === 'course') {
        restartCourseChapter();
        return;
      }
      if (appMode === 'study') {
        jumpToStudyNode(studyManager.getActiveChapter()?.root || null);
        return;
      }
      resetToStandardPosition();
    });

    btnClearArrows.addEventListener('click', () => {
      boardUI.clearAnnotations();
    });

    // FEN / PGN Load & Copy (Analyze Mode)
    btnLoadFen.addEventListener('click', () => {
      cancelAllBotSearches();
      const res = engine.loadFEN(fenInput.value);
      if (!res.ok) {
        showFeedback(res.error, true);
        return;
      }
      latestEvalData = null;
      boardUI.clearSelection();
      boardUI.clearAnnotations();
      boardUI.setEngineArrow(null);
      syncAllUI();
      showFeedback('Position loaded from FEN.');
    });

    btnCopyFen.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(engine.getFEN());
        showFeedback('FEN copied to clipboard.');
      } catch (_) {
        fenInput.select();
        document.execCommand('copy');
        showFeedback('FEN copied.');
      }
    });

    btnLoadPgn.addEventListener('click', () => {
      cancelAllBotSearches();
      const res = engine.loadPGN(pgnInput.value);
      if (!res.ok) {
        showFeedback(res.error, true);
        return;
      }
      latestEvalData = null;
      boardUI.clearSelection();
      boardUI.clearAnnotations();
      boardUI.setEngineArrow(null);
      syncAllUI();
      showFeedback(`Loaded PGN (${res.movesLoaded} plies).`);
    });

    btnCopyPgn.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(engine.exportPGN());
        showFeedback('PGN copied to clipboard.');
      } catch (_) {
        pgnInput.select();
        document.execCommand('copy');
        showFeedback('PGN copied.');
      }
    });

    // Keyboard Shortcuts
    global.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        if (!repertoireModal.classList.contains('hidden')) {
          closeRepertoireModal();
          return;
        }
        if (!heatmapModal.classList.contains('hidden')) {
          closeHeatmapModal();
          return;
        }
        if (botCreatorModal && !botCreatorModal.classList.contains('hidden')) {
          setCustomSubTab('play');
          return;
        }
        if (botTuneModal && !botTuneModal.classList.contains('hidden')) {
          botTuneModal.classList.add('hidden');
          return;
        }
        if (!manualModal.classList.contains('hidden')) {
          closeManual();
          return;
        }
        if (settingsModal && !settingsModal.classList.contains('hidden')) {
          closeSettings();
          return;
        }
        if (leftDrawer.classList.contains('open')) {
          closeLeftDrawer();
          return;
        }
      }

      const tag = document.activeElement ? document.activeElement.tagName : '';
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

      if (e.key === '?' && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        if (!manualModal.classList.contains('hidden')) closeManual();
        else openManual('overview');
        return;
      }

      if (e.key === ',' && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        if (settingsModal && !settingsModal.classList.contains('hidden')) closeSettings();
        else openSettings('board');
        return;
      }

      if (
        !manualModal.classList.contains('hidden') ||
        (settingsModal && !settingsModal.classList.contains('hidden')) ||
        !repertoireModal.classList.contains('hidden') ||
        (heatmapModal && !heatmapModal.classList.contains('hidden')) ||
        (botCreatorModal && !botCreatorModal.classList.contains('hidden')) ||
        (botTuneModal && !botTuneModal.classList.contains('hidden'))
      ) {
        return;
      }

      if ((e.key === 'm' || e.key === 'M') && !e.ctrlKey && !e.metaKey && !e.altKey) {
        const devUi = document.documentElement && document.documentElement.dataset.deviceUi;
        if (devUi === 'iphone' || devUi === 'ipad') return;
        e.preventDefault();
        if (leftDrawer.classList.contains('open')) closeLeftDrawer();
        else openLeftDrawer();
        return;
      }

      if (appMode === 'blindfold' && blindfoldCtrl && blindfoldCtrl.handleKeydown(e)) {
        return;
      }

      if (appMode === 'analyze' || appMode === 'review' || appMode === 'guess-elo') {
        if (appMode === 'guess-elo') {
          if (e.key === ' ' && !e.ctrlKey && !e.metaKey && !e.altKey) {
            e.preventDefault();
            toggleGuessAutoplay();
            return;
          }
          if (e.key === 'Enter' && !e.ctrlKey && !e.metaKey && !e.altKey) {
            e.preventDefault();
            if (guessChallenge.finished) {
              restartGuessChallenge();
            } else if (!guessRevealed && activeGuessGame && !guessLoading) {
              submitGuessElo();
            } else if (guessRevealed) {
              advanceAfterGuessReveal();
            }
            return;
          }
        }
        if (e.key === 'ArrowLeft') {
          e.preventDefault();
          if (appMode === 'guess-elo') stopGuessAutoplay();
          exitReviewRetryIfNeeded();
          if (engine.stepBack()) {
            boardUI.clearSelection();
            syncAllUI();
          }
          return;
        } else if (e.key === 'ArrowRight') {
          e.preventDefault();
          if (appMode === 'guess-elo') stopGuessAutoplay();
          exitReviewRetryIfNeeded();
          if (engine.stepForward()) {
            const m = engine.getLastMove();
            if (m) sound.playForMove(m, engine.getGameStatus());
            boardUI.clearSelection();
            syncAllUI();
          }
          return;
        } else if (e.key === 'Home' || e.key === 'ArrowUp') {
          e.preventDefault();
          if (appMode === 'guess-elo') stopGuessAutoplay();
          exitReviewRetryIfNeeded();
          engine.goToStart();
          boardUI.clearSelection();
          syncAllUI();
          return;
        } else if (e.key === 'End' || e.key === 'ArrowDown') {
          e.preventDefault();
          if (appMode === 'guess-elo') stopGuessAutoplay();
          exitReviewRetryIfNeeded();
          engine.goToEnd();
          boardUI.clearSelection();
          syncAllUI();
          return;
        }
      }

      if (appMode === 'study' && !e.ctrlKey && !e.metaKey && !e.altKey) {
        const tag = document.activeElement ? document.activeElement.tagName : '';
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
        if (e.key === 'ArrowLeft') {
          e.preventDefault();
          stepStudyNode(-1);
          return;
        }
        if (e.key === 'ArrowRight') {
          e.preventDefault();
          stepStudyNode(1);
          return;
        }
        if (e.key === 'Home' || e.key === 'ArrowUp') {
          e.preventDefault();
          const ch = studyManager.getActiveChapter();
          if (ch) jumpToStudyNode(ch.root);
          return;
        }
        if (e.key === 'End' || e.key === 'ArrowDown') {
          e.preventDefault();
          const ch = studyManager.getActiveChapter();
          if (ch) jumpToStudyNode(studyManager.getMainlineEnd(ch.root));
          return;
        }
      }

      if (appMode === 'course' && !e.ctrlKey && !e.metaKey && !e.altKey) {
        if (e.key === 'ArrowLeft') {
          e.preventDefault();
          stepCourseNode(-1);
          return;
        }
        if (e.key === 'ArrowRight') {
          e.preventDefault();
          stepCourseNode(1);
          return;
        }
      }

      if (appMode === 'puzzle' && !e.ctrlKey && !e.metaKey && !e.altKey) {
        const k = e.key.toLowerCase();
        const inTimedChallenge = puzzleSubMode === 'rush' || puzzleSubMode === 'survival';
        if (k === 'h' && !inTimedChallenge) {
          e.preventDefault();
          showPuzzleHint();
          return;
        }
        if (k === 's' && !inTimedChallenge) {
          e.preventDefault();
          showPuzzleSolution();
          return;
        }
        if (k === 'r' && !inTimedChallenge) {
          e.preventDefault();
          retryCurrentPuzzle();
          return;
        }
        if ((k === 'n' || e.key === ' ') && !inTimedChallenge) {
          e.preventDefault();
          loadNextPuzzle();
          return;
        }
      }

      if (e.key === 'f' || e.key === 'F') {
        if (!e.ctrlKey && !e.metaKey && !e.altKey) {
          e.preventDefault();
          boardUI.flip();
          evalBarEl.setAttribute('data-orientation', boardUI.orientation);
          renderPlayerBars();
        }
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        btnUndo.click();
      }
    });

    ChessApp.instance = { engine, boardUI, sound, stockfish, BotCreator, syncAllUI, setAppMode };

    // =========================================================================
    // Player Insights & Mistake Analyzer Controller
    // =========================================================================
    (function initPlayerInsightsController() {
      if (!insightsOnlySection || !ChessApp.PlayerInsights) return;

      let insightsSource = 'lichess';
      let insightsAbort = null;
      let sfAbort = null;
      let insightsSfClient = null;
      let currentDataset = null;
      let currentReport = null;
      let uploadedInsightsPgn = '';
      let showAllOpenings = false;
      let showAllGames = false;

      ChessApp._cancelInsightsWork = () => {
        if (insightsAbort) {
          try { insightsAbort.abort(); } catch (_) {}
          insightsAbort = null;
        }
        if (sfAbort) {
          try { sfAbort.abort(); } catch (_) {}
          sfAbort = null;
        }
        if (insightsSfClient && typeof insightsSfClient.destroy === 'function') {
          insightsSfClient.destroy();
          insightsSfClient = null;
        }
      };

      const insightsColorBody = document.getElementById('insights-color-body');
      const insightsOpeningsSort = document.getElementById('insights-openings-sort');
      const btnInsightsOpeningsToggle = document.getElementById('btn-insights-openings-toggle');
      const insightsPuzzlesFilters = document.getElementById('insights-puzzles-filters');
      const insightsPuzzleSeverity = document.getElementById('insights-puzzle-severity');
      const insightsPuzzlePhase = document.getElementById('insights-puzzle-phase');
      const insightsPuzzleOpening = document.getElementById('insights-puzzle-opening');
      const insightsGamesFilter = document.getElementById('insights-games-filter');
      const insightsGamesSort = document.getElementById('insights-games-sort');
      const insightsGamesBody = document.getElementById('insights-games-body');
      const insightsGamesMoreWrap = document.getElementById('insights-games-more-wrap');
      const btnInsightsGamesToggle = document.getElementById('btn-insights-games-toggle');
      const insightsReportTitle = document.getElementById('insights-report-title');
      const btnInsightsSave = document.getElementById('btn-insights-save');
      const btnInsightsExport = document.getElementById('btn-insights-export');
      const insightsSavedCount = document.getElementById('insights-saved-count');
      const insightsSavedList = document.getElementById('insights-saved-list');

      const SAVED_INSIGHTS_KEY = 'chess_saved_insights';

      function loadSavedInsights() {
        try {
          const raw = safeStorage.getItem(SAVED_INSIGHTS_KEY);
          const parsed = raw ? JSON.parse(raw) : [];
          return Array.isArray(parsed) ? parsed : [];
        } catch (_) {
          return [];
        }
      }

      function persistSavedInsights(list) {
        try {
          const ok = safeStorage.setItem(SAVED_INSIGHTS_KEY, JSON.stringify(list.slice(0, 20)));
          if (ok === false) {
            showInsightsFeedback('Storage full • delete an older saved insight first.', true);
            return false;
          }
          return true;
        } catch (_) {
          showInsightsFeedback('Storage full • delete an older saved insight first.', true);
          return false;
        }
      }

      function renderSavedInsightsList() {
        if (!insightsSavedList) return;
        const list = loadSavedInsights();
        if (insightsSavedCount) insightsSavedCount.textContent = `${list.length}`;
        if (list.length === 0) {
          insightsSavedList.innerHTML =
            '<div class="insights-card-sub">No saved insights yet. Click Save Insight after analyzing.</div>';
          return;
        }
        insightsSavedList.innerHTML = list
          .map((item) => {
            const r = item.report || {};
            const accNote =
              r.overallAccuracy !== null && r.overallAccuracy !== undefined
                ? ` • ${r.overallAccuracy.toFixed(1)}%`
                : '';
            const savedDate = item.savedAt ? new Date(item.savedAt).toLocaleDateString() : '';
            return `
              <div class="insights-saved-item">
                <div class="insights-puzzle-info">
                  <div class="insights-puzzle-title">${escapeHtml(r.playerName || 'Player')} (${r.totalGames || 0}g)</div>
                  <div class="insights-puzzle-sub">${r.winRate ?? 0}% W${accNote} • ${escapeHtml(savedDate)}</div>
                </div>
                <div class="insights-saved-actions">
                  <button type="button" class="btn btn-xs btn-load-saved-insight" data-saved-id="${escapeHtml(item.id)}">Load</button>
                  <button type="button" class="btn btn-xs btn-del-saved-insight" data-saved-id="${escapeHtml(item.id)}" title="Delete" aria-label="Delete saved insight">✕</button>
                </div>
              </div>
            `;
          })
          .join('');

        insightsSavedList.querySelectorAll('.btn-load-saved-insight').forEach((btn) => {
          btn.addEventListener('click', () => {
            const id = btn.dataset.savedId;
            const entry = loadSavedInsights().find((x) => x.id === id);
            if (!entry || !entry.report) return;
            currentDataset = null;
            renderInsightsReport(entry.report, { savedAt: entry.savedAt, source: entry.source });
            showInsightsFeedback(`Loaded saved insight for ${entry.report.playerName}.`, false, true);
          });
        });

        insightsSavedList.querySelectorAll('.btn-del-saved-insight').forEach((btn) => {
          btn.addEventListener('click', () => {
            const id = btn.dataset.savedId;
            const next = loadSavedInsights().filter((x) => x.id !== id);
            persistSavedInsights(next);
            renderSavedInsightsList();
      ChessApp._refreshSavedInsights = renderSavedInsightsList;
          });
        });
      }

      if (btnInsightsSave) {
        btnInsightsSave.addEventListener('click', () => {
          if (!currentReport) return;
          const list = loadSavedInsights();
          const entry = {
            id: `ins_${Date.now()}`,
            savedAt: new Date().toISOString(),
            source: insightsSource,
            timeFormat: insightsTimeFormat ? insightsTimeFormat.value : 'all',
            timeRange: insightsTimeRange ? insightsTimeRange.value : 'all',
            report: currentReport
          };
          list.unshift(entry);
          if (persistSavedInsights(list)) {
            renderSavedInsightsList();
      ChessApp._refreshSavedInsights = renderSavedInsightsList;
            showInsightsFeedback(`Saved insight for ${currentReport.playerName}.`, false, true);
          }
        });
      }

      if (btnInsightsExport) {
        btnInsightsExport.addEventListener('click', () => {
          if (!currentReport) return;
          const safeName = (currentReport.playerName || 'player').replace(/[^a-z0-9_-]+/gi, '_');
          const dateTag = new Date().toISOString().slice(0, 10);
          const blob = new Blob([JSON.stringify(currentReport, null, 2)], { type: 'application/json' });
          const url = URL.createObjectURL(blob);
          const a = document.createElement('a');
          a.href = url;
          a.download = `insights_${safeName}_${dateTag}.json`;
          document.body.appendChild(a);
          a.click();
          a.remove();
          setTimeout(() => URL.revokeObjectURL(url), 1000);
          showInsightsFeedback('Exported insight report as JSON.', false, true);
        });
      }

      renderSavedInsightsList();
      ChessApp._refreshSavedInsights = renderSavedInsightsList;

      let insightsFeedbackTimer = null;
      function showInsightsFeedback(msg, isError = false, autoHide = false) {
        insightsFeedback.textContent = msg;
        insightsFeedback.className = 'feedback-msg ' + (isError ? 'show-err' : 'show-ok');
        if (insightsFeedbackTimer) {
          clearTimeout(insightsFeedbackTimer);
          insightsFeedbackTimer = null;
        }
        if (autoHide) {
          insightsFeedbackTimer = setTimeout(() => {
            insightsFeedbackTimer = null;
            insightsFeedback.className = 'feedback-msg';
          }, 3500);
        }
      }

      function escapeHtml(str) {
        return ChessApp.escapeHtml
          ? ChessApp.escapeHtml(str)
          : String(str || '')
              .replace(/&/g, '&amp;')
              .replace(/</g, '&lt;')
              .replace(/>/g, '&gt;')
              .replace(/"/g, '&quot;');
      }

      document.querySelectorAll('[data-insights-source]').forEach((btn) => {
        btn.addEventListener('click', () => {
          insightsSource = btn.dataset.insightsSource;
          document.querySelectorAll('[data-insights-source]').forEach((b) => {
            b.classList.toggle('active', b === btn);
          });
          const isPgn = insightsSource === 'pgn';
          insightsOnlineFields.classList.toggle('hidden', isPgn);
          insightsPgnFields.classList.toggle('hidden', !isPgn);
          if (!isPgn) {
            insightsUserLabel.textContent =
              insightsSource === 'chesscom' ? 'Chess.com Username' : 'Lichess Username';
          }
          insightsFeedback.className = 'feedback-msg';
        });
      });

      insightsTimeRange.addEventListener('change', () => {
        insightsCustomDates.classList.toggle('hidden', insightsTimeRange.value !== 'custom');
      });

      insightsPgnFile.addEventListener('change', async () => {
        const file = insightsPgnFile.files && insightsPgnFile.files[0];
        if (!file) return;
        try {
          const txt = await file.text();
          uploadedInsightsPgn = txt;
          insightsPgnText.value = txt.length > 10000 ? txt.slice(0, 10000) + '\n📎 [Full file loaded]' : txt;
          showInsightsFeedback(`Loaded "${file.name}" (${Math.round(txt.length / 1024)} KB).`);
        } catch (_) {
          showInsightsFeedback('Could not read PGN file.', true);
        }
      });

      function renderOpeningsSection(report) {
        const sortMode = insightsOpeningsSort ? insightsOpeningsSort.value : 'games';
        const sorted = (report.openings || []).slice().sort((a, b) => {
          if (sortMode === 'worst-wr') return a.winRate - b.winRate || b.games - a.games;
          if (sortMode === 'best-wr') return b.winRate - a.winRate || b.games - a.games;
          if (sortMode === 'worst-acc') return (a.accuracy ?? 999) - (b.accuracy ?? 999) || b.games - a.games;
          if (sortMode === 'best-acc') return (b.accuracy ?? -1) - (a.accuracy ?? -1) || b.games - a.games;
          return b.games - a.games;
        });

        const limit = showAllOpenings ? sorted.length : 10;
        const visible = sorted.slice(0, limit);

        if (btnInsightsOpeningsToggle) {
          btnInsightsOpeningsToggle.classList.toggle('hidden', sorted.length <= 10);
          btnInsightsOpeningsToggle.textContent = showAllOpenings ? 'Show Top 10' : `Show All (${sorted.length})`;
        }

        insightsOpeningsBody.innerHTML =
          visible.length > 0
            ? visible
                .map((o) => {
                  const sideTag = o.color === 'w' ? '⬜' : '⬛';
                  const ecoBadge = o.eco ? `<span class="insights-eco-badge">${escapeHtml(o.eco)}</span>` : '';
                  const accNote = o.accuracy !== null && o.accuracy !== undefined ? ` • ${o.accuracy.toFixed(1)}%` : '';
                  return `
                    <div class="insights-stat-row">
                      <span class="insights-stat-name" title="${escapeHtml(o.name)}">${sideTag} ${ecoBadge}${escapeHtml(o.name)}</span>
                      <span class="insights-stat-meta">${o.games}g (${o.wins}W-${o.draws}D-${o.losses}L) • ${o.winRate}% W${accNote}</span>
                    </div>
                  `;
                })
                .join('')
            : '<div class="insights-card-sub">No opening data found.</div>';
      }

      function renderPuzzlesSection(report) {
        const allPuzzles = report.blunderPuzzles || [];
        if (insightsPuzzlesFilters) {
          insightsPuzzlesFilters.classList.toggle('hidden', allPuzzles.length === 0);
        }

        const sevFilter = insightsPuzzleSeverity ? insightsPuzzleSeverity.value : 'all';
        const phaseFilter = insightsPuzzlePhase ? insightsPuzzlePhase.value : 'all';
        const opFilter = insightsPuzzleOpening ? insightsPuzzleOpening.value : 'all';

        const filtered = allPuzzles.filter((pz) => {
          if (sevFilter !== 'all' && pz.severity !== sevFilter) return false;
          if (phaseFilter !== 'all' && pz.phase !== phaseFilter) return false;
          if (opFilter !== 'all' && pz.opening !== opFilter) return false;
          return true;
        });

        insightsPuzzlesCount.textContent =
          filtered.length === allPuzzles.length
            ? `${allPuzzles.length} found`
            : `${filtered.length} of ${allPuzzles.length}`;

        if (allPuzzles.length === 0) {
          insightsPuzzlesBody.innerHTML =
            '<div class="insights-card-sub">No evaluated blunders yet. Run Stockfish above or fetch analyzed Lichess games.</div>';
          return;
        }
        if (filtered.length === 0) {
          insightsPuzzlesBody.innerHTML =
            '<div class="insights-card-sub">No blunders match the selected filters.</div>';
          return;
        }

        insightsPuzzlesBody.innerHTML = filtered
          .map((pz) => {
            const cls = pz.severity === 'Blunder' ? 'badge-blunder' : 'badge-mistake';
            return `
              <div class="insights-puzzle-item">
                <div class="insights-puzzle-info">
                  <div class="insights-puzzle-title">
                    <span class="${cls}">${pz.severity}</span> (-${(pz.cpLoss / 100).toFixed(1)}) • Move ${pz.moveNumber} (${escapeHtml(pz.playedSan)})
                  </div>
                  <div class="insights-puzzle-sub">${escapeHtml(pz.phase)} • vs ${escapeHtml(pz.opponent)} • ${escapeHtml(pz.opening)}</div>
                </div>
                <button type="button" class="btn btn-xs btn-practice-blunder" data-puzzle-id="${escapeHtml(pz.id)}">Practice</button>
              </div>
            `;
          })
          .join('');

        insightsPuzzlesBody.querySelectorAll('.btn-practice-blunder').forEach((btn) => {
          btn.addEventListener('click', async () => {
            const pzId = btn.dataset.puzzleId;
            const pz = allPuzzles.find((item) => item.id === pzId);
            if (!pz) return;
            btn.disabled = true;
            btn.textContent = 'Loading…';
            try {
              let bestUci = pz.bestMoveUci;
              if (!bestUci) {
                if (sfAbort) {
                  sfAbort.abort();
                  await new Promise((r) => setTimeout(r, 80));
                }
                if (!insightsSfClient) {
                  insightsSfClient = new ChessApp.StockfishClient({});
                }
                const res = await ChessApp.PlayerInsights.evaluateSinglePosition(
                  insightsSfClient,
                  pz.fen,
                  pz.playerColor,
                  12
                );
                bestUci = res.bestMoveUci;
                pz.bestMoveUci = bestUci;
              }
              if (!bestUci) {
                showInsightsFeedback('Could not determine best move for this position.', true);
                return;
              }
              setAppMode('puzzle');
              loadPuzzle({
                id: pz.id,
                fen: pz.fen,
                moves: [bestUci],
                rating: pz.rating,
                themes: ['blunderReview', pz.phase],
                title: `Fix Your ${pz.severity}: Avoid ${pz.playedSan} (vs ${pz.opponent})`
              });
            } finally {
              btn.disabled = false;
              btn.textContent = 'Practice';
            }
          });
        });
      }

      function renderGamesSection(report) {
        if (!insightsGamesBody) return;
        const allGames = report.gamesList || [];
        const filterMode = insightsGamesFilter ? insightsGamesFilter.value : 'all';
        const sortMode = insightsGamesSort ? insightsGamesSort.value : 'recent';

        let list = allGames.filter((g) => {
          if (filterMode === 'win') return g.outcome === 'win';
          if (filterMode === 'draw') return g.outcome === 'draw';
          if (filterMode === 'loss') return g.outcome === 'loss';
          if (filterMode === 'eval') return g.hasEvals;
          return true;
        });

        list = list.slice().sort((a, b) => {
          if (sortMode === 'worst-acc') return (a.accuracy ?? 999) - (b.accuracy ?? 999);
          if (sortMode === 'best-acc') return (b.accuracy ?? -1) - (a.accuracy ?? -1);
          if (sortMode === 'blunders') return b.blunders - a.blunders || (a.accuracy ?? 999) - (b.accuracy ?? 999);
          // Default: most recent by parsed date string
          const da = String(a.dateLabel || '').replace(/\./g, '-');
          const db = String(b.dateLabel || '').replace(/\./g, '-');
          return db.localeCompare(da);
        });

        const limit = showAllGames ? list.length : 15;
        const visible = list.slice(0, limit);

        if (insightsGamesMoreWrap && btnInsightsGamesToggle) {
          insightsGamesMoreWrap.classList.toggle('hidden', list.length <= 15);
          btnInsightsGamesToggle.textContent = showAllGames ? 'Show First 15' : `Show All (${list.length})`;
        }

        if (visible.length === 0) {
          insightsGamesBody.innerHTML = '<div class="insights-card-sub">No games match the selected filter.</div>';
          return;
        }

        insightsGamesBody.innerHTML = visible
          .map((g) => {
            const sideTag = g.playerColor === 'w' ? '⬜' : '⬛';
            const ecoBadge = g.eco ? `<span class="insights-eco-badge">${escapeHtml(g.eco)}</span>` : '';
            const outCls =
              g.outcome === 'win'
                ? 'insights-outcome-win'
                : g.outcome === 'loss'
                  ? 'insights-outcome-loss'
                  : 'insights-outcome-draw';
            const outLabel = g.outcome === 'win' ? 'Win' : g.outcome === 'loss' ? 'Loss' : 'Draw';
            const evalMeta =
              g.accuracy !== null && g.accuracy !== undefined
                ? `${g.accuracy.toFixed(1)}% • ${g.blunders}B/${g.mistakes}M`
                : 'No eval';
            const tcNote = g.tcClass && g.tcClass !== 'unknown' ? ` • ${g.tcClass}` : '';
            const dateNote = g.dateLabel ? ` • ${g.dateLabel}` : '';
            const safeUrl = /^https?:\/\//i.test(g.siteUrl || '') ? g.siteUrl : '';
            const linkHtml = safeUrl
              ? `<a class="insights-game-link" href="${escapeHtml(safeUrl)}" target="_blank" rel="noopener noreferrer" title="Open original game">↗</a>`
              : '';

            return `
              <div class="insights-puzzle-item">
                <div class="insights-puzzle-info">
                  <div class="insights-puzzle-title">
                    ${sideTag} <span class="insights-outcome-badge ${outCls}">${outLabel}</span> vs ${escapeHtml(g.opponent)}
                  </div>
                  <div class="insights-puzzle-sub">${ecoBadge}${escapeHtml(g.openingName)}${escapeHtml(tcNote)}${escapeHtml(dateNote)}</div>
                </div>
                <span class="insights-stat-meta">${evalMeta}</span>
                ${linkHtml}
              </div>
            `;
          })
          .join('');
      }

      if (insightsOpeningsSort) {
        insightsOpeningsSort.addEventListener('change', () => {
          if (currentReport) renderOpeningsSection(currentReport);
        });
      }
      if (btnInsightsOpeningsToggle) {
        btnInsightsOpeningsToggle.addEventListener('click', () => {
          showAllOpenings = !showAllOpenings;
          if (currentReport) renderOpeningsSection(currentReport);
        });
      }
      [insightsPuzzleSeverity, insightsPuzzlePhase, insightsPuzzleOpening].forEach((sel) => {
        if (sel) {
          sel.addEventListener('change', () => {
            if (currentReport) renderPuzzlesSection(currentReport);
          });
        }
      });
      [insightsGamesFilter, insightsGamesSort].forEach((sel) => {
        if (sel) {
          sel.addEventListener('change', () => {
            showAllGames = false;
            if (currentReport) renderGamesSection(currentReport);
          });
        }
      });
      if (btnInsightsGamesToggle) {
        btnInsightsGamesToggle.addEventListener('click', () => {
          showAllGames = !showAllGames;
          if (currentReport) renderGamesSection(currentReport);
        });
      }

      function renderInsightsReport(report, meta = null) {
        currentReport = report;
        showAllOpenings = false;
        showAllGames = false;
        if (insightsEmptyStage) insightsEmptyStage.classList.add('hidden');
        insightsReportPane.classList.remove('hidden');
        insightsStatusPill.textContent = `${report.playerName} • ${report.totalGames} games`;
        if (insightsReportTitle) {
          const savedTag = meta && meta.savedAt ? ` • Saved ${new Date(meta.savedAt).toLocaleDateString()}` : '';
          insightsReportTitle.textContent = `${report.playerName} • ${report.totalGames} Games${savedTag}`;
        }

        const accText =
          report.overallAccuracy !== null && report.overallAccuracy !== undefined
            ? `${report.overallAccuracy.toFixed(1)}%`
            : '—';
        const errorSub =
          report.totalEvalMoves > 0
            ? `${report.totalBlunders} blunders • ${report.totalMistakes} mistakes`
            : 'Run Stockfish below for Accuracy';

        const eloText = report.avgElo !== null ? `${report.avgElo}` : '—';
        const eloSub =
          report.eloCount > 0 && report.minElo !== null && report.maxElo !== null
            ? `${report.minElo} • ${report.maxElo} (${report.eloCount}g)`
            : 'No rating tags';

        const wStats = report.colorStats ? report.colorStats.w : { games: 0, winRate: 0 };
        const bStats = report.colorStats ? report.colorStats.b : { games: 0, winRate: 0 };

        insightsKpis.innerHTML = `
          <div class="insights-kpi">
            <div class="insights-kpi-label">Record (${report.totalGames} Games)</div>
            <div class="insights-kpi-val">${report.winRate}% Win</div>
            <div class="insights-kpi-sub">${report.wins}W • ${report.draws}D • ${report.losses}L</div>
          </div>
          <div class="insights-kpi">
            <div class="insights-kpi-label">Avg Accuracy</div>
            <div class="insights-kpi-val">${accText}</div>
            <div class="insights-kpi-sub">${errorSub}</div>
          </div>
          <div class="insights-kpi">
            <div class="insights-kpi-label">Average Elo</div>
            <div class="insights-kpi-val">${eloText}</div>
            <div class="insights-kpi-sub">${eloSub}</div>
          </div>
          <div class="insights-kpi">
            <div class="insights-kpi-label">White vs. Black</div>
            <div class="insights-kpi-val">⬜ ${wStats.winRate}% • ⬛ ${bStats.winRate}%</div>
            <div class="insights-kpi-sub">${wStats.games}W-side • ${bStats.games}B-side</div>
          </div>
        `;

        if (insightsSfCard) {
          if (currentDataset && report.unevaluatedGamesCount > 0) {
            insightsSfCard.classList.remove('hidden');
            const batchCount = Math.min(15, report.unevaluatedGamesCount);
            insightsSfMeta.textContent = `${report.evaluatedGamesCount}/${report.totalGames} evaluated`;
            btnInsightsRunSf.textContent = `• Analyze ${batchCount} Games with Stockfish`;
          } else {
            insightsSfCard.classList.add('hidden');
          }
        }

        const strHtml =
          report.strengths.length > 0
            ? `<ul class="insights-bullet-list insights-bullet-str">${report.strengths
                .map((s) => `<li>${escapeHtml(s)}</li>`)
                .join('')}</ul>`
            : '<div class="insights-card-sub">No standout strengths detected yet — analyze more games or run Stockfish.</div>';

        const weakHtml =
          report.weaknesses.length > 0
            ? `<ul class="insights-bullet-list insights-bullet-weak">${report.weaknesses
                .map((w) => `<li>${escapeHtml(w)}</li>`)
                .join('')}</ul>`
            : '<div class="insights-card-sub">No major weaknesses flagged yet.</div>';

        insightsSummaryLists.innerHTML = strHtml + weakHtml;

        if (insightsColorBody && report.colorStats) {
          insightsColorBody.innerHTML = [
            { key: 'w', label: '⬜ As White', st: report.colorStats.w },
            { key: 'b', label: '⬛ As Black', st: report.colorStats.b }
          ]
            .map(({ label, st }) => {
              const accNote =
                st.accuracy !== null && st.accuracy !== undefined
                  ? `${st.accuracy.toFixed(1)}% • ${st.blunders}B/${st.mistakes}M/${st.inaccuracies}I`
                  : 'No evals';
              return `
                <div class="insights-stat-row">
                  <span class="insights-stat-name">${label} (${st.games}g • ${st.wins}W-${st.draws}D-${st.losses}L)</span>
                  <span class="insights-stat-meta">${st.winRate}% Win • ${accNote}</span>
                </div>
              `;
            })
            .join('');
        }

        const phases = ['opening', 'middlegame', 'endgame'];
        insightsPhaseBody.innerHTML = phases
          .map((p) => {
            const st = report.phaseStats[p];
            const acc =
              st.accuracy !== null && st.accuracy !== undefined
                ? `${st.accuracy.toFixed(1)}%`
                : 'No evals';
            const label = p.charAt(0).toUpperCase() + p.slice(1);
            return `
              <div class="insights-stat-row">
                <span class="insights-stat-name">${label} (${st.moves} moves)</span>
                <span class="insights-stat-meta">${acc} • ${st.blunders}B / ${st.mistakes}M / ${st.inaccuracies}I</span>
              </div>
            `;
          })
          .join('');

        const buckets = [report.timeTrouble.severe, report.timeTrouble.low, report.timeTrouble.normal];
        const hasClockData = buckets.some((b) => b.moves > 0);
        insightsClockBody.innerHTML = hasClockData
          ? buckets
              .map((b) => {
                const rate = b.moves > 0 ? ((b.blunders / b.moves) * 100).toFixed(1) : '0.0';
                const acc = b.accuracy !== null && b.accuracy !== undefined ? `${b.accuracy.toFixed(1)}%` : '—';
                return `
                  <div class="insights-stat-row">
                    <span class="insights-stat-name">${b.label} (${b.moves} moves)</span>
                    <span class="insights-stat-meta">${rate}% blunder • ${acc}</span>
                  </div>
                `;
              })
              .join('')
          : '<div class="insights-card-sub">No clock ([%clk]) &amp; eval data combined yet.</div>';

        renderOpeningsSection(report);

        if (insightsPuzzleOpening) {
          const prevOp = insightsPuzzleOpening.value;
          const uniqueOps = Array.from(new Set((report.blunderPuzzles || []).map((pz) => pz.opening))).sort();
          insightsPuzzleOpening.innerHTML =
            '<option value="all">All Openings</option>' +
            uniqueOps.map((op) => `<option value="${escapeHtml(op)}">${escapeHtml(op)}</option>`).join('');
          if (uniqueOps.includes(prevOp)) insightsPuzzleOpening.value = prevOp;
        }
        renderPuzzlesSection(report);
        renderGamesSection(report);
      }

      async function runFetchAndAnalyze() {
        const username = insightsUsername.value.trim();
        if (!username) {
          showInsightsFeedback('Please enter a username.', true);
          return;
        }

        if (insightsAbort) insightsAbort.abort();
        insightsAbort = new AbortController();

        btnInsightsFetch.disabled = true;
        btnInsightsCancel.classList.remove('hidden');
        insightsStatusPill.textContent = 'Fetching…';

        try {
          const rawSample = insightsSampleSize.value;
          const maxGames = rawSample === 'all' ? 'all' : parseInt(rawSample, 10) || 120;
          const timeFormat = insightsTimeFormat.value || 'all';
          const { sinceMs, untilMs } = resolveTimeRangeMs(
            insightsTimeRange.value,
            insightsDateFrom,
            insightsDateTo
          );

          const fetcher =
            insightsSource === 'chesscom'
              ? BotCreator.fetchChessComPgn
              : BotCreator.fetchLichessPgn;

          const { pgnText, resolvedUsername } = await fetcher(
            username,
            maxGames,
            timeFormat,
            (msg) => showInsightsFeedback(msg, false, false),
            null,
            {
              sinceMs,
              untilMs,
              includeEvals: true,
              signal: insightsAbort.signal
            }
          );

          showInsightsFeedback('Parsing games & computing insights…');
          currentDataset = ChessApp.PlayerInsights.parseGamesForInsights({
            pgnText,
            targetPlayer: resolvedUsername,
            timeFormat,
            sinceMs,
            untilMs
          });

          const report = ChessApp.PlayerInsights.computeInsightsReport(currentDataset);
          renderInsightsReport(report);
          showInsightsFeedback(
            `Analyzed ${report.totalGames} games (${report.evaluatedGamesCount} with engine evals).`,
            false,
            true
          );
        } catch (err) {
          if (err && err.name === 'AbortError') {
            showInsightsFeedback('Fetch cancelled.', false, true);
            insightsStatusPill.textContent = 'Cancelled';
          } else {
            showInsightsFeedback(err.message || 'Failed to fetch games.', true);
            insightsStatusPill.textContent = 'Error';
          }
        } finally {
          btnInsightsFetch.disabled = false;
          btnInsightsCancel.classList.add('hidden');
          insightsAbort = null;
        }
      }

      btnInsightsFetch.addEventListener('click', runFetchAndAnalyze);
      insightsUsername.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          runFetchAndAnalyze();
        }
      });
      btnInsightsCancel.addEventListener('click', () => {
        if (insightsAbort) insightsAbort.abort();
      });

      btnInsightsAnalyzePgn.addEventListener('click', () => {
        const pgn =
          uploadedInsightsPgn && insightsPgnText.value.includes('📎 [Full file loaded]')
            ? uploadedInsightsPgn
            : insightsPgnText.value.trim();
        if (!pgn) {
          showInsightsFeedback('Please paste a PGN or upload a .pgn file.', true);
          return;
        }
        try {
          const { sinceMs, untilMs } = resolveTimeRangeMs(
            insightsTimeRange.value,
            insightsDateFrom,
            insightsDateTo
          );
          currentDataset = ChessApp.PlayerInsights.parseGamesForInsights({
            pgnText: pgn,
            targetPlayer: insightsPgnPlayer.value.trim(),
            timeFormat: insightsTimeFormat.value || 'all',
            sinceMs,
            untilMs
          });
          const report = ChessApp.PlayerInsights.computeInsightsReport(currentDataset);
          renderInsightsReport(report);
          showInsightsFeedback(`Analyzed ${report.totalGames} PGN games.`, false, true);
        } catch (err) {
          showInsightsFeedback(err.message || 'Could not parse PGN.', true);
        }
      });

      btnInsightsRunSf.addEventListener('click', async () => {
        if (!currentDataset) return;
        if (!insightsSfClient) {
          insightsSfClient = new ChessApp.StockfishClient({});
        }
        if (sfAbort) sfAbort.abort();
        sfAbort = new AbortController();

        btnInsightsRunSf.disabled = true;
        btnInsightsStopSf.classList.remove('hidden');

        try {
          await ChessApp.PlayerInsights.analyzeGamesWithStockfish({
            dataset: currentDataset,
            sfClient: insightsSfClient,
            maxGamesToAnalyze: 15,
            depth: 9,
            signal: sfAbort.signal,
            onProgress: (msg) => showInsightsFeedback(msg, false, false),
            onGameDone: () => {
              const report = ChessApp.PlayerInsights.computeInsightsReport(currentDataset);
              renderInsightsReport(report);
            }
          });
          showInsightsFeedback('Stockfish batch analysis complete!', false, true);
        } catch (err) {
          if (err && err.name === 'AbortError') {
            showInsightsFeedback('Stockfish analysis paused.', false, true);
          } else {
            showInsightsFeedback(err.message || 'Stockfish analysis error.', true);
          }
        } finally {
          btnInsightsRunSf.disabled = false;
          btnInsightsStopSf.classList.add('hidden');
          sfAbort = null;
        }
      });

      btnInsightsStopSf.addEventListener('click', () => {
        if (sfAbort) sfAbort.abort();
      });
    })();

    // =========================================================================
    // COURSE MODE CONTROLLER
    // =========================================================================
    const courseSelectEl = document.getElementById('course-select');
    const courseChapterSelectEl = document.getElementById('course-chapter-select');
    const btnCourseToggleImport = document.getElementById('btn-course-toggle-import');
    const btnCourseDelete = document.getElementById('btn-course-delete');
    const courseImportDrawer = document.getElementById('course-import-drawer');
    const courseImportTitle = document.getElementById('course-import-title');
    const courseImportPgn = document.getElementById('course-import-pgn');
    const courseImportFile = document.getElementById('course-import-file');
    const btnCourseDoImportPgn = document.getElementById('btn-course-do-import-pgn');
    const courseImportLichessUrl = document.getElementById('course-import-lichess-url');
    const btnCourseDoImportLichess = document.getElementById('btn-course-do-import-lichess');
    const courseImportJson = document.getElementById('course-import-json');
    const courseImportJsonFile = document.getElementById('course-import-json-file');
    const btnCourseDoImportJson = document.getElementById('btn-course-do-import-json');
    const courseImportFeedback = document.getElementById('course-import-feedback');
    const courseDrillBar = document.getElementById('course-drill-bar');
    const courseDrillProgress = document.getElementById('course-drill-progress');
    const btnCourseHint = document.getElementById('btn-course-hint');
    const btnCourseSolution = document.getElementById('btn-course-solution');
    const btnCourseRestartDrill = document.getElementById('btn-course-restart-drill');
    const btnCourseStart = document.getElementById('btn-course-start');
    const btnCoursePrev = document.getElementById('btn-course-prev');
    const btnCourseNext = document.getElementById('btn-course-next');
    const btnCourseEnd = document.getElementById('btn-course-end');
    const btnCourseNextChapter = document.getElementById('btn-course-next-chapter');
    const courseNodeIndicator = document.getElementById('course-node-indicator');
    const courseCommentBox = document.getElementById('course-comment-box');
    const courseMovesBox = document.getElementById('course-moves-box');

    function algToSqIndex(alg) {
      if (typeof alg === 'number' && alg >= 0 && alg <= 63) return alg;
      if (!alg || typeof alg !== 'string' || alg.length < 2) return -1;
      const col = 'abcdefgh'.indexOf(alg[0].toLowerCase());
      const row = '87654321'.indexOf(alg[1]);
      if (col === -1 || row === -1) return -1;
      return row * 8 + col;
    }

    function escapeCourseHtml(str) {
      return String(str || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
    }

    function getActiveCourse() {
      const courses = ChessApp.CourseManager ? ChessApp.CourseManager.getAllCourses() : [];
      if (!courses.length) return null;
      return courses.find((c) => c.id === activeCourseId) || courses[0];
    }

    function getActiveChapter() {
      const course = getActiveCourse();
      if (!course || !course.chapters.length) return null;
      if (activeChapterIndex < 0 || activeChapterIndex >= course.chapters.length) activeChapterIndex = 0;
      return course.chapters[activeChapterIndex];
    }

    function populateCourseSelectors() {
      if (!courseSelectEl || !ChessApp.CourseManager) return;
      const courses = ChessApp.CourseManager.getAllCourses();
      const active = getActiveCourse();
      if (active) activeCourseId = active.id;

      courseSelectEl.innerHTML = '';
      courses.forEach((c) => {
        const opt = document.createElement('option');
        opt.value = c.id;
        opt.textContent = `${c.title} (${c.chapters.length} ch)`;
        if (active && c.id === active.id) opt.selected = true;
        courseSelectEl.appendChild(opt);
      });

      if (btnCourseDelete) {
        btnCourseDelete.classList.toggle('hidden', !active || !!active.builtin);
      }

      courseChapterSelectEl.innerHTML = '';
      if (active) {
        active.chapters.forEach((ch, idx) => {
          const done = ChessApp.CourseManager.isChapterCompleted(active.id, ch.id);
          const opt = document.createElement('option');
          opt.value = String(idx);
          opt.textContent = `${done ? '??' : ''}${ch.title}`;
          if (idx === activeChapterIndex) opt.selected = true;
          courseChapterSelectEl.appendChild(opt);
        });
      }
    }

    function applyCourseNodeAnnotations(node) {
      boardUI.clearAnnotations();
      if (!node) return;
      if (Array.isArray(node.highlights)) {
        node.highlights.forEach((h) => {
          const sq = algToSqIndex(h.sq);
          if (sq !== -1) boardUI.highlightedSquares.set(sq, h.color || 'green');
        });
      }
      if (Array.isArray(node.arrows)) {
        node.arrows.forEach((a) => {
          const from = algToSqIndex(a.from);
          const to = algToSqIndex(a.to);
          if (from !== -1 && to !== -1) {
            boardUI.arrows.push({ from, to, color: a.color || 'green' });
          }
        });
      }
      boardUI.render();
    }

    function jumpToCourseNode(nodeId) {
      const ch = getActiveChapter();
      if (!ch || !ch.nodes[nodeId]) return;
      activeCourseNodeId = nodeId;
      const node = ch.nodes[nodeId];
      engine.loadFEN(node.fen);
      applyCourseNodeAnnotations(node);
      renderCourseView();
      syncAllUI();
    }

    function stepCourseNode(delta) {
      const ch = getActiveChapter();
      if (!ch) return;
      const node = ch.nodes[activeCourseNodeId] || ch.nodes.root;
      if (delta < 0 && node.parentId) {
        jumpToCourseNode(node.parentId);
      } else if (delta > 0 && node.children && node.children.length > 0) {
        jumpToCourseNode(node.children[0]);
      }
    }

    function getMainlineIds(ch) {
      const ids = [];
      let cur = ch.nodes.root;
      while (cur && cur.children && cur.children.length > 0) {
        const nextId = cur.children[0];
        ids.push(nextId);
        cur = ch.nodes[nextId];
      }
      return ids;
    }

    function renderCourseMovesHtml(ch, startId, isVariation) {
      let html = '';
      let curId = startId;
      let forceNum = true;

      while (curId && ch.nodes[curId]) {
        const node = ch.nodes[curId];
        const isActive = curId === activeCourseNodeId;
        const showNum = node.turn === 'w' || forceNum;
        const safeMoveNum = escapeCourseHtml(String(node.moveNumber || 1));
        const numLabel = node.turn === 'w' ? `${safeMoveNum}.` : `${safeMoveNum}…`;

        if (showNum) {
          html += `<span class="course-move-num">${numLabel}</span>`;
        }
        html += `<span class="course-move-token${isActive ? ' active' : ''}" data-course-node="${escapeCourseHtml(node.id)}">${escapeCourseHtml(node.san)}${escapeCourseHtml(node.nag || '')}</span>`;

        if (node.comment && courseSubMode === 'study') {
          html += `<span class="course-inline-comment">{${escapeCourseHtml(node.comment)}}</span>`;
        }

        const parent = node.parentId ? ch.nodes[node.parentId] : null;
        if (parent && parent.children.length > 1 && parent.children[0] === curId && courseSubMode === 'study') {
          for (let v = 1; v < parent.children.length; v++) {
            html += `<span class="course-variation">(${renderCourseMovesHtml(ch, parent.children[v], true)})</span>`;
          }
          forceNum = true;
        } else {
          forceNum = false;
        }

        curId = node.children && node.children.length > 0 ? node.children[0] : null;
      }
      return html;
    }

    function renderCourseView() {
      const course = getActiveCourse();
      const ch = getActiveChapter();
      if (!course || !ch) {
        courseCommentBox.textContent = 'No courses loaded. Click + Import to add a PGN or Lichess Study.';
        courseCommentBox.classList.add('is-empty');
        courseMovesBox.innerHTML = '';
        return;
      }

      const node = ch.nodes[activeCourseNodeId] || ch.nodes.root;
      const commentText =
        node.id === 'root'
          ? ch.intro || node.comment || 'Chapter start. Use • or click any move below.'
          : node.comment || '';

      if (courseSubMode === 'drill' && !courseDrillDone) {
        courseCommentBox.textContent = `Drill Mode: Play ${engine.turn === 'w' ? 'White' : 'Black'}'s move from the course.`;
        courseCommentBox.classList.remove('is-empty');
      } else if (commentText) {
        courseCommentBox.textContent = commentText;
        courseCommentBox.classList.remove('is-empty');
      } else {
        courseCommentBox.textContent = 'No annotation for this move.';
        courseCommentBox.classList.add('is-empty');
      }

      courseNodeIndicator.textContent =
        node.id === 'root'
          ? 'Start'
          : `${node.moveNumber}${node.turn === 'w' ? '.' : '…'} ${node.san}`;

      courseDrillBar.classList.toggle('hidden', courseSubMode !== 'drill');
      courseDrillProgress.textContent = `${courseDrillStepsDone} / ${courseDrillStepsTotal}`;

      if (courseSubMode === 'drill' && !courseDrillDone) {
        courseMovesBox.innerHTML = `<span class="course-hint-text">Moves hidden during drill. Use 💡 Hint or 👁 Show if stuck.</span>`;
      } else if (ch.nodes.root.children.length === 0) {
        courseMovesBox.innerHTML = `<span class="course-hint-text">This chapter has no moves (text-only note).</span>`;
      } else {
        courseMovesBox.innerHTML = renderCourseMovesHtml(ch, ch.nodes.root.children[0], false);
      }
    }

    function advanceDrillOpponentIfNeeded() {
      const ch = getActiveChapter();
      if (!ch || courseSubMode !== 'drill' || courseDrillDone) return;

      const cur = ch.nodes[activeCourseNodeId] || ch.nodes.root;
      if (!cur.children || cur.children.length === 0) {
        courseDrillDone = true;
        const course = getActiveCourse();
        if (course) ChessApp.CourseManager.markChapterCompleted(course.id, ch.id);
        populateCourseSelectors();
        courseCommentBox.textContent = '🎉 Chapter drill complete! Great job.';
        renderCourseView();
        syncAllUI();
        return;
      }

      const nextNode = ch.nodes[cur.children[0]];
      const isPlayerTurn = courseDrillSide === 'both' || nextNode.turn === courseDrillSide;
      if (!isPlayerTurn) {
        if (courseDrillTimer) clearTimeout(courseDrillTimer);
        courseDrillTimer = setTimeout(() => {
          if (appMode !== 'course' || courseSubMode !== 'drill') return;
          activeCourseNodeId = nextNode.id;
          engine.loadFEN(nextNode.fen);
          sound.playForMove({ san: nextNode.san }, null);
          applyCourseNodeAnnotations(nextNode);
          advanceDrillOpponentIfNeeded();
          renderCourseView();
          syncAllUI();
        }, 320);
      }
    }

    function startCourseChapter(chIndex) {
      const course = getActiveCourse();
      if (!course) return;
      if (courseDrillTimer) clearTimeout(courseDrillTimer);
      activeChapterIndex = Math.max(0, Math.min(chIndex, course.chapters.length - 1));
      const ch = getActiveChapter();
      if (!ch) return;

      activeCourseNodeId = 'root';
      courseDrillDone = false;
      const mainIds = getMainlineIds(ch);
      courseDrillStepsTotal = mainIds.filter((id) => {
        const n = ch.nodes[id];
        return courseDrillSide === 'both' || n.turn === courseDrillSide;
      }).length;
      courseDrillStepsDone = 0;

      boardUI.setOrientation(courseSubMode === 'drill' && courseDrillSide === 'b' ? 'b' : ch.orientation || 'w');
      engine.loadFEN(ch.startFen);
      applyCourseNodeAnnotations(ch.nodes.root);
      populateCourseSelectors();
      renderCourseView();
      syncAllUI();

      if (courseSubMode === 'drill') {
        advanceDrillOpponentIfNeeded();
      }
    }

    function restartCourseChapter() {
      startCourseChapter(activeChapterIndex);
    }

    function handleCourseDrillMove(move) {
      const ch = getActiveChapter();
      if (!ch || courseSubMode !== 'drill' || courseDrillDone) return;
      const cur = ch.nodes[activeCourseNodeId] || ch.nodes.root;
      if (!cur.children || cur.children.length === 0) return;

      // In Drill mode, ignore warning/blunder sidelines (? / ??) so playing a mistake never completes the chapter
      const drillCandidates = cur.children.filter((cid) => {
        const child = ch.nodes[cid];
        return child && !child.isWarning && child.nag !== '?' && child.nag !== '??';
      });
      const allowedChildren = drillCandidates.length > 0 ? drillCandidates : [cur.children[0]];
      const matchingChildId = allowedChildren.find((cid) => ch.nodes[cid] && ch.nodes[cid].san === move.san);
      if (matchingChildId) {
        activeCourseNodeId = matchingChildId;
        courseDrillStepsDone++;
        const matched = ch.nodes[matchingChildId];
        applyCourseNodeAnnotations(matched);
        advanceDrillOpponentIfNeeded();
        renderCourseView();
        syncAllUI();
      } else {
        // Wrong move: revert and flash feedback
        sound.playIllegal && sound.playIllegal();
        engine.loadFEN(cur.fen);
        courseCommentBox.textContent = `Not the book move (${move.san}). Try again or click 💡 Hint.`;
        syncAllUI();
      }
    }

    function initCourseModeView() {
      populateCourseSelectors();
      startCourseChapter(activeChapterIndex);
    }

    if (courseSelectEl) {
      courseSelectEl.addEventListener('change', () => {
        activeCourseId = courseSelectEl.value;
        safeStorage.setItem('chess_active_course_id', activeCourseId);
        activeChapterIndex = 0;
        startCourseChapter(0);
      });

      courseChapterSelectEl.addEventListener('change', () => {
        startCourseChapter(parseInt(courseChapterSelectEl.value, 10) || 0);
      });

      btnCourseToggleImport.addEventListener('click', () => {
        courseImportDrawer.classList.toggle('hidden');
        courseImportFeedback.textContent = '';
      });

      btnCourseDelete.addEventListener('click', () => {
        const c = getActiveCourse();
        if (!c || c.builtin) return;
        ChessApp.CourseManager.deleteUserCourse(c.id);
        activeCourseId = '';
        activeChapterIndex = 0;
        initCourseModeView();
      });

      document.querySelectorAll('[data-course-import-tab]').forEach((tab) => {
        tab.addEventListener('click', () => {
          const target = tab.dataset.courseImportTab;
          document.querySelectorAll('[data-course-import-tab]').forEach((t) => t.classList.toggle('active', t === tab));
          document.getElementById('course-import-pgn-pane').classList.toggle('hidden', target !== 'pgn');
          document.getElementById('course-import-lichess-pane').classList.toggle('hidden', target !== 'lichess');
          document.getElementById('course-import-json-pane').classList.toggle('hidden', target !== 'json');
          courseImportFeedback.textContent = '';
        });
      });

      function finishCourseImport(result) {
        if (!result.ok) {
          courseImportFeedback.textContent = result.error || 'Import failed.';
          courseImportFeedback.className = 'feedback-msg show-err';
          return;
        }
        const saved = ChessApp.CourseManager.addUserCourse(result.course);
        if (!saved.ok) {
          courseImportFeedback.textContent = saved.error;
          courseImportFeedback.className = 'feedback-msg show-err';
          return;
        }
        activeCourseId = result.course.id;
        safeStorage.setItem('chess_active_course_id', activeCourseId);
        activeChapterIndex = 0;
        courseImportDrawer.classList.add('hidden');
        courseImportPgn.value = '';
        courseImportJson.value = '';
        courseImportTitle.value = '';
        initCourseModeView();
      }

      btnCourseDoImportPgn.addEventListener('click', () => {
        const res = ChessApp.CourseManager.parsePgnToCourse(courseImportPgn.value, {
          title: courseImportTitle.value.trim()
        });
        finishCourseImport(res);
      });

      courseImportFile.addEventListener('change', (e) => {
        const file = e.target.files && e.target.files[0];
        if (!file) return;
        const reader = new FileReader();
        reader.onload = () => {
          const text = String(reader.result || '');
          if (file.name.toLowerCase().endsWith('.json')) {
            try {
              const res = ChessApp.CourseManager.normalizeCourseJson(JSON.parse(text));
              finishCourseImport(res);
            } catch (_) {
              courseImportFeedback.textContent = 'Invalid JSON file.';
              courseImportFeedback.className = 'feedback-msg error';
            }
          } else {
            courseImportPgn.value = text;
            if (!courseImportTitle.value.trim()) {
              courseImportTitle.value = file.name.replace(/\.(pgn|txt)$/i, '');
            }
          }
        };
        reader.readAsText(file);
        e.target.value = '';
      });

      btnCourseDoImportLichess.addEventListener('click', async () => {
        btnCourseDoImportLichess.disabled = true;
        courseImportFeedback.textContent = 'Fetching Lichess Study…';
        courseImportFeedback.className = 'feedback-msg show-ok';
        try {
          const res = await ChessApp.CourseManager.fetchLichessStudyPgn(courseImportLichessUrl.value);
          finishCourseImport(res);
        } catch (err) {
          finishCourseImport({ ok: false, error: (err && err.message) || 'Failed to fetch study.' });
        } finally {
          btnCourseDoImportLichess.disabled = false;
        }
      });

      courseImportJsonFile.addEventListener('change', (e) => {
        const file = e.target.files && e.target.files[0];
        if (!file) return;
        const reader = new FileReader();
        reader.onload = () => {
          courseImportJson.value = String(reader.result || '');
        };
        reader.readAsText(file);
        e.target.value = '';
      });

      btnCourseDoImportJson.addEventListener('click', () => {
        try {
          const parsed = JSON.parse(courseImportJson.value);
          finishCourseImport(ChessApp.CourseManager.normalizeCourseJson(parsed));
        } catch (_) {
          courseImportFeedback.textContent = 'Invalid JSON syntax.';
          courseImportFeedback.className = 'feedback-msg error';
        }
      });

      document.querySelectorAll('[data-course-submode]').forEach((btn) => {
        btn.addEventListener('click', () => {
          courseSubMode = btn.dataset.courseSubmode;
          document.querySelectorAll('[data-course-submode]').forEach((b) => b.classList.toggle('active', b === btn));
          startCourseChapter(activeChapterIndex);
        });
      });

      document.querySelectorAll('[data-drill-side]').forEach((btn) => {
        btn.addEventListener('click', () => {
          courseDrillSide = btn.dataset.drillSide;
          document.querySelectorAll('[data-drill-side]').forEach((b) => b.classList.toggle('active', b === btn));
          startCourseChapter(activeChapterIndex);
        });
      });

      btnCourseHint.addEventListener('click', () => {
        const ch = getActiveChapter();
        if (!ch) return;
        const cur = ch.nodes[activeCourseNodeId] || ch.nodes.root;
        if (!cur.children || !cur.children.length) return;
        const nextNode = ch.nodes[cur.children[0]];
        const fromSq = algToSqIndex(nextNode.from);
        if (fromSq !== -1) {
          boardUI.highlightedSquares.set(fromSq, 'amber');
          boardUI.render();
        }
      });

      btnCourseSolution.addEventListener('click', () => {
        const ch = getActiveChapter();
        if (!ch) return;
        const cur = ch.nodes[activeCourseNodeId] || ch.nodes.root;
        if (!cur.children || !cur.children.length) return;
        const nextNode = ch.nodes[cur.children[0]];
        activeCourseNodeId = nextNode.id;
        courseDrillStepsDone++;
        engine.loadFEN(nextNode.fen);
        sound.playForMove({ san: nextNode.san }, null);
        applyCourseNodeAnnotations(nextNode);
        advanceDrillOpponentIfNeeded();
        renderCourseView();
        syncAllUI();
      });

      btnCourseRestartDrill.addEventListener('click', () => restartCourseChapter());
      btnCourseStart.addEventListener('click', () => jumpToCourseNode('root'));
      btnCoursePrev.addEventListener('click', () => stepCourseNode(-1));
      btnCourseNext.addEventListener('click', () => stepCourseNode(1));
      btnCourseEnd.addEventListener('click', () => {
        const ch = getActiveChapter();
        if (!ch) return;
        const mainIds = getMainlineIds(ch);
        if (mainIds.length) jumpToCourseNode(mainIds[mainIds.length - 1]);
      });
      btnCourseNextChapter.addEventListener('click', () => {
        const course = getActiveCourse();
        if (!course) return;
        const nextIdx = (activeChapterIndex + 1) % course.chapters.length;
        startCourseChapter(nextIdx);
      });

      courseMovesBox.addEventListener('click', (e) => {
        const token = e.target.closest('[data-course-node]');
        if (!token) return;
        jumpToCourseNode(token.dataset.courseNode);
      });
    }

    // =========================================================================
    // GAME REVIEW CONTROLLER
    // =========================================================================

    function setReviewImportCollapsed(collapsed) {
      reviewImportCollapsed = !!collapsed;
      if (reviewSourceTabsEl) {
        reviewSourceTabsEl.classList.toggle('hidden', reviewImportCollapsed);
      }
      if (btnReviewToggleImport) {
        btnReviewToggleImport.classList.toggle('hidden', !reviewImportCollapsed);
      }
      const srcCur = document.getElementById('review-src-current');
      const srcPgn = document.getElementById('review-src-pgn');
      const srcOnline = document.getElementById('review-src-online');
      if (reviewImportCollapsed) {
        if (srcPgn) srcPgn.classList.add('hidden');
        if (srcOnline) srcOnline.classList.add('hidden');
        if (srcCur) srcCur.classList.toggle('hidden', !!(reviewRunning || activeReviewResult));
      } else {
        setReviewSourceTab(reviewSourceTab);
      }
    }

    function setReviewSourceTab(tab) {
      reviewSourceTab = tab;
      document.querySelectorAll('[data-review-source]').forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.reviewSource === tab);
      });
      const srcCur = document.getElementById('review-src-current');
      const srcPgn = document.getElementById('review-src-pgn');
      const srcOnline = document.getElementById('review-src-online');
      if (srcCur) srcCur.classList.toggle('hidden', tab !== 'current');
      if (srcPgn) srcPgn.classList.toggle('hidden', tab !== 'pgn');
      if (srcOnline) srcOnline.classList.toggle('hidden', tab !== 'online');
    }

    function applyReviewPerspectiveUI() {
      document.querySelectorAll('[data-review-side]').forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.reviewSide === reviewPerspective);
      });
      if (reviewStatWhite && reviewStatBlack) {
        reviewStatWhite.classList.toggle('is-focused', reviewPerspective === 'w');
        reviewStatWhite.classList.toggle('is-dimmed', reviewPerspective === 'b');
        reviewStatBlack.classList.toggle('is-focused', reviewPerspective === 'b');
        reviewStatBlack.classList.toggle('is-dimmed', reviewPerspective === 'w');
      }
    }

    function setReviewPerspective(side) {
      reviewPerspective = side === 'w' || side === 'b' ? side : 'both';
      if (reviewPerspective === 'w' || reviewPerspective === 'b') {
        boardUI.setOrientation(reviewPerspective);
        evalBarEl.setAttribute('data-orientation', boardUI.orientation);
        renderPlayerBars();
      }
      applyReviewPerspectiveUI();
    }

    function enterReviewExploration(returnIdx) {
      if (!reviewExploring) {
        reviewExploring = true;
        reviewExploreReturnIdx = typeof returnIdx === 'number' ? returnIdx : engine.currentIndex;
      }
      if (btnReviewBackToGame) btnReviewBackToGame.classList.remove('hidden');
    }

    function exitReviewExploration(restoreTimeline = true) {
      if (reviewShowBestTimer) {
        clearTimeout(reviewShowBestTimer);
        reviewShowBestTimer = null;
        if (btnReviewShowBest) btnReviewShowBest.disabled = false;
      }
      if (!reviewExploring) return;
      reviewExploring = false;
      reviewExploreEval = null;
      stockfish.stop();
      boardUI.setEngineArrow(null);
      if (btnReviewBackToGame) btnReviewBackToGame.classList.add('hidden');
      if (restoreTimeline && activeReviewResult && Array.isArray(activeReviewResult.timelineSnapshot)) {
        engine.timeline = activeReviewResult.timelineSnapshot.slice();
        const safeIdx = Math.max(0, Math.min(engine.timeline.length - 1, reviewExploreReturnIdx));
        engine.goToMove(safeIdx);
      }
    }

    function updateReviewExploreCoachUI(evalInfo) {
      if (!reviewExploring || appMode !== 'review') return;
      const disp = ChessApp.computeEvalDisplay(evalInfo);
      reviewMoveEval.textContent = disp.text;
      if (evalInfo && !evalInfo.terminal && !evalInfo.stale) {
        const pvText = formatPvToSan(evalInfo.fen, evalInfo.pvUci, 6);
        reviewCoachText.textContent = `Exploring custom line • Stockfish Depth ${evalInfo.depth || 0}`;
        if (pvText) {
          reviewBestLine.textContent = `Best: ${pvText}`;
          reviewBestLine.classList.remove('hidden');
        } else {
          reviewBestLine.classList.add('hidden');
        }
        setEngineArrowFromUci(evalInfo.bestMoveUci);
      }
    }

    function exitReviewRetryIfNeeded() {
      if (!reviewRetryState) return;
      if (reviewOriginalTimeline) {
        engine.timeline = reviewOriginalTimeline;
        engine.goToMove(reviewOriginalIndex);
      }
      reviewRetryState = null;
      reviewOriginalTimeline = null;
      if (reviewRetryBanner) {
        reviewRetryBanner.classList.add('hidden');
        reviewRetryBanner.classList.remove('retry-success');
      }
    }

    function renderReviewEvalGraph() {
      if (!reviewEvalCanvas || !activeReviewResult) return;
      const ctx = reviewEvalCanvas.getContext('2d');
      if (!ctx) return;

      const w = reviewEvalCanvas.width;
      const h = reviewEvalCanvas.height;
      const evals = activeReviewResult.posEvals;
      const n = evals.length;
      if (n < 2) return;

      ctx.clearRect(0, 0, w, h);

      // Background (Black side)
      ctx.fillStyle = '#1e293b';
      ctx.fillRect(0, 0, w, h);

      // White advantage area polygon
      const pts = evals.map((ev, idx) => {
        const x = (idx / (n - 1)) * w;
        const ep = ChessApp.GameReview.cpToExpectedPoints(ev.whiteCp, ev.whiteMate, 1500);
        const y = (1 - ep) * h;
        return { x, y };
      });

      ctx.beginPath();
      ctx.moveTo(0, h);
      for (const p of pts) ctx.lineTo(p.x, p.y);
      ctx.lineTo(w, h);
      ctx.closePath();
      ctx.fillStyle = '#e2e8f0';
      ctx.fill();

      // 50% midline
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.45)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(0, h / 2);
      ctx.lineTo(w, h / 2);
      ctx.stroke();

      // Highlight key moves (blunders, mistakes, brilliants)
      for (const rev of activeReviewResult.moveReviews) {
        if (!['blunder', 'mistake', 'miss', 'brilliant', 'great'].includes(rev.classification)) continue;
        const meta = ChessApp.GameReview.CLASSIFICATIONS[rev.classification];
        const p = pts[rev.ply];
        if (!p || !meta) continue;
        ctx.beginPath();
        ctx.arc(p.x, p.y, 3.3, 0, Math.PI * 2);
        ctx.fillStyle = meta.color;
        ctx.fill();
        ctx.strokeStyle = '#0f172a';
        ctx.lineWidth = 1;
        ctx.stroke();
      }

      // Current ply marker
      const curIdx = Math.max(0, Math.min(n - 1, engine.currentIndex));
      const curPt = pts[curIdx];
      if (curPt) {
        ctx.strokeStyle = '#38bdf8';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(curPt.x, 0);
        ctx.lineTo(curPt.x, h);
        ctx.stroke();

        ctx.beginPath();
        ctx.arc(curPt.x, curPt.y, 4.5, 0, Math.PI * 2);
        ctx.fillStyle = '#38bdf8';
        ctx.fill();
      }
    }

    function renderReviewSummary() {
      if (!activeReviewResult) return;
      const { summary, opening } = activeReviewResult;

      reviewAccWhite.textContent = `${summary.white.accuracy.toFixed(1)}%`;
      reviewAccBlack.textContent = `${summary.black.accuracy.toFixed(1)}%`;
      reviewEloWhite.textContent = `Est. ${summary.white.estElo}`;
      reviewEloBlack.textContent = `Est. ${summary.black.estElo}`;

      if (opening && opening.name) {
        reviewOpeningPill.textContent = `${opening.eco ? opening.eco + ' • ' : ''}${opening.name}`;
        reviewOpeningPill.title = `${opening.name}${opening.variation ? ': ' + opening.variation : ''}`;
        reviewOpeningPill.classList.remove('hidden');
      } else {
        reviewOpeningPill.classList.add('hidden');
      }

      // Classification counts grid
      const order = ['brilliant', 'great', 'best', 'excellent', 'good', 'book', 'forced', 'inaccuracy', 'mistake', 'miss', 'blunder'];
      let gridHtml = '';
      for (const key of order) {
        const meta = ChessApp.GameReview.CLASSIFICATIONS[key];
        const wCnt = summary.white.counts[key] || 0;
        const bCnt = summary.black.counts[key] || 0;
        gridHtml += `
          <div class="review-class-row">
            <span class="review-class-label">
              <span class="review-class-dot" style="background:${meta.color};">${meta.symbol}</span>
              <span>${meta.label}</span>
            </span>
            <span class="review-class-counts">${wCnt} / ${bCnt}</span>
          </div>
        `;
      }
      reviewClassGrid.innerHTML = gridHtml;
      applyReviewPerspectiveUI();
      reviewResultsWrap.classList.remove('hidden');
    }

    function syncReviewStepUI() {
      if (appMode !== 'review') return;

      if (reviewExploring && !reviewRetryState) {
        boardUI.setMoveBadge(null);
        const lastM = engine.getLastMove();
        const moveNum = Math.ceil(engine.currentIndex / 2);
        reviewMoveBadge.textContent = '🔎';
        reviewMoveBadge.style.background = '#0ea5e9';
        reviewMoveTitle.textContent = lastM
          ? `Exploring: ${moveNum}${lastM.color === 'w' ? '.' : '...'} ${lastM.san}`
          : 'Exploring Custom Line';
        const status = engine.getGameStatus();
        if (status.isGameOver) {
          const termDisp = ChessApp.computeEvalDisplay({ terminal: true, winner: status.winner });
          reviewMoveEval.textContent = termDisp.text;
          reviewCoachText.textContent = status.detail || 'Game Over';
          reviewBestLine.classList.add('hidden');
          btnReviewShowBest.classList.add('hidden');
          boardUI.setEngineArrow(null);
        } else if (reviewExploreEval && reviewExploreEval.fen === engine.getFEN()) {
          updateReviewExploreCoachUI(reviewExploreEval);
          btnReviewShowBest.classList.remove('hidden');
        } else {
          reviewMoveEval.textContent = '…';
          reviewCoachText.textContent = 'Exploring custom line • Calculating Stockfish evaluation…';
          reviewBestLine.classList.add('hidden');
          btnReviewShowBest.classList.remove('hidden');
          boardUI.setEngineArrow(null);
        }
        btnReviewRetry.classList.add('hidden');
        if (btnReviewBackToGame) btnReviewBackToGame.classList.remove('hidden');
        boardUI.render();
        return;
      }

      if (btnReviewBackToGame) btnReviewBackToGame.classList.add('hidden');

      if (!activeReviewResult || activeReviewResult.timelineLen !== engine.timeline.length) {
        if (!reviewRetryState) {
          boardUI.setMoveBadge(null);
          boardUI.setEngineArrow(null);
        }
        return;
      }

      const idx = reviewRetryState ? reviewRetryState.ply : engine.currentIndex;
      const evalPos = activeReviewResult.posEvals[idx];
      if (evalPos) {
        renderEvalUI(evalPos);
      }
      renderReviewEvalGraph();

      if (reviewRetryState) {
        boardUI.setMoveBadge(null);
        return;
      }

      boardUI.setEngineArrow(null);

      if (idx === 0) {
        boardUI.setMoveBadge(null);
        reviewMoveBadge.textContent = '•';
        reviewMoveBadge.style.background = '#475569';
        reviewMoveTitle.textContent = 'Starting Position';
        reviewMoveEval.textContent = evalPos ? ChessApp.computeEvalDisplay(evalPos).text : '0.0';
        reviewCoachText.textContent = 'Press ▶, click any move, or move pieces on the board to explore.';
        reviewBestLine.classList.add('hidden');
        btnReviewShowBest.classList.toggle('hidden', !(evalPos && evalPos.bestMoveUci));
        btnReviewRetry.classList.add('hidden');
        return;
      }

      const rev = activeReviewResult.moveReviews[idx - 1];
      if (!rev) return;

      const meta = ChessApp.GameReview.CLASSIFICATIONS[rev.classification] || ChessApp.GameReview.CLASSIFICATIONS.good;
      const toSq = typeof rev.toSq === 'number' && rev.toSq >= 0 ? rev.toSq : ChessApp.algebraicToSq(rev.to);
      if (typeof toSq === 'number' && toSq >= 0) {
        boardUI.setMoveBadge({
          sq: toSq,
          symbol: meta.symbol,
          color: meta.color,
          title: `${meta.label}: ${rev.san}`
        });
      } else {
        boardUI.setMoveBadge(null);
      }
      boardUI.render();

      reviewMoveBadge.textContent = meta.symbol;
      reviewMoveBadge.style.background = meta.color;
      reviewMoveTitle.textContent = `${rev.moveNumber}${rev.color === 'w' ? '.' : '...'} ${rev.san} — ${meta.label}`;
      reviewMoveEval.textContent = rev.evalText;
      reviewCoachText.textContent = rev.comment;

      const isSuboptimal = ['inaccuracy', 'mistake', 'miss', 'blunder'].includes(rev.classification);
      const canShowBest =
        (rev.bestUci && rev.bestUci.length >= 4) ||
        (evalPos && evalPos.bestMoveUci && evalPos.bestMoveUci.length >= 4);
      btnReviewShowBest.classList.toggle('hidden', !canShowBest);

      if (rev.bestSan && rev.bestSan !== rev.san && isSuboptimal) {
        reviewBestLine.textContent = `Best: ${rev.bestLineSan || rev.bestSan}`;
        reviewBestLine.classList.remove('hidden');
        btnReviewRetry.classList.remove('hidden');
      } else {
        reviewBestLine.classList.add('hidden');
        btnReviewRetry.classList.add('hidden');
      }
    }

    async function startGameReview() {
      if (reviewRunning) return;
      exitReviewRetryIfNeeded();
      exitReviewExploration(false);

      if (engine.timeline.length < 2) {
        reviewProgressWrap.classList.remove('hidden');
        reviewProgressFill.style.width = '0%';
        reviewProgressText.textContent = 'Play or load a game with at least 1 move first.';
        return;
      }

      if (stockfish.state === 'OFFLINE') {
        reviewProgressWrap.classList.remove('hidden');
        reviewProgressFill.style.width = '0%';
        reviewProgressText.textContent = 'Stockfish engine is offline. Please serve the app via a local server or reload.';
        return;
      }

      reviewRunning = true;
      reviewCancelled = false;
      activeReviewResult = null;
      setReviewImportCollapsed(true);
      boardUI.setMoveBadge(null);
      boardUI.setEngineArrow(null);

      btnRunReview.disabled = true;
      btnCancelReview.classList.remove('hidden');
      reviewProgressWrap.classList.remove('hidden');
      reviewResultsWrap.classList.add('hidden');
      reviewProgressFill.style.width = '0%';
      reviewProgressText.textContent = 'Starting Stockfish review…';

      const whiteRating = parseInt(reviewWhiteElo.value, 10) || 1500;
      const blackRating = parseInt(reviewBlackElo.value, 10) || 1500;
      const depthPreset = reviewDepthSelect ? reviewDepthSelect.value : 'balanced';

      try {
        const res = await ChessApp.GameReview.analyzeGame({
          timeline: engine.timeline,
          whiteRating,
          blackRating,
          depthPreset,
          stockfish,
          isCancelled: () => reviewCancelled,
          onProgress: (prog) => {
            reviewProgressFill.style.width = `${prog.pct}%`;
            reviewProgressText.textContent = prog.message;
          }
        });

        activeReviewResult = Object.assign({}, res, {
          timelineLen: engine.timeline.length,
          timelineSnapshot: engine.timeline.slice()
        });
        renderReviewSummary();
        engine.goToMove(1);
        syncAllUI();
        clearTimeout(reviewProgressHideTimer);
        reviewProgressHideTimer = setTimeout(() => {
          reviewProgressHideTimer = null;
          reviewProgressWrap.classList.add('hidden');
        }, 600);
      } catch (err) {
        if (err && err.message === 'REVIEW_CANCELLED') {
          reviewProgressText.textContent = 'Review cancelled.';
        } else {
          reviewProgressText.textContent = (err && err.message) || 'Failed to analyze game.';
        }
      } finally {
        reviewRunning = false;
        btnRunReview.disabled = false;
        btnCancelReview.classList.add('hidden');
        setReviewImportCollapsed(reviewImportCollapsed);
      }
    }

    async function handleReviewRetryMove(move) {
      if (!reviewRetryState || !move) return;
      const playedUci = move.uci || ((typeof move.from === 'number' ? ChessApp.sqToAlgebraic(move.from) : move.from) + (typeof move.to === 'number' ? ChessApp.sqToAlgebraic(move.to) : move.to) + (move.promotion ? String(move.promotion).toLowerCase() : ''));

      if (playedUci === reviewRetryState.bestUci) {
        reviewRetryBanner.textContent = `✓ Great find! ${move.san} is the engine's best move!`;
        reviewRetryBanner.classList.remove('hidden');
        reviewRetryBanner.classList.add('retry-success');
        boardUI.setAllowedColors({ w: false, b: false });
        return;
      }

      // Evaluate the user's retry move quickly with Stockfish
      reviewRetryBanner.textContent = 'Checking your move…';
      reviewRetryBanner.classList.remove('hidden', 'retry-success');

      try {
        const fenAfter = engine.getFEN();
        const turnAfter = engine.turn;
        const avgRating = (activeReviewResult && activeReviewResult.avgRating) || 1500;
        const res = await stockfish.analyzePositionAsync({
          fen: fenAfter,
          turn: turnAfter,
          depth: 10,
          movetime: 180,
          multipv: 1
        });
        if (appMode !== 'review' || !reviewRetryState) return;
        const cand = res.candidates[0];
        const epAfter = cand
          ? ChessApp.GameReview.evalToPlayerExpectedPoints(cand, reviewRetryState.color, avgRating)
          : 0.5;
        const loss = Math.max(0, reviewRetryState.epBefore - epAfter);

        if (loss <= 0.03) {
          reviewRetryBanner.textContent = `✓ Nice! ${move.san} is a strong alternative.`;
          reviewRetryBanner.classList.add('retry-success');
          boardUI.setAllowedColors({ w: false, b: false });
        } else {
          reviewRetryBanner.textContent = `✗ ${move.san} still loses an advantage. Try again or click Best Move!`;
          setTimeout(() => {
            if (!reviewRetryState) return;
            engine.goToMove(reviewRetryState.ply - 1);
            boardUI.clearSelection();
            boardUI.render();
          }, 650);
        }
      } catch (_) {
        reviewRetryBanner.textContent = `Try ${reviewRetryState.bestSan} or another move.`;
      }
    }

    function loadPgnIntoReview(pgnText, whiteEloOpt, blackEloOpt) {
      if (!pgnText || !pgnText.trim()) return;
      exitReviewRetryIfNeeded();
      const loadRes = engine.loadPGN(pgnText);
      if (!loadRes || !loadRes.ok || engine.timeline.length < 2) {
        reviewProgressWrap.classList.remove('hidden');
        reviewProgressFill.style.width = '0%';
        reviewProgressText.textContent = 'Could not parse valid moves from that PGN.';
        return;
      }

      const getTag = (name) => {
        const m = new RegExp(`\\[${name}\\s+"([^"]*)"\\]`, 'i').exec(pgnText);
        return m ? parseInt(m[1], 10) : NaN;
      };
      const wElo = whiteEloOpt || getTag('WhiteElo');
      const bElo = blackEloOpt || getTag('BlackElo');
      if (!Number.isNaN(wElo) && wElo > 0) reviewWhiteElo.value = wElo;
      if (!Number.isNaN(bElo) && bElo > 0) reviewBlackElo.value = bElo;

      if (reviewPgnInput) reviewPgnInput.value = '';
      if (reviewPgnFile) reviewPgnFile.value = '';
      setReviewSourceTab('current');
      setReviewImportCollapsed(true);
      setAppMode('review');
      startGameReview();
    }

    async function fetchOnlineGamesForReview() {
      const username = (reviewUsernameInput.value || '').trim();
      if (!username) {
        reviewOnlineStatus.textContent = 'Enter a username first.';
        return;
      }

      btnFetchReviewGames.disabled = true;
      reviewOnlineList.classList.add('hidden');
      reviewOnlineList.innerHTML = '';
      reviewOnlineStatus.textContent = `Fetching recent ${reviewOnlinePlatform === 'lichess' ? 'Lichess' : 'Chess.com'} games for ${username}…`;

      try {
        const fetchRes =
          reviewOnlinePlatform === 'lichess'
            ? await BotCreator.fetchLichessPgn(username, 15, 'all', (msg) => {
                reviewOnlineStatus.textContent = msg;
              })
            : await BotCreator.fetchChessComPgn(username, 15, 'all', (msg) => {
                reviewOnlineStatus.textContent = msg;
              });
        const pgnText = typeof fetchRes === 'string' ? fetchRes : (fetchRes && fetchRes.pgnText) || '';
        const games = ChessApp.GameReview.splitPgnGames(pgnText);
        if (games.length === 0) {
          reviewOnlineStatus.textContent = 'No recent games found for this user.';
          return;
        }

        reviewOnlineStatus.textContent = `Found ${games.length} recent games. Click one to review:`;
        reviewOnlineList.classList.remove('hidden');

        const esc = ChessApp.escapeHtml || ((s) => String(s || ''));
        for (const g of games) {
          const item = document.createElement('button');
          item.type = 'button';
          item.className = 'review-online-item';
          item.innerHTML = `
            <span class="review-online-players">
              <span>${esc(g.white)} (${esc(g.whiteElo)}) vs ${esc(g.black)} (${esc(g.blackElo)})</span>
              <span>${esc(g.result)}</span>
            </span>
            <span class="review-online-meta">${esc(g.date)}${g.opening ? ' • ' + esc(g.opening) : ''}</span>
          `;
          item.addEventListener('click', () => {
            loadPgnIntoReview(g.pgn, g.whiteElo, g.blackElo);
          });
          reviewOnlineList.appendChild(item);
        }
      } catch (err) {
        reviewOnlineStatus.textContent = (err && err.message) || 'Failed to fetch games.';
      } finally {
        btnFetchReviewGames.disabled = false;
      }
    }

    // Bind Game Review UI Events
    if (reviewOnlySection) {
      if (btnReviewToggleImport) {
        btnReviewToggleImport.addEventListener('click', () => {
          setReviewImportCollapsed(false);
        });
      }
      if (reviewSubTabsEl) {
        reviewSubTabsEl.querySelectorAll('[data-review-subtab]').forEach((btn) => {
          btn.addEventListener('click', () => {
            reviewSubTab = btn.dataset.reviewSubtab === 'moves' ? 'moves' : 'review';
            syncModeVisibility();
            if (reviewSubTab === 'moves') {
              renderMoveList();
            }
          });
        });
      }

      document.querySelectorAll('[data-review-source]').forEach((btn) => {
        btn.addEventListener('click', () => setReviewSourceTab(btn.dataset.reviewSource));
      });

      document.querySelectorAll('[data-review-side]').forEach((btn) => {
        btn.addEventListener('click', () => setReviewPerspective(btn.dataset.reviewSide));
      });

      document.querySelectorAll('[data-review-platform]').forEach((btn) => {
        btn.addEventListener('click', () => {
          reviewOnlinePlatform = btn.dataset.reviewPlatform;
          document.querySelectorAll('[data-review-platform]').forEach((b) => {
            b.classList.toggle('active', b.dataset.reviewPlatform === reviewOnlinePlatform);
          });
        });
      });

      btnRunReview.addEventListener('click', () => startGameReview());
      btnCancelReview.addEventListener('click', () => {
        reviewCancelled = true;
        stockfish.stop();
      });

      btnLoadReviewPgn.addEventListener('click', () => {
        loadPgnIntoReview(reviewPgnInput.value);
      });

      if (reviewPgnFile) {
        reviewPgnFile.addEventListener('change', (e) => {
          const file = e.target.files && e.target.files[0];
          if (!file) return;
          const reader = new FileReader();
          reader.onload = () => {
            reviewPgnInput.value = String(reader.result || '');
            loadPgnIntoReview(reviewPgnInput.value);
          };
          reader.readAsText(file);
        });
      }

      btnFetchReviewGames.addEventListener('click', () => fetchOnlineGamesForReview());

      reviewEvalCanvas.addEventListener('click', (e) => {
        if (!activeReviewResult || !activeReviewResult.posEvals.length) return;
        const rect = reviewEvalCanvas.getBoundingClientRect();
        const pct = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
        const targetPly = Math.round(pct * (activeReviewResult.posEvals.length - 1));
        exitReviewRetryIfNeeded();
        exitReviewExploration(true);
        engine.goToMove(targetPly);
        boardUI.clearSelection();
        syncAllUI();
      });

      btnReviewShowBest.addEventListener('click', async () => {
        if (reviewRunning || reviewShowBestTimer) return;

        let targetUci = null;
        let stepBackBeforePlay = false;
        const returnIdx = engine.currentIndex;

        if (!reviewExploring && activeReviewResult) {
          const idx = reviewRetryState ? reviewRetryState.ply : engine.currentIndex;
          const rev = idx >= 1 ? activeReviewResult.moveReviews[idx - 1] : null;
          if (rev && rev.bestUci && rev.bestUci !== rev.playedUci) {
            targetUci = rev.bestUci;
            stepBackBeforePlay = true;
          } else {
            const evalPos = activeReviewResult.posEvals[idx];
            if (evalPos && evalPos.bestMoveUci) {
              targetUci = evalPos.bestMoveUci;
            }
          }
        } else if (reviewExploring) {
          if (reviewExploreEval && reviewExploreEval.fen === engine.getFEN() && reviewExploreEval.bestMoveUci) {
            targetUci = reviewExploreEval.bestMoveUci;
          } else if (stockfish.state !== 'OFFLINE') {
            btnReviewShowBest.disabled = true;
            try {
              const res = await stockfish.analyzePositionAsync({
                fen: engine.getFEN(),
                turn: engine.turn,
                depth: 12,
                movetime: 250,
                multipv: 1
              });
              targetUci = res.bestMoveUci;
            } finally {
              btnReviewShowBest.disabled = false;
            }
          }
        }

        if (!targetUci || targetUci.length < 4) return;

        const playTargetMove = () => {
          const from = targetUci.slice(0, 2);
          const to = targetUci.slice(2, 4);
          const promotion = targetUci.length > 4 ? targetUci[4] : null;
          const played = engine.makeMove({ from, to, promotion });
          if (played) {
            sound.playForMove(played, engine.getGameStatus());
            reviewExploreEval = null;
            boardUI.clearSelection();
            syncAllUI();
          }
        };

        exitReviewRetryIfNeeded();
        enterReviewExploration(returnIdx);

        if (stepBackBeforePlay && engine.currentIndex > 0) {
          // Step 1: Retreat the played piece back to its square and render it visibly
          engine.goToMove(engine.currentIndex - 1);
          boardUI.clearSelection();
          boardUI.setMoveBadge(null);
          boardUI.setEngineArrow(null);
          boardUI.render();

          // Step 2: After a brief beat, play the engine's best move
          btnReviewShowBest.disabled = true;
          reviewShowBestTimer = setTimeout(() => {
            reviewShowBestTimer = null;
            btnReviewShowBest.disabled = false;
            if (appMode !== 'review' || !reviewExploring) return;
            playTargetMove();
          }, 260);
        } else {
          playTargetMove();
        }
      });

      if (btnReviewBackToGame) {
        btnReviewBackToGame.addEventListener('click', () => {
          exitReviewExploration(true);
          boardUI.clearSelection();
          syncAllUI();
        });
      }

      btnReviewRetry.addEventListener('click', () => {
        if (!activeReviewResult || engine.currentIndex < 1) return;
        const idx = engine.currentIndex;
        const rev = activeReviewResult.moveReviews[idx - 1];
        if (!rev) return;

        reviewOriginalTimeline = engine.timeline.slice();
        reviewOriginalIndex = idx;
        reviewRetryState = {
          ply: idx,
          fenBefore: rev.fenBefore,
          bestUci: rev.bestUci,
          bestSan: rev.bestSan,
          color: rev.color,
          epBefore: rev.epBefore
        };

        // Trim timeline to before the mistake so user can play from fenBefore
        engine.timeline = engine.timeline.slice(0, idx);
        engine.goToMove(idx - 1);
        boardUI.clearSelection();
        boardUI.setEngineArrow(null);
        boardUI.setMoveBadge(null);

        reviewRetryBanner.textContent = `Find a better move for ${rev.color === 'w' ? 'White' : 'Black'} instead of ${rev.san}!`;
        reviewRetryBanner.classList.remove('hidden', 'retry-success');
        syncAllUI();
      });

      btnReviewNextMistake.addEventListener('click', () => {
        if (!activeReviewResult) return;
        exitReviewRetryIfNeeded();
        exitReviewExploration(true);
        const cur = engine.currentIndex;
        const isMistakeOfSide = (r) =>
          (reviewPerspective === 'both' || r.color === reviewPerspective) &&
          ['inaccuracy', 'mistake', 'miss', 'blunder'].includes(r.classification);
        const target =
          activeReviewResult.moveReviews.find((r) => r.ply > cur && isMistakeOfSide(r)) ||
          activeReviewResult.moveReviews.find((r) => isMistakeOfSide(r));
        if (target) {
          engine.goToMove(target.ply);
          boardUI.clearSelection();
          syncAllUI();
        }
      });
    }

    if (btnReviewThisGame) {
      btnReviewThisGame.addEventListener('click', () => {
        // Pre-fill ratings from active bot mode if applicable
        if (appMode === 'play') {
          const lvl = ChessApp.STOCKFISH_LEVELS[botLevel];
          const botElo = lvl ? lvl.elo : 1400;
          if (botColor === 'b') {
            reviewWhiteElo.value = 1500;
            reviewBlackElo.value = botElo;
          } else {
            reviewWhiteElo.value = botElo;
            reviewBlackElo.value = 1500;
          }
        } else if (appMode === 'maia') {
          if (botColor === 'b') {
            reviewWhiteElo.value = 1500;
            reviewBlackElo.value = maiaElo;
          } else {
            reviewWhiteElo.value = maiaElo;
            reviewBlackElo.value = 1500;
          }
        } else if (appMode === 'custom') {
          const cBot = getActiveCustomBot();
          const cElo = cBot ? cBot.elo : 1500;
          if (botColor === 'b') {
            reviewWhiteElo.value = 1500;
            reviewBlackElo.value = cElo;
          } else {
            reviewWhiteElo.value = cElo;
            reviewBlackElo.value = 1500;
          }
        }
        if (isBotMatchMode()) {
          setReviewPerspective(playerColor);
        }
        setReviewSourceTab('current');
        setAppMode('review');
        startGameReview();
      });
    }

    // =========================================================================
    // STUDY MODE (Lichess-style Chapters, Branching Move Tree & Annotations)
    // =========================================================================
    studyManager = new ChessApp.StudyManager();
    studyView = 'hub'; // 'hub' | 'workspace'
    let activeStudyNode = null;
    let studySubTab = 'tree'; // 'tree' | 'annotate' | 'engine'
    studyEngineEnabled = safeStorage.getItem('chess_study_engine') === 'true';
    isApplyingStudyAnnotations = false;

    const studyHubWrap = document.getElementById('study-hub-wrap');
    const studyHubGrid = document.getElementById('study-hub-grid');
    const studyHubSearch = document.getElementById('study-hub-search');
    const btnStudyHubNew = document.getElementById('btn-study-hub-new');
    const studyHubSidebarPane = document.getElementById('study-hub-sidebar-pane');
    const studyWorkspacePane = document.getElementById('study-workspace-pane');
    const btnStudyBackHub = document.getElementById('btn-study-back-hub');
    const studyHubImportPgnPane = document.getElementById('study-hub-import-pgn-pane');
    const studyHubImportLichessPane = document.getElementById('study-hub-import-lichess-pane');
    const studyHubImportPgnText = document.getElementById('study-hub-import-pgn-text');
    const studyHubImportPgnFile = document.getElementById('study-hub-import-pgn-file');
    const btnStudyHubDoImportPgn = document.getElementById('btn-study-hub-do-import-pgn');
    const studyHubImportLichessUrl = document.getElementById('study-hub-import-lichess-url');
    const btnStudyHubDoImportLichess = document.getElementById('btn-study-hub-do-import-lichess');
    const studyHubImportFeedback = document.getElementById('study-hub-import-feedback');

    const studySelectEl = document.getElementById('study-select');
    const btnStudyNew = document.getElementById('btn-study-new');
    const btnStudyRename = document.getElementById('btn-study-rename');
    const btnStudyDelete = document.getElementById('btn-study-delete');
    const btnStudyImportToggle = document.getElementById('btn-study-import-toggle');
    const btnStudyExportPgn = document.getElementById('btn-study-export-pgn');
    const studyImportDrawer = document.getElementById('study-import-drawer');
    const studyImportPgnPane = document.getElementById('study-import-pgn-pane');
    const studyImportLichessPane = document.getElementById('study-import-lichess-pane');
    const studyImportPgnText = document.getElementById('study-import-pgn-text');
    const studyImportPgnFile = document.getElementById('study-import-pgn-file');
    const btnStudyDoImportPgn = document.getElementById('btn-study-do-import-pgn');
    const studyImportLichessUrl = document.getElementById('study-import-lichess-url');
    const btnStudyDoImportLichess = document.getElementById('btn-study-do-import-lichess');
    const studyImportFeedback = document.getElementById('study-import-feedback');
    const studyChapterCount = document.getElementById('study-chapter-count');
    const btnStudyAddChapter = document.getElementById('btn-study-add-chapter');
    const btnStudyAddFenChapter = document.getElementById('btn-study-add-fen-chapter');
    const studyNewFenDrawer = document.getElementById('study-new-fen-drawer');
    const studyNewFenName = document.getElementById('study-new-fen-name');
    const studyNewFenInput = document.getElementById('study-new-fen-input');
    const studyNewFenOrient = document.getElementById('study-new-fen-orient');
    const btnStudyCreateFenChapter = document.getElementById('btn-study-create-fen-chapter');
    const studyChapterList = document.getElementById('study-chapter-list');
    const btnStudyStart = document.getElementById('btn-study-start');
    const btnStudyPrev = document.getElementById('btn-study-prev');
    const studyNodeIndicator = document.getElementById('study-node-indicator');
    const btnStudyNext = document.getElementById('btn-study-next');
    const btnStudyEnd = document.getElementById('btn-study-end');
    const btnStudyPromote = document.getElementById('btn-study-promote');
    const btnStudyDelNode = document.getElementById('btn-study-del-node');
    const studyTabTree = document.getElementById('study-tab-tree');
    const studyTabAnnotate = document.getElementById('study-tab-annotate');
    const studyTabEngine = document.getElementById('study-tab-engine');
    const studyMoveTreeEl = document.getElementById('study-move-tree');
    const studyInlineCommentEl = document.getElementById('study-inline-comment');
    const studyCommentInput = document.getElementById('study-comment-input');
    const studyEngineScoreEl = document.getElementById('study-engine-score');
    const studyEngineDepthEl = document.getElementById('study-engine-depth');
    const studyEnginePvEl = document.getElementById('study-engine-pv');

    function sqIndexToAlg(sq) {
      if (typeof sq !== 'number' || sq < 0 || sq > 63) return '';
      return 'abcdefgh'[sq % 8] + '87654321'[Math.floor(sq / 8)];
    }

    function applyStudyNodeAnnotations(node) {
      isApplyingStudyAnnotations = true;
      try {
        boardUI.highlightedSquares.clear();
        boardUI.arrows = [];
        boardUI.previewArrow = null;
        if (node) {
          if (Array.isArray(node.highlights)) {
            node.highlights.forEach((h) => {
              const sq = algToSqIndex(h.sq);
              if (sq !== -1) boardUI.highlightedSquares.set(sq, h.color || 'green');
            });
          }
          if (Array.isArray(node.arrows)) {
            node.arrows.forEach((a) => {
              const from = algToSqIndex(a.from);
              const to = algToSqIndex(a.to);
              if (from !== -1 && to !== -1) {
                boardUI.arrows.push({ from, to, color: a.color || 'green' });
              }
            });
          }
        }
        boardUI.render();
        updateClearArrowsButton();
      } finally {
        isApplyingStudyAnnotations = false;
      }
    }

    function saveCurrentStudyBoardAnnotations() {
      if (!activeStudyNode) return;
      const arrows = boardUI.arrows
        .map((a) => ({
          from: sqIndexToAlg(a.from),
          to: sqIndexToAlg(a.to),
          color: a.color || 'green'
        }))
        .filter((a) => a.from && a.to);

      const highlights = [];
      boardUI.highlightedSquares.forEach((color, sq) => {
        const alg = sqIndexToAlg(sq);
        if (alg) highlights.push({ sq: alg, color: color || 'green' });
      });

      studyManager.setNodeAnnotations(activeStudyNode, arrows, highlights);
      renderStudyMoveTree();
    }

    function renderStudyEvalPanel(evalInfo, disp) {
      if (!studyEngineScoreEl || !studyEngineDepthEl || !studyEnginePvEl) return;
      if (!studyEngineEnabled) {
        studyEngineScoreEl.textContent = '0.0';
        studyEngineScoreEl.className = 'analysis-score-pill';
        studyEngineDepthEl.textContent = 'Engine Off';
        studyEnginePvEl.innerHTML = '<div class="pv-placeholder">Enable 🐟 Engine above to analyze the current study position.</div>';
        return;
      }

      if (disp) {
        studyEngineScoreEl.textContent = disp.text;
        studyEngineScoreEl.className = `analysis-score-pill${disp.side === 'b' ? ' pill-black' : ''}`;
      }

      if (!evalInfo || evalInfo.stale) {
        studyEngineDepthEl.textContent = 'SF 17 NNUE • Calculating…';
        return;
      }
      if (evalInfo.terminal) {
        studyEngineDepthEl.textContent = 'Game Over';
        studyEnginePvEl.innerHTML = `<div class="pv-placeholder">${escapeCourseHtml(evalInfo.detail || 'No legal moves.')}</div>`;
        return;
      }

      studyEngineDepthEl.textContent =
        evalInfo.source === 'cloud'
          ? `☁️ Lichess Cloud • Depth ${evalInfo.depth || 0}`
          : `SF 17 NNUE • Depth ${evalInfo.depth || 0}`;

      const lines = Array.isArray(evalInfo.lines) && evalInfo.lines.length > 0 ? evalInfo.lines : [evalInfo];
      studyEnginePvEl.innerHTML = '';
      for (const line of lines) {
        const lineDisp = ChessApp.computeEvalDisplay(line);
        const pvText = formatPvToSan(evalInfo.fen, line.pvUci, 8);
        if (!pvText) continue;

        const row = document.createElement('div');
        row.className = 'analysis-pv-row';
        row.title = 'Click to play first move into Study';

        const evalBadge = document.createElement('span');
        evalBadge.className = `analysis-pv-eval${
          lineDisp.side === 'b' ? ' eval-black' : lineDisp.side === 'even' ? ' eval-even' : ''
        }`;
        evalBadge.textContent = lineDisp.text;

        const movesSpan = document.createElement('span');
        movesSpan.className = 'analysis-pv-moves';
        movesSpan.textContent = pvText;

        row.appendChild(evalBadge);
        row.appendChild(movesSpan);

        if (line.bestMoveUci) {
          row.addEventListener('click', () => {
            if (!activeStudyNode) return;
            const uci = line.bestMoveUci;
            const played = engine.makeMove({
              from: uci.slice(0, 2),
              to: uci.slice(2, 4),
              promotion: uci.length > 4 ? uci[4] : null
            });
            if (played) {
              sound.playForMove(played, engine.getGameStatus());
              handleStudyMovePlayed(played);
            }
          });
        }
        studyEnginePvEl.appendChild(row);
      }

      if (studyEnginePvEl.children.length === 0) {
        studyEnginePvEl.innerHTML = '<div class="pv-placeholder">Calculating best lines…</div>';
      }
    }

    function renderStudySelect() {
      if (!studySelectEl) return;
      const studies = studyManager.getStudies();
      const active = studyManager.getActiveStudy();
      studySelectEl.innerHTML = '';
      studies.forEach((s) => {
        const opt = document.createElement('option');
        opt.value = s.id;
        opt.textContent = `${s.title} (${s.chapters.length} ch)`;
        if (active && s.id === active.id) opt.selected = true;
        studySelectEl.appendChild(opt);
      });
    }

    function renderStudyChapters() {
      if (!studyChapterList) return;
      const study = studyManager.getActiveStudy();
      const activeCh = studyManager.getActiveChapter();
      studyChapterList.innerHTML = '';
      if (!study) {
        if (studyChapterCount) studyChapterCount.textContent = '0';
        return;
      }
      if (studyChapterCount) studyChapterCount.textContent = String(study.chapters.length);

      study.chapters.forEach((ch, idx) => {
        const row = document.createElement('div');
        row.className = `study-chapter-item${activeCh && ch.id === activeCh.id ? ' active' : ''}`;
        row.setAttribute('role', 'option');
        row.setAttribute('aria-selected', activeCh && ch.id === activeCh.id ? 'true' : 'false');

        const idxSpan = document.createElement('span');
        idxSpan.className = 'study-chapter-idx';
        idxSpan.textContent = `${idx + 1}.`;

        const nameSpan = document.createElement('span');
        nameSpan.className = 'study-chapter-name';
        nameSpan.textContent = ch.name;
        nameSpan.title = ch.name;

        const orientBtn = document.createElement('button');
        orientBtn.type = 'button';
        orientBtn.className = 'study-chapter-btn';
        orientBtn.textContent = ch.orientation === 'b' ? '♚' : '♔';
        orientBtn.title = `Orientation: ${ch.orientation === 'b' ? 'Black' : 'White'} at bottom (click to flip)`;
        orientBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          const nextOrient = ch.orientation === 'b' ? 'w' : 'b';
          studyManager.updateChapter(ch.id, { orientation: nextOrient });
          if (activeCh && ch.id === activeCh.id) {
            boardUI.setOrientation(nextOrient);
            renderPlayerBars();
          }
          renderStudyChapters();
        });

        const renameBtn = document.createElement('button');
        renameBtn.type = 'button';
        renameBtn.className = 'study-chapter-btn';
        renameBtn.textContent = '✏️';
        renameBtn.title = 'Rename chapter';
        renameBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          const nextName = window.prompt(tr('Chapter name:'), ch.name);
          if (nextName && nextName.trim()) {
            studyManager.updateChapter(ch.id, { name: nextName.trim() });
            renderStudyChapters();
            renderStatusCard();
          }
        });

        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'study-chapter-btn';
        delBtn.textContent = '✕';
        delBtn.title = study.chapters.length > 1 ? 'Delete chapter' : 'Cannot delete only chapter';
        delBtn.disabled = study.chapters.length <= 1;
        delBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          if (study.chapters.length <= 1) return;
          if (!window.confirm(tr(`Delete chapter "${ch.name}"?`))) return;
          const wasActive = activeCh && ch.id === activeCh.id;
          studyManager.deleteChapter(ch.id);
          renderStudySelect();
          renderStudyChapters();
          if (wasActive) loadActiveStudyChapter();
        });

        row.appendChild(idxSpan);
        row.appendChild(nameSpan);
        row.appendChild(orientBtn);
        row.appendChild(renameBtn);
        row.appendChild(delBtn);

        row.addEventListener('click', () => {
          studyManager.setActiveChapter(ch.id);
          loadActiveStudyChapter();
        });

        studyChapterList.appendChild(row);
      });
    }

    function renderStudyNodeEditor() {
      const node = activeStudyNode;
      if (studyNodeIndicator) {
        if (!node || !node.parent) {
          studyNodeIndicator.textContent = 'Start';
        } else {
          studyNodeIndicator.textContent = `${node.moveNumber}${node.color === 'w' ? '.' : '...'} ${node.san}${node.nag || ''}`;
        }
      }

      if (btnStudyPromote) {
        const canPromote = Boolean(node && node.parent && node.parent.children.indexOf(node) > 0);
        btnStudyPromote.disabled = !canPromote;
      }
      if (btnStudyDelNode) {
        btnStudyDelNode.disabled = !node || !node.parent;
      }
      if (btnStudyPrev) {
        btnStudyPrev.disabled = !node || !node.parent;
      }
      if (btnStudyStart) {
        btnStudyStart.disabled = !node || !node.parent;
      }
      if (btnStudyNext) {
        btnStudyNext.disabled = !node || !node.children || node.children.length === 0;
      }
      if (btnStudyEnd) {
        btnStudyEnd.disabled = !node || !node.children || node.children.length === 0;
      }

      if (studyCommentInput) {
        studyCommentInput.value = node ? node.comment || '' : '';
      }

      document.querySelectorAll('.study-nag-btn').forEach((btn) => {
        const nag = btn.dataset.nag;
        btn.classList.toggle('active', Boolean(node && node.nag === nag));
        btn.disabled = !node || !node.parent;
      });

      if (studyInlineCommentEl) {
        const text = node && node.comment ? node.comment.trim() : '';
        studyInlineCommentEl.textContent = text;
        studyInlineCommentEl.classList.toggle('hidden', !text);
      }
    }

    function createStudyMoveButton(node) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `study-move-btn${activeStudyNode && activeStudyNode.id === node.id ? ' active' : ''}`;
      btn.textContent = node.san;

      if (node.nag) {
        const nagSpan = document.createElement('span');
        nagSpan.className = 'study-move-nag';
        nagSpan.textContent = node.nag;
        btn.appendChild(nagSpan);
      }

      const hasNotes = Boolean(
        (node.comment && node.comment.trim()) ||
          (node.arrows && node.arrows.length > 0) ||
          (node.highlights && node.highlights.length > 0)
      );
      if (hasNotes) {
        const badge = document.createElement('span');
        badge.className = 'study-move-badge';
        badge.textContent = node.comment && node.comment.trim() ? '💬' : '✎';
        btn.appendChild(badge);
      }

      btn.addEventListener('click', () => {
        jumpToStudyNode(node);
      });
      return btn;
    }

    function renderStudySequence(container, startParent, forceMoveNum = false) {
      let curr = startParent;
      let needNum = forceMoveNum;

      while (curr && curr.children && curr.children.length > 0) {
        const mainChild = curr.children[0];
        const siblings = curr.children.slice(1);

        if (mainChild.color === 'w' || needNum || curr === startParent) {
          const numSpan = document.createElement('span');
          numSpan.className = 'study-move-num';
          numSpan.textContent = mainChild.color === 'w' ? `${mainChild.moveNumber}.` : `${mainChild.moveNumber}...`;
          container.appendChild(numSpan);
        }

        container.appendChild(createStudyMoveButton(mainChild));

        let hadVar = false;
        for (let i = 0; i < siblings.length; i++) {
          hadVar = true;
          const sib = siblings[i];
          const varWrap = document.createElement('span');
          varWrap.className = 'study-var-block';
          varWrap.appendChild(document.createTextNode('('));

          const sibNum = document.createElement('span');
          sibNum.className = 'study-move-num';
          sibNum.textContent = sib.color === 'w' ? `${sib.moveNumber}.` : `${sib.moveNumber}...`;
          varWrap.appendChild(sibNum);
          varWrap.appendChild(createStudyMoveButton(sib));
          renderStudySequence(varWrap, sib, false);

          varWrap.appendChild(document.createTextNode(')'));
          container.appendChild(varWrap);
        }

        needNum = hadVar || mainChild.color === 'b';
        curr = mainChild;
      }
    }

    function renderStudyMoveTree() {
      if (!studyMoveTreeEl) return;
      const ch = studyManager.getActiveChapter();
      studyMoveTreeEl.innerHTML = '';
      if (!ch || !ch.root || ch.root.children.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'study-tree-empty';
        empty.textContent = 'No moves yet. Play moves on the board to start building this chapter.';
        studyMoveTreeEl.appendChild(empty);
        return;
      }
      renderStudySequence(studyMoveTreeEl, ch.root, true);
    }

    function jumpToStudyNode(node) {
      if (!node) return;
      activeStudyNode = node;
      engine.loadFEN(node.fen);
      applyStudyNodeAnnotations(node);
      boardUI.clearSelection();
      renderStudyNodeEditor();
      renderStudyMoveTree();
      syncAllUI();
    }

    function stepStudyNode(delta) {
      if (!activeStudyNode) return;
      if (delta < 0) {
        if (activeStudyNode.parent) {
          jumpToStudyNode(activeStudyNode.parent);
        }
      } else if (delta > 0) {
        if (activeStudyNode.children && activeStudyNode.children.length > 0) {
          const next = activeStudyNode.children[0];
          jumpToStudyNode(next);
          sound.playForMove({ san: next.san, captured: next.san.includes('x') }, engine.getGameStatus());
        }
      }
    }

    function handleStudyMovePlayed(playedMove) {
      const ch = studyManager.getActiveChapter();
      if (!ch) return;
      if (!activeStudyNode) activeStudyNode = ch.root;
      const nextFen = engine.getFEN();
      const res = studyManager.addOrGoToMove(activeStudyNode, playedMove, nextFen);
      if (res && res.node) {
        activeStudyNode = res.node;
        applyStudyNodeAnnotations(activeStudyNode);
        boardUI.clearSelection();
        renderStudyNodeEditor();
        renderStudyMoveTree();
        syncAllUI();
      }
    }

    function loadActiveStudyChapter() {
      const ch = studyManager.getActiveChapter();
      if (!ch) return;
      boardUI.setOrientation(ch.orientation || 'w');
      renderStudyChapters();
      jumpToStudyNode(ch.root);
    }

    function setStudySubTab(tab) {
      studySubTab = tab;
      document.querySelectorAll('.study-subtab').forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.studyTab === tab);
      });
      if (studyTabTree) studyTabTree.classList.toggle('hidden', tab !== 'tree');
      if (studyTabAnnotate) studyTabAnnotate.classList.toggle('hidden', tab !== 'annotate');
      if (studyTabEngine) studyTabEngine.classList.toggle('hidden', tab !== 'engine');
    }

    function exportStudyToFile(study) {
      if (!study) return;
      const pgn = studyManager.exportStudyPgn(study);
      const blob = new Blob([pgn], { type: 'application/x-chess-pgn;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${study.title.replace(/[^a-z0-9_-]+/gi, '_').toLowerCase() || 'study'}.pgn`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }

    function renderStudyHub() {
      if (!studyHubGrid) return;
      const query = studyHubSearch ? studyHubSearch.value.trim().toLowerCase() : '';
      const studies = studyManager.getStudies().filter((s) => {
        if (!query) return true;
        if (s.title.toLowerCase().includes(query)) return true;
        return s.chapters.some((c) => c.name.toLowerCase().includes(query));
      });

      studyHubGrid.innerHTML = '';
      if (studies.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'study-hub-empty';
        empty.textContent = query
          ? 'No studies match your filter.'
          : 'No studies yet. Click "+ New Study" or import a PGN/Lichess study!';
        studyHubGrid.appendChild(empty);
        return;
      }

      studies.forEach((study) => {
        const card = document.createElement('div');
        card.className = 'study-card';
        card.setAttribute('role', 'listitem');

        const top = document.createElement('div');
        top.className = 'study-card-top';

        const title = document.createElement('h3');
        title.className = 'study-card-title';
        title.textContent = study.title;

        const actions = document.createElement('div');
        actions.className = 'study-card-actions';

        const renameBtn = document.createElement('button');
        renameBtn.type = 'button';
        renameBtn.className = 'study-chapter-btn';
        renameBtn.textContent = '✏️';
        renameBtn.title = 'Rename study';
        renameBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          const next = window.prompt(tr('Rename study:'), study.title);
          if (next && next.trim()) {
            studyManager.renameStudy(study.id, next.trim());
            renderStudyHub();
          }
        });

        const exportBtn = document.createElement('button');
        exportBtn.type = 'button';
        exportBtn.className = 'study-chapter-btn';
        exportBtn.textContent = '📤';
        exportBtn.title = 'Export PGN';
        exportBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          exportStudyToFile(study);
        });

        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'study-chapter-btn';
        delBtn.textContent = '🗑';
        delBtn.title = 'Delete study';
        delBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          if (!window.confirm(tr(`Delete study "${study.title}" and all its chapters?`))) return;
          studyManager.deleteStudy(study.id);
          renderStudyHub();
        });

        actions.appendChild(renameBtn);
        actions.appendChild(exportBtn);
        actions.appendChild(delBtn);
        top.appendChild(title);
        top.appendChild(actions);

        const meta = document.createElement('div');
        meta.className = 'study-card-meta';
        const badge = document.createElement('span');
        badge.className = 'study-card-badge';
        badge.textContent = `${study.chapters.length} ${study.chapters.length === 1 ? 'chapter' : 'chapters'}`;
        const dateSpan = document.createElement('span');
        dateSpan.textContent = study.updatedAt ? new Date(study.updatedAt).toLocaleDateString() : '';
        meta.appendChild(badge);
        meta.appendChild(dateSpan);

        const chList = document.createElement('div');
        chList.className = 'study-card-chapters';
        study.chapters.slice(0, 3).forEach((ch, idx) => {
          const line = document.createElement('div');
          line.className = 'study-card-chapter-line';
          line.textContent = `${idx + 1}. ${ch.name}`;
          chList.appendChild(line);
        });
        if (study.chapters.length > 3) {
          const more = document.createElement('div');
          more.className = 'study-card-chapter-line';
          more.textContent = `+ ${study.chapters.length - 3} more…`;
          chList.appendChild(more);
        }

        const footer = document.createElement('div');
        footer.className = 'study-card-footer';
        footer.textContent = 'Open on Board →';

        card.appendChild(top);
        card.appendChild(meta);
        card.appendChild(chList);
        card.appendChild(footer);

        card.addEventListener('click', () => {
          openStudyInWorkspace(study.id);
        });

        studyHubGrid.appendChild(card);
      });
    }

    function openStudyInWorkspace(studyId) {
      if (studyId) studyManager.setActiveStudy(studyId);
      studyView = 'workspace';
      renderStudySelect();
      setStudySubTab(studySubTab);
      if (!studyEngineEnabled) {
        renderStudyEvalPanel(null, null);
      }
      loadActiveStudyChapter();
    }

    function returnToStudyHub() {
      studyView = 'hub';
      boardUI.setEngineArrow(null);
      renderStudyHub();
      syncAllUI();
    }

    function initStudyModeView() {
      studyView = 'hub';
      boardUI.setEngineArrow(null);
      renderStudyHub();
      syncAllUI();
    }

    if (btnStudyBackHub) {
      btnStudyBackHub.addEventListener('click', () => {
        returnToStudyHub();
      });
    }

    if (studyHubSearch) {
      studyHubSearch.addEventListener('input', () => {
        renderStudyHub();
      });
    }

    if (btnStudyHubNew) {
      btnStudyHubNew.addEventListener('click', () => {
        const title = window.prompt(tr('New study title:'), tr('New Chess Study'));
        if (!title || !title.trim()) return;
        const study = studyManager.createStudy(title.trim());
        openStudyInWorkspace(study.id);
      });
    }

    document.querySelectorAll('.study-hub-import-tab').forEach((btn) => {
      btn.addEventListener('click', () => {
        const target = btn.dataset.hubImport;
        document.querySelectorAll('.study-hub-import-tab').forEach((b) => {
          b.classList.toggle('active', b.dataset.hubImport === target);
        });
        if (studyHubImportPgnPane) studyHubImportPgnPane.classList.toggle('hidden', target !== 'pgn');
        if (studyHubImportLichessPane) studyHubImportLichessPane.classList.toggle('hidden', target !== 'lichess');
      });
    });

    if (studyHubImportPgnFile && studyHubImportPgnText) {
      studyHubImportPgnFile.addEventListener('change', (e) => {
        const file = e.target.files && e.target.files[0];
        if (!file) return;
        const reader = new FileReader();
        reader.onload = () => {
          studyHubImportPgnText.value = String(reader.result || '');
        };
        reader.readAsText(file);
        e.target.value = '';
      });
    }

    if (btnStudyHubDoImportPgn) {
      btnStudyHubDoImportPgn.addEventListener('click', () => {
        const text = studyHubImportPgnText ? studyHubImportPgnText.value.trim() : '';
        if (!text) {
          if (studyHubImportFeedback) {
            studyHubImportFeedback.textContent = 'Paste a PGN or choose a .pgn file first.';
            studyHubImportFeedback.className = 'feedback-msg show-err';
          }
          return;
        }
        try {
          const study = studyManager.importPgnAsStudy(text, 'Imported PGN Study');
          if (studyHubImportPgnText) studyHubImportPgnText.value = '';
          if (studyHubImportFeedback) studyHubImportFeedback.textContent = '';
          openStudyInWorkspace(study.id);
        } catch (err) {
          if (studyHubImportFeedback) {
            studyHubImportFeedback.textContent = err.message || 'Failed to parse PGN.';
            studyHubImportFeedback.className = 'feedback-msg show-err';
          }
        }
      });
    }

    if (btnStudyHubDoImportLichess) {
      btnStudyHubDoImportLichess.addEventListener('click', async () => {
        const urlOrId = studyHubImportLichessUrl ? studyHubImportLichessUrl.value.trim() : '';
        if (!urlOrId) return;
        btnStudyHubDoImportLichess.disabled = true;
        if (studyHubImportFeedback) {
          studyHubImportFeedback.textContent = 'Fetching study from Lichess…';
          studyHubImportFeedback.className = 'feedback-msg show-ok';
        }
        try {
          const study = await studyManager.fetchLichessStudy(urlOrId);
          if (studyHubImportLichessUrl) studyHubImportLichessUrl.value = '';
          if (studyHubImportFeedback) studyHubImportFeedback.textContent = '';
          openStudyInWorkspace(study.id);
        } catch (err) {
          if (studyHubImportFeedback) {
            studyHubImportFeedback.textContent = err.message || 'Failed to fetch Lichess study.';
            studyHubImportFeedback.className = 'feedback-msg show-err';
          }
        } finally {
          btnStudyHubDoImportLichess.disabled = false;
        }
      });
    }

    if (studySelectEl) {
      studySelectEl.addEventListener('change', () => {
        studyManager.setActiveStudy(studySelectEl.value);
        renderStudySelect();
        loadActiveStudyChapter();
      });
    }

    if (btnStudyNew) {
      btnStudyNew.addEventListener('click', () => {
        const title = window.prompt(tr('New study title:'), tr('New Chess Study'));
        if (!title || !title.trim()) return;
        studyManager.createStudy(title.trim());
        renderStudySelect();
        loadActiveStudyChapter();
      });
    }

    if (btnStudyRename) {
      btnStudyRename.addEventListener('click', () => {
        const active = studyManager.getActiveStudy();
        if (!active) return;
        const nextTitle = window.prompt(tr('Rename study:'), active.title);
        if (nextTitle && nextTitle.trim()) {
          studyManager.renameStudy(active.id, nextTitle.trim());
          renderStudySelect();
          renderStatusCard();
        }
      });
    }

    if (btnStudyDelete) {
      btnStudyDelete.addEventListener('click', () => {
        const active = studyManager.getActiveStudy();
        if (!active) return;
        if (!window.confirm(tr(`Delete study "${active.title}" and all its chapters?`))) return;
        studyManager.deleteStudy(active.id);
        renderStudySelect();
        loadActiveStudyChapter();
      });
    }

    if (btnStudyImportToggle && studyImportDrawer) {
      btnStudyImportToggle.addEventListener('click', () => {
        studyImportDrawer.classList.toggle('hidden');
        if (studyImportFeedback) {
          studyImportFeedback.textContent = '';
          studyImportFeedback.className = 'feedback-msg';
        }
      });
    }

    document.querySelectorAll('.study-import-tab').forEach((btn) => {
      btn.addEventListener('click', () => {
        const target = btn.dataset.studyImport;
        document.querySelectorAll('.study-import-tab').forEach((b) => {
          b.classList.toggle('active', b.dataset.studyImport === target);
        });
        if (studyImportPgnPane) studyImportPgnPane.classList.toggle('hidden', target !== 'pgn');
        if (studyImportLichessPane) studyImportLichessPane.classList.toggle('hidden', target !== 'lichess');
      });
    });

    if (studyImportPgnFile && studyImportPgnText) {
      studyImportPgnFile.addEventListener('change', (e) => {
        const file = e.target.files && e.target.files[0];
        if (!file) return;
        const reader = new FileReader();
        reader.onload = () => {
          studyImportPgnText.value = String(reader.result || '');
        };
        reader.readAsText(file);
        e.target.value = '';
      });
    }

    if (btnStudyDoImportPgn) {
      btnStudyDoImportPgn.addEventListener('click', () => {
        const text = studyImportPgnText ? studyImportPgnText.value.trim() : '';
        if (!text) {
          if (studyImportFeedback) {
            studyImportFeedback.textContent = 'Paste a PGN or choose a .pgn file first.';
            studyImportFeedback.className = 'feedback-msg show-err';
          }
          return;
        }
        try {
          const study = studyManager.importPgnAsStudy(text, 'Imported PGN Study');
          if (studyImportFeedback) {
            studyImportFeedback.textContent = `Imported "${study.title}" (${study.chapters.length} chapters).`;
            studyImportFeedback.className = 'feedback-msg show-ok';
          }
          if (studyImportPgnText) studyImportPgnText.value = '';
          renderStudySelect();
          loadActiveStudyChapter();
        } catch (err) {
          if (studyImportFeedback) {
            studyImportFeedback.textContent = err.message || 'Failed to parse PGN.';
            studyImportFeedback.className = 'feedback-msg show-err';
          }
        }
      });
    }

    if (btnStudyDoImportLichess) {
      btnStudyDoImportLichess.addEventListener('click', async () => {
        const urlOrId = studyImportLichessUrl ? studyImportLichessUrl.value.trim() : '';
        if (!urlOrId) return;
        btnStudyDoImportLichess.disabled = true;
        if (studyImportFeedback) {
          studyImportFeedback.textContent = 'Fetching study from Lichess…';
          studyImportFeedback.className = 'feedback-msg show-ok';
        }
        try {
          const study = await studyManager.fetchLichessStudy(urlOrId);
          if (studyImportFeedback) {
            studyImportFeedback.textContent = `Imported "${study.title}" (${study.chapters.length} chapters).`;
            studyImportFeedback.className = 'feedback-msg show-ok';
          }
          if (studyImportLichessUrl) studyImportLichessUrl.value = '';
          renderStudySelect();
          loadActiveStudyChapter();
        } catch (err) {
          if (studyImportFeedback) {
            studyImportFeedback.textContent = err.message || 'Failed to fetch Lichess study.';
            studyImportFeedback.className = 'feedback-msg show-err';
          }
        } finally {
          btnStudyDoImportLichess.disabled = false;
        }
      });
    }

    if (btnStudyExportPgn) {
      btnStudyExportPgn.addEventListener('click', () => {
        exportStudyToFile(studyManager.getActiveStudy());
      });
    }

    if (btnStudyAddChapter) {
      btnStudyAddChapter.addEventListener('click', () => {
        const study = studyManager.getActiveStudy();
        const defaultName = `Chapter ${(study ? study.chapters.length : 0) + 1}`;
        const name = window.prompt(tr('New chapter name:'), tr(defaultName));
        if (!name || !name.trim()) return;
        studyManager.addChapter(name.trim(), ChessApp.DEFAULT_FEN, boardUI.orientation);
        renderStudySelect();
        loadActiveStudyChapter();
      });
    }

    if (btnStudyAddFenChapter && studyNewFenDrawer) {
      btnStudyAddFenChapter.addEventListener('click', () => {
        studyNewFenDrawer.classList.toggle('hidden');
      });
    }

    if (btnStudyCreateFenChapter) {
      btnStudyCreateFenChapter.addEventListener('click', () => {
        const name = studyNewFenName ? studyNewFenName.value.trim() : '';
        const fenRaw = studyNewFenInput ? studyNewFenInput.value.trim() : '';
        const orient = studyNewFenOrient ? studyNewFenOrient.value : 'w';
        const fen = fenRaw || ChessApp.DEFAULT_FEN;
        try {
          // Validate FEN via temporary engine
          new ChessApp.ChessEngine(fen);
        } catch (_) {
          window.alert(tr('Invalid FEN string.'));
          return;
        }
        studyManager.addChapter(name || undefined, fen, orient);
        if (studyNewFenName) studyNewFenName.value = '';
        if (studyNewFenInput) studyNewFenInput.value = '';
        if (studyNewFenDrawer) studyNewFenDrawer.classList.add('hidden');
        renderStudySelect();
        loadActiveStudyChapter();
      });
    }

    if (btnStudyStart) {
      btnStudyStart.addEventListener('click', () => {
        const ch = studyManager.getActiveChapter();
        if (ch) jumpToStudyNode(ch.root);
      });
    }
    if (btnStudyPrev) {
      btnStudyPrev.addEventListener('click', () => stepStudyNode(-1));
    }
    if (btnStudyNext) {
      btnStudyNext.addEventListener('click', () => stepStudyNode(1));
    }
    if (btnStudyEnd) {
      btnStudyEnd.addEventListener('click', () => {
        const ch = studyManager.getActiveChapter();
        if (ch) jumpToStudyNode(studyManager.getMainlineEnd(ch.root));
      });
    }

    if (btnStudyPromote) {
      btnStudyPromote.addEventListener('click', () => {
        if (!activeStudyNode) return;
        if (studyManager.promoteVariation(activeStudyNode)) {
          renderStudyNodeEditor();
          renderStudyMoveTree();
        }
      });
    }

    if (btnStudyDelNode) {
      btnStudyDelNode.addEventListener('click', () => {
        if (!activeStudyNode || !activeStudyNode.parent) return;
        const parent = studyManager.deleteVariationFromHere(activeStudyNode);
        if (parent) jumpToStudyNode(parent);
      });
    }

    document.querySelectorAll('.study-subtab').forEach((btn) => {
      btn.addEventListener('click', () => {
        setStudySubTab(btn.dataset.studyTab);
      });
    });

    document.querySelectorAll('.study-nag-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (!activeStudyNode || !activeStudyNode.parent) return;
        studyManager.setNodeNag(activeStudyNode, btn.dataset.nag);
        renderStudyNodeEditor();
        renderStudyMoveTree();
      });
    });

    if (studyCommentInput) {
      let studyCommentSaveTimer = null;
      studyCommentInput.addEventListener('input', () => {
        if (!activeStudyNode) return;
        const targetNode = activeStudyNode;
        targetNode.comment = studyCommentInput.value;
        if (studyInlineCommentEl) {
          const text = targetNode.comment.trim();
          studyInlineCommentEl.textContent = text;
          studyInlineCommentEl.classList.toggle('hidden', !text);
        }
        clearTimeout(studyCommentSaveTimer);
        studyCommentSaveTimer = setTimeout(() => {
          studyCommentSaveTimer = null;
          studyManager.setNodeComment(targetNode, targetNode.comment);
          renderStudyMoveTree();
        }, 350);
      });
    }

    // ========================================================================
    // GUESS THE ELO MODE
    // ========================================================================
    const GuessElo = ChessApp.GuessElo;
    const guessEloProvider = GuessElo ? GuessElo.createGameProvider() : null;

    if (guessSubTabsEl) {
      guessSubTabsEl.querySelectorAll('[data-guess-subtab]').forEach((btn) => {
        btn.addEventListener('click', () => {
          guessSubTab = btn.dataset.guessSubtab === 'moves' ? 'moves' : 'guess';
          syncModeVisibility();
          if (guessSubTab === 'moves') {
            renderMoveList();
          }
        });
      });
    }
    if (btnGuessToggleSetup) {
      btnGuessToggleSetup.addEventListener('click', () => {
        guessSetupCollapsed = !guessSetupCollapsed;
        syncModeVisibility();
      });
    }
    if (btnGuessStart) {
      btnGuessStart.addEventListener('click', () => {
        guessSetupCollapsed = true;
        syncModeVisibility();
        if (guessSubMode === 'challenge' && guessChallenge.finished) {
          restartGuessChallenge();
        } else if (!activeGuessGame) {
          loadNextGuessGame();
        }
      });
    }

    const guessChallengeBar = document.getElementById('guess-challenge-bar');
    const guessChallengeRoundEl = document.getElementById('guess-challenge-round');
    const guessChallengeScoreEl = document.getElementById('guess-challenge-score');
    const guessChallengeBestEl = document.getElementById('guess-challenge-best');
    const btnGuessChallengeRestart = document.getElementById('btn-guess-challenge-restart');
    const guessSourceSelect = document.getElementById('guess-source-select');
    const guessSpeedSelect = document.getElementById('guess-speed-select');
    const chkGuessLive = document.getElementById('chk-guess-live');
    const btnGuessSkip = document.getElementById('btn-guess-skip');
    const guessStatsRow = document.getElementById('guess-stats-row');
    const guessStatErrEl = document.getElementById('guess-stat-err');
    const guessStatStreakEl = document.getElementById('guess-stat-streak');
    const guessStatPlayedEl = document.getElementById('guess-stat-played');
    const guessEloStatusEl = document.getElementById('guess-elo-status');
    const guessCluesCard = document.getElementById('guess-elo-clues-card');
    const guessCluePlatform = document.getElementById('guess-clue-platform');
    const guessClueTime = document.getElementById('guess-clue-time');
    const guessClueResult = document.getElementById('guess-clue-result');
    const guessClueMoves = document.getElementById('guess-clue-moves');
    const btnGuessHintOpening = document.getElementById('btn-guess-hint-opening');
    const btnGuessHintBracket = document.getElementById('btn-guess-hint-bracket');
    const guessHintsBox = document.getElementById('guess-hints-box');
    const guessInputCard = document.getElementById('guess-elo-input-card');
    const chkGuessLock = document.getElementById('chk-guess-lock');
    const guessWhiteNum = document.getElementById('guess-white-num');
    const guessWhiteSlider = document.getElementById('guess-white-slider');
    const guessBlackNum = document.getElementById('guess-black-num');
    const guessBlackSlider = document.getElementById('guess-black-slider');
    const btnGuessSubmit = document.getElementById('btn-guess-submit');
    const guessRevealCard = document.getElementById('guess-elo-reveal-card');
    const guessRevealScoreEl = document.getElementById('guess-reveal-score');
    const guessRevealGradeEl = document.getElementById('guess-reveal-grade');
    const guessRevealPenaltyEl = document.getElementById('guess-reveal-penalty');
    const guessRevealWhiteEl = document.getElementById('guess-reveal-white');
    const guessRevealBlackEl = document.getElementById('guess-reveal-black');
    const guessRevealMetaEl = document.getElementById('guess-reveal-meta');
    const btnGuessNext = document.getElementById('btn-guess-next');
    const btnGuessReview = document.getElementById('btn-guess-review');
    const btnGuessAnalyze = document.getElementById('btn-guess-analyze');
    const guessSummaryCard = document.getElementById('guess-elo-summary-card');
    const guessSummaryTotalEl = document.getElementById('guess-summary-total');
    const guessSummaryBestEl = document.getElementById('guess-summary-best');
    const guessSummaryErrEl = document.getElementById('guess-summary-err');
    const guessSummaryListEl = document.getElementById('guess-summary-list');
    const btnGuessChallengeAgain = document.getElementById('btn-guess-challenge-again');

    guessSubMode = 'endless'; // 'endless' | 'challenge'
    let guessSource = 'all';
    let guessSpeed = 'all';
    let guessPreferLive = true;
    let guessLockSliders = false;
    let guessStats = GuessElo ? GuessElo.loadStats() : { played: 0, totalScore: 0, totalWhiteErr: 0, totalBlackErr: 0, currentStreak: 0, bestStreak: 0, bestChallengeScore: 0 };
    activeGuessGame = null;
    let guessRevealed = false;
    let guessHintsUsed = { opening: false, bracket: false, bracketInfo: null };
    let guessLoading = false;
    guessChallenge = { round: 1, rounds: [], finished: false };
    let guessAutoplayTimer = null;
    let guessAutoplayActive = false;
    let guessRequestSeq = 0;

    function setGuessStatus(msg) {
      if (!guessEloStatusEl) return;
      if (!msg) {
        guessEloStatusEl.textContent = '';
        guessEloStatusEl.classList.add('hidden');
      } else {
        guessEloStatusEl.textContent = msg;
        guessEloStatusEl.classList.remove('hidden');
      }
    }

    function updateGuessStatsUI() {
      if (!guessStatsRow) return;
      guessStatsRow.classList.toggle('hidden', guessSubMode !== 'endless');
      if (guessStatPlayedEl) guessStatPlayedEl.textContent = String(guessStats.played);
      if (guessStatStreakEl) guessStatStreakEl.textContent = String(guessStats.currentStreak);
      if (guessStatErrEl) {
        if (guessStats.played > 0) {
          const avg = Math.round((guessStats.totalWhiteErr + guessStats.totalBlackErr) / (guessStats.played * 2));
          guessStatErrEl.textContent = `±${avg}`;
        } else {
          guessStatErrEl.textContent = '—';
        }
      }
    }

    function updateGuessChallengeBarUI() {
      if (!guessChallengeBar) return;
      const isChal = guessSubMode === 'challenge';
      guessChallengeBar.classList.toggle('hidden', !isChal);
      if (!isChal) return;
      const total = guessChallenge.rounds.reduce((s, r) => s + r.eval.totalScore, 0);
      const displayRound = Math.min(guessChallenge.round, GuessElo ? GuessElo.CHALLENGE_ROUNDS : 5);
      if (guessChallengeRoundEl) guessChallengeRoundEl.textContent = `Round ${displayRound} / ${GuessElo ? GuessElo.CHALLENGE_ROUNDS : 5}`;
      if (guessChallengeScoreEl) guessChallengeScoreEl.textContent = total.toLocaleString();
      if (guessChallengeBestEl) guessChallengeBestEl.textContent = (guessStats.bestChallengeScore || 0).toLocaleString();
    }

    function stopGuessAutoplay() {
      if (guessAutoplayTimer) {
        clearInterval(guessAutoplayTimer);
        guessAutoplayTimer = null;
      }
      guessAutoplayActive = false;
      if (btnGuessAutoplay) {
        btnGuessAutoplay.textContent = '▶ Auto';
        btnGuessAutoplay.classList.remove('playing');
      }
    }

    function toggleGuessAutoplay() {
      if (guessAutoplayActive) {
        stopGuessAutoplay();
        return;
      }
      if (!activeGuessGame || engine.timeline.length <= 1) return;
      if (engine.currentIndex >= engine.timeline.length - 1) {
        engine.goToStart();
        boardUI.clearSelection();
        syncAllUI();
      }
      guessAutoplayActive = true;
      if (btnGuessAutoplay) {
        btnGuessAutoplay.textContent = '⏸ Pause';
        btnGuessAutoplay.classList.add('playing');
      }
      guessAutoplayTimer = setInterval(() => {
        if (appMode !== 'guess-elo' || !guessAutoplayActive) {
          stopGuessAutoplay();
          return;
        }
        if (engine.stepForward()) {
          const m = engine.getLastMove();
          if (m) sound.playForMove(m, engine.getGameStatus());
          boardUI.clearSelection();
          syncAllUI();
        }
        if (engine.currentIndex >= engine.timeline.length - 1) {
          stopGuessAutoplay();
        }
      }, 750);
    }

    function syncGuessInputs(side, rawValue, clampNow = false) {
      if (!GuessElo) return;
      const val = clampNow ? GuessElo.clampElo(rawValue) : rawValue;
      const applySide = (s, v) => {
        const numEl = s === 'w' ? guessWhiteNum : guessBlackNum;
        const sldEl = s === 'w' ? guessWhiteSlider : guessBlackSlider;
        if (numEl) numEl.value = String(v);
        if (sldEl) sldEl.value = String(GuessElo.clampElo(v));
      };
      applySide(side, val);
      if (guessLockSliders) {
        applySide(side === 'w' ? 'b' : 'w', val);
      }
    }

    function renderGuessCluesAndHints() {
      if (!activeGuessGame || !GuessElo) return;
      const plat = GuessElo.formatPlatformBadge(activeGuessGame);
      if (guessCluePlatform) {
        guessCluePlatform.textContent = plat.label;
        guessCluePlatform.className = `guess-clue-pill ${plat.cls}`;
      }
      if (guessClueTime) {
        const tcText = activeGuessGame.timeControl ? ` (${activeGuessGame.timeControl})` : '';
        guessClueTime.textContent = `${GuessElo.formatTimeClass(activeGuessGame.timeClass)}${tcText}`;
      }
      if (guessClueResult) {
        guessClueResult.textContent = GuessElo.formatResultLabel(activeGuessGame.result, activeGuessGame.termination);
      }
      if (guessClueMoves) {
        const fullMoves = GuessElo.countFullMoves(activeGuessGame.moves);
        guessClueMoves.textContent = `${fullMoves} moves`;
      }
      if (btnGuessHintOpening) {
        btnGuessHintOpening.disabled = guessRevealed || guessHintsUsed.opening;
        btnGuessHintOpening.textContent = guessHintsUsed.opening ? '✓ Opening Revealed' : '💡 Opening (−250)';
      }
      if (btnGuessHintBracket) {
        btnGuessHintBracket.disabled = guessRevealed || guessHintsUsed.bracket;
        btnGuessHintBracket.textContent = guessHintsUsed.bracket ? '✓ Bracket Revealed' : '💡 Elo Bracket (−500)';
      }

      const lines = [];
      if (guessHintsUsed.opening) {
        const eco = activeGuessGame.eco ? `[${activeGuessGame.eco}] ` : '';
        lines.push(`📖 Opening: ${eco}${activeGuessGame.opening || 'Unknown Opening'}`);
      }
      if (guessHintsUsed.bracket && guessHintsUsed.bracketInfo) {
        lines.push(`🎯 Range: ${guessHintsUsed.bracketInfo.text}`);
      }
      if (guessHintsBox) {
        guessHintsBox.textContent = '';
        if (lines.length) {
          for (const line of lines) {
            const div = document.createElement('div');
            div.textContent = line;
            guessHintsBox.appendChild(div);
          }
          guessHintsBox.classList.remove('hidden');
        } else {
          guessHintsBox.classList.add('hidden');
        }
      }
    }

    function renderGuessPlayerRevealRow(containerEl, colorLabel, swatchCls, name, actual, guess, diff, err, pts) {
      if (!containerEl || !GuessElo) return;
      const diffSign = diff > 0 ? `+${diff}` : String(diff);
      const diffCls = err <= 100 ? 'diff-great' : err <= 250 ? 'diff-ok' : 'diff-far';
      const span = GuessElo.MAX_ELO - GuessElo.MIN_ELO;
      const pct = (v) => Math.max(0, Math.min(100, ((v - GuessElo.MIN_ELO) / span) * 100));
      const pActual = pct(actual);
      const pGuess = pct(guess);
      const leftPct = Math.min(pActual, pGuess);
      const widthPct = Math.abs(pActual - pGuess);

      containerEl.textContent = '';

      const top = document.createElement('div');
      top.className = 'guess-reveal-top';
      const nameSpan = document.createElement('span');
      nameSpan.className = 'guess-reveal-name';
      const sw = document.createElement('span');
      sw.className = `color-swatch ${swatchCls}`;
      nameSpan.appendChild(sw);
      nameSpan.appendChild(document.createTextNode(`${colorLabel}: ${name}`));
      const ptsSpan = document.createElement('span');
      ptsSpan.className = 'guess-reveal-pts';
      ptsSpan.textContent = `${pts.toLocaleString()} / 2,500`;
      top.appendChild(nameSpan);
      top.appendChild(ptsSpan);

      const nums = document.createElement('div');
      nums.className = 'guess-reveal-nums';
      const numsLeft = document.createElement('span');
      numsLeft.innerHTML = `Actual: <strong>${actual}</strong> &bull; Guess: <strong>${guess}</strong>`;
      const diffPill = document.createElement('span');
      diffPill.className = `guess-diff-pill ${diffCls}`;
      diffPill.textContent = `${diffSign} Elo`;
      nums.appendChild(numsLeft);
      nums.appendChild(diffPill);

      const track = document.createElement('div');
      track.className = 'guess-bar-track';
      const spanEl = document.createElement('div');
      spanEl.className = 'guess-bar-span';
      spanEl.style.left = `${leftPct}%`;
      spanEl.style.width = `${widthPct}%`;
      const actualDot = document.createElement('div');
      actualDot.className = 'guess-bar-actual';
      actualDot.style.left = `${pActual}%`;
      actualDot.title = `Actual: ${actual}`;
      const userDot = document.createElement('div');
      userDot.className = 'guess-bar-user';
      userDot.style.left = `${pGuess}%`;
      userDot.title = `Your guess: ${guess}`;
      track.appendChild(spanEl);
      track.appendChild(actualDot);
      track.appendChild(userDot);

      const legend = document.createElement('div');
      legend.className = 'guess-bar-legend';
      legend.innerHTML = '<span>400</span><span>● Actual &nbsp; ● Guess</span><span>2800</span>';

      containerEl.appendChild(top);
      containerEl.appendChild(nums);
      containerEl.appendChild(track);
      containerEl.appendChild(legend);
    }

    function renderGuessSummaryCard() {
      if (!guessSummaryCard || !GuessElo) return;
      const total = guessChallenge.rounds.reduce((s, r) => s + r.eval.totalScore, 0);
      const avgErr = guessChallenge.rounds.length
        ? Math.round(
            guessChallenge.rounds.reduce((s, r) => s + r.eval.avgErr, 0) /
              guessChallenge.rounds.length
          )
        : 0;
      if (guessSummaryTotalEl) guessSummaryTotalEl.textContent = `${total.toLocaleString()} / 25,000`;
      if (guessSummaryBestEl) guessSummaryBestEl.textContent = `Best: ${(guessStats.bestChallengeScore || 0).toLocaleString()}`;
      if (guessSummaryErrEl) guessSummaryErrEl.textContent = `Avg Err: ±${avgErr}`;

      if (guessSummaryListEl) {
        guessSummaryListEl.textContent = '';
        guessChallenge.rounds.forEach((entry, idx) => {
          const row = document.createElement('div');
          row.className = 'guess-summary-row';

          const rNum = document.createElement('span');
          rNum.className = 'guess-summary-round';
          rNum.textContent = `#${idx + 1}`;

          const detail = document.createElement('span');
          detail.className = 'guess-summary-detail';
          const g = entry.game;
          const ev = entry.eval;
          detail.innerHTML = `${g.platformLabel} &bull; W: <strong>${ev.whiteActual}</strong> (${ev.whiteGuess}) &bull; B: <strong>${ev.blackActual}</strong> (${ev.blackGuess})`;

          const sc = document.createElement('span');
          sc.className = 'guess-summary-score';
          sc.textContent = ev.totalScore.toLocaleString();

          const revBtn = document.createElement('button');
          revBtn.type = 'button';
          revBtn.className = 'btn btn-xs';
          revBtn.textContent = '🔍';
          revBtn.title = 'Open round in Game Review';
          revBtn.addEventListener('click', () => openGuessGameInReview(entry.game));

          row.appendChild(rNum);
          row.appendChild(detail);
          row.appendChild(sc);
          row.appendChild(revBtn);
          guessSummaryListEl.appendChild(row);
        });
      }

      if (guessCluesCard) guessCluesCard.classList.add('hidden');
      if (guessInputCard) guessInputCard.classList.add('hidden');
      if (guessRevealCard) guessRevealCard.classList.add('hidden');
      guessSummaryCard.classList.remove('hidden');
    }

    async function loadNextGuessGame(retryCount = 0) {
      if (!guessEloProvider || !GuessElo) return;
      const mySeq = ++guessRequestSeq;
      stopGuessAutoplay();
      guessLoading = true;
      guessRevealed = false;
      guessHintsUsed = { opening: false, bracket: false, bracketInfo: null };

      if (guessSummaryCard) guessSummaryCard.classList.add('hidden');
      if (guessRevealCard) guessRevealCard.classList.add('hidden');
      if (guessCluesCard) guessCluesCard.classList.remove('hidden');
      if (guessInputCard) guessInputCard.classList.remove('hidden');
      if (btnGuessSubmit) btnGuessSubmit.disabled = true;
      if (btnGuessSkip) btnGuessSkip.disabled = true;
      setGuessStatus('Selecting a random game…');
      syncAllUI();

      try {
        const res = await guessEloProvider.getNextGame({
          source: guessSource,
          timeClass: guessSpeed,
          preferLive: guessPreferLive,
          onStatus: (msg) => {
            if (mySeq === guessRequestSeq) setGuessStatus(msg);
          }
        });
        if (mySeq !== guessRequestSeq || res.cancelled) {
          if (mySeq === guessRequestSeq && res.cancelled) {
            guessLoading = false;
            if (btnGuessSkip) btnGuessSkip.disabled = false;
            if (btnGuessSubmit) btnGuessSubmit.disabled = !activeGuessGame || guessRevealed;
          }
          return;
        }
        if (!res.game) {
          guessLoading = false;
          setGuessStatus('Could not load a game. Please try again.');
          if (btnGuessSkip) btnGuessSkip.disabled = false;
          syncAllUI();
          return;
        }

        const loaded = engine.loadPGN(res.game.moves);
        if (!loaded || !loaded.ok || engine.timeline.length < 2) {
          if (retryCount < 3) {
            return loadNextGuessGame(retryCount + 1);
          }
          guessLoading = false;
          setGuessStatus('Failed to parse game moves. Click New to retry.');
          if (btnGuessSkip) btnGuessSkip.disabled = false;
          syncAllUI();
          return;
        }

        activeGuessGame = res.game;
        engine.goToStart();
        boardUI.setOrientation('w');
        boardUI.clearSelection();
        boardUI.clearAnnotations();
        boardUI.setEngineArrow(null);

        guessLoading = false;
        if (btnGuessSubmit) btnGuessSubmit.disabled = false;
        if (btnGuessSkip) btnGuessSkip.disabled = false;
        setGuessStatus(res.notice || '');
        renderGuessCluesAndHints();
        updateGuessChallengeBarUI();
        syncAllUI();
      } catch (_) {
        if (mySeq !== guessRequestSeq) return;
        guessLoading = false;
        if (btnGuessSkip) btnGuessSkip.disabled = false;
        setGuessStatus('Error loading game. Please try again.');
        syncAllUI();
      }
    }

    function submitGuessElo() {
      if (!activeGuessGame || guessRevealed || guessLoading || !GuessElo) return;
      if (guessSubMode === 'challenge' && guessChallenge.finished) return;
      stopGuessAutoplay();
      const rawW = guessWhiteNum ? guessWhiteNum.value : guessWhiteSlider.value;
      const rawB = guessBlackNum ? guessBlackNum.value : guessBlackSlider.value;
      const parsedW = GuessElo.parseEloInput ? GuessElo.parseEloInput(rawW) : GuessElo.clampElo(rawW);
      const parsedB = GuessElo.parseEloInput ? GuessElo.parseEloInput(rawB) : GuessElo.clampElo(rawB);
      if (parsedW === null || parsedB === null) {
        setGuessStatus('Enter valid Elo numbers (400–2850) before submitting.');
        return;
      }
      const wGuess = parsedW;
      const bGuess = parsedB;
      syncGuessInputs('w', wGuess, true);
      if (!guessLockSliders) syncGuessInputs('b', bGuess, true);

      const ev = GuessElo.evaluateGuess(activeGuessGame, wGuess, bGuess, guessHintsUsed);
      guessRevealed = true;

      if (guessSubMode === 'challenge') {
        if (guessChallenge.rounds.length < GuessElo.CHALLENGE_ROUNDS) {
          guessChallenge.rounds.push({ game: activeGuessGame, eval: ev });
        }
        const isFinalRound = guessChallenge.rounds.length >= GuessElo.CHALLENGE_ROUNDS;
        if (isFinalRound) guessChallenge.finished = true;
        const chalTotal = isFinalRound
          ? guessChallenge.rounds.reduce((s, r) => s + r.eval.totalScore, 0)
          : null;
        guessStats = GuessElo.recordResult(guessStats, ev, chalTotal);
        updateGuessChallengeBarUI();
      } else {
        guessStats = GuessElo.recordResult(guessStats, ev, null);
      }
      updateGuessStatsUI();

      if (guessRevealScoreEl) {
        guessRevealScoreEl.textContent = `${ev.totalScore.toLocaleString()} / 5,000`;
      }
      if (guessRevealGradeEl) {
        guessRevealGradeEl.textContent = ev.grade.label;
        guessRevealGradeEl.className = `guess-grade-badge ${ev.grade.cls}`;
      }
      if (guessRevealPenaltyEl) {
        if (ev.penalty > 0) {
          guessRevealPenaltyEl.textContent = `Hint penalty: −${ev.penalty}`;
          guessRevealPenaltyEl.classList.remove('hidden');
        } else {
          guessRevealPenaltyEl.classList.add('hidden');
        }
      }

      renderGuessPlayerRevealRow(
        guessRevealWhiteEl,
        'White',
        'swatch-w',
        activeGuessGame.white,
        ev.whiteActual,
        ev.whiteGuess,
        ev.whiteDiff,
        ev.whiteErr,
        ev.whiteScore
      );
      renderGuessPlayerRevealRow(
        guessRevealBlackEl,
        'Black',
        'swatch-b',
        activeGuessGame.black,
        ev.blackActual,
        ev.blackGuess,
        ev.blackDiff,
        ev.blackErr,
        ev.blackScore
      );

      if (guessRevealMetaEl) {
        guessRevealMetaEl.textContent = '';
        const parts = [];
        if (activeGuessGame.eco || activeGuessGame.opening) {
          parts.push(`${activeGuessGame.eco ? `[${activeGuessGame.eco}] ` : ''}${activeGuessGame.opening || ''}`.trim());
        }
        if (activeGuessGame.event) parts.push(activeGuessGame.event);
        if (activeGuessGame.date) parts.push(activeGuessGame.date);
        guessRevealMetaEl.appendChild(document.createTextNode(parts.join(' • ')));
        if (activeGuessGame.site && /^https?:\/\//i.test(activeGuessGame.site)) {
          guessRevealMetaEl.appendChild(document.createTextNode(' • '));
          const link = document.createElement('a');
          link.href = activeGuessGame.site;
          link.target = '_blank';
          link.rel = 'noopener noreferrer';
          link.textContent = 'View Source ↗';
          guessRevealMetaEl.appendChild(link);
        }
      }

      if (btnGuessNext) {
        btnGuessNext.textContent =
          guessSubMode === 'challenge' && guessChallenge.rounds.length >= GuessElo.CHALLENGE_ROUNDS
            ? '🏆 View Summary'
            : '⏭ Next Game';
      }

      if (guessInputCard) guessInputCard.classList.add('hidden');
      if (guessRevealCard) guessRevealCard.classList.remove('hidden');
      renderGuessCluesAndHints();
      syncAllUI();
      if (guessEloOnlySection) guessEloOnlySection.scrollTop = 0;
    }

    function advanceAfterGuessReveal() {
      if (guessSubMode === 'challenge') {
        if (guessChallenge.rounds.length >= GuessElo.CHALLENGE_ROUNDS) {
          guessChallenge.finished = true;
          updateGuessChallengeBarUI();
          renderGuessSummaryCard();
          return;
        }
        guessChallenge.round = guessChallenge.rounds.length + 1;
        updateGuessChallengeBarUI();
      }
      loadNextGuessGame();
    }

    function restartGuessChallenge() {
      guessChallenge = { round: 1, rounds: [], finished: false };
      updateGuessChallengeBarUI();
      loadNextGuessGame();
    }

    function openGuessGameInReview(game) {
      if (!game || !GuessElo) return;
      stopGuessAutoplay();
      const pgn = GuessElo.buildGamePgn(game);
      loadPgnIntoReview(pgn, game.whiteElo, game.blackElo);
    }

    function openGuessGameInAnalyze(game) {
      if (!game) return;
      stopGuessAutoplay();
      const loaded = engine.loadPGN(game.moves);
      if (loaded && loaded.ok) {
        engine.goToStart();
      }
      setAppMode('analyze');
    }

    // Bind Guess the Elo UI Events
    if (guessEloOnlySection && GuessElo) {
      document.querySelectorAll('.guess-submode-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
          const next = btn.dataset.guessSubmode;
          if (next !== 'endless' && next !== 'challenge') return;
          if (guessSubMode === next) return;
          guessSubMode = next;
          document.querySelectorAll('.guess-submode-btn').forEach((b) => {
            b.classList.toggle('active', b.dataset.guessSubmode === guessSubMode);
          });
          updateGuessStatsUI();
          if (guessSubMode === 'challenge') {
            restartGuessChallenge();
          } else {
            guessChallenge.finished = false;
            updateGuessChallengeBarUI();
            loadNextGuessGame();
          }
        });
      });

      if (btnGuessChallengeRestart) {
        btnGuessChallengeRestart.addEventListener('click', () => restartGuessChallenge());
      }
      if (btnGuessChallengeAgain) {
        btnGuessChallengeAgain.addEventListener('click', () => restartGuessChallenge());
      }
      if (guessSourceSelect) {
        guessSourceSelect.addEventListener('change', () => {
          guessSource = guessSourceSelect.value || 'all';
          loadNextGuessGame();
        });
      }
      if (guessSpeedSelect) {
        guessSpeedSelect.addEventListener('change', () => {
          guessSpeed = guessSpeedSelect.value || 'all';
          loadNextGuessGame();
        });
      }
      if (chkGuessLive) {
        chkGuessLive.addEventListener('change', () => {
          guessPreferLive = chkGuessLive.checked;
        });
      }
      if (btnGuessSkip) {
        btnGuessSkip.addEventListener('click', () => {
          if (guessChallenge.finished) restartGuessChallenge();
          else loadNextGuessGame();
        });
      }
      if (btnGuessHintOpening) {
        btnGuessHintOpening.addEventListener('click', () => {
          if (!activeGuessGame || guessRevealed || guessHintsUsed.opening) return;
          guessHintsUsed.opening = true;
          renderGuessCluesAndHints();
          renderStatusCard();
        });
      }
      if (btnGuessHintBracket) {
        btnGuessHintBracket.addEventListener('click', () => {
          if (!activeGuessGame || guessRevealed || guessHintsUsed.bracket) return;
          guessHintsUsed.bracket = true;
          guessHintsUsed.bracketInfo = GuessElo.generateBracketHint(activeGuessGame);
          renderGuessCluesAndHints();
        });
      }
      if (chkGuessLock) {
        chkGuessLock.addEventListener('change', () => {
          guessLockSliders = chkGuessLock.checked;
          if (guessLockSliders && guessWhiteSlider) {
            syncGuessInputs('w', guessWhiteSlider.value, true);
          }
        });
      }
      if (guessWhiteSlider) {
        guessWhiteSlider.addEventListener('input', () => syncGuessInputs('w', guessWhiteSlider.value, false));
      }
      if (guessBlackSlider) {
        guessBlackSlider.addEventListener('input', () => syncGuessInputs('b', guessBlackSlider.value, false));
      }
      if (guessWhiteNum) {
        guessWhiteNum.addEventListener('input', () => {
          const n = parseInt(guessWhiteNum.value, 10);
          if (Number.isFinite(n)) syncGuessInputs('w', n, false);
        });
        guessWhiteNum.addEventListener('blur', () => syncGuessInputs('w', guessWhiteNum.value, true));
        guessWhiteNum.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            submitGuessElo();
          }
        });
      }
      if (guessBlackNum) {
        guessBlackNum.addEventListener('input', () => {
          const n = parseInt(guessBlackNum.value, 10);
          if (Number.isFinite(n)) syncGuessInputs('b', n, false);
        });
        guessBlackNum.addEventListener('blur', () => syncGuessInputs('b', guessBlackNum.value, true));
        guessBlackNum.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            submitGuessElo();
          }
        });
      }
      if (btnGuessSubmit) {
        btnGuessSubmit.addEventListener('click', () => submitGuessElo());
      }
      if (btnGuessNext) {
        btnGuessNext.addEventListener('click', () => advanceAfterGuessReveal());
      }
      if (btnGuessReview) {
        btnGuessReview.addEventListener('click', () => openGuessGameInReview(activeGuessGame));
      }
      if (btnGuessAnalyze) {
        btnGuessAnalyze.addEventListener('click', () => openGuessGameInAnalyze(activeGuessGame));
      }
      if (btnGuessAutoplay) {
        btnGuessAutoplay.addEventListener('click', () => toggleGuessAutoplay());
      }

      updateGuessStatsUI();
      updateGuessChallengeBarUI();
    }

    syncAllUI();

    const idlePrefetch = () => {
      if (ChessApp.ensurePuzzlesData && !Array.isArray(ChessApp.PUZZLES_CATALOG)) {
        ChessApp.ensurePuzzlesData().catch(() => {});
      }
    };
    if (typeof global.requestIdleCallback === 'function') {
      global.requestIdleCallback(idlePrefetch, { timeout: 2500 });
    } else {
      setTimeout(idlePrefetch, 1500);
    }
  });
})(window);
