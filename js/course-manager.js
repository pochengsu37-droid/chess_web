/**
 * Chess Training Studio — Course Mode Manager
 * Parses multi-chapter PGNs (including Lichess Studies with comments, variations,
 * [%cal] arrows, and [%csl] square highlights) and Course JSON packs into a
 * unified interactive node tree for Study & Drill modes.
 */
(function (global) {
  'use strict';

  const ChessApp = (global.ChessApp = global.ChessApp || {});

  const STORAGE_COURSES_KEY = 'chess_user_courses_v1';
  const STORAGE_PROGRESS_KEY = 'chess_course_progress_v1';

  const CAL_COLOR_MAP = {
    G: 'green',
    R: 'red',
    B: 'blue',
    Y: 'amber'
  };

  const NAG_MAP = {
    $1: '!',
    $2: '?',
    $3: '!!',
    $4: '??',
    $5: '!?',
    $6: '?!'
  };

  function stripTagsAndExtractAnnotations(rawComment) {
    if (!rawComment) return { text: '', arrows: [], highlights: [] };
    const arrows = [];
    const highlights = [];

    let cleaned = rawComment.replace(/\[%cal\s+([^\]]+)\]/gi, (_, list) => {
      list.split(',').forEach((tok) => {
        const t = tok.trim();
        if (t.length >= 5) {
          const color = CAL_COLOR_MAP[t[0].toUpperCase()] || 'green';
          const from = t.slice(1, 3).toLowerCase();
          const to = t.slice(3, 5).toLowerCase();
          if (/^[a-h][1-8]$/.test(from) && /^[a-h][1-8]$/.test(to)) {
            arrows.push({ from, to, color });
          }
        }
      });
      return '';
    });

    cleaned = cleaned.replace(/\[%csl\s+([^\]]+)\]/gi, (_, list) => {
      list.split(',').forEach((tok) => {
        const t = tok.trim();
        if (t.length >= 3) {
          const color = CAL_COLOR_MAP[t[0].toUpperCase()] || 'green';
          const sq = t.slice(1, 3).toLowerCase();
          if (/^[a-h][1-8]$/.test(sq)) {
            highlights.push({ sq, color });
          }
        }
      });
      return '';
    });

    // Remove other Lichess metadata tags like [%clk ...], [%eval ...]
    cleaned = cleaned.replace(/\[%[a-zA-Z]+\s+[^\]]*\]/g, '').replace(/\s+/g, ' ').trim();
    return { text: cleaned, arrows, highlights };
  }

  function splitPgnGames(pgnText) {
    const normalized = String(pgnText || '').replace(/\r\n/g, '\n').trim();
    if (!normalized) return [];

    const lines = normalized.split('\n');
    const games = [];
    let current = [];
    let seenMoves = false;

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const isHeader = /^\s*\[[A-Za-z0-9_]+\s+"(?:\\.|[^"])*"\]\s*$/.test(line);
      if (isHeader && seenMoves && current.length > 0) {
        games.push(current.join('\n').trim());
        current = [];
        seenMoves = false;
      }
      if (!isHeader && line.trim() !== '') {
        seenMoves = true;
      }
      current.push(line);
    }
    if (current.length > 0) {
      games.push(current.join('\n').trim());
    }
    return games.filter(Boolean);
  }

  function parseHeadersAndBody(gameText) {
    const headers = {};
    const lines = gameText.split('\n');
    const bodyLines = [];
    let inHeaders = true;

    for (const line of lines) {
      const m = line.match(/^\s*\[([A-Za-z0-9_]+)\s+"((?:\\.|[^"])*)"\]\s*$/);
      if (inHeaders && m) {
        headers[m[1]] = m[2].replace(/\\"/g, '"').replace(/\\\\/g, '\\');
      } else {
        if (line.trim() !== '') inHeaders = false;
        bodyLines.push(line);
      }
    }
    return { headers, body: bodyLines.join('\n').trim() };
  }

  function tokenizePgnMovetext(body) {
    const tokens = [];
    let i = 0;
    const len = body.length;

    while (i < len) {
      const ch = body[i];
      if (/\s/.test(ch)) {
        i++;
        continue;
      }
      if (ch === '{') {
        let end = i + 1;
        while (end < len && body[end] !== '}') end++;
        tokens.push({ type: 'comment', value: body.slice(i + 1, end) });
        i = end + 1;
        continue;
      }
      if (ch === ';') {
        let end = i + 1;
        while (end < len && body[end] !== '\n') end++;
        tokens.push({ type: 'comment', value: body.slice(i + 1, end).trim() });
        i = end + 1;
        continue;
      }
      if (ch === '(') {
        tokens.push({ type: 'var_start' });
        i++;
        continue;
      }
      if (ch === ')') {
        tokens.push({ type: 'var_end' });
        i++;
        continue;
      }
      if (ch === '$') {
        let end = i + 1;
        while (end < len && /[0-9]/.test(body[end])) end++;
        const nag = body.slice(i, end);
        tokens.push({ type: 'nag', value: NAG_MAP[nag] || '' });
        i = end;
        continue;
      }
      let end = i;
      while (end < len && !/[\s{}();]/.test(body[end])) end++;
      const word = body.slice(i, end);
      i = end;

      if (/^(1-0|0-1|1\/2-1\/2|\*)$/.test(word)) {
        tokens.push({ type: 'result', value: word });
      } else if (/^\d+\.+$/.test(word)) {
        // Move number like "1." or "12..."
        continue;
      } else {
        // Strip leading move number if attached, e.g. "1.e4" or "12...Nf6"
        const cleaned = word.replace(/^\d+\.+/, '');
        if (cleaned) {
          tokens.push({ type: 'san', value: cleaned });
        }
      }
    }
    return tokens;
  }

  function parseChapterFromPgnGame(gameText, index) {
    const { headers, body } = parseHeadersAndBody(gameText);
    const startFen = headers.FEN || ChessApp.DEFAULT_FEN;

    let baseEngine;
    try {
      baseEngine = new ChessApp.ChessEngine(startFen);
    } catch (_) {
      baseEngine = new ChessApp.ChessEngine(ChessApp.DEFAULT_FEN);
    }

    const nodes = {};
    let idCounter = 0;
    const nextId = () => `n${++idCounter}`;

    const rootNode = {
      id: 'root',
      parentId: null,
      ply: 0,
      san: '',
      from: null,
      to: null,
      fen: baseEngine.getFEN(),
      turn: baseEngine.turn,
      moveNumber: baseEngine.fullMoves,
      comment: '',
      arrows: [],
      highlights: [],
      children: []
    };
    nodes.root = rootNode;

    const tokens = tokenizePgnMovetext(body);
    let cursor = 0;

    function parseSequence(parentId, startEngineFen) {
      let currentParentId = parentId;
      let lastAddedId = null;
      let sim = new ChessApp.ChessEngine(startEngineFen);

      while (cursor < tokens.length) {
        const tok = tokens[cursor];

        if (tok.type === 'var_end') {
          cursor++;
          return;
        }
        if (tok.type === 'result') {
          cursor++;
          continue;
        }
        if (tok.type === 'comment') {
          cursor++;
          const parsed = stripTagsAndExtractAnnotations(tok.value);
          const targetId = lastAddedId || currentParentId;
          const target = nodes[targetId];
          if (target) {
            if (parsed.text) {
              target.comment = target.comment ? `${target.comment} ${parsed.text}` : parsed.text;
            }
            if (parsed.arrows.length) target.arrows.push(...parsed.arrows);
            if (parsed.highlights.length) target.highlights.push(...parsed.highlights);
          }
          continue;
        }
        if (tok.type === 'nag') {
          cursor++;
          if (tok.value && lastAddedId && nodes[lastAddedId]) {
            nodes[lastAddedId].nag = tok.value;
          }
          continue;
        }
        if (tok.type === 'var_start') {
          cursor++;
          const branchTarget = nodes[lastAddedId || currentParentId];
          const branchParentId = branchTarget && branchTarget.parentId ? branchTarget.parentId : 'root';
          const branchFen = nodes[branchParentId].fen;
          parseSequence(branchParentId, branchFen);
          continue;
        }
        if (tok.type === 'san') {
          cursor++;
          const cleanSan = tok.value.replace(/[!?]+$/, '');
          const trailingNag = tok.value.match(/[!?]+$/);
          const turnBefore = sim.turn;
          const moveNumBefore = sim.fullMoves;
          const played = sim.makeMove(cleanSan);
          if (!played) {
            // Skip remaining moves in this broken variation so side-to-move never desyncs
            while (cursor < tokens.length && tokens[cursor].type !== 'var_end') {
              if (tokens[cursor].type === 'var_start') {
                let depth = 1;
                cursor++;
                while (cursor < tokens.length && depth > 0) {
                  if (tokens[cursor].type === 'var_start') depth++;
                  else if (tokens[cursor].type === 'var_end') depth--;
                  cursor++;
                }
              } else {
                cursor++;
              }
            }
            continue;
          }
          const nodeId = nextId();
          const parentNode = nodes[currentParentId];
          const nagVal = trailingNag ? trailingNag[0] : '';
          const newNode = {
            id: nodeId,
            parentId: currentParentId,
            ply: parentNode.ply + 1,
            san: played.san,
            nag: nagVal,
            isWarning: nagVal === '?' || nagVal === '??',
            from: played.from,
            to: played.to,
            fen: sim.getFEN(),
            turn: turnBefore,
            moveNumber: moveNumBefore,
            comment: '',
            arrows: [],
            highlights: [],
            children: []
          };

          nodes[nodeId] = newNode;
          parentNode.children.push(nodeId);
          lastAddedId = nodeId;
          currentParentId = nodeId;
        }
      }
    }

    parseSequence('root', rootNode.fen);

    const title =
      headers.ChapterName ||
      headers.Event ||
      (headers.White && headers.Black && headers.White !== '?'
        ? `${headers.White} vs ${headers.Black}`
        : `Chapter ${index + 1}`);

    const orientation =
      headers.Orientation && headers.Orientation.toLowerCase().startsWith('b') ? 'b' : 'w';

    return {
      id: `ch-${index + 1}`,
      title: title.trim(),
      startFen: rootNode.fen,
      orientation,
      intro: rootNode.comment || '',
      nodes
    };
  }

  function parsePgnToCourse(pgnText, meta = {}) {
    const games = splitPgnGames(pgnText);
    if (games.length === 0) {
      return { ok: false, error: 'No valid PGN chapters found.' };
    }

    const firstHeaders = parseHeadersAndBody(games[0]).headers;
    const chapters = games.map((g, idx) => parseChapterFromPgnGame(g, idx));
    const hasAnyMovesOrComments = chapters.some(
      (ch) => Object.keys(ch.nodes).length > 1 || ch.intro
    );

    if (!hasAnyMovesOrComments) {
      return { ok: false, error: 'Could not parse any legal moves or notes from PGN.' };
    }

    const title =
      meta.title ||
      firstHeaders.StudyName ||
      (chapters.length === 1 ? chapters[0].title : firstHeaders.Event) ||
      'Imported PGN Course';

    const author = meta.author || firstHeaders.Annotator || firstHeaders.White || 'PGN Study';

    return {
      ok: true,
      course: {
        id: `course-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        title: title === '?' ? 'Imported PGN Course' : title,
        author: author === '?' ? 'Community Study' : author,
        source: meta.source || 'PGN Import',
        builtin: false,
        chapters
      }
    };
  }

  function normalizeCourseJson(raw) {
    if (!raw || typeof raw !== 'object' || !Array.isArray(raw.chapters) || raw.chapters.length === 0) {
      return { ok: false, error: 'Invalid Course JSON: missing chapters array.' };
    }

    const chapters = raw.chapters.map((ch, idx) => {
      // Support both tree-node format and simple linear array format
      if (ch.nodes && typeof ch.nodes === 'object' && !Array.isArray(ch.nodes) && ch.nodes.root) {
        const sanitizedNodes = {};
        const validIds = new Set();
        const sanitizeId = (val) => String(val || '').replace(/[^A-Za-z0-9_-]/g, '');
        for (const rawKey of Object.keys(ch.nodes)) {
          const safeKey = sanitizeId(rawKey);
          if (!safeKey) continue;
          validIds.add(safeKey);
        }
        for (const rawKey of Object.keys(ch.nodes)) {
          const safeKey = sanitizeId(rawKey);
          const src = ch.nodes[rawKey];
          if (!safeKey || !src || typeof src !== 'object') continue;
          const nagStr = typeof src.nag === 'string' ? src.nag.slice(0, 4) : '';
          sanitizedNodes[safeKey] = {
            id: safeKey,
            parentId: src.parentId ? sanitizeId(src.parentId) || null : null,
            ply: Number.isFinite(Number(src.ply)) ? Math.max(0, Math.floor(Number(src.ply))) : 0,
            san: typeof src.san === 'string' ? src.san.slice(0, 20) : '',
            nag: nagStr,
            isWarning: Boolean(src.isWarning || nagStr === '?' || nagStr === '??'),
            from: typeof src.from === 'number' ? src.from : null,
            to: typeof src.to === 'number' ? src.to : null,
            fen: typeof src.fen === 'string' ? src.fen : ChessApp.DEFAULT_FEN,
            turn: src.turn === 'b' ? 'b' : 'w',
            moveNumber: Number.isFinite(Number(src.moveNumber)) ? Math.max(1, Math.floor(Number(src.moveNumber))) : 1,
            comment: typeof src.comment === 'string' ? src.comment : '',
            arrows: Array.isArray(src.arrows) ? src.arrows.filter((a) => a && typeof a.from === 'string' && typeof a.to === 'string') : [],
            highlights: Array.isArray(src.highlights) ? src.highlights.filter((h) => h && typeof h.sq === 'string') : [],
            children: Array.isArray(src.children)
              ? src.children.map(sanitizeId).filter((cid) => cid && validIds.has(cid))
              : []
          };
        }
        if (sanitizedNodes.root) {
          return {
            id: sanitizeId(ch.id) || `ch-${idx + 1}`,
            title: String(ch.title || `Chapter ${idx + 1}`),
            startFen: String(ch.startFen || sanitizedNodes.root.fen || ChessApp.DEFAULT_FEN),
            orientation: ch.orientation === 'b' ? 'b' : 'w',
            intro: String(ch.intro || sanitizedNodes.root.comment || ''),
            nodes: sanitizedNodes
          };
        }
      }

      // Linear nodes array -> convert to node map
      let startFen = ch.startFen || ChessApp.DEFAULT_FEN;
      let sim;
      try {
        sim = new ChessApp.ChessEngine(startFen);
      } catch (_) {
        startFen = ChessApp.DEFAULT_FEN;
        sim = new ChessApp.ChessEngine(startFen);
      }
      const nodes = {
        root: {
          id: 'root',
          parentId: null,
          ply: 0,
          san: '',
          from: null,
          to: null,
          fen: sim.getFEN(),
          turn: sim.turn,
          moveNumber: sim.fullMoves,
          comment: ch.intro || '',
          arrows: ch.arrows || [],
          highlights: ch.highlights || [],
          children: []
        }
      };

      let parentId = 'root';
      const linear = Array.isArray(ch.nodes) ? ch.nodes : Array.isArray(ch.moves) ? ch.moves : [];
      linear.forEach((item, mIdx) => {
        const sanStr = typeof item === 'string' ? item : item.san;
        if (!sanStr) return;
        const turnBefore = sim.turn;
        const moveNumBefore = sim.fullMoves;
        const played = sim.makeMove(sanStr);
        if (!played) return;
        const nodeId = `n${mIdx + 1}`;
        nodes[nodeId] = {
          id: nodeId,
          parentId,
          ply: mIdx + 1,
          san: played.san,
          nag: item.nag || '',
          from: played.from,
          to: played.to,
          fen: sim.getFEN(),
          turn: turnBefore,
          moveNumber: moveNumBefore,
          comment: item.comment || '',
          arrows: Array.isArray(item.arrows) ? item.arrows : [],
          highlights: Array.isArray(item.highlights) ? item.highlights : [],
          children: []
        };
        nodes[parentId].children.push(nodeId);
        parentId = nodeId;
      });

      return {
        id: ch.id || `ch-${idx + 1}`,
        title: ch.title || `Chapter ${idx + 1}`,
        startFen: nodes.root.fen,
        orientation: ch.orientation === 'b' ? 'b' : 'w',
        intro: ch.intro || '',
        nodes
      };
    });

    return {
      ok: true,
      course: {
        id: raw.id || `course-${Date.now()}`,
        title: raw.title || 'Imported Book Course',
        author: raw.author || 'Unknown Author',
        source: raw.source || 'Course JSON',
        builtin: !!raw.builtin,
        chapters
      }
    };
  }

  function loadUserCourses() {
    const store = ChessApp.AppStorage;
    if (store) {
      const raw = store.getJson(STORAGE_COURSES_KEY, []);
      return Array.isArray(raw) ? raw : [];
    }
    try {
      const raw = JSON.parse(localStorage.getItem(STORAGE_COURSES_KEY) || '[]');
      return Array.isArray(raw) ? raw : [];
    } catch (_) {
      return [];
    }
  }

  function saveUserCourses(courses) {
    const store = ChessApp.AppStorage;
    if (store) {
      store.setJson(STORAGE_COURSES_KEY, courses);
      return { ok: true };
    }
    try {
      localStorage.setItem(STORAGE_COURSES_KEY, JSON.stringify(courses));
      return { ok: true };
    } catch (err) {
      return { ok: false, error: 'Storage limit reached. Remove an old imported course first.' };
    }
  }

  let cachedBuiltins = null;

  function getBuiltinCourses() {
    if (cachedBuiltins) return cachedBuiltins;
    const list = [];
    if (Array.isArray(ChessApp.BUILTIN_COURSES)) {
      list.push(...ChessApp.BUILTIN_COURSES);
    }
    if (Array.isArray(ChessApp.BUILTIN_COURSE_PGNS)) {
      ChessApp.BUILTIN_COURSE_PGNS.forEach((item) => {
        const res = parsePgnToCourse(item.pgn, {
          title: item.title,
          author: item.author,
          source: item.source
        });
        if (res.ok) {
          res.course.id = item.id || res.course.id;
          res.course.builtin = true;
          list.push(res.course);
        }
      });
    }
    cachedBuiltins = list;
    return cachedBuiltins;
  }

  function getAllCourses() {
    const builtins = getBuiltinCourses();
    const userCourses = loadUserCourses();
    return builtins.concat(userCourses);
  }

  function addUserCourse(course) {
    const existing = loadUserCourses().filter((c) => c.id !== course.id);
    existing.unshift(course);
    return saveUserCourses(existing);
  }

  function deleteUserCourse(courseId) {
    const filtered = loadUserCourses().filter((c) => c.id !== courseId);
    saveUserCourses(filtered);
    // Clean up orphaned chapter progress entries for deleted course
    const prog = loadProgress();
    const prefix = `${courseId}::`;
    let changed = false;
    for (const key of Object.keys(prog)) {
      if (key.startsWith(prefix)) {
        delete prog[key];
        changed = true;
      }
    }
    if (changed) saveProgress(prog);
  }

  function loadProgress() {
    const store = ChessApp.AppStorage;
    if (store) {
      return store.getJson(STORAGE_PROGRESS_KEY, {}) || {};
    }
    try {
      return JSON.parse(localStorage.getItem(STORAGE_PROGRESS_KEY) || '{}') || {};
    } catch (_) {
      return {};
    }
  }

  function saveProgress(prog) {
    const store = ChessApp.AppStorage;
    if (store) {
      store.setJson(STORAGE_PROGRESS_KEY, prog);
      return;
    }
    try {
      localStorage.setItem(STORAGE_PROGRESS_KEY, JSON.stringify(prog));
    } catch (_) {}
  }

  function markChapterCompleted(courseId, chapterId) {
    const prog = loadProgress();
    prog[`${courseId}::${chapterId}`] = {
      completedAt: Date.now()
    };
    saveProgress(prog);
  }

  function isChapterCompleted(courseId, chapterId) {
    const prog = loadProgress();
    return !!prog[`${courseId}::${chapterId}`];
  }

  let _fetchAbort = null;
  function cancelFetch() {
    if (_fetchAbort) {
      try { _fetchAbort.abort(); } catch (_) {}
      _fetchAbort = null;
    }
  }

  function extractLichessStudyId(input) {
    const str = String(input || '').trim();
    const urlMatch = str.match(/(?:https?:\/\/)?(?:www\.)?lichess\.org\/study\/([A-Za-z0-9]{8})(?:[/?#]|$)/i);
    if (urlMatch) return urlMatch[1];
    if (/^[A-Za-z0-9]{8}$/.test(str)) return str;
    return null;
  }

  async function fetchLichessStudyPgn(studyIdOrUrl) {
    const studyId = extractLichessStudyId(studyIdOrUrl);
    if (!studyId) {
      return { ok: false, error: 'Enter a valid Lichess Study URL or 8-character Study ID.' };
    }
    cancelFetch();
    const abortCtrl = new AbortController();
    _fetchAbort = abortCtrl;
    const timeoutId = setTimeout(() => abortCtrl.abort(), 15000);
    try {
      const resp = await fetch(`https://lichess.org/api/study/${studyId}.pgn`, { signal: abortCtrl.signal });
      if (!resp.ok) {
        return { ok: false, error: `Lichess returned ${resp.status} (study may be private or not found).` };
      }
      const pgn = await resp.text();
      return parsePgnToCourse(pgn, { source: `Lichess Study (${studyId})` });
    } catch (err) {
      if (err && err.name === 'AbortError') {
        return { ok: false, error: 'Fetch timed out or was cancelled.' };
      }
      return { ok: false, error: 'Network error fetching Lichess Study. You can also download the PGN and paste it below.' };
    } finally {
      clearTimeout(timeoutId);
      if (_fetchAbort === abortCtrl) _fetchAbort = null;
    }
  }

  ChessApp.CourseManager = {
    parsePgnToCourse,
    normalizeCourseJson,
    getAllCourses,
    addUserCourse,
    deleteUserCourse,
    markChapterCompleted,
    isChapterCompleted,
    fetchLichessStudyPgn,
    cancelFetch,
    extractLichessStudyId
  };
})(window);
