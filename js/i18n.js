/**
 * Chess Training Studio • Internationalization (English / Traditional Chinese)
 * - Default language: English ('en')
 * - Persists choice in localStorage under 'chess_studio_lang'
 * - Zero overhead in English mode (MutationObserver only active in 'zh' mode)
 * - Reversible WeakMap snapshots so switching back to 'en' restores exact original DOM
 * - Strict chess-safety guards (never alters SAN/UCI moves, board coords, code, kbd, inputs)
 */
(function (global) {
  'use strict';

  const ChessApp = (global.ChessApp = global.ChessApp || {});

  const STORAGE_KEY = 'chess_studio_lang';
  const DEFAULT_LANG = 'en';
  const SUPPORTED_LANGS = ['en', 'zh'];

  const SKIP_TAGS = new Set([
    'SCRIPT',
    'STYLE',
    'NOSCRIPT',
    'CODE',
    'KBD',
    'SVG',
    'CANVAS'
  ]);

  const SKIP_SELECTOR =
    '[data-no-i18n], #chessboard, .move-san, .move-num, .exp-san, .pv-moves, .pv-line-moves, .study-move-san, .course-move-san, .bf-movelog-san, .coord';

  const TRANSLATABLE_ATTRS = ['title', 'placeholder', 'aria-label'];

  const NUMERIC_SYMBOL_RE = /^[+\-−0-9.,:%/•\s#Mx×—–()[\]·∞]+$/;
  const CJK_RE = /[\u4e00-\u9fff]/;
  const SAN_UCI_RE =
    /^(?:[KQRBN]?[a-h]?[1-8]?x?[a-h][1-8](?:=[QRBN])?[+#]?|O-O(?:-O)?|[a-h][1-8][a-h][1-8][qrbn]?)$/;

  const LEADING_ICON_RE =
    /^([\u{1F300}-\u{1FAFF}\u2600-\u27BF\u2B00-\u2BFF♟♞♝♜♛♚⬜⬛⚔🏛⚖⚙⚡⏱🔥🌐🎯💡👁🔍📊🤖🧩📚📝🔎📘🗺🎛📖➕🗑▶◀⏮⏭⏩↺⟳✕✓✔✖✗↑↓⇅↩⬇📥📤📁📂📄🔊🎤🔒☀🌑∞♾❤•]+(?:\uFE0F)?\s+)(.+)$/u;

  const EXACT_ZH = {
    // Document / App Chrome
    'Chess Training Studio': '國際象棋訓練工作室',
    'Chess Studio': '象棋工作室',
    'Skip to chessboard': '跳轉到棋盤',
    'Training Menu': '訓練選單',
    'Main navigation menu': '主導覽選單',
    'iPad navigation rail': 'iPad 導覽欄',
    'Mobile navigation': '行動端導覽',
    'Close menu': '關閉選單',
    'Close menu (Esc)': '關閉選單 (Esc)',
    'Open menu': '打開選單',
    'Open menu (M)': '打開選單 (M)',
    'Toggle navigation labels': '切換導覽標籤',
    'Expand or collapse sidebar': '展開或收合側邊欄',
    'Close': '關閉',
    'Modes': '模式',
    'Preferences': '偏好設定',

    // Navigation & Mode Names
    'Analysis Board': '分析棋盤',
    'Eval bar, engine line & FEN/PGN': '評估條、引擎著法與 FEN/PGN',
    'Analyze': '分析',
    'Play vs Bot': '人機對弈',
    'Stockfish, Maia & Custom Friend Bots': 'Stockfish、Maia 與自訂好友機器人',
    'Play Bot': '對弈機器人',
    'Play': '下棋',
    'Puzzle Mode': '戰術謎題',
    'Endless tactics by difficulty': '依難度無限練習戰術題',
    'Puzzles': '謎題',
    'Course Mode': '課程模式',
    'Interactive books, PGN & Lichess studies': '互動棋書、PGN 與 Lichess 研究',
    'Courses': '課程',
    'Study Mode': '研究模式',
    'Lichess-style chapters, lines, comments & arrows': 'Lichess 風格章節、變著、評註與箭頭',
    'Studies': '研究',
    'Player Insights': '棋手洞察',
    'Mistakes, strengths & time-range scan': '失誤、優勢與時間範圍掃描',
    'Insights': '洞察',
    'Game Review': '對局覆盤',
    'Accuracy, move grades, eval graph & coach': '準確度、著法評級、評估曲線與教練',
    'Review': '覆盤',
    'Guess the Elo': '猜等級分',
    "Guess both players' ratings from a random game": '根據隨機對局猜測雙方等級分',
    'Guess Elo': '猜等級分',
    'Blindfold Practice': '盲棋訓練',
    'Games, tactics, vision, recall & endgames': '對弈、戰術、棋盤視覺、記憶與殘局',
    'Blindfold': '盲棋',
    'More': '更多',
    'More Modes': '更多模式',
    'More modes and options': '更多模式與選項',
    'Books, PGN & drills': '棋書、PGN 與練習',
    'Chapters & arrows': '章節與箭頭',
    'Mistakes & openings': '失誤與開局',
    'Predict ratings': '預測等級分',
    '5 training modes': '5 種訓練模式',
    'Settings': '設定',
    'Settings (,)': '設定 (,)',
    'Theme, sound, board, engine & shortcuts': '主題、音效、棋盤、引擎與快捷鍵',
    'Settings & Layout': '設定與版面',
    'How It Works (Manual)': '使用手冊',
    'All 10 modes, NNUE engine & 14 traits': '全部 10 種模式、NNUE 引擎與 14 項特徵',
    'User Manual': '使用手冊',
    'Manual': '手冊',

    // Engine status pill
    'Stockfish Loading…': 'Stockfish 載入中…',
    'Loading SF 17 NNUE…': '正在載入 SF 17 NNUE…',
    'Engine Offline': '引擎離線',

    // Board & Player Bars
    'Chessboard area': '棋盤區域',
    'Mode controls and moves': '模式控制與著法',
    'Stockfish evaluation bar': 'Stockfish 評估條',
    'Stockfish Evaluation': 'Stockfish 評估',
    'White': '白方',
    'Black': '黑方',
    'To move': '輪到走棋',
    'Expand Panel': '展開面板',
    'Expand Panel & Options': '展開面板與選項',
    'Show Evaluation Bar': '顯示評估條',
    'Show Best Move Arrow': '顯示最佳著法箭頭',
    'Touch / Pencil Arrow Drawing': '觸控 / Apple Pencil 繪製箭頭',
    'Clear Arrows': '清除箭頭',
    'Review Current Game': '覆盤目前對局',
    'Custom Bot Think Speed': '自訂機器人思考速度',
    'Expand or collapse panel': '展開或收合面板',
    '♟ Show Board': '♟ 顯示棋盤',

    // Status Card & Outcomes
    'White to move': '輪到白方走棋',
    'Black to move': '輪到黑方走棋',
    'Check!': '將軍！',
    'Check! Your Turn': '被將軍！輪到你走棋',
    'Your Turn': '輪到你走棋',
    'Checkmate': '將殺',
    'Stalemate': '逼和',
    'Draw': '和棋',
    'Draw by stalemate': '逼和',
    'Insufficient mating material': '子力不足以將殺',
    'Threefold repetition': '三次重複局面',
    '50-move rule': '50 回合規則',
    'Mate': '將殺',
    'Check': '將軍',
    'Bot': '機器人',
    'Setup': '設定',
    'Builder': '建構器',
    'Analyzing': '分析中',
    'Analyzing Game…': '正在分析對局…',
    'Read': '閱讀',
    'Drill': '練習',
    'Loading': '載入中',
    'Revealed': '已揭曉',
    'Guessing': '猜測中',
    'Maia 2 Not Downloaded': 'Maia 2 尚未下載',
    'Playing vs Bot': '正在與機器人對弈',
    'Change Setup': '更改設定',
    'Standard Starting Position': '標準初始局面',
    'Build Custom Bot': '建構自訂機器人',

    // Shared Action Bar & Navigation
    'First move (Home)': '第一步 (Home)',
    'Previous move (←)': '上一步 (←)',
    'Next move (→)': '下一步 (→)',
    'Latest move (End)': '最新一步 (End)',
    'Play / Pause Autoplay (Space)': '播放 / 暫停自動回放 (Space)',
    'Auto': '自動',
    'Flip board orientation (F)': '翻轉棋盤 (F)',
    'Flip': '翻轉',
    'Take back move (Ctrl+Z)': '悔棋 (Ctrl+Z)',
    'Undo': '悔棋',
    'Reset position': '重置局面',
    'Reset': '重置',
    'Draw arrows with finger or Apple Pencil': '用手指或 Apple Pencil 繪製箭頭',
    'Draw': '畫箭頭',
    'Drawing': '繪製中',
    'Clear tactical arrows': '清除戰術箭頭',
    'Arrows': '清除箭頭',
    'Open in Game Review': '在對局覆盤中打開',

    // Analysis Mode & Explorer
    'Eval Bar': '評估條',
    'Toggle vertical evaluation bar': '顯示/隱藏垂直評估條',
    'Best Arrow': '最佳著法箭頭',
    'Show Stockfish best move arrow on board': '在棋盤上顯示 Stockfish 最佳著法箭頭',
    'Engine & Analysis Settings (Depth, MultiPV, Cloud)': '引擎與分析設定（深度、MultiPV、雲端評估）',
    'Calculating best lines…': '正在計算最佳著法…',
    'Moves': '著法',
    'Explorer': '開局庫',
    'FEN / PGN': 'FEN / PGN',
    'FEN Position': 'FEN 局面',
    'Load FEN': '載入 FEN',
    'Copy FEN': '複製 FEN',
    'PGN Moves': 'PGN 著法',
    'Load PGN': '載入 PGN',
    'Copy PGN': '複製 PGN',
    'Paste PGN game or variation here...': '在此貼上 PGN 對局或變著...',
    'Explorer database': '開局庫資料庫',
    'Masters': '大師庫',
    'Lichess': 'Lichess',
    'Filters': '篩選',
    'Rating & speed filters': '等級分與時限篩選',
    'Speed': '時限',
    'Rating': '等級分',
    'Save': '儲存',
    'Lichess API token (optional)': 'Lichess API 權杖（可選）',
    'Open Explorer in Analyze mode to see master moves.': '在分析模式中打開開局庫以查看大師著法。',
    'Starting / Unclassified': '初始局面 / 未分類',
    'No games found in this position.': '該局面未找到對局。',
    'Move': '著法',
    'Games': '對局數',
    'Results (W / D / B)': '結果（白 / 和 / 黑）',
    'Top Games': '精彩對局',
    'Lichess Online Database': 'Lichess 線上資料庫',
    'Token required': '需要權杖',
    'Loading explorer…': '正在載入開局庫…',

    // Play vs Bot (Stockfish, Maia, Custom)
    'Bot engine type': '機器人引擎類型',
    'Stockfish': 'Stockfish',
    'Maia': 'Maia',
    'Custom': '自訂',
    'Stockfish Strength': 'Stockfish 棋力',
    'Stockfish Level 1 to 8': 'Stockfish 等級 1 至 8',
    'Play as side': '執棋方',
    'Play as White': '執白',
    'Random side': '隨機執方',
    'Random': '隨機',
    'Play as Black': '執黑',
    'Starting Opening': '起始開局',
    'Search opening, variation, or ECO…': '搜尋開局、變著或 ECO…',
    'Pick a random popular opening & variation': '隨機選擇熱門開局與變著',
    'Select opening family': '選擇開局家族',
    'Standard Start (From Move 1)': '標準開局（從第 1 回合）',
    'Select opening variation': '選擇開局變著',
    'Play with Stockfish': '與 Stockfish 對弈',
    'Play Board': '從當前局面開戰',
    'Play vs Stockfish from current board position': '從當前棋盤局面與 Stockfish 對弈',
    'Play vs Maia from current board position': '從當前棋盤局面與 Maia 對弈',
    'One-Time Model Download Required': '需要一次性下載模型',
    'Maia 2 Model Required': '需要下載 Maia 2 模型',
    'Preparing download…': '正在準備下載…',
    'Download & Enable Maia (~41 MB)': '下載並啟用 Maia（約 41 MB）',
    'Maia Human Rating': 'Maia 人類棋力',
    'Maia Rating Elo': 'Maia 等級分',
    'Play as side against Maia': '對陣 Maia 的執棋方',
    'Play with Maia': '與 Maia 對弈',
    'Delete Maia After Use': '使用後刪除 Maia',
    'Remove cached Maia model from browser storage': '從瀏覽器快取中移除 Maia 模型',
    'Select custom or friend bot': '選擇自訂或好友機器人',
    'Create or import a new bot': '建立或匯入新機器人',
    'Delete selected bot': '刪除所選機器人',
    'Tune': '微調',
    'Tune 14 style sliders': '調整 14 項風格滑桿',
    'Openings': '開局庫',
    'Configure preferred White/Black openings & vs-defense lines': '設定白/黑偏好開局及應對變著',
    'Heatmap': '熱力圖',
    "View player's 64-square piece heatmap & full profile": '查看棋手 64 格落子熱力圖與完整檔案',
    'How these style traits work': '這些風格特徵如何運作',
    'Play as side against custom bot': '對陣自訂機器人的執棋方',
    'Think Speed': '思考速度',
    'Bot out-of-book thinking speed': '脫譜後的機器人思考速度',
    'Fast': '快速',
    'Balanced': '均衡',
    'Deep': '深度',
    'Gameplay & Pacing Settings': '對弈與節奏設定',
    'Bot Brain': '機器人引擎',
    'Custom bot move selection engine': '自訂機器人選著引擎',
    'Stockfish Only': '僅 Stockfish',
    'Maia + SF': 'Maia + SF',
    'Clone Friend': '複製好友',
    'Tactical': '戰術型',
    'Positional': '局面型',
    'Universal': '全能型',

    // Bot Creator, Tune, Repertoire & Heatmap Modals
    'Clone Friend / Create Bot': '複製好友 / 建立機器人',
    'Import games from Lichess, Chess.com, PGN, or build manually': '從 Lichess、Chess.com、PGN 匯入對局或手動建構',
    'Back': '返回',
    'Data Source': '資料來源',
    'Bot data source': '機器人資料來源',
    'Chess.com': 'Chess.com',
    'PGN': 'PGN',
    'Bot Move Engine': '機器人著法引擎',
    '(Maia requires 1100–2100 Elo)': '（Maia 僅支援 1100–2100 等級分）',
    'Created bot move engine': '新建機器人的著法引擎',
    'Maia + Stockfish (Style)': 'Maia + Stockfish（風格化）',
    'Maia + Stockfish is only available for 1100–2100 Elo (using Stockfish Only).': 'Maia + Stockfish 僅適用於 1100–2100 等級分（目前將使用僅 Stockfish）。',
    'Time Format': '時限類型',
    'All Formats': '全部時限',
    'Bullet (<3m)': '超快 (<3分鐘)',
    'Blitz (3–9m)': '快棋 (3–9分鐘)',
    'Rapid (10–29m)': '中快棋 (10–29分鐘)',
    'Classical (30m+)': '慢棋 (30分鐘+)',
    'Rapid & Classical': '中快棋與慢棋',
    'Games to Analyze': '分析局數',
    'All in time range': '時間範圍內全部',
    'Time Range': '時間範圍',
    'Any Time': '不限時間',
    'Last 7 Days': '最近 7 天',
    'Last 30 Days': '最近 30 天',
    'Last 3 Months': '最近 3 個月',
    'Last 1 Year': '最近 1 年',
    'All Time': '全部時間',
    'Custom Dates…': '自訂日期…',
    'From / To (DD/MM/YYYY)': '起迄日期 (DD/MM/YYYY)',
    'Preferred Openings & Targeted Import': '偏好開局與定向匯入',
    'Auto': '自動',
    'Bot as White — Main Opening': '機器人執白 — 主力開局',
    'Bot as White — Main Opening (Move 1 & Mainline)': '機器人執白 — 主力開局（第 1 步與主線）',
    'When White, vs Each Black Opening:': '執白時，應對黑方各開局：',
    'When Bot Plays White — Response Against Each Black Opening:': '機器人執白時 — 應對黑方各開局：',
    'vs 1…e5': '應對 1…e5',
    'vs 1…c5 (Sicilian)': '應對 1…c5（西西里）',
    'vs 1…e6 (French)': '應對 1…e6（法蘭西）',
    'vs 1…c6 (Caro-Kann)': '應對 1…c6（卡羅-卡恩）',
    'vs 1…d5 (Scandi)': '應對 1…d5（斯堪的納維亞）',
    'vs 1…d5 (Scandinavian)': '應對 1…d5（斯堪的納維亞）',
    'vs 1…d6/g6 (Pirc)': '應對 1…d6/g6（皮爾茨）',
    'vs 1…d6 / g6 (Pirc/Modern)': '應對 1…d6 / g6（皮爾茨/現代）',
    'vs 1.d4 d5': '應對 1.d4 d5',
    'vs 1.d4 Nf6': '應對 1.d4 Nf6',
    'Bot as Black — vs 1.e4': '機器人執黑 — 應對 1.e4',
    'Bot as Black — vs 1.d4 / c4 / Nf3': '機器人執黑 — 應對 1.d4 / c4 / Nf3',
    'Play Frequency Boost': '對局頻率加成',
    'Strongly Prefer (6.5× Book Weight + MultiPV Boost)': '強烈偏好（6.5× 開局庫權重 + MultiPV 加成）',
    'Strict (Always Play Configured Line When Reached)': '嚴格模式（到達局面時始終走設定路線）',
    'Lichess Username': 'Lichess 使用者名稱',
    'Chess.com Username': 'Chess.com 使用者名稱',
    "Enter friend's or player's username…": '輸入好友或棋手使用者名稱…',
    'Bot Display Name (Optional)': '機器人顯示名稱（可選）',
    'e.g. My Friend Alex': '例如：我的好友 Alex',
    'Fetch Games & Build Bot': '取得對局並建構機器人',
    'Upload .PGN File(s) or Folder': '上傳 .PGN 檔案或資料夾',
    'Choose .pgn File(s)': '選擇 .pgn 檔案',
    'Choose Folder': '選擇資料夾',
    'Target Player Name (Auto if blank)': '目標棋手姓名（留空自動辨識）',
    'e.g. Carlsen, Magnus': '例如：Carlsen, Magnus',
    'Colors to Analyze': '分析執色',
    'Both White & Black': '黑白雙方',
    'White only': '僅白方',
    'Black only': '僅黑方',
    'Detected Players in Loaded Games': '已載入對局中辨識到的棋手',
    'Or Paste Multi-Game PGN': '或貼上多局 PGN',
    "Paste player's PGN games here…": '在此貼上棋手的 PGN 對局…',
    'Analyze PGN & Build Bot': '分析 PGN 並建構機器人',
    'Bot Name': '機器人名稱',
    'e.g. Aggressive Rival': '例如：激進對手',
    'Traits sequenced from high to low impact': '特徵依影響力從高到低排列',
    'Save Custom Bot': '儲存自訂機器人',
    'Tune Bot Style Traits': '調整機器人風格特徵',
    'Adjust the 14 behavioral sliders for the selected bot': '調整所選機器人的 14 項行為滑桿',
    'Done': '完成',
    'Weights': '權重',
    'Style weight mode': '風格權重模式',
    'All-Game': '全局統一',
    'Split (Agg / Subtle)': '分開（激進 / 穩健）',
    'Edit opening style weights': '編輯開局風格權重',
    'Overall': '全局',
    'Aggressive': '激進',
    'Subtle': '穩健',
    'Editing Overall (all-game) weights • Traits high to low impact': '正在編輯全局權重 • 特徵依影響力從高到低排列',
    'Volatility': '波動性',
    'Endgame Skill': '殘局功底',
    'Fighting Spirit': '鬥志',
    'Piece Trades': '兌子傾向',
    'Aggression': '侵略性',
    'Sharpness': '尖銳度',
    'Contempt': '求勝慾',
    'Bishop Pref': '象偏好',
    'Early Castle': '早易位',
    'Sacrifice / Gambit': '棄子 / 棄兵',
    'Endgame King': '殘局王活躍度',
    'Pawn Discipline': '兵型紀律',
    'Prophylaxis': '預防性著法',
    'Player Piece Heatmap': '棋手落子熱力圖',
    'Favorite destination squares (Rank 1 = player’s back rank)': '最常到達的目標格（第 1 排 = 棋手底線）',
    'Opening:': '開局：',
    'Filter heatmap by opening': '依開局篩選熱力圖',
    'All Openings (Combined)': '全部開局（彙總）',
    'Filter heatmap by piece': '依棋子篩選熱力圖',
    'All Pieces': '全部棋子',
    'Knights': '馬',
    'Bishops': '象',
    'Rooks': '車',
    'Queens': '后',
    'Playstyle Archetype': '棋風類型',
    'Top Favorite Squares': '最偏好格子',
    'Extracted Trait Profile': '擷取的特徵檔案',
    'Bot Opening Repertoire': '機器人開局庫偏好',
    'Customize preferred openings & boost how often the bot plays them': '自訂偏好開局並提升機器人的選用頻率',
    'Reset to Auto': '重置為自動',
    'Save Repertoire': '儲存開局庫',

    // Puzzle Mode
    'Back to Player Insights': '返回棋手洞察',
    'Return to Player Insights': '返回棋手洞察',
    'Puzzle Play Style': '謎題玩法',
    'Endless': '無限模式',
    'Rush 3m': '3分鐘衝刺',
    'Survival': '生存模式',
    'Start': '開始',
    'Puzzle Difficulty': '謎題難度',
    'Easy': '簡單',
    'Medium': '中等',
    'Hard': '困難',
    'Master': '大師',
    'Adaptive': '自適應',
    'Theme / Pool': '主題 / 題庫',
    'Filter puzzles by theme': '依主題篩選謎題',
    'All Themes': '全部主題',
    'Streak': '連勝',
    'Solved': '已解',
    'Loading puzzle…': '正在載入謎題…',
    'Find the best move!': '找出最佳著法！',
    'Hint': '提示',
    'Hint (H)': '提示 (H)',
    'Solution': '解答',
    'Show Solution (S)': '顯示解答 (S)',
    'Retry': '重試',
    'Retry (R)': '重試 (R)',
    'Next': '下一題',
    'Next Puzzle (N / Space)': '下一題 (N / Space)',
    'Puzzle Settings': '謎題設定',
    'Score:': '得分：',
    'Best:': '最佳：',
    'Correct!': '正確！',
    'Solved!': '已解決！',
    'Not quite — try again!': '不太對，再試試！',
    'Incorrect, try again.': '著法有誤，請重試。',
    'Mate in 1 & basic forks': '一步殺與基礎雙捉',
    'Mate in 2, pins & skewers': '兩步殺、牽制與串擊',
    'Sacrifices & multi-move tactics': '棄子與多步戰術',
    'Deep combinations & studies': '深度組合與排局',
    'Matches your puzzle rating': '符合你的謎題等級分',

    // Course Mode
    'Select course': '選擇課程',
    'Import': '匯入',
    'Import PGN, Lichess Study, or Book JSON': '匯入 PGN、Lichess 研究或棋書 JSON',
    'Delete selected imported course': '刪除所選匯入課程',
    'Course import source': '課程匯入來源',
    'PGN / File': 'PGN / 檔案',
    'Lichess Study': 'Lichess 研究',
    'Book JSON': '棋書 JSON',
    'Course title (optional, auto-detected from PGN)': '課程標題（可選，自動從 PGN 辨識）',
    'Paste PGN or Lichess Study PGN here (supports chapters, {comments}, (variations), [%cal] arrows)…': '在此貼上 PGN 或 Lichess 研究 PGN（支援章節、{評註}、(變著)、[%cal] 箭頭）…',
    'Choose .pgn / .json': '選擇 .pgn / .json',
    'Import PGN': '匯入 PGN',
    'Paste Lichess Study URL or 8-char ID (e.g. jyBdvzW0)': '貼上 Lichess 研究連結或 8 位 ID（如 jyBdvzW0）',
    'Public studies only': '僅支援公開研究',
    'Fetch Study': '取得研究',
    'Paste Course JSON generated by scripts/import_chess_book.py…': '貼上由 scripts/import_chess_book.py 產生的課程 JSON…',
    'Choose .json': '選擇 .json',
    'Import JSON': '匯入 JSON',
    'Select chapter': '選擇章節',
    'Course interaction mode': '課程互動模式',
    'Drill Side:': '練習執方：',
    'Both': '雙方',
    'Show': '顯示',
    'Restart': '重新開始',
    'Chapter start': '章節起點',
    'Previous move (←)': '上一步 (←)',
    'Next move (→)': '下一步 (→)',
    'End of mainline': '主線末尾',
    'Next chapter': '下一章',
    'Next Ch': '下一章',
    'Course moves and annotations': '課程著法與評註',

    // Study Mode
    'My Studies': '我的研究',
    'Select a study to open it on the board, or create a new one.': '點擊任意研究在棋盤上打開，或新建一個研究。',
    'Filter studies…': '篩選研究…',
    'Filter studies': '篩選研究',
    '+ New Study': '+ 新增研究',
    'Your studies': '你的研究',
    'Import Study': '匯入研究',
    'PGN or Lichess': 'PGN 或 Lichess',
    'Click any study card on the left to open it on the chessboard, or import a PGN / public Lichess study below.': '點擊左側任意研究卡片在棋盤上打開，或在下方匯入 PGN / 公開 Lichess 研究。',
    'PGN Text / File': 'PGN 文字 / 檔案',
    'Paste PGN (supports multi-chapter, variations, comments, [%cal], [%csl])…': '貼上 PGN（支援多章節、變著、評註、[%cal]、[%csl]）…',
    'File': '檔案',
    'Import & Open': '匯入並打開',
    'Lichess Study URL or 8-char ID (public)': 'Lichess 研究連結或 8 位 ID（公開）',
    'Imports all chapters & notes': '匯入全部章節與筆記',
    'Fetch & Open': '取得並打開',
    '← Studies': '← 研究列表',
    'Back to all studies': '返回全部研究',
    'Select study': '選擇研究',
    '+ Study': '+ 研究',
    'Create new study': '新增研究',
    'Rename study': '重新命名研究',
    'Delete study': '刪除研究',
    'Import PGN / Lichess': '匯入 PGN / Lichess',
    'Export PGN': '匯出 PGN',
    'Engine': '引擎',
    'Configure Study Mode live engine in Settings': '在設定中調整研究模式即時引擎',
    'Chapters': '章節',
    '+ Chapter': '+ 章節',
    '+ From FEN': '+ 從 FEN',
    'New chapter from custom FEN': '從自訂 FEN 新增章節',
    'Chapter name (e.g. Lucena Position)': '章節名稱（例如：盧塞納局面）',
    'Paste FEN (leave blank for standard)': '貼上 FEN（留空則為標準局面）',
    'White at bottom': '白方在下方',
    'Black at bottom': '黑方在下方',
    'Create Chapter': '建立章節',
    'Study chapters': '研究章節',
    'Promote': '提升為主線',
    'Promote variation to mainline': '將此變著提升為主線',
    'Del': '刪除',
    'Delete move and continuation': '刪除該著法及後續變著',
    'Move Tree': '著法樹',
    'Comment & Glyphs': '評註與符號',
    'Move evaluation glyphs': '著法評價符號',
    'Glyph:': '符號：',
    'Write commentary for the current move or starting position…': '為當前著法或初始局面撰寫評註…',
    'Engine Off': '引擎已關閉',
    'Enable 🐟 Engine above to analyze the current study position.': '啟用上方 🐟 引擎以分析當前研究局面。',
    'Rename chapter': '重新命名章節',
    'Delete chapter': '刪除章節',
    'Cannot delete only chapter': '不能刪除唯一章節',
    'Chapter name:': '章節名稱：',
    'Rename study:': '重新命名研究：',
    'New study title:': '新研究標題：',
    'New Chess Study': '新的國際象棋研究',
    'New chapter name:': '新章節名稱：',
    'Invalid FEN string.': '無效的 FEN 字串。',
    'Paste a PGN or choose a .pgn file first.': '請先貼上 PGN 或選擇 .pgn 檔案。',
    'Fetching study from Lichess…': '正在從 Lichess 取得研究…',
    'Failed to parse PGN.': '解析 PGN 失敗。',
    'Failed to fetch Lichess study.': '取得 Lichess 研究失敗。',

    // Player Insights
    'Player Mistakes & Strengths': '棋手失誤與優勢',
    'Ready': '就緒',
    'Insights data source': '洞察資料來源',
    'Games Limit': '對局上限',
    'All in range': '範圍內全部',
    'Enter username to scout…': '輸入要分析的使用者名稱…',
    'Fetch & Analyze': '取得並分析',
    'Cancel': '取消',
    'Target Player Name (Optional)': '目標棋手名稱（可選）',
    'Auto-detect from PGN…': '自動從 PGN 辨識…',
    'Paste PGN or Upload File': '貼上 PGN 或上傳檔案',
    'Paste multi-game PGN here…': '在此貼上多局 PGN…',
    'Analyze PGN': '分析 PGN',
    'Saved Insights': '已儲存的洞察',
    'Save Insight': '儲存洞察',
    'Export JSON': '匯出 JSON',
    'Deep Engine Analysis': '深度引擎分析',
    'Some games lack pre-computed evaluations. Run local Stockfish WASM in batches to detect blunders & generate puzzles.': '部分對局缺少預先計算的評估。可分批執行本機 Stockfish WASM 以偵測大漏著並產生練習題。',
    'Stop': '停止',
    'Strengths & Weaknesses': '優勢與短板',
    'White vs. Black Performance': '執白與執黑表現',
    'Accuracy by Game Phase': '各階段準確度',
    'Time-Trouble Impact': '讀秒 / 時間緊張影響',
    'Opening Performance': '開局表現',
    'Sort openings': '開局排序',
    'Most Played': '對局最多',
    'Lowest Win %': '勝率最低',
    'Highest Win %': '勝率最高',
    'Lowest Accuracy': '準確度最低',
    'Highest Accuracy': '準確度最高',
    'Show All': '顯示全部',
    'Your Blunders to Practice': '待練習的大漏著',
    'Filter by severity': '依嚴重程度篩選',
    'All Severities': '全部等級',
    'Blunders Only': '僅大漏著',
    'Mistakes Only': '僅失誤',
    'Filter by phase': '依階段篩選',
    'All Phases': '全部階段',
    'Opening': '開局',
    'Middlegame': '中局',
    'Endgame': '殘局',
    'Filter by opening': '依開局篩選',
    'All Openings': '全部開局',
    'Analyzed Games': '已分析對局',
    'Filter games': '篩選對局',
    'All Games': '全部對局',
    'Wins': '勝',
    'Draws': '和',
    'Losses': '負',
    'Evaluated Only': '僅含評估對局',
    'Sort games': '對局排序',
    'Most Recent': '最近對局',
    'Most Blunders': '大漏著最多',
    'Show All Games': '顯示全部對局',

    // Game Review
    'Review analysis depth': '覆盤分析深度',
    'Fast (Depth 10)': '快速（深度 10）',
    'Balanced (Depth 14)': '均衡（深度 14）',
    'Deep (Depth 18)': '深度（深度 18）',
    'Analyze From': '分析視角',
    'Analyze perspective': '分析視角',
    'Import / Switch Game': '匯入 / 切換對局',
    'Show game import & source options': '顯示對局匯入與來源選項',
    'Game Review source': '覆盤對局來源',
    'Current Game': '當前對局',
    'Paste / PGN': '貼上 / PGN',
    'Chess.com / Lichess': 'Chess.com / Lichess',
    'White Rating': '白方等級分',
    'Black Rating': '黑方等級分',
    'Start Game Review': '開始對局覆盤',
    'Paste full PGN here...': '在此貼上完整 PGN...',
    'Upload .pgn': '上傳 .pgn',
    'Load & Review': '載入並覆盤',
    'Username...': '使用者名稱...',
    'Fetch': '取得',
    'Preparing Stockfish…': '正在準備 Stockfish…',
    'CAPS2 Accuracy': 'CAPS2 準確度',
    'Select a move': '請選擇一步著法',
    'Step through the game or click the eval graph to inspect each move.': '逐步回放對局或點擊評估曲線查看每一步評註。',
    'Show Best Move': '顯示最佳著法',
    'Retry Mistake': '重做失誤',
    'Back to Game': '返回對局',
    'Next Mistake': '下一處失誤',
    'Brilliant': '妙著',
    'Great': '好棋',
    'Best': '最佳',
    'Excellent': '極佳',
    'Good': '不錯',
    'Book': '開局庫',
    'Forced': '唯一著',
    'Inaccuracy': '不精準',
    'Mistake': '失誤',
    'Miss': '錯失',
    'Blunder': '大漏著',

    // Guess the Elo
    'Guess the Elo view': '猜等級分檢視',
    'Guess': '猜測',
    'Guess the Elo play style': '猜等級分玩法',
    '5-Round Challenge': '5 輪挑戰',
    'Game source pool': '對局來源庫',
    'All Pools': '全部題庫',
    'FIDE / OTB': 'FIDE / 實體慢棋賽',
    'Game time control speed': '對局時限速度',
    'All Speeds': '全部速度',
    'Bullet': '超快',
    'Blitz': '快棋',
    'Rapid': '中快棋',
    'Classical': '慢棋',
    'Live': '線上',
    'Fetch fresh random games from Lichess & Chess.com when online': '連網時從 Lichess 與 Chess.com 取得隨機對局',
    'New': '換一局',
    'Load a different random game': '載入另一局隨機對局',
    'Start Guessing': '開始猜分',
    'Avg Error': '平均誤差',
    'Played': '已玩',
    'Opening (−250)': '開局提示 (−250)',
    'Reveal ECO code and opening name (-250 pts)': '顯示 ECO 編號與開局名稱（-250 分）',
    'Elo Bracket (−500)': '等級分區間 (−500)',
    "Reveal one random player's ±200 Elo range (-500 pts)": '顯示隨機一方的 ±200 等級分區間（-500 分）',
    "Guess Both Players' Elo": '猜測雙方等級分',
    'Lock together': '同步拖動',
    'Move White and Black sliders together': '同時移動白方與黑方滑桿',
    'Submit Guess': '提交猜測',
    'Round Score': '本輪得分',
    'Next Game': '下一局',
    '5-Round Challenge Complete': '5 輪挑戰完成',
    'Play New Challenge': '開始新一輪挑戰',
    'Bullseye!': '正中靶心！',
    'Sharp Read': '判斷犀利',
    'Solid Guess': '估算不錯',
    'Close-ish': '比較接近',
    'Way Off': '偏差較大',

    // Blindfold Practice
    'Blindfold practice sub-modes': '盲棋訓練子模式',
    'Game': '對弈',
    'Tactics': '戰術',
    'Vision': '視覺',
    'Recall': '記憶',
    'Endgames': '殘局',
    'Blindfold Settings': '盲棋設定',
    'Move (e.g. Nf3, exd5, O-O, e2e4)': '著法（如 Nf3、exd5、O-O、e2e4）',
    'Blindfold move input': '盲棋著法輸入',
    'Submit move (Enter)': '提交著法 (Enter)',
    'Speak move via microphone': '使用麥克風口述著法',
    'Peek': '偷看',
    'Repeat': '重讀',
    'Repeat last spoken move or position': '重讀上一步或當前局面',
    'Move Log': '著法記錄',
    'Opponent': '對手',
    'Play As': '執棋方',
    'Start Position': '起始局面',
    'Start Blindfold Game': '開始盲棋對弈',
    'Resign': '認輸',
    'New Game': '新對局',
    'Ready — Hide Board': '準備好了 — 隱藏棋盤',
    'Visualization Style': '視覺化方式',
    'Study Timer': '記憶計時',
    'Load Blindfold Tactic': '載入盲棋戰術題',
    'Drill Type': '練習類型',
    'Start Drill': '開始練習',
    'Hide & Test Now': '立即隱藏並測試',
    'Click a piece, then click squares on the board': '先選棋子，再點擊棋盤格子放置',
    'Eraser': '橡皮擦',
    'Next Position →': '下一個局面 →',
    'Recall Mode': '記憶模式',
    'New Position': '新局面',
    'Hide Pieces & Start': '隱藏棋子並開始',
    'Visibility Mode': '顯示模式',
    'Light': '淺格',
    'Dark': '深格',
    'Yes': '是',
    'No': '否',
    'Next →': '下一題 →',
    'Next Drill →': '下一項練習 →',
    'Strict (0 Peeks)': '嚴格模式（0 次偷看）',

    // Settings Modal
    'Settings & Preferences': '設定與偏好',
    'Customize board appearance, audio, gameplay, and Stockfish analysis': '自訂棋盤外觀、音效、對弈體驗與 Stockfish 分析參數',
    '← Back to Board': '← 返回棋盤',
    'Settings sections': '設定分類',
    '1. Board & Display': '1. 棋盤與顯示',
    '2. Audio & Gameplay': '2. 音效與對弈',
    '3. Engine & Analysis': '3. 引擎與分析',
    '4. Shortcuts': '4. 快捷鍵',
    'Board Appearance': '棋盤外觀',
    'Choose your preferred board palette. Changes apply immediately and are saved automatically.': '選擇你喜歡的棋盤配色。變更立即生效並自動儲存。',
    'Classic Wood': '經典木紋',
    'Tournament Green': '比賽綠',
    'Ocean Slate': '海洋青灰',
    'Dark Walnut': '深胡桃木',
    'Wood theme': '木紋主題',
    'Tournament theme': '比賽主題',
    'Ocean theme': '海洋主題',
    'Walnut theme': '胡桃木主題',
    'Display Options': '顯示選項',
    'Show Board Coordinates (a–h, 1–8)': '顯示棋盤座標（a–h，1–8）',
    'Show Legal Move Hints': '顯示合法著法提示',
    'Flip Board Orientation (': '翻轉棋盤方向 (',
    'Device Interface': '裝置介面',
    'Automatically adapts for iPhone and iPad, or choose a specific layout manually.': '自動適配 iPhone 與 iPad，也可手動指定介面版面。',
    'Interface Layout': '介面版面',
    'Auto-Detect (Recommended)': '自動偵測（推薦）',
    'iPad Studio UI': 'iPad 工作室介面',
    'iPhone Mobile UI': 'iPhone 行動介面',
    'Desktop Classic': '桌面經典版',
    'Language': '語言',
    'Choose your preferred interface language. English is the default.': '選擇介面顯示語言，預設為英文。',
    'Interface Language': '介面語言',
    'Audio & Gameplay': '音效與對弈',
    'Control move sounds, puzzle flow, and bot timing behavior.': '控制落子音效、謎題流程及機器人思考節奏。',
    'Sound Effects (moves, captures, checks)': '音效（走子、吃子、將軍）',
    'Auto-Advance to Next Puzzle After Solve': '解題後自動進入下一題',
    'Human-Like Bot Thinking Pacing': '擬人化機器人思考節奏',
    'Engine & Analysis': '引擎與分析',
    'Configure Stockfish 17.1 NNUE depth, MultiPV lines, and cloud evaluation.': '設定 Stockfish 17.1 NNUE 深度、MultiPV 變化數與雲端評估。',
    'Analysis Lines (MultiPV)': '分析路線數 (MultiPV)',
    '1 Line (Fastest)': '1 條（最快）',
    '2 Lines': '2 條',
    '3 Lines (Default)': '3 條（預設）',
    '5 Lines': '5 條',
    'Analysis Depth': '分析深度',
    'Depth 14 (Quick)': '深度 14（快速）',
    'Depth 18 (Standard)': '深度 18（標準）',
    'Depth 22 (Deep)': '深度 22（深度）',
    'Depth 26 (Very Deep)': '深度 26（極深）',
    'Infinite (∞)': '無限深度 (∞)',
    'Engine Hash Memory': '引擎雜湊記憶體',
    'Study Mode Depth': '研究模式深度',
    'Depth 10 (Instant)': '深度 10（即時）',
    'Depth 12 (Fast)': '深度 12（快速）',
    'Depth 14 (Balanced)': '深度 14（均衡）',
    'Study Mode Time Limit': '研究模式時限',
    '1 second': '1 秒',
    '2.5 seconds': '2.5 秒',
    '5 seconds': '5 秒',
    'No limit': '不限',
    'Use Lichess Cloud Eval When Available': '可用時啟用 Lichess 雲端評估',
    'Enable Live Engine in Study Mode': '在研究模式啟用即時引擎',
    'Keyboard Shortcuts': '鍵盤快捷鍵',
    'Quickly navigate modes, board orientation, and analysis history.': '快速切換模式、翻轉棋盤及瀏覽歷史著法。',
    'Open / Close Menu': '打開 / 關閉選單',
    'Open / Close Settings': '打開 / 關閉設定',
    'Open / Close Manual': '打開 / 關閉手冊',
    'Flip Chessboard': '翻轉棋盤',
    'Undo Move': '悔棋',
    'Step Back / Forward': '後退 / 前進',
    'Jump to Start / End': '跳至開頭 / 結尾',
    'Close Overlay / Drawer': '關閉彈窗 / 抽屜',

    // Manual Modal Chrome
    'Chess Training Studio — User Manual': '國際象棋訓練工作室 — 使用手冊',
    'How the modes, Stockfish engine, opening database, and player-cloning traits work': '各模式、Stockfish 引擎、開局庫及棋手複製特徵的原理說明',
    'Manual sections': '手冊章節',
    '1. Modes & Overview': '1. 模式與總覽',
    '2. How Player Cloning Works': '2. 棋手複製原理',
    '3. The 14 Style Factors': '3. 14 項風格特徵',
    '4. Board & Shortcuts': '4. 棋盤與快捷鍵'
  };

  const LEVEL_LABELS_ZH = {
    Beginner: '入門',
    Novice: '新手',
    Club: '俱樂部',
    Intermediate: '進階',
    Advanced: '高級',
    Expert: '專家',
    Master: '大師',
    Grandmaster: '特級大師'
  };

  const DIFF_LABELS_ZH = {
    Easy: '簡單',
    Medium: '中等',
    Hard: '困難',
    Master: '大師',
    Adaptive: '自適應'
  };

  const ARCH_LABELS_ZH = {
    Tactical: '戰術型',
    Positional: '局面型',
    Universal: '全能型'
  };

  const PATTERNS_ZH = [
    [/^Move\s+(\d+)$/, (_, n) => `第 ${n} 回合`],
    [/^SF 17 NNUE\s*•\s*Depth\s+(\d+)$/, (_, d) => `SF 17 NNUE • 深度 ${d}`],
    [/^Stockfish Ready\s*\((.+)\)$/, (_, b) => `Stockfish 已就緒 (${b})`],
    [
      /^Level\s+(\d+)\s*•\s*([A-Za-z]+)\s*\((.+)\)$/,
      (_, lvl, lbl, elo) => `等級 ${lvl} • ${LEVEL_LABELS_ZH[lbl] || lbl} (${elo})`
    ],
    [/^([\d,]+)\s+lines$/, (_, n) => `${n} 條變化`],
    [
      /^(Easy|Medium|Hard|Master|Adaptive)\s*•\s*(.+)$/,
      (_, d, r) => `${DIFF_LABELS_ZH[d] || d} • ${r}`
    ],
    [/^Missed Puzzles\s*\((\d+)\)$/, (_, n) => `錯題集 (${n})`],
    [/^Round\s+(\d+)\s*\/\s*(\d+)$/, (_, a, b) => `第 ${a} / ${b} 輪`],
    [/^Score:\s*(.+)$/, (_, n) => `得分：${n}`],
    [/^Best:\s*(.+)$/, (_, n) => `最佳：${n}`],
    [/^Avg Err:\s*(.+)$/, (_, x) => `平均誤差：${x}`],
    [/^Est\.\s*(.+)$/, (_, x) => `預估 ${x}`],
    [/^(.+?)\s+is thinking deeply…$/, (_, name) => `${name} 正在深度思考…`],
    [/^(.+?)\s+is thinking…$/, (_, name) => `${name} 正在思考…`],
    [/^Playing vs\s+(.+)$/, (_, name) => `正在與 ${name} 對弈`],
    [/^(White|Black)\s+wins by checkmate$/, (_, side) => `${side === 'White' ? '白方' : '黑方'}將殺獲勝`],
    [/^(White|Black)\s+is in check$/, (_, side) => `${side === 'White' ? '白方' : '黑方'}被將軍`],
    [
      /^White\s+(\d+)%\s*•\s*Draw\s+(\d+)%\s*•\s*Black\s+(\d+)%$/,
      (_, w, d, b) => `白勝 ${w}% • 和棋 ${d}% • 黑勝 ${b}%`
    ],
    [/^Avg Elo:\s*(.+)$/, (_, e) => `平均等級分：${e}`],
    [/^([\d,]+)\s+games$/, (_, n) => `${n} 局`],
    [/^Up to\s+([\d,]+)$/, (_, n) => `最多 ${n} 局`],
    [/^Depth\s+(\d+)\s*\((Quick|Standard|Deep|Very Deep|Instant|Fast|Balanced)\)$/, (_, d, t) => {
      const map = {
        Quick: '快速',
        Standard: '標準',
        Deep: '深度',
        'Very Deep': '極深',
        Instant: '即時',
        Fast: '快速',
        Balanced: '均衡'
      };
      return `深度 ${d}（${map[t] || t}）`;
    }],
    [/^Cached locally\s*\((.+)\)$/, (_, s) => `已本機快取 (${s})`],
    [/^Analyze\s+(\d+)\s+Games with Stockfish$/, (_, n) => `使用 Stockfish 分析 ${n} 局棋`],
    [/^Rate limited by Lichess\.\s*Retry in\s*~(\d+)s\.$/, (_, s) => `Lichess 請求受限，請約 ${s} 秒後重試。`],
    [/^Rate limited by Lichess\.\s*Cooling down for\s*(\d+)s…$/, (_, s) => `Lichess 請求受限，冷卻 ${s} 秒…`],
    [/^Explorer unavailable\s*\((.+)\)\.$/, (_, e) => `開局庫不可用 (${e})。`],
    [/^Peeking\s*\((\d+)s\)$/, (_, s) => `偷看中 (${s}秒)`],
    [/^Peek\s*\((\d+)\s*\/\s*(\d+)\)$/, (_, a, b) => `偷看 (${a}/${b})`],
    [/^Peek\s*\((\d+)\s+used\)$/, (_, n) => `偷看（已用 ${n} 次）`],
    [/^Click this square\s*\((White|Black)\s+view\)$/, (_, s) => `點擊此格（${s === 'White' ? '白方' : '黑方'}視角）`],
    [/^Knight Path\s*\(Optimal:\s*(\d+)\s+hops\)$/, (_, n) => `馬步路徑（最優：${n} 步）`],
    [/^Delete chapter\s+"(.+)"\?$/, (_, name) => `確定刪除章節「${name}」嗎？`],
    [/^Delete study\s+"(.+)"\s+and all its chapters\?$/, (_, name) => `確定刪除研究「${name}」及其全部章節嗎？`],
    [/^Imported\s+"(.+)"\s+\((\d+)\s+chapters\)\.$/, (_, name, n) => `已匯入「${name}」（共 ${n} 章）。`],
    [/^Chapter\s+(\d+)$/, (_, n) => `第 ${n} 章`],
    [/^(Tactical|Positional|Universal)\s*\((\d+)\)$/, (_, a, n) => `${ARCH_LABELS_ZH[a] || a} (${n})`],
    [/^Book move in the\s+(.+)\.$/, (_, op) => `開局庫著法：${op}。`],
    [/^(\S+)\s+is a Brilliant sacrifice!/, (_, san) => `${san} 是一步精彩的妙著棄子！`],
    [/^Storage save failed.*$/, () => '儲存失敗（空間已滿或瀏覽器限制）。']
  ];

  const HTML_BLOCKS_ZH = {
    'board-hint-footer':
      '點擊或拖曳走子 &bull; 右鍵拖曳畫箭頭 &bull; 按 <kbd>M</kbd> 打開選單',
    'insights-empty-desc':
      '在右側輸入 Lichess 或 Chess.com 使用者名稱（或貼上 PGN），選擇時間範圍並點擊<strong>取得並分析</strong>，即可在此查看完整報告。',
    'maia-download-desc':
      'Maia 2 在瀏覽器本機執行，無需伺服器即可模擬人類真實著法。使用前需一次性下載神經網路模型（約 <strong>40.6 MB</strong>）並快取至瀏覽器，之後隨時可刪除。',
    'custom-maia-download-desc':
      '該機器人使用 <strong>Maia + Stockfish</strong> 引擎。對弈前請先下載 Maia 2（約 41 MB，本機快取）。',
    'study-draw-hint':
      '右鍵點擊棋盤可繪製並儲存箭頭與高亮格：<strong>綠色</strong>（預設）、<strong>紅色</strong>（Shift）、<strong>藍色</strong>（Alt）、<strong>琥珀色</strong>（Ctrl）。',
    'manual-sec-overview': `
      <h3>十大專項訓練與對弈模式</h3>
      <p>打開<strong>左側選單</strong>（<kbd>☰</kbd> 或按 <kbd>M</kbd>）即可切換模式。每種模式都只顯示專屬工具，保持介面清爽：</p>
      <div class="manual-cards">
        <div class="manual-card">
          <h4>📊 1. 分析棋盤（MultiPV 與 SF 17.1 NNUE）</h4>
          <p>由本機 <strong>Stockfish 17.1 Lite NNUE</strong>（WebAssembly）驅動的自由分析棋盤：</p>
          <ul>
            <li><strong>多路線評估（MultiPV）：</strong>可在引擎欄選擇 <strong>1、2、3 或 5 條路線</strong>並列查看候選變化。懸停可預覽箭頭，點擊即可走出首著。</li>
            <li><strong>Stockfish 17.1 Lite NNUE：</strong>在分析、覆盤、Stockfish 機器人、自訂機器人與棋手洞察中全程本機執行（需透過 HTTP/HTTPS 存取，如 <code>localhost</code>）。</li>
            <li><strong>深度與雲端評估控制：</strong>支援 <strong>深度 14 / 18 / 22 / 26 / &infin;</strong>，配備 64&nbsp;MB 雜湊表與 <code>requestAnimationFrame</code> 渲染節流。預設開啟<strong>雲端評估</strong>，命中 Lichess 雲端快取時瞬時取得 35–50+ 深度評估。</li>
            <li><strong>即時評估條與最佳箭頭：</strong>基於 Lichess 勝率曲線轉換厘兵與必殺步數（<code>M2</code>、<code>1-0</code>），並提供 <strong>FEN / PGN 檢查器</strong>。</li>
          </ul>
        </div>
        <div class="manual-card">
          <h4>🧩 2. 戰術謎題（無限 / 衝刺 / 生存）</h4>
          <p>透過隨機打亂的無限題庫與等級分、連勝紀錄強化戰術直覺：</p>
          <ul>
            <li><strong>無限模式：</strong>支援<strong>簡單 / 中等 / 困難 / 大師 / 自適應</strong>難度，可依<strong>主題</strong>或<strong>錯題集</strong>篩選。</li>
            <li><strong>3 分鐘衝刺與生存模式（3 條命）：</strong>在時間或生命耗盡前解出盡量多的遞增難度題目，自動記錄最佳成績。</li>
            <li><strong>輔助工具：</strong>支援自動下一題、漸進<strong>提示</strong>與<strong>顯示解答</strong>，也可透過 <code>scripts/import_lichess_puzzles.py</code> 批次匯入 Lichess 題庫。</li>
          </ul>
        </div>
        <div class="manual-card">
          <h4>📚 3. 課程模式</h4>
          <p>在棋盤上學習互動課程、PGN 棋書與 Lichess 研究：支援<strong>閱讀</strong>評註與變著，或切換至<strong>練習</strong>模式從任一方記憶覆演。</p>
        </div>
        <div class="manual-card">
          <h4>🔎 4. 棋手洞察</h4>
          <p>從 <strong>Lichess</strong>、<strong>Chess.com</strong> 或 <strong>PGN</strong> 掃描指定時間範圍的對局，分析開局表現、階段準確度、時間緊張影響，並可批次執行 Stockfish 將你的真實大漏著轉為練習題。</p>
        </div>
        <div class="manual-card">
          <h4>🔍 5. 對局覆盤</h4>
          <p>使用 Stockfish MultiPV 逐著評估任意對局，產生從<em>妙著 / 好棋 / 最佳</em>到<em>不精準 / 失誤 / 錯失 / 大漏著</em>的評級、互動評估曲線、教練評註，並支援<strong>重做失誤</strong>。</p>
        </div>
        <div class="manual-card">
          <h4>🤖 6. 對弈 Stockfish（等級 1–8 + 3,865 條開局）</h4>
          <p>提供從 <strong>等級 1（~800 Elo）</strong>到 <strong>等級 8（~3000 Elo）</strong>的校準棋力，並內建基於 20 萬局 Lichess 排位賽頻率排序的 <strong>3,865 條 ECO 開局</strong>。</p>
        </div>
        <div class="manual-card">
          <h4>🧠 7. 對弈 Maia（擬人神經網路 AI）</h4>
          <p>對陣 <strong>Maia</strong>（1100–2100 Elo），由數百萬局人類對局訓練而成，著法與失誤更貼近真實棋手。</p>
        </div>
        <div class="manual-card">
          <h4>🧬 8. 好友 / 自訂機器人建構器</h4>
          <p>透過 <strong>Lichess</strong>、<strong>Chess.com</strong> 或 <strong>.PGN 檔案</strong>匯入好友、自己或大師的對局，複製其開局庫與棋風，或用 14 項滑桿手工訂製個性機器人。</p>
        </div>
        <div class="manual-card">
          <h4>🎯 9. 猜等級分</h4>
          <p>觀察來自 <strong>Lichess</strong>、<strong>Chess.com</strong> 或 <strong>FIDE / 實體慢棋賽</strong>的隨機對局，猜測黑白雙方等級分。支援<strong>無限</strong>與 <strong>5 輪挑戰</strong>（滿分 <code>25,000</code>），揭曉後可一鍵跳轉覆盤或分析。</p>
        </div>
        <div class="manual-card">
          <h4>👁️ 10. 盲棋訓練（5 大子模式）</h4>
          <p>包含<strong>盲棋對弈</strong>、<strong>盲棋戰術</strong>、<strong>棋盤視覺</strong>、<strong>局面記憶</strong>與<strong>殘局練習</strong>，支援多種遮擋模式、偷看額度、語音播報（TTS）與麥克風輸入。</p>
        </div>
      </div>`,
    'manual-sec-cloning': `
      <h3>棋手複製原理（無需 GPU）</h3>
      <p>匯入棋手對局後，應用會在瀏覽器內數秒完成機器人建構，核心為<strong>兩階段決策引擎</strong>：</p>
      <div class="manual-cards">
        <div class="manual-card">
          <h4>📖 階段一：篩選、用時資料與個人開局庫（第 1–13 回合）</h4>
          <ul>
            <li><strong>時限與樣本量：</strong>支援篩選全部/超快/快棋/中快棋/慢棋，並掃描 <strong>120 / 300 / 1,000 局</strong>或範圍內全部對局（最多保留 650 個高頻開局局面）。</li>
            <li><strong>過濾放棄對局：</strong>自動剔除少於 5 回合（10 步）且非將殺的中止/未完成對局，避免污染統計。</li>
            <li><strong>思考時間解析（<code>[%clk]</code>）：</strong>擷取 Lichess 與 Chess.com 的用時紀錄，模擬該棋手的開局與中局出子節奏。</li>
            <li><strong>轉換感知局面樹：</strong>依局面特徵索引開局並依真實頻率抽樣；設定<strong>偏好開局</strong>後可享有 <strong>6.5× 權重加成</strong>或嚴格鎖定路線。</li>
          </ul>
        </div>
        <div class="manual-card">
          <h4>🧠 階段二：風格加權 Stockfish MultiPV 與關鍵局面減速</h4>
          <p>脫譜後，Stockfish 使用 <strong>MultiPV</strong> 同時評估前 3–5 個候選著法：</p>
          <div class="manual-formula">
            著法權重 = exp( ( −評估損失 + 風格加成 ) / σ<sub>Elo</sub> )
          </div>
          <ul>
            <li><strong>風格加成（上限 ±48 cp）：</strong>獎勵符合 14 項棋風特徵的候選著法，同時避免低級送后/送車。</li>
            <li><strong>擬人化思考節奏：</strong>常規/開局庫著法乾脆俐落，遇到<em>唯一著</em>、<em>評估驟變</em>、<em>解將</em>或<em>複雜戰術抉擇</em>時自然放慢思考。</li>
          </ul>
        </div>
      </div>`,
    'manual-sec-traits': `
      <h3>14 項量化風格特徵（依影響力排序）</h3>
      <p>每位匯入棋手都會自動計算以下 14 項特徵，你也可以隨時透過滑桿微調：</p>
      <div class="manual-trait-grid">
        <div class="manual-trait-item"><div class="trait-head"><strong>1. 等級分 (800–2600 Elo)</strong><span>準確度 σ</span></div><p>控制厘兵容差 <code>σ</code> 與搜尋預算，決定整體棋力。</p></div>
        <div class="manual-trait-item"><div class="trait-head"><strong>2. 波動性 (15–95%)</strong><span>穩定 ↔ 狂野</span></div><p>低波動發揮穩定；高波動常出犀利著法但偶有失誤。</p></div>
        <div class="manual-trait-item"><div class="trait-head"><strong>3. 殘局功底 (15–95%)</strong><span>殘局強度</span></div><p>在無后與 30+ 回合殘局中獨立調整厘兵準確度。</p></div>
        <div class="manual-trait-item"><div class="trait-head"><strong>4. 鬥志 (15–95%)</strong><span>局勢感知</span></div><p>優勢時簡明簡化，劣勢時避免兌子、積極製造反擊。</p></div>
        <div class="manual-trait-item"><div class="trait-head"><strong>5. 兌子傾向 (15–95%)</strong><span>簡化局面</span></div><p>高數值偏好兌子換后進入殘局；低數值保留張力。</p></div>
        <div class="manual-trait-item"><div class="trait-head"><strong>6. 侵略性 (15–95%)</strong><span>進攻驅動</span></div><p>高數值偏向將軍、吃子與向敵方半場推進。</p></div>
        <div class="manual-trait-item"><div class="trait-head"><strong>7. 尖銳度 (15–95%)</strong><span>混亂與兵風暴</span></div><p>側翼兵推進、早出后、異側易位及棄兵開局傾向。</p></div>
        <div class="manual-trait-item"><div class="trait-head"><strong>8. 求勝慾 (15–95%)</strong><span>避免和棋</span></div><p>設定 Stockfish UCI <code>Contempt</code> 並迴避平淡和局。</p></div>
        <div class="manual-trait-item"><div class="trait-head"><strong>9. 象偏好 (15–95%)</strong><span>馬 ↔ 象</span></div><p>高於 <code>55%</code> 傾向保留雙象，低於 <code>45%</code> 偏好保留馬。</p></div>
        <div class="manual-trait-item"><div class="trait-head"><strong>10. 早易位 (15–95%)</strong><span>王安全時機</span></div><p>高數值一旦合法便盡快易位；低數值延後易位搶攻。</p></div>
        <div class="manual-trait-item"><div class="trait-head"><strong>11. 棄子 / 棄兵 (15–95%)</strong><span>合理棄子</span></div><p>高於 <code>50%</code> 時對評估損失可控的合理棄子給予加成。</p></div>
        <div class="manual-trait-item"><div class="trait-head"><strong>12. 殘局王活躍度 (15–95%)</strong><span>王中心化</span></div><p>無后殘局中積極將王推向中心爭奪通路兵。</p></div>
        <div class="manual-trait-item"><div class="trait-head"><strong>13. 兵型紀律 (15–95%)</strong><span>兵型結構</span></div><p>高數值懲罰製造疊兵、孤兵的著法。</p></div>
        <div class="manual-trait-item"><div class="trait-head"><strong>14. 預防性著法 (15–95%)</strong><span>預防佈局</span></div><p>鼓勵如 <code>h3、a3、Kh1、Re1、Rd1</code> 的冷靜準備著法。</p></div>
        <div class="manual-trait-item"><div class="trait-head"><strong>🗺 棋子落子熱力圖</strong><span>64 格偏好</span></div><p>記錄馬、象、車、后最常落腳的格子，提供 <code>+0..+14 cp</code> 偏好加成。</p></div>
      </div>`,
    'manual-sec-controls': `
      <h3>棋盤標註與鍵盤快捷鍵</h3>
      <div class="manual-cards">
        <div class="manual-card">
          <h4>🎯 互動棋盤與戰術箭頭</h4>
          <ul>
            <li><strong>走子：</strong>點擊棋子再點擊高亮目標格，或直接拖曳落子。</li>
            <li><strong>戰術箭頭：</strong>右鍵拖曳任意兩格（馬步會自動繪製 L 形箭頭）。</li>
            <li><strong>格子高亮：</strong>右鍵單擊單個格子即可切換高亮。</li>
            <li><strong>四種標註顏色：</strong>預設 <strong>綠色</strong> &bull; 按住 <kbd>Shift</kbd> <strong>紅色</strong> &bull; 按住 <kbd>Alt</kbd> <strong>藍色</strong> &bull; 按住 <kbd>Ctrl</kbd> <strong>金色</strong>。左鍵點擊棋盤可清除臨時標記。</li>
          </ul>
        </div>
        <div class="manual-card">
          <h4>⌨ 鍵盤快捷鍵</h4>
          <ul>
            <li><kbd>M</kbd> — 打開或關閉左側選單</li>
            <li><kbd>,</kbd> — 打開或關閉設定</li>
            <li><kbd>?</kbd> — 打開或關閉本使用手冊</li>
            <li><kbd>F</kbd> — 翻轉棋盤視角</li>
            <li><kbd>Ctrl</kbd> + <kbd>Z</kbd> — 悔棋</li>
            <li><kbd>←</kbd> / <kbd>→</kbd> — 後退 / 前進著法</li>
            <li><kbd>H</kbd> / <kbd>S</kbd> / <kbd>R</kbd> / <kbd>N</kbd> — 謎題提示 / 解答 / 重試 / 下一題</li>
            <li><kbd>Home</kbd> / <kbd>End</kbd> — 跳至開頭或最新一步</li>
            <li><kbd>Esc</kbd> — 關閉彈窗、抽屜或取消升變</li>
          </ul>
        </div>
      </div>`
  };

  // WeakMaps preserve original English DOM content for lossless switching back to 'en'
  const origTextMap = new WeakMap();
  const lastAppliedTextMap = new WeakMap();
  const origAttrMap = new WeakMap();
  const lastAppliedAttrMap = new WeakMap();
  const origHtmlMap = new WeakMap();

  let currentLang = getSavedLang();
  let observer = null;
  let isApplying = false;
  let pendingRoots = new Set();
  let flushScheduled = false;

  function getSavedLang() {
    try {
      const val = global.localStorage && global.localStorage.getItem(STORAGE_KEY);
      return val === 'zh' ? 'zh' : DEFAULT_LANG;
    } catch (_) {
      return DEFAULT_LANG;
    }
  }

  function saveLang(lang) {
    try {
      if (global.localStorage) global.localStorage.setItem(STORAGE_KEY, lang);
    } catch (_) {}
  }

  function isChessOrCodeNode(node) {
    const el = node.nodeType === 1 ? node : node.parentElement;
    if (!el) return true;
    if (SKIP_TAGS.has(el.tagName)) return true;
    if (typeof el.closest === 'function' && el.closest(SKIP_SELECTOR)) return true;
    return false;
  }

  function shouldSkipString(trimmed) {
    if (!trimmed) return true;
    if (CJK_RE.test(trimmed)) return true;
    if (NUMERIC_SYMBOL_RE.test(trimmed)) return true;
    if (SAN_UCI_RE.test(trimmed)) return true;
    return false;
  }

  function translateCore(str) {
    if (Object.prototype.hasOwnProperty.call(EXACT_ZH, str)) {
      return EXACT_ZH[str];
    }
    for (let i = 0; i < PATTERNS_ZH.length; i++) {
      const pair = PATTERNS_ZH[i];
      if (pair[0].test(str)) {
        return str.replace(pair[0], pair[1]);
      }
    }
    const iconMatch = str.match(LEADING_ICON_RE);
    if (iconMatch) {
      const prefix = iconMatch[1];
      const rest = iconMatch[2];
      if (Object.prototype.hasOwnProperty.call(EXACT_ZH, rest)) {
        return prefix + EXACT_ZH[rest];
      }
      for (let i = 0; i < PATTERNS_ZH.length; i++) {
        const pair = PATTERNS_ZH[i];
        if (pair[0].test(rest)) {
          return prefix + rest.replace(pair[0], pair[1]);
        }
      }
    }
    return str;
  }

  function t(text, lang) {
    const targetLang = lang || currentLang;
    if (text == null) return '';
    const str = String(text);
    if (targetLang !== 'zh') return str;
    const match = str.match(/^(\s*)([\s\S]*?)(\s*)$/);
    if (!match) return str;
    const lead = match[1];
    const core = match[2];
    const trail = match[3];
    if (shouldSkipString(core)) return str;
    const translated = translateCore(core);
    return translated === core ? str : lead + translated + trail;
  }

  function applyHtmlBlock(el, lang) {
    const key = el.getAttribute && el.getAttribute('data-i18n-html');
    if (!key) return;
    if (!origHtmlMap.has(el)) {
      origHtmlMap.set(el, el.innerHTML);
    }
    if (lang === 'zh') {
      const zhHtml = HTML_BLOCKS_ZH[key];
      if (typeof zhHtml === 'string' && el.innerHTML !== zhHtml) {
        el.innerHTML = zhHtml;
      }
    } else {
      const orig = origHtmlMap.get(el);
      if (typeof orig === 'string' && el.innerHTML !== orig) {
        el.innerHTML = orig;
      }
    }
  }

  function applyElementAttrs(el, lang) {
    if (!el || el.nodeType !== 1) return;
    if (typeof el.hasAttribute !== 'function') return;
    if (el.hasAttribute('data-no-i18n')) return;
    if (typeof el.closest === 'function' && el.closest('[data-no-i18n]')) return;

    for (let i = 0; i < TRANSLATABLE_ATTRS.length; i++) {
      const attr = TRANSLATABLE_ATTRS[i];
      if (!el.hasAttribute(attr)) continue;
      const cur = el.getAttribute(attr);
      if (cur == null) continue;

      let origRec = origAttrMap.get(el);
      let lastRec = lastAppliedAttrMap.get(el);
      if (!origRec) {
        origRec = {};
        origAttrMap.set(el, origRec);
      }
      if (!lastRec) {
        lastRec = {};
        lastAppliedAttrMap.set(el, lastRec);
      }

      if (lang === 'zh') {
        if (!(attr in origRec) || (attr in lastRec && cur !== lastRec[attr])) {
          if (!CJK_RE.test(cur)) {
            origRec[attr] = cur;
          }
        }
        const source = attr in origRec ? origRec[attr] : cur;
        const next = t(source, 'zh');
        if (next !== cur) {
          el.setAttribute(attr, next);
        }
        lastRec[attr] = next;
      } else {
        if (attr in origRec) {
          const orig = origRec[attr];
          if (cur !== orig) el.setAttribute(attr, orig);
          delete lastRec[attr];
        }
      }
    }
  }

  function applyTextNode(node, lang) {
    if (!node || node.nodeType !== 3) return;
    const parent = node.parentElement;
    if (!parent) return;
    if (parent.tagName === 'INPUT' || parent.tagName === 'TEXTAREA') return;
    if (isChessOrCodeNode(node)) return;

    const cur = node.nodeValue;
    if (cur == null) return;

    if (lang === 'zh') {
      const hasOrig = origTextMap.has(node);
      const lastApplied = lastAppliedTextMap.get(node);
      if (!hasOrig || (lastApplied !== undefined && cur !== lastApplied)) {
        if (!CJK_RE.test(cur)) {
          origTextMap.set(node, cur);
        }
      }
      const source = origTextMap.has(node) ? origTextMap.get(node) : cur;
      const next = t(source, 'zh');
      if (next !== cur) {
        node.nodeValue = next;
      }
      lastAppliedTextMap.set(node, next);
    } else if (origTextMap.has(node)) {
      const orig = origTextMap.get(node);
      if (cur !== orig) node.nodeValue = orig;
      lastAppliedTextMap.delete(node);
    }
  }

  function walkAndApply(root, lang) {
    if (!root) return;
    if (root.nodeType === 3) {
      applyTextNode(root, lang);
      return;
    }
    if (root.nodeType !== 1) return;
    if (SKIP_TAGS.has(root.tagName)) return;
    if (typeof root.hasAttribute === 'function' && root.hasAttribute('data-no-i18n')) return;
    if (typeof root.closest === 'function' && root.closest(SKIP_SELECTOR)) return;

    applyElementAttrs(root, lang);

    if (typeof root.hasAttribute === 'function' && root.hasAttribute('data-i18n-html')) {
      applyHtmlBlock(root, lang);
      return;
    }

    const children = root.childNodes;
    for (let i = 0; i < children.length; i++) {
      walkAndApply(children[i], lang);
    }
  }

  function scheduleFlush() {
    if (flushScheduled) return;
    flushScheduled = true;
    const run = () => {
      flushScheduled = false;
      if (currentLang !== 'zh') {
        pendingRoots.clear();
        return;
      }
      const nodes = Array.from(pendingRoots);
      pendingRoots.clear();
      isApplying = true;
      try {
        for (let i = 0; i < nodes.length; i++) {
          walkAndApply(nodes[i], 'zh');
        }
      } finally {
        isApplying = false;
      }
    };
    if (typeof global.requestAnimationFrame === 'function') {
      global.requestAnimationFrame(run);
    } else {
      setTimeout(run, 0);
    }
  }

  function startObserver() {
    if (observer || typeof global.MutationObserver !== 'function') return;
    if (!document.body) return;
    observer = new global.MutationObserver((mutations) => {
      if (isApplying || currentLang !== 'zh') return;
      for (let i = 0; i < mutations.length; i++) {
        const m = mutations[i];
        if (m.type === 'childList') {
          for (let j = 0; j < m.addedNodes.length; j++) {
            pendingRoots.add(m.addedNodes[j]);
          }
        } else if (m.type === 'characterData' && m.target) {
          pendingRoots.add(m.target);
        } else if (m.type === 'attributes' && m.target) {
          pendingRoots.add(m.target);
        }
      }
      if (pendingRoots.size > 0) scheduleFlush();
    });
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: TRANSLATABLE_ATTRS
    });
  }

  function stopObserver() {
    if (observer) {
      observer.disconnect();
      observer = null;
    }
    pendingRoots.clear();
  }

  function syncControls(lang) {
    if (typeof document === 'undefined' || !document.querySelectorAll) return;
    const btns = document.querySelectorAll('[data-lang-choice]');
    for (let i = 0; i < btns.length; i++) {
      const btn = btns[i];
      const active = btn.getAttribute('data-lang-choice') === lang;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    }
    const sel = document.getElementById('set-language');
    if (sel && sel.value !== lang) {
      sel.value = lang;
    }
  }

  function applyDocumentMeta(lang) {
    if (typeof document === 'undefined') return;
    const root = document.documentElement;
    if (root) {
      root.lang = lang === 'zh' ? 'zh-TW' : 'en';
      if (root.dataset) root.dataset.lang = lang;
    }
    document.title = lang === 'zh' ? EXACT_ZH['Chess Training Studio'] : 'Chess Training Studio';
  }

  function setLang(lang, opts) {
    const next = lang === 'zh' ? 'zh' : 'en';
    const persist = !opts || opts.persist !== false;
    currentLang = next;
    if (persist) saveLang(next);

    applyDocumentMeta(next);
    syncControls(next);

    if (typeof document !== 'undefined' && document.body) {
      isApplying = true;
      try {
        walkAndApply(document.body, next);
      } finally {
        isApplying = false;
      }
    }

    if (next === 'zh') startObserver();
    else stopObserver();

    if (typeof global.dispatchEvent === 'function' && typeof global.CustomEvent === 'function') {
      try {
        global.dispatchEvent(new global.CustomEvent('chessapp:langchange', { detail: { lang: next } }));
      } catch (_) {}
    }
  }

  function init() {
    if (typeof document === 'undefined') return;
    const btns = document.querySelectorAll('[data-lang-choice]');
    for (let i = 0; i < btns.length; i++) {
      const btn = btns[i];
      if (btn.dataset && btn.dataset.i18nBound) continue;
      if (btn.dataset) btn.dataset.i18nBound = '1';
      btn.addEventListener('click', () => {
        const choice = btn.getAttribute('data-lang-choice');
        setLang(choice);
      });
    }
    const sel = document.getElementById('set-language');
    if (sel && !(sel.dataset && sel.dataset.i18nBound)) {
      if (sel.dataset) sel.dataset.i18nBound = '1';
      sel.addEventListener('change', () => {
        setLang(sel.value);
      });
    }

    applyDocumentMeta(currentLang);
    syncControls(currentLang);
    if (currentLang === 'zh') {
      setLang('zh', { persist: false });
    }
  }

  ChessApp.I18n = {
    STORAGE_KEY,
    DEFAULT_LANG,
    SUPPORTED_LANGS,
    getLang: () => currentLang,
    setLang,
    t,
    init,
    applyToElement: (el) => {
      if (!el) return;
      isApplying = true;
      try {
        walkAndApply(el, currentLang);
      } finally {
        isApplying = false;
      }
    },
    _EXACT_ZH: EXACT_ZH,
    _PATTERNS_ZH: PATTERNS_ZH,
    _HTML_BLOCKS_ZH: HTML_BLOCKS_ZH
  };

  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', init);
    } else {
      init();
    }
  }
})(typeof window !== 'undefined' ? window : globalThis);
