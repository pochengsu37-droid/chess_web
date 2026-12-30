/**
 * Dedicated iPad & iPhone UI Controller
 * Manages device/orientation detection, Settings override, iPad collapsible rail,
 * iOS bottom More Action Sheet, active-state syncing, and Touch/Pencil Draw Mode.
 */
(function (global) {
  'use strict';

  const ChessApp = (global.ChessApp = global.ChessApp || {});

  const STORAGE_UI_LAYOUT = 'chess_studio_ui_layout';
  const SECONDARY_MODES = new Set([
    'course',
    'study',
    'insights',
    'guess-elo',
    'blindfold'
  ]);
  const DRAW_ALLOWED_MODES = new Set([
    'analyze',
    'study',
    'review',
    'guess-elo'
  ]);

  function getUrlLayoutOverride() {
    try {
      const val = (new URLSearchParams(global.location.search || '').get('ui') || '').toLowerCase();
      if (val === 'ipad' || val === 'iphone' || val === 'desktop' || val === 'auto') {
        return val;
      }
    } catch (_) {}
    return null;
  }

  function getSavedLayoutPref() {
    try {
      const val = global.localStorage.getItem(STORAGE_UI_LAYOUT);
      if (val === 'ipad' || val === 'iphone' || val === 'desktop' || val === 'auto') {
        return val;
      }
    } catch (_) {}
    return 'auto';
  }

  function saveLayoutPref(val) {
    try {
      global.localStorage.setItem(STORAGE_UI_LAYOUT, val);
    } catch (_) {}
  }

  function isIPadHardware() {
    const ua = navigator.userAgent || '';
    if (/iPad/i.test(ua)) return true;
    // iPadOS 13+ reports Macintosh in UA with multi-touch support
    if (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1) return true;
    return false;
  }

  function isIPhoneHardware() {
    const ua = navigator.userAgent || '';
    return /iPhone|iPod/i.test(ua);
  }

  function hasCoarsePointer() {
    return Boolean(global.matchMedia && global.matchMedia('(pointer: coarse)').matches);
  }

  function detectDeviceUI(pref) {
    if (pref === 'ipad' || pref === 'iphone' || pref === 'desktop') {
      return pref;
    }

    const w = global.innerWidth || document.documentElement.clientWidth || 1280;
    const h = global.innerHeight || document.documentElement.clientHeight || 800;
    const minDim = Math.min(w, h);
    const maxDim = Math.max(w, h);

    if (isIPhoneHardware()) return 'iphone';
    if (isIPadHardware()) return 'ipad';

    if (hasCoarsePointer()) {
      if (minDim < 680 || w <= 680) return 'iphone';
      if (minDim >= 680 && maxDim <= 1366) return 'ipad';
    }

    return 'desktop';
  }

  function detectOrientation() {
    const w = global.innerWidth || document.documentElement.clientWidth || 1280;
    const h = global.innerHeight || document.documentElement.clientHeight || 800;
    return w >= h ? 'landscape' : 'portrait';
  }

  function initIOSUI() {
    const root = document.documentElement;
    const layoutSelect = document.getElementById('set-ui-layout');
    const railEl = document.getElementById('ipad-sidebar-rail');
    const railBackdrop = document.getElementById('ipad-rail-backdrop');
    const railToggleBtn = document.getElementById('btn-ipad-rail-toggle');
    const moreBtn = document.getElementById('btn-ios-more');
    const moreSheet = document.getElementById('ios-more-sheet');
    const moreBackdrop = document.getElementById('ios-more-backdrop');
    const moreCloseBtn = document.getElementById('btn-ios-more-close');
    const touchDrawBtn = document.getElementById('btn-touch-draw');
    const leftDrawer = document.getElementById('left-drawer');
    const headerModeLabel = document.getElementById('header-mode-label');
    const boardViewWrap = document.getElementById('board-view-wrap');
    const sidePanel = document.querySelector('.side-panel');
    const panelExpandBtn = document.getElementById('btn-ios-panel-expand');
    const panelExpandLabel = panelExpandBtn
      ? panelExpandBtn.querySelector('.ios-panel-grabber-label')
      : null;
    const quickDock = document.getElementById('ios-quick-dock');
    const quickStatusText = document.getElementById('ios-quick-status-text');
    const quickStatusBadge = document.getElementById('ios-quick-status-badge');
    const quickRow1 = document.getElementById('ios-quick-row-1');
    const quickRow2 = document.getElementById('ios-quick-row-2');

    const urlLayoutOverride = getUrlLayoutOverride();
    let currentPref = urlLayoutOverride || getSavedLayoutPref();
    let touchDrawActive = false;
    let resizeRaf = null;
    let quickSyncRaf = null;
    let builtQuickMode = null;
    let builtQuickLang = null;
    let quickRefs = {};
    let guessTarget = 'both'; // 'both' | 'w' | 'b'

    function tr(text) {
      return ChessApp.I18n && typeof ChessApp.I18n.t === 'function' ? ChessApp.I18n.t(text) : text;
    }

    function cleanText(el) {
      return el ? String(el.textContent || '').replace(/\s+/g, ' ').trim() : '';
    }

    function isHiddenEl(el) {
      return !el || el.classList.contains('hidden');
    }

    function clickTarget(id) {
      const target = document.getElementById(id);
      if (target && !target.disabled) {
        target.click();
      }
    }

    function isQuickDockVisible() {
      return Boolean(
        quickDock &&
          root.dataset.deviceUi === 'iphone' &&
          root.dataset.orientation === 'portrait' &&
          root.dataset.boardHidden === '0' &&
          root.dataset.iosPanel === 'normal'
      );
    }

    function createQuickBtn({ label, title, className = '', onClick }) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `ios-quick-btn${className ? ' ' + className : ''}`;
      btn.textContent = tr(label);
      if (title) btn.title = tr(title);
      if (onClick) btn.addEventListener('click', onClick);
      return btn;
    }

    function getQuickModeKey(appMode) {
      if (appMode === 'play' || appMode === 'maia' || appMode === 'custom') return 'bot';
      return appMode || 'analyze';
    }

    function buildQuickDockForMode(modeKey) {
      if (!quickRow1 || !quickRow2) return;
      quickRow1.innerHTML = '';
      quickRow2.innerHTML = '';
      quickRefs = {};
      builtQuickMode = modeKey;
      builtQuickLang = root.dataset.lang || 'en';

      if (modeKey === 'analyze') {
        const navIds = [
          ['first', '⏮', 'btn-first', 'First move'],
          ['prev', '◀', 'btn-prev', 'Previous move'],
          ['next', '▶', 'btn-next', 'Next move'],
          ['last', '⏭', 'btn-last', 'Latest move']
        ];
        navIds.forEach(([key, label, targetId, title]) => {
          const btn = createQuickBtn({
            label,
            title,
            className: 'nav-btn',
            onClick: () => clickTarget(targetId)
          });
          quickRefs[key] = btn;
          quickRow1.appendChild(btn);
        });
        [
          ['flip', '⇅ Flip', 'btn-flip', 'Flip board'],
          ['undo', '↩ Undo', 'btn-undo', 'Undo move'],
          ['reset', '⟳ Reset', 'btn-reset', 'Reset position']
        ].forEach(([key, label, targetId, title]) => {
          const btn = createQuickBtn({
            label,
            title,
            onClick: () => clickTarget(targetId)
          });
          quickRefs[key] = btn;
          quickRow2.appendChild(btn);
        });
      } else if (modeKey === 'bot') {
        const newBtn = createQuickBtn({
          label: '▶ New Game',
          title: 'Start a new game vs bot',
          className: 'primary',
          onClick: () => {
            const activeMode = root.dataset.appMode || 'play';
            if (activeMode === 'maia' && !isHiddenEl(document.getElementById('maia-download-box'))) {
              setPanelExpanded(true);
              return;
            }
            if (activeMode === 'custom' && !isHiddenEl(document.getElementById('custom-build-pane'))) {
              setPanelExpanded(true);
              return;
            }
            if (activeMode === 'maia') clickTarget('btn-new-maia-game');
            else if (activeMode === 'custom') clickTarget('btn-start-custom-game');
            else clickTarget('btn-new-bot-game');
          }
        });
        const undoBtn = createQuickBtn({
          label: '↩ Undo',
          title: 'Take back move',
          onClick: () => clickTarget('btn-undo')
        });
        const flipBtn = createQuickBtn({
          label: '⇅ Flip',
          title: 'Flip board',
          onClick: () => clickTarget('btn-flip')
        });
        const reviewBtn = createQuickBtn({
          label: '🔍 Review',
          title: 'Review this game',
          onClick: () => clickTarget('btn-review-this-game')
        });
        quickRefs = { newGame: newBtn, undo: undoBtn, flip: flipBtn, review: reviewBtn };
        quickRow2.append(newBtn, undoBtn, flipBtn, reviewBtn);
      } else if (modeKey === 'puzzle') {
        const startBtn = createQuickBtn({
          label: '▶ Start',
          title: 'Start Rush / Survival',
          className: 'primary',
          onClick: () => clickTarget('btn-puzzle-rush-start')
        });
        quickRefs.rushStart = startBtn;
        quickRow1.appendChild(startBtn);

        [
          ['hint', '💡 Hint', 'btn-puzzle-hint', 'Hint', ''],
          ['solution', '👁 Solution', 'btn-puzzle-solution', 'Show Solution', ''],
          ['retry', '⟳ Retry', 'btn-puzzle-retry', 'Retry Puzzle', ''],
          ['next', '⏭ Next', 'btn-puzzle-next', 'Next Puzzle', 'primary']
        ].forEach(([key, label, targetId, title, cls]) => {
          const btn = createQuickBtn({
            label,
            title,
            className: cls,
            onClick: () => clickTarget(targetId)
          });
          quickRefs[key] = btn;
          quickRow2.appendChild(btn);
        });
      } else if (modeKey === 'review') {
        [
          ['first', '⏮', 'btn-first', 'First move'],
          ['prev', '◀', 'btn-prev', 'Previous move'],
          ['next', '▶', 'btn-next', 'Next move'],
          ['last', '⏭', 'btn-last', 'Latest move']
        ].forEach(([key, label, targetId, title]) => {
          const btn = createQuickBtn({
            label,
            title,
            className: 'nav-btn',
            onClick: () => clickTarget(targetId)
          });
          quickRefs[key] = btn;
          quickRow1.appendChild(btn);
        });

        const startBtn = createQuickBtn({
          label: '🔍 Start Review',
          title: 'Start Game Review',
          className: 'primary',
          onClick: () => clickTarget('btn-run-review')
        });
        const cancelBtn = createQuickBtn({
          label: '✕ Cancel',
          title: 'Cancel Review',
          onClick: () => clickTarget('btn-cancel-review')
        });
        const bestBtn = createQuickBtn({
          label: '💡 Best Move',
          title: 'Show Best Move',
          className: 'primary',
          onClick: () => clickTarget('btn-review-show-best')
        });
        quickRefs.startReview = startBtn;
        quickRefs.cancelReview = cancelBtn;
        quickRefs.bestMove = bestBtn;
        quickRow2.append(startBtn, cancelBtn, bestBtn);
      } else if (modeKey === 'study') {
        [
          ['first', '⏮', 'btn-study-start', 'Start of chapter'],
          ['prev', '◀', 'btn-study-prev', 'Previous move'],
          ['next', '▶', 'btn-study-next', 'Next move'],
          ['last', '⏭', 'btn-study-end', 'End of mainline']
        ].forEach(([key, label, targetId, title]) => {
          const btn = createQuickBtn({
            label,
            title,
            className: 'nav-btn',
            onClick: () => clickTarget(targetId)
          });
          quickRefs[key] = btn;
          quickRow1.appendChild(btn);
        });

        [
          ['studies', '← Studies', 'btn-study-back-hub', 'Back to Study Hub'],
          ['flip', '⇅ Flip', 'btn-flip', 'Flip board'],
          ['promote', '↑ Promote', 'btn-study-promote', 'Promote variation'],
          ['del', '✂ Del', 'btn-study-del-node', 'Delete move']
        ].forEach(([key, label, targetId, title]) => {
          const btn = createQuickBtn({
            label,
            title,
            onClick: () => clickTarget(targetId)
          });
          quickRefs[key] = btn;
          quickRow2.appendChild(btn);
        });
      } else if (modeKey === 'guess-elo') {
        [
          ['first', '⏮', 'btn-first', 'First move', 'nav-btn'],
          ['prev', '◀', 'btn-prev', 'Previous move', 'nav-btn'],
          ['auto', '▶ Auto', 'btn-guess-autoplay', 'Toggle Autoplay', ''],
          ['next', '▶', 'btn-next', 'Next move', 'nav-btn'],
          ['last', '⏭', 'btn-last', 'Latest move', 'nav-btn']
        ].forEach(([key, label, targetId, title, cls]) => {
          const btn = createQuickBtn({
            label,
            title,
            className: cls,
            onClick: () => clickTarget(targetId)
          });
          quickRefs[key] = btn;
          quickRow1.appendChild(btn);
        });

        const startBtn = createQuickBtn({
          label: '▶ Start Guessing',
          title: 'Start Guessing Elo',
          className: 'primary',
          onClick: () => clickTarget('btn-guess-start')
        });

        const guessWrap = document.createElement('div');
        guessWrap.className = 'ios-quick-guess-wrap hidden';

        const whiteBtn = document.createElement('button');
        whiteBtn.type = 'button';
        whiteBtn.className = 'ios-quick-side-btn selected';
        whiteBtn.dataset.side = 'w';
        whiteBtn.textContent = '⬜ 1500';
        whiteBtn.title = 'Tap to adjust White only (tap again for both)';

        const blackBtn = document.createElement('button');
        blackBtn.type = 'button';
        blackBtn.className = 'ios-quick-side-btn selected';
        blackBtn.dataset.side = 'b';
        blackBtn.textContent = '⬛ 1500';
        blackBtn.title = 'Tap to adjust Black only (tap again for both)';

        const slider = document.createElement('input');
        slider.type = 'range';
        slider.className = 'ios-quick-slider';
        slider.min = '400';
        slider.max = '2850';
        slider.step = '25';
        slider.value = '1500';
        slider.setAttribute('aria-label', 'Guess Elo slider');

        const submitBtn = createQuickBtn({
          label: '🎯 Submit',
          title: 'Submit Elo Guess',
          className: 'primary ios-quick-guess-submit',
          onClick: () => clickTarget('btn-guess-submit')
        });

        const updateSidePillsUI = () => {
          const realW = document.getElementById('guess-white-slider');
          const realB = document.getElementById('guess-black-slider');
          const wVal = realW ? realW.value : slider.value;
          const bVal = realB ? realB.value : slider.value;
          whiteBtn.textContent = `⬜ ${wVal}`;
          blackBtn.textContent = `⬛ ${bVal}`;
          whiteBtn.classList.toggle('selected', guessTarget === 'both' || guessTarget === 'w');
          blackBtn.classList.toggle('selected', guessTarget === 'both' || guessTarget === 'b');
          if (document.activeElement !== slider) {
            if (guessTarget === 'w') slider.value = wVal;
            else if (guessTarget === 'b') slider.value = bVal;
            else slider.value = String(Math.round((Number(wVal) + Number(bVal)) / 2 / 25) * 25);
          }
        };

        whiteBtn.addEventListener('click', () => {
          guessTarget = guessTarget === 'w' ? 'both' : 'w';
          updateSidePillsUI();
        });
        blackBtn.addEventListener('click', () => {
          guessTarget = guessTarget === 'b' ? 'both' : 'b';
          updateSidePillsUI();
        });
        slider.addEventListener('input', () => {
          const val = slider.value;
          const realW = document.getElementById('guess-white-slider');
          const realB = document.getElementById('guess-black-slider');
          if ((guessTarget === 'both' || guessTarget === 'w') && realW) {
            realW.value = val;
            realW.dispatchEvent(new Event('input', { bubbles: true }));
          }
          if ((guessTarget === 'both' || guessTarget === 'b') && realB) {
            realB.value = val;
            realB.dispatchEvent(new Event('input', { bubbles: true }));
          }
          updateSidePillsUI();
        });

        guessWrap.append(whiteBtn, slider, blackBtn, submitBtn);

        const nextGameBtn = createQuickBtn({
          label: '⏭ Next Game',
          title: 'Next Guess the Elo game',
          className: 'primary',
          onClick: () => clickTarget('btn-guess-next')
        });
        const againBtn = createQuickBtn({
          label: '🔄 Play New Challenge',
          title: 'Start a new 5-Round Challenge',
          className: 'primary',
          onClick: () => clickTarget('btn-guess-challenge-again')
        });

        quickRefs.guessStart = startBtn;
        quickRefs.guessWrap = guessWrap;
        quickRefs.guessWhiteBtn = whiteBtn;
        quickRefs.guessBlackBtn = blackBtn;
        quickRefs.guessSlider = slider;
        quickRefs.guessSubmit = submitBtn;
        quickRefs.guessNext = nextGameBtn;
        quickRefs.guessAgain = againBtn;
        quickRefs.updateSidePillsUI = updateSidePillsUI;

        quickRow2.append(startBtn, guessWrap, nextGameBtn, againBtn);
      } else if (modeKey === 'blindfold') {
        const peekBtn = createQuickBtn({
          label: '👁 Peek',
          title: 'Briefly reveal pieces',
          onClick: () => clickTarget('btn-bf-peek')
        });
        const repeatBtn = createQuickBtn({
          label: '🔊 Repeat',
          title: 'Repeat last spoken move',
          onClick: () => clickTarget('btn-bf-repeat')
        });
        const voiceBtn = createQuickBtn({
          label: '🎤 Voice',
          title: 'Speak move via microphone',
          onClick: () => clickTarget('btn-bf-voice')
        });
        quickRefs = { peek: peekBtn, repeat: repeatBtn, voice: voiceBtn };
        quickRow2.append(peekBtn, repeatBtn, voiceBtn);
      }
    }

    function mirrorDisabled(quickBtn, targetId) {
      if (!quickBtn) return;
      const target = document.getElementById(targetId);
      quickBtn.disabled = !target || Boolean(target.disabled);
    }

    function updateQuickStatus(appMode) {
      if (!quickStatusText || !quickStatusBadge) return;
      let text = cleanText(document.getElementById('status-title')) || 'White to move';
      let badge = cleanText(document.getElementById('status-badge'));

      if (appMode === 'analyze') {
        const pvRow = document.querySelector('#analysis-pv-lines .analysis-pv-row');
        const pvMovesEl = pvRow ? pvRow.querySelector('.analysis-pv-moves') : null;
        const pvMoves = cleanText(pvMovesEl);
        const scorePill = cleanText(document.getElementById('analysis-score-pill'));
        if (pvMoves) {
          text = pvMoves;
          badge = scorePill || badge;
        }
      } else if (appMode === 'puzzle') {
        const fb = cleanText(document.getElementById('puzzle-feedback'));
        const pTitle = cleanText(document.getElementById('puzzle-title'));
        text = fb || pTitle || text;
        const rushBar = document.getElementById('puzzle-rush-bar');
        if (!isHiddenEl(rushBar)) {
          const timer = cleanText(document.getElementById('puzzle-rush-timer'));
          const score = cleanText(document.getElementById('puzzle-rush-score'));
          badge = [timer, score ? `Score ${score}` : ''].filter(Boolean).join(' · ');
        } else {
          const elo = cleanText(document.getElementById('puzzle-elo-badge'));
          const streak = parseInt(cleanText(document.getElementById('puzzle-streak-val')), 10) || 0;
          badge = streak > 0 ? `${elo} · 🔥${streak}` : elo;
        }
      } else if (appMode === 'review') {
        const progWrap = document.getElementById('review-progress-wrap');
        const resWrap = document.getElementById('review-results-wrap');
        if (!isHiddenEl(progWrap)) {
          text = cleanText(document.getElementById('review-progress-text')) || 'Analyzing game…';
          badge = 'Reviewing';
        } else if (!isHiddenEl(resWrap)) {
          const mTitle = cleanText(document.getElementById('review-move-title'));
          const coach = cleanText(document.getElementById('review-coach-text'));
          const mBadge = cleanText(document.getElementById('review-move-badge'));
          const mEval = cleanText(document.getElementById('review-move-eval'));
          text = mTitle && coach ? `${mTitle}: ${coach}` : (mTitle || coach || text);
          badge = [mBadge, mEval].filter(Boolean).join(' ');
        } else {
          badge = 'Review';
        }
      } else if (appMode === 'study') {
        const activeChap = document.querySelector('.study-chapter-item.active');
        const studySel = document.getElementById('study-select');
        const selOpt = studySel && studySel.selectedOptions ? studySel.selectedOptions[0] : null;
        text = cleanText(activeChap) || cleanText(selOpt) || text;
        badge = cleanText(document.getElementById('study-node-indicator')) || 'Study';
      } else if (appMode === 'guess-elo') {
        const revealCard = document.getElementById('guess-elo-reveal-card');
        const summaryCard = document.getElementById('guess-elo-summary-card');
        const statusBanner = document.getElementById('guess-elo-status');
        const chalBar = document.getElementById('guess-challenge-bar');
        if (!isHiddenEl(revealCard)) {
          const sc = cleanText(document.getElementById('guess-reveal-score'));
          const rw = cleanText(document.getElementById('guess-reveal-white'));
          const rb = cleanText(document.getElementById('guess-reveal-black'));
          const actualBits = [rw, rb].filter(Boolean).join(' | ');
          text = sc ? (actualBits ? `${sc} · ${actualBits}` : `Score ${sc}`) : (actualBits || text);
          badge = cleanText(document.getElementById('guess-reveal-grade'));
        } else if (!isHiddenEl(summaryCard)) {
          const tot = cleanText(document.getElementById('guess-summary-total'));
          text = tot ? `Total ${tot}` : 'Challenge Complete';
          badge = cleanText(document.getElementById('guess-summary-err'));
        } else if (!isHiddenEl(statusBanner) && cleanText(statusBanner)) {
          text = cleanText(statusBanner);
          badge = !isHiddenEl(chalBar)
            ? cleanText(document.getElementById('guess-challenge-round'))
            : `Streak ${cleanText(document.getElementById('guess-stat-streak')) || '0'}`;
        } else {
          const clues = [
            'guess-clue-platform',
            'guess-clue-time',
            'guess-clue-result',
            'guess-clue-moves'
          ]
            .map((id) => cleanText(document.getElementById(id)))
            .filter((v) => v && v !== '—');
          text = clues.length > 0 ? clues.join(' · ') : text;
          badge = !isHiddenEl(chalBar)
            ? cleanText(document.getElementById('guess-challenge-round'))
            : `Streak ${cleanText(document.getElementById('guess-stat-streak')) || '0'}`;
        }
      } else if (appMode === 'blindfold') {
        const bfFb = document.getElementById('bf-input-feedback');
        if (!isHiddenEl(bfFb) && cleanText(bfFb)) {
          text = cleanText(bfFb);
        }
        badge = 'Blindfold';
      }

      quickStatusText.textContent = text;
      quickStatusBadge.textContent = badge;
    }

    function syncQuickDock() {
      if (!quickDock || !quickRow1 || !quickRow2) return;
      if (!isQuickDockVisible()) {
        root.dataset.quickRows = '0';
        return;
      }

      const appMode = root.dataset.appMode || 'analyze';
      const modeKey = getQuickModeKey(appMode);
      const currentLang = root.dataset.lang || 'en';
      if (builtQuickMode !== modeKey || builtQuickLang !== currentLang) {
        buildQuickDockForMode(modeKey);
      }

      updateQuickStatus(appMode);

      let row1Visible = false;
      let row2Visible = false;

      if (modeKey === 'analyze') {
        mirrorDisabled(quickRefs.first, 'btn-first');
        mirrorDisabled(quickRefs.prev, 'btn-prev');
        mirrorDisabled(quickRefs.next, 'btn-next');
        mirrorDisabled(quickRefs.last, 'btn-last');
        mirrorDisabled(quickRefs.undo, 'btn-undo');
        mirrorDisabled(quickRefs.reset, 'btn-reset');
        row1Visible = true;
        row2Visible = true;
      } else if (modeKey === 'bot') {
        const reviewSrc = document.getElementById('btn-review-this-game');
        const showReview = !isHiddenEl(reviewSrc);
        if (quickRefs.review) {
          quickRefs.review.classList.toggle('hidden', !showReview);
        }
        mirrorDisabled(quickRefs.undo, 'btn-undo');
        row1Visible = false;
        row2Visible = true;
      } else if (modeKey === 'puzzle') {
        const rushBar = document.getElementById('puzzle-rush-bar');
        const rushBtn = document.getElementById('btn-puzzle-rush-start');
        const rushTxt = cleanText(rushBtn);
        const isRestart = /restart|重新開始/i.test(rushTxt);
        const isStart = /start|開始/i.test(rushTxt);
        const showRushStart = !isHiddenEl(rushBar) && isStart && !isRestart;
        if (quickRefs.rushStart) {
          quickRefs.rushStart.classList.toggle('hidden', !showRushStart);
          if (rushTxt) quickRefs.rushStart.textContent = rushTxt;
        }
        mirrorDisabled(quickRefs.hint, 'btn-puzzle-hint');
        mirrorDisabled(quickRefs.solution, 'btn-puzzle-solution');
        mirrorDisabled(quickRefs.retry, 'btn-puzzle-retry');
        mirrorDisabled(quickRefs.next, 'btn-puzzle-next');
        row1Visible = showRushStart;
        row2Visible = true;
      } else if (modeKey === 'review') {
        mirrorDisabled(quickRefs.first, 'btn-first');
        mirrorDisabled(quickRefs.prev, 'btn-prev');
        mirrorDisabled(quickRefs.next, 'btn-next');
        mirrorDisabled(quickRefs.last, 'btn-last');
        const progWrap = document.getElementById('review-progress-wrap');
        const resWrap = document.getElementById('review-results-wrap');
        const cancelSrc = document.getElementById('btn-cancel-review');
        const bestSrc = document.getElementById('btn-review-show-best');
        const showStart = isHiddenEl(progWrap) && isHiddenEl(resWrap);
        const showCancel = !isHiddenEl(cancelSrc);
        const showBest = !isHiddenEl(resWrap) && !isHiddenEl(bestSrc);
        if (quickRefs.startReview) {
          quickRefs.startReview.classList.toggle('hidden', !showStart);
          mirrorDisabled(quickRefs.startReview, 'btn-run-review');
        }
        if (quickRefs.cancelReview) {
          quickRefs.cancelReview.classList.toggle('hidden', !showCancel);
          mirrorDisabled(quickRefs.cancelReview, 'btn-cancel-review');
        }
        if (quickRefs.bestMove) {
          quickRefs.bestMove.classList.toggle('hidden', !showBest);
          mirrorDisabled(quickRefs.bestMove, 'btn-review-show-best');
        }
        row1Visible = true;
        row2Visible = showStart || showCancel || showBest;
      } else if (modeKey === 'study') {
        mirrorDisabled(quickRefs.first, 'btn-study-start');
        mirrorDisabled(quickRefs.prev, 'btn-study-prev');
        mirrorDisabled(quickRefs.next, 'btn-study-next');
        mirrorDisabled(quickRefs.last, 'btn-study-end');
        mirrorDisabled(quickRefs.promote, 'btn-study-promote');
        mirrorDisabled(quickRefs.del, 'btn-study-del-node');
        row1Visible = true;
        row2Visible = true;
      } else if (modeKey === 'guess-elo') {
        mirrorDisabled(quickRefs.first, 'btn-first');
        mirrorDisabled(quickRefs.prev, 'btn-prev');
        mirrorDisabled(quickRefs.next, 'btn-next');
        mirrorDisabled(quickRefs.last, 'btn-last');
        const autoSrc = document.getElementById('btn-guess-autoplay');
        if (quickRefs.auto) {
          quickRefs.auto.disabled = !autoSrc || Boolean(autoSrc.disabled);
          quickRefs.auto.textContent = cleanText(autoSrc) || '▶ Auto';
          quickRefs.auto.classList.toggle(
            'active',
            Boolean(
              autoSrc &&
                (autoSrc.classList.contains('playing') ||
                  autoSrc.classList.contains('active') ||
                  /pause|stop|暫停/i.test(cleanText(autoSrc)))
            )
          );
        }

        const setupWrap = document.getElementById('guess-setup-wrap');
        const inputCard = document.getElementById('guess-elo-input-card');
        const revealCard = document.getElementById('guess-elo-reveal-card');
        const summaryCard = document.getElementById('guess-elo-summary-card');

        const showStart = !isHiddenEl(setupWrap) && isHiddenEl(revealCard) && isHiddenEl(summaryCard);
        const showSlider = isHiddenEl(setupWrap) && !isHiddenEl(inputCard) && isHiddenEl(revealCard) && isHiddenEl(summaryCard);
        const showNext = !isHiddenEl(revealCard);
        const showAgain = !isHiddenEl(summaryCard);

        if (quickRefs.guessStart) quickRefs.guessStart.classList.toggle('hidden', !showStart);
        if (quickRefs.guessWrap) quickRefs.guessWrap.classList.toggle('hidden', !showSlider);
        if (quickRefs.guessNext) {
          quickRefs.guessNext.classList.toggle('hidden', !showNext);
          const nextSrc = document.getElementById('btn-guess-next');
          if (nextSrc && cleanText(nextSrc)) {
            quickRefs.guessNext.textContent = cleanText(nextSrc);
          }
        }
        if (quickRefs.guessAgain) quickRefs.guessAgain.classList.toggle('hidden', !showAgain);
        if (showSlider) {
          mirrorDisabled(quickRefs.guessSubmit, 'btn-guess-submit');
          if (quickRefs.updateSidePillsUI) quickRefs.updateSidePillsUI();
        }

        row1Visible = true;
        row2Visible = showStart || showSlider || showNext || showAgain;
      } else if (modeKey === 'blindfold') {
        const voiceSrc = document.getElementById('btn-bf-voice');
        if (quickRefs.voice) {
          quickRefs.voice.classList.toggle('hidden', isHiddenEl(voiceSrc));
          quickRefs.voice.disabled = !voiceSrc || Boolean(voiceSrc.disabled);
          quickRefs.voice.classList.toggle(
            'active',
            Boolean(voiceSrc && (voiceSrc.classList.contains('listening') || voiceSrc.classList.contains('active')))
          );
        }
        mirrorDisabled(quickRefs.peek, 'btn-bf-peek');
        mirrorDisabled(quickRefs.repeat, 'btn-bf-repeat');
        row1Visible = false;
        row2Visible = true;
      } else {
        row1Visible = false;
        row2Visible = false;
      }

      quickRow1.classList.toggle('hidden', !row1Visible);
      quickRow2.classList.toggle('hidden', !row2Visible);
      root.dataset.quickRows = String((row1Visible ? 1 : 0) + (row2Visible ? 1 : 0));
    }

    function scheduleQuickDockSync() {
      if (!isQuickDockVisible() || quickSyncRaf !== null) return;
      quickSyncRaf = global.requestAnimationFrame(() => {
        quickSyncRaf = null;
        syncQuickDock();
      });
    }

    function setPanelExpanded(expanded) {
      const isExpanded = !!expanded;
      root.dataset.iosPanel = isExpanded ? 'expanded' : 'normal';
      if (panelExpandBtn) {
        panelExpandBtn.setAttribute('aria-expanded', String(isExpanded));
      }
      if (panelExpandLabel) {
        panelExpandLabel.textContent = tr(isExpanded ? '♟ Show Board' : 'Expand Panel & Options');
      }
      syncQuickDock();
    }

    function syncBoardVisibility() {
      const isHidden = Boolean(boardViewWrap && boardViewWrap.classList.contains('hidden'));
      root.dataset.boardHidden = isHidden ? '1' : '0';
      if (isHidden) {
        setPanelExpanded(false);
      }
      syncQuickDock();
    }

    function applyDeviceUI() {
      const mode = detectDeviceUI(currentPref);
      const orientation = detectOrientation();
      root.dataset.deviceUi = mode;
      root.dataset.orientation = orientation;

      // Sync Settings dropdown if present
      if (layoutSelect && layoutSelect.value !== currentPref) {
        layoutSelect.value = currentPref;
      }

      // Close More sheet and expanded overlay rail when switching layout/orientation
      if (mode === 'desktop' || (mode === 'ipad' && orientation === 'landscape')) {
        closeMoreSheet();
      }
      if (mode !== 'ipad' || orientation !== 'landscape') {
        setRailExpanded(false);
      }
      if (mode !== 'iphone' || orientation !== 'portrait') {
        setPanelExpanded(false);
      }

      // If switching to desktop, ensure touch draw mode is turned off
      if (mode === 'desktop' && touchDrawActive) {
        setTouchDrawState(false);
      }

      syncBoardVisibility();
      syncTouchDrawVisibility();
      syncQuickDock();
    }

    function setRailExpanded(expanded) {
      const isExpanded = !!expanded;
      if (railEl) railEl.classList.toggle('expanded', isExpanded);
      if (railBackdrop) {
        railBackdrop.classList.toggle('open', isExpanded);
        railBackdrop.setAttribute('aria-hidden', String(!isExpanded));
      }
      if (railToggleBtn) railToggleBtn.setAttribute('aria-expanded', String(isExpanded));
      root.dataset.ipadRail = isExpanded ? 'expanded' : 'collapsed';
    }

    function openMoreSheet() {
      if (!moreSheet || !moreBackdrop) return;
      moreSheet.classList.add('open');
      moreBackdrop.classList.add('open');
      moreSheet.setAttribute('aria-hidden', 'false');
      moreSheet.removeAttribute('inert');
      moreBackdrop.setAttribute('aria-hidden', 'false');
      if (moreBtn) moreBtn.setAttribute('aria-expanded', 'true');
    }

    function closeMoreSheet() {
      if (!moreSheet || !moreBackdrop) return;
      moreSheet.classList.remove('open');
      moreBackdrop.classList.remove('open');
      moreSheet.setAttribute('aria-hidden', 'true');
      moreSheet.setAttribute('inert', '');
      moreBackdrop.setAttribute('aria-hidden', 'true');
      if (moreBtn) moreBtn.setAttribute('aria-expanded', 'false');
    }

    function syncMoreTabActiveState() {
      if (!moreBtn) return;
      const activeMode = root.dataset.appMode || 'analyze';
      moreBtn.classList.toggle('active', SECONDARY_MODES.has(activeMode));
    }

    function setTouchDrawState(enabled) {
      touchDrawActive = !!enabled;
      if (touchDrawBtn) {
        touchDrawBtn.classList.toggle('active', touchDrawActive);
        touchDrawBtn.setAttribute('aria-pressed', String(touchDrawActive));
        touchDrawBtn.textContent = touchDrawActive ? '✏️ Drawing' : '✏️ Draw';
      }
      const setTouchDrawInput = document.getElementById('set-touch-draw');
      if (setTouchDrawInput) {
        setTouchDrawInput.checked = touchDrawActive;
      }
      if (ChessApp.boardUI && typeof ChessApp.boardUI.setTouchDrawMode === 'function') {
        ChessApp.boardUI.setTouchDrawMode(touchDrawActive);
      }
    }

    function syncTouchDrawVisibility() {
      if (!touchDrawBtn) return;
      const uiMode = root.dataset.deviceUi;
      const isTouchUI = uiMode === 'iphone' || uiMode === 'ipad';
      const activeMode = root.dataset.appMode || 'analyze';
      const modeSupportsDraw = DRAW_ALLOWED_MODES.has(activeMode);

      touchDrawBtn.classList.toggle('touch-draw-unavailable', !isTouchUI || !modeSupportsDraw);

      if ((!isTouchUI || !modeSupportsDraw) && touchDrawActive) {
        setTouchDrawState(false);
      }
    }

    // Start iPad rail collapsed on load so the chessboard is never obscured
    setRailExpanded(false);

    // Wire Settings UI Layout selector
    if (layoutSelect) {
      layoutSelect.value = currentPref;
      layoutSelect.addEventListener('change', () => {
        currentPref = layoutSelect.value || 'auto';
        if (!urlLayoutOverride) {
          saveLayoutPref(currentPref);
        }
        applyDeviceUI();
      });
    }

    // Wire iPad rail collapse/expand toggle (overlay drawer)
    if (railToggleBtn) {
      railToggleBtn.addEventListener('click', () => {
        const expanded = railEl && railEl.classList.contains('expanded');
        setRailExpanded(!expanded);
      });
    }
    if (railBackdrop) {
      railBackdrop.addEventListener('click', () => setRailExpanded(false));
    }
    if (railEl) {
      railEl.querySelectorAll('[data-menu-action]').forEach((btn) => {
        btn.addEventListener('click', () => {
          setRailExpanded(false);
        });
      });
    }

    // Wire iPhone / iPad Portrait More Sheet
    if (moreBtn) {
      moreBtn.addEventListener('click', () => {
        if (moreSheet && moreSheet.classList.contains('open')) {
          closeMoreSheet();
        } else {
          openMoreSheet();
        }
      });
    }
    if (moreBackdrop) {
      moreBackdrop.addEventListener('click', closeMoreSheet);
    }
    if (moreCloseBtn) {
      moreCloseBtn.addEventListener('click', closeMoreSheet);
    }
    if (moreSheet) {
      moreSheet.querySelectorAll('[data-menu-action]').forEach((btn) => {
        btn.addEventListener('click', () => {
          closeMoreSheet();
        });
      });
    }

    // Wire Touch / Pencil Draw toggle
    if (touchDrawBtn) {
      touchDrawBtn.addEventListener('click', () => {
        setTouchDrawState(!touchDrawActive);
      });
    }

    // Wire iPhone panel expand / return-to-board toggle
    if (panelExpandBtn) {
      panelExpandBtn.addEventListener('click', () => {
        const isExpanded = root.dataset.iosPanel === 'expanded';
        setPanelExpanded(!isExpanded);
        if (sidePanel && !isExpanded) {
          sidePanel.scrollTop = 0;
        }
      });
    }

    // Reset expanded panel & scroll to top when switching modes via any nav control
    document.querySelectorAll('[data-menu-action]').forEach((btn) => {
      const action = btn.dataset.menuAction || '';
      if (!action.startsWith('mode-')) return;
      btn.addEventListener('click', () => {
        setPanelExpanded(false);
        if (sidePanel) sidePanel.scrollTop = 0;
      });
    });

    // Observe board visibility so non-board modes (Insights, Study Hub) switch layout cleanly
    if (boardViewWrap && typeof MutationObserver !== 'undefined') {
      const boardObserver = new MutationObserver(() => {
        syncBoardVisibility();
      });
      boardObserver.observe(boardViewWrap, {
        attributes: true,
        attributeFilter: ['class']
      });
    }

    // Close More Sheet or expanded iPad rail on Escape (only if no higher modal is open)
    global.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        const hasOpenModal = document.querySelector('.modal-backdrop:not(.hidden)');
        if (hasOpenModal) return;
        if (moreSheet && moreSheet.classList.contains('open')) {
          closeMoreSheet();
        }
        if (railEl && railEl.classList.contains('expanded')) {
          setRailExpanded(false);
        }
      }
    });

    // Observe side-panel DOM updates to keep the iPhone Portrait Quick Dock live
    if (sidePanel && quickDock && typeof MutationObserver !== 'undefined') {
      const quickObserver = new MutationObserver((mutations) => {
        if (!isQuickDockVisible()) return;
        for (const m of mutations) {
          if (!quickDock.contains(m.target)) {
            scheduleQuickDockSync();
            return;
          }
        }
      });
      quickObserver.observe(sidePanel, {
        subtree: true,
        childList: true,
        characterData: true,
        attributes: true,
        attributeFilter: ['class', 'disabled', 'aria-pressed', 'aria-selected']
      });
    }

    // Re-translate grabber label and Quick Dock when language switches (EN ↔ 中文)
    if (typeof MutationObserver !== 'undefined') {
      const langObserver = new MutationObserver(() => {
        if (panelExpandLabel) {
          const isExpanded = root.dataset.iosPanel === 'expanded';
          panelExpandLabel.textContent = tr(isExpanded ? '♟ Show Board' : 'Expand Panel & Options');
        }
        syncQuickDock();
      });
      langObserver.observe(root, {
        attributes: true,
        attributeFilter: ['data-lang']
      });
    }

    // Sync More tab and Touch Draw from clean app mode event
    global.addEventListener('chessapp:modechange', () => {
      syncMoreTabActiveState();
      syncTouchDrawVisibility();
      syncBoardVisibility();
      syncQuickDock();
    });

    // Responsive resize & orientation handling
    const scheduleUpdate = () => {
      if (resizeRaf !== null) return;
      resizeRaf = global.requestAnimationFrame(() => {
        resizeRaf = null;
        applyDeviceUI();
      });
    };
    global.addEventListener('resize', scheduleUpdate, { passive: true });
    global.addEventListener('orientationchange', scheduleUpdate, { passive: true });

    // Initial application
    setPanelExpanded(false);
    applyDeviceUI();
    syncBoardVisibility();
    syncMoreTabActiveState();
    syncTouchDrawVisibility();
    syncQuickDock();

    ChessApp.iosUI = {
      refresh: applyDeviceUI,
      openMoreSheet,
      closeMoreSheet,
      setPanelExpanded,
      setTouchDrawState,
      isTouchDrawActive: () => touchDrawActive,
      getDeviceUI: () => root.dataset.deviceUi,
      getOrientation: () => root.dataset.orientation
    };
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initIOSUI);
  } else {
    initIOSUI();
  }
})(window);
