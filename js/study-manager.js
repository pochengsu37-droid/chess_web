/**
 * Chess Training Studio — Lichess-style Study Mode Manager
 * Manages editable Studies, Chapters, branching Move Trees (mainlines & variations),
 * move glyphs (NAGs), text comments, board arrows ([%cal]) & square highlights ([%csl]),
 * PGN import/export, Lichess public study import, and localStorage persistence.
 */
(function (global) {
  'use strict';

  const ChessApp = (global.ChessApp = global.ChessApp || {});

  const STORAGE_STUDIES_KEY = 'chess_user_studies_v1';
  const STORAGE_ACTIVE_STUDY_KEY = 'chess_active_study_id_v1';
  const STORAGE_ACTIVE_CHAPTER_KEY = 'chess_active_chapter_id_v1';

  const CAL_COLOR_TO_KEY = {
    G: 'green',
    R: 'red',
    B: 'blue',
    Y: 'amber'
  };

  const KEY_TO_CAL_COLOR = {
    green: 'G',
    red: 'R',
    blue: 'B',
    amber: 'Y'
  };

  const NAG_CODE_TO_SYMBOL = {
    $1: '!',
    $2: '?',
    $3: '!!',
    $4: '??',
    $5: '!?',
    $6: '?!'
  };

  const SYMBOL_TO_NAG_CODE = {
    '!': '$1',
    '?': '$2',
    '!!': '$3',
    '??': '$4',
    '!?': '$5',
    '?!': '$6'
  };

  function uid(prefix = 'id') {
    return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
  }

  function stripTagsAndExtractAnnotations(rawComment) {
    if (!rawComment) return { text: '', arrows: [], highlights: [] };
    const arrows = [];
    const highlights = [];

    let cleaned = rawComment.replace(/\[%cal\s+([^\]]+)\]/gi, (_, list) => {
      list.split(',').forEach((tok) => {
        const t = tok.trim();
        if (t.length >= 5) {
          const color = CAL_COLOR_TO_KEY[t[0].toUpperCase()] || 'green';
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
          const color = CAL_COLOR_TO_KEY[t[0].toUpperCase()] || 'green';
          const sq = t.slice(1, 3).toLowerCase();
          if (/^[a-h][1-8]$/.test(sq)) {
            highlights.push({ sq, color });
          }
        }
      });
      return '';
    });

    cleaned = cleaned.replace(/\[%[a-z]+\s+[^\]]*\]/gi, '');
    cleaned = cleaned.replace(/\s+/g, ' ').trim();
    return { text: cleaned, arrows, highlights };
  }

  function createRootNode(startFen) {
    return {
      id: uid('n'),
      san: null,
      uci: null,
      fen: startFen || ChessApp.DEFAULT_FEN,
      ply: 0,
      color: null,
      moveNumber: 1,
      nag: '',
      comment: '',
      arrows: [],
      highlights: [],
      children: [],
      parent: null
    };
  }

  function attachParentLinks(node, parent = null) {
    if (!node) return;
    node.parent = parent;
    if (!Array.isArray(node.children)) node.children = [];
    if (!Array.isArray(node.arrows)) node.arrows = [];
    if (!Array.isArray(node.highlights)) node.highlights = [];
    if (typeof node.comment !== 'string') node.comment = '';
    if (typeof node.nag !== 'string') node.nag = '';
    for (let i = 0; i < node.children.length; i++) {
      attachParentLinks(node.children[i], node);
    }
  }

  function stripParentLinks(node) {
    if (!node) return null;
    return {
      id: node.id,
      san: node.san,
      uci: node.uci,
      fen: node.fen,
      ply: node.ply,
      color: node.color,
      moveNumber: node.moveNumber,
      nag: node.nag || '',
      comment: node.comment || '',
      arrows: Array.isArray(node.arrows) ? node.arrows.map((a) => ({ ...a })) : [],
      highlights: Array.isArray(node.highlights) ? node.highlights.map((h) => ({ ...h })) : [],
      children: Array.isArray(node.children) ? node.children.map(stripParentLinks) : []
    };
  }

  function tokenizePgnBody(body) {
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
        const end = body.indexOf('}', i + 1);
        const text = end === -1 ? body.slice(i + 1) : body.slice(i + 1, end);
        tokens.push({ type: 'comment', value: text });
        i = end === -1 ? len : end + 1;
        continue;
      }
      if (ch === ';') {
        const end = body.indexOf('\n', i + 1);
        const text = end === -1 ? body.slice(i + 1) : body.slice(i + 1, end);
        tokens.push({ type: 'comment', value: text.trim() });
        i = end === -1 ? len : end + 1;
        continue;
      }
      if (ch === '(') {
        tokens.push({ type: 'open' });
        i++;
        continue;
      }
      if (ch === ')') {
        tokens.push({ type: 'close' });
        i++;
        continue;
      }
      let j = i;
      while (j < len && !/[\s{}();]/.test(body[j])) {
        j++;
      }
      const word = body.slice(i, j);
      i = j;

      if (/^(1-0|0-1|1\/2-1\/2|\*)$/.test(word)) {
        tokens.push({ type: 'result', value: word });
      } else if (/^\$\d+$/.test(word)) {
        tokens.push({ type: 'nag', value: word });
      } else if (/^\d+\.+$/.test(word)) {
        // Move number token, skip
      } else {
        const cleanedWord = word.replace(/^\d+\.+/, '');
        if (cleanedWord) {
          tokens.push({ type: 'san', value: cleanedWord });
        }
      }
    }

    return tokens;
  }

  function splitMultiPgn(pgnText) {
    const normalized = String(pgnText || '').replace(/\r\n/g, '\n').trim();
    if (!normalized) return [];
    const lines = normalized.split('\n');
    const games = [];
    let current = [];
    let seenMovesInCurrent = false;

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const trimmed = line.trim();
      const isTag = /^\[[A-Za-z0-9_]+\s+".*"\]$/.test(trimmed);

      if (isTag && seenMovesInCurrent) {
        const joined = current.join('\n').trim();
        if (joined) games.push(joined);
        current = [line];
        seenMovesInCurrent = false;
      } else {
        current.push(line);
        if (!isTag && trimmed !== '') {
          seenMovesInCurrent = true;
        }
      }
    }
    const last = current.join('\n').trim();
    if (last) games.push(last);
    return games;
  }

  function parseSingleChapterPgn(rawPgn, index = 0) {
    const headers = {};
    const lines = rawPgn.split('\n');
    const bodyLines = [];

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i].trim();
      const match = line.match(/^\[([A-Za-z0-9_]+)\s+"(.*)"\]$/);
      if (match && bodyLines.length === 0) {
        headers[match[1]] = match[2].replace(/\\"/g, '"');
      } else {
        bodyLines.push(lines[i]);
      }
    }

    const startFen = headers.FEN || ChessApp.DEFAULT_FEN;
    let orientation = 'w';
    if (headers.Orientation && headers.Orientation.toLowerCase() === 'black') {
      orientation = 'b';
    } else if (headers.White && headers.Black && headers.Orientation === undefined) {
      orientation = 'w';
    }

    let name = headers.ChapterName || headers.Event || `Chapter ${index + 1}`;
    if (headers.StudyName && headers.ChapterName) {
      name = headers.ChapterName;
    }

    let safeStartFen = startFen;
    let tempEngine;
    try {
      tempEngine = new ChessApp.ChessEngine(startFen);
    } catch (_) {
      safeStartFen = ChessApp.DEFAULT_FEN;
      tempEngine = new ChessApp.ChessEngine(safeStartFen);
    }

    const root = createRootNode(safeStartFen);
    const tokens = tokenizePgnBody(bodyLines.join('\n'));

    function parseSequence(parentNode, startIdx) {
      let currentNode = parentNode;
      let idx = startIdx;
      let lastAddedNode = null;
      let pendingPreComment = null;

      while (idx < tokens.length) {
        const tok = tokens[idx];
        if (tok.type === 'close') {
          return idx + 1;
        }
        if (tok.type === 'result') {
          idx++;
          continue;
        }
        if (tok.type === 'comment') {
          const parsed = stripTagsAndExtractAnnotations(tok.value);
          if (!lastAddedNode && startIdx > 0) {
            // Comment before first move of a variation -> attach to that variation's first move
            if (!pendingPreComment) pendingPreComment = { text: '', arrows: [], highlights: [] };
            if (parsed.text) {
              pendingPreComment.text = pendingPreComment.text
                ? `${pendingPreComment.text}\n${parsed.text}`
                : parsed.text;
            }
            if (parsed.arrows.length) pendingPreComment.arrows.push(...parsed.arrows);
            if (parsed.highlights.length) pendingPreComment.highlights.push(...parsed.highlights);
          } else {
            const target = lastAddedNode || currentNode;
            if (parsed.text) {
              target.comment = target.comment ? `${target.comment}\n${parsed.text}` : parsed.text;
            }
            if (parsed.arrows.length) target.arrows.push(...parsed.arrows);
            if (parsed.highlights.length) target.highlights.push(...parsed.highlights);
          }
          idx++;
          continue;
        }
        if (tok.type === 'nag') {
          const target = lastAddedNode || currentNode;
          if (NAG_CODE_TO_SYMBOL[tok.value] && !target.nag) {
            target.nag = NAG_CODE_TO_SYMBOL[tok.value];
          }
          idx++;
          continue;
        }
        if (tok.type === 'open') {
          const varParent = currentNode.parent || parentNode;
          idx = parseSequence(varParent, idx + 1);
          continue;
        }
        if (tok.type === 'san') {
          let sanStr = tok.value;
          let inlineNag = '';
          const nagSuffix = sanStr.match(/(\!\!|\?\?|\!\?|\?\!|\!|\?)$/);
          if (nagSuffix) {
            inlineNag = nagSuffix[1];
            sanStr = sanStr.slice(0, -inlineNag.length);
          }

          tempEngine.loadFEN(currentNode.fen);
          const moveNumberBefore = tempEngine.fullMoves;
          const played = tempEngine.makeMove(sanStr);
          if (!played) {
            idx++;
            continue;
          }

          const existing = currentNode.children.find((c) => c.uci === played.uci);
          if (existing) {
            currentNode = existing;
            lastAddedNode = existing;
          } else {
            const nextFen = tempEngine.getFEN();
            const newNode = {
              id: uid('n'),
              san: played.san,
              uci: played.uci,
              fen: nextFen,
              ply: currentNode.ply + 1,
              color: played.color,
              moveNumber: typeof played.moveNumber === 'number' ? played.moveNumber : moveNumberBefore,
              nag: inlineNag,
              comment: '',
              arrows: [],
              highlights: [],
              children: [],
              parent: currentNode
            };
            currentNode.children.push(newNode);
            currentNode = newNode;
            lastAddedNode = newNode;
          }
          if (pendingPreComment) {
            if (pendingPreComment.text) {
              lastAddedNode.comment = lastAddedNode.comment
                ? `${pendingPreComment.text}\n${lastAddedNode.comment}`
                : pendingPreComment.text;
            }
            if (pendingPreComment.arrows.length) lastAddedNode.arrows.push(...pendingPreComment.arrows);
            if (pendingPreComment.highlights.length) lastAddedNode.highlights.push(...pendingPreComment.highlights);
            pendingPreComment = null;
          }
          idx++;
        }
      }
      return idx;
    }

    parseSequence(root, 0);

    return {
      id: uid('ch'),
      name,
      orientation,
      startFen: safeStartFen,
      root
    };
  }

  function serializeAnnotations(node) {
    const parts = [];
    if (node.comment && node.comment.trim()) {
      parts.push(node.comment.trim());
    }
    if (Array.isArray(node.arrows) && node.arrows.length > 0) {
      const calTokens = node.arrows.map((a) => `${KEY_TO_CAL_COLOR[a.color] || 'G'}${a.from}${a.to}`);
      parts.push(`[%cal ${calTokens.join(',')}]`);
    }
    if (Array.isArray(node.highlights) && node.highlights.length > 0) {
      const cslTokens = node.highlights.map((h) => `${KEY_TO_CAL_COLOR[h.color] || 'G'}${h.sq}`);
      parts.push(`[%csl ${cslTokens.join(',')}]`);
    }
    return parts.length > 0 ? `{ ${parts.join(' ')} }` : '';
  }

  function serializeSequence(node, forceMoveNumber = false) {
    if (!node || !node.children || node.children.length === 0) return '';
    const tokens = [];
    let currParent = node;
    let needMoveNum = forceMoveNumber;

    while (currParent && currParent.children && currParent.children.length > 0) {
      const mainChild = currParent.children[0];
      const siblings = currParent.children.slice(1);

      if (mainChild.color === 'w') {
        tokens.push(`${mainChild.moveNumber}.`);
      } else if (needMoveNum || currParent === node) {
        tokens.push(`${mainChild.moveNumber}...`);
      }

      const nagCode = mainChild.nag && SYMBOL_TO_NAG_CODE[mainChild.nag] ? ` ${SYMBOL_TO_NAG_CODE[mainChild.nag]}` : '';
      tokens.push(`${mainChild.san}${nagCode}`);

      const commentStr = serializeAnnotations(mainChild);
      if (commentStr) {
        tokens.push(commentStr);
      }

      let hadVariation = false;
      for (let i = 0; i < siblings.length; i++) {
        hadVariation = true;
        const sib = siblings[i];
        const sibParts = [];
        if (sib.color === 'w') {
          sibParts.push(`${sib.moveNumber}.`);
        } else {
          sibParts.push(`${sib.moveNumber}...`);
        }
        const sibNag = sib.nag && SYMBOL_TO_NAG_CODE[sib.nag] ? ` ${SYMBOL_TO_NAG_CODE[sib.nag]}` : '';
        sibParts.push(`${sib.san}${sibNag}`);
        const sibComment = serializeAnnotations(sib);
        if (sibComment) sibParts.push(sibComment);
        const sibRest = serializeSequence(sib, false);
        if (sibRest) sibParts.push(sibRest);
        tokens.push(`(${sibParts.join(' ')})`);
      }

      needMoveNum = hadVariation || mainChild.color === 'b';
      currParent = mainChild;
    }

    return tokens.join(' ');
  }

  class StudyManager {
    constructor() {
      this.studies = [];
      this.activeStudyId = null;
      this.activeChapterId = null;
      this._load();
    }

    _load() {
      try {
        const store = ChessApp.AppStorage;
        const raw = store
          ? store.getItem(STORAGE_STUDIES_KEY)
          : (global.localStorage ? global.localStorage.getItem(STORAGE_STUDIES_KEY) : null);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed)) {
            this.studies = parsed.map((s) => ({
              ...s,
              chapters: (s.chapters || []).map((ch) => {
                const root = ch.root || createRootNode(ch.startFen);
                attachParentLinks(root, null);
                return {
                  id: ch.id || uid('ch'),
                  name: ch.name || 'Chapter',
                  orientation: ch.orientation === 'b' ? 'b' : 'w',
                  startFen: ch.startFen || ChessApp.DEFAULT_FEN,
                  root
                };
              })
            }));
          }
        }
      } catch (_) {
        this.studies = [];
      }

      if (this.studies.length === 0) {
        const starter = this._buildDefaultStudy();
        this.studies.push(starter);
        this.activeStudyId = starter.id;
        this.activeChapterId = starter.chapters[0].id;
        this._save();
        return;
      }

      let savedStudyId = null;
      let savedChapterId = null;
      try {
        savedStudyId = localStorage.getItem(STORAGE_ACTIVE_STUDY_KEY);
        savedChapterId = localStorage.getItem(STORAGE_ACTIVE_CHAPTER_KEY);
      } catch (_) {}
      this.activeStudyId = this.studies.some((s) => s.id === savedStudyId)
        ? savedStudyId
        : this.studies[0].id;

      const activeStudy = this.getActiveStudy();
      if (activeStudy && activeStudy.chapters.length > 0) {
        this.activeChapterId = activeStudy.chapters.some((c) => c.id === savedChapterId)
          ? savedChapterId
          : activeStudy.chapters[0].id;
      } else {
        this.activeChapterId = null;
      }
    }

    _buildDefaultStudy() {
      const root = createRootNode(ChessApp.DEFAULT_FEN);
      root.comment = 'Welcome to Study Mode! Play moves on the board to build lines, right-click to draw arrows/highlights, and add comments or glyphs.';
      return {
        id: uid('st'),
        title: 'My First Study',
        createdAt: Date.now(),
        updatedAt: Date.now(),
        chapters: [
          {
            id: uid('ch'),
            name: 'Chapter 1: Opening Prep',
            orientation: 'w',
            startFen: ChessApp.DEFAULT_FEN,
            root
          }
        ]
      };
    }

    _save() {
      try {
        const serializable = this.studies.map((s) => ({
          id: s.id,
          title: s.title,
          createdAt: s.createdAt,
          updatedAt: s.updatedAt,
          chapters: s.chapters.map((ch) => ({
            id: ch.id,
            name: ch.name,
            orientation: ch.orientation,
            startFen: ch.startFen,
            root: stripParentLinks(ch.root)
          }))
        }));
        const store = ChessApp.AppStorage;
        if (store) {
          store.setJson(STORAGE_STUDIES_KEY, serializable);
          if (this.activeStudyId) store.setItem(STORAGE_ACTIVE_STUDY_KEY, this.activeStudyId);
          if (this.activeChapterId) store.setItem(STORAGE_ACTIVE_CHAPTER_KEY, this.activeChapterId);
        } else if (global.localStorage) {
          global.localStorage.setItem(STORAGE_STUDIES_KEY, JSON.stringify(serializable));
          if (this.activeStudyId) global.localStorage.setItem(STORAGE_ACTIVE_STUDY_KEY, this.activeStudyId);
          if (this.activeChapterId) global.localStorage.setItem(STORAGE_ACTIVE_CHAPTER_KEY, this.activeChapterId);
        }
        return true;
      } catch (err) {
        if (typeof this.onSaveError === 'function') {
          try { this.onSaveError(err); } catch (_) {}
        }
        return false;
      }
    }

    getStudies() {
      return this.studies;
    }

    getActiveStudy() {
      return this.studies.find((s) => s.id === this.activeStudyId) || this.studies[0] || null;
    }

    getActiveChapter() {
      const study = this.getActiveStudy();
      if (!study || !study.chapters.length) return null;
      return study.chapters.find((c) => c.id === this.activeChapterId) || study.chapters[0];
    }

    setActiveStudy(studyId) {
      const study = this.studies.find((s) => s.id === studyId);
      if (!study) return null;
      this.activeStudyId = study.id;
      this.activeChapterId = study.chapters[0] ? study.chapters[0].id : null;
      this._save();
      return study;
    }

    setActiveChapter(chapterId) {
      const study = this.getActiveStudy();
      if (!study) return null;
      const ch = study.chapters.find((c) => c.id === chapterId);
      if (!ch) return null;
      this.activeChapterId = ch.id;
      this._save();
      return ch;
    }

    createStudy(title = 'Untitled Study', firstChapterName = 'Chapter 1', startFen = ChessApp.DEFAULT_FEN, orientation = 'w') {
      const root = createRootNode(startFen);
      const study = {
        id: uid('st'),
        title: (title || 'Untitled Study').trim(),
        createdAt: Date.now(),
        updatedAt: Date.now(),
        chapters: [
          {
            id: uid('ch'),
            name: firstChapterName || 'Chapter 1',
            orientation: orientation === 'b' ? 'b' : 'w',
            startFen: startFen || ChessApp.DEFAULT_FEN,
            root
          }
        ]
      };
      this.studies.unshift(study);
      this.activeStudyId = study.id;
      this.activeChapterId = study.chapters[0].id;
      this._save();
      return study;
    }

    renameStudy(studyId, newTitle) {
      const study = this.studies.find((s) => s.id === studyId);
      if (!study || !newTitle || !newTitle.trim()) return false;
      study.title = newTitle.trim();
      study.updatedAt = Date.now();
      this._save();
      return true;
    }

    deleteStudy(studyId) {
      const idx = this.studies.findIndex((s) => s.id === studyId);
      if (idx === -1) return false;
      this.studies.splice(idx, 1);
      if (this.studies.length === 0) {
        const starter = this._buildDefaultStudy();
        this.studies.push(starter);
      }
      if (this.activeStudyId === studyId) {
        this.activeStudyId = this.studies[0].id;
        this.activeChapterId = this.studies[0].chapters[0] ? this.studies[0].chapters[0].id : null;
      }
      this._save();
      return true;
    }

    addChapter(name, startFen = ChessApp.DEFAULT_FEN, orientation = 'w') {
      const study = this.getActiveStudy();
      if (!study) return null;
      const num = study.chapters.length + 1;
      const root = createRootNode(startFen || ChessApp.DEFAULT_FEN);
      const ch = {
        id: uid('ch'),
        name: (name && name.trim()) || `Chapter ${num}`,
        orientation: orientation === 'b' ? 'b' : 'w',
        startFen: startFen || ChessApp.DEFAULT_FEN,
        root
      };
      study.chapters.push(ch);
      study.updatedAt = Date.now();
      this.activeChapterId = ch.id;
      this._save();
      return ch;
    }

    updateChapter(chapterId, updates) {
      const study = this.getActiveStudy();
      if (!study) return null;
      const ch = study.chapters.find((c) => c.id === chapterId);
      if (!ch) return null;
      if (typeof updates.name === 'string' && updates.name.trim()) {
        ch.name = updates.name.trim();
      }
      if (updates.orientation === 'w' || updates.orientation === 'b') {
        ch.orientation = updates.orientation;
      }
      study.updatedAt = Date.now();
      this._save();
      return ch;
    }

    deleteChapter(chapterId) {
      const study = this.getActiveStudy();
      if (!study || study.chapters.length <= 1) return false;
      const idx = study.chapters.findIndex((c) => c.id === chapterId);
      if (idx === -1) return false;
      study.chapters.splice(idx, 1);
      if (this.activeChapterId === chapterId) {
        const nextIdx = Math.min(idx, study.chapters.length - 1);
        this.activeChapterId = study.chapters[nextIdx].id;
      }
      study.updatedAt = Date.now();
      this._save();
      return true;
    }

    addOrGoToMove(parentNode, playedMove, nextFen) {
      if (!parentNode || !playedMove) return null;
      const existing = parentNode.children.find((c) => c.uci === playedMove.uci);
      if (existing) {
        return { node: existing, created: false };
      }
      const computedMoveNum =
        typeof playedMove.moveNumber === 'number'
          ? playedMove.moveNumber
          : Math.floor((parentNode.ply || 0) / 2) + 1;
      const newNode = {
        id: uid('n'),
        san: playedMove.san,
        uci: playedMove.uci,
        fen: nextFen,
        ply: parentNode.ply + 1,
        color: playedMove.color,
        moveNumber: computedMoveNum,
        nag: '',
        comment: '',
        arrows: [],
        highlights: [],
        children: [],
        parent: parentNode
      };
      parentNode.children.push(newNode);
      const study = this.getActiveStudy();
      if (study) study.updatedAt = Date.now();
      this._save();
      return { node: newNode, created: true };
    }

    promoteVariation(node) {
      if (!node || !node.parent) return false;
      const siblings = node.parent.children;
      const idx = siblings.indexOf(node);
      if (idx <= 0) return false;
      siblings.splice(idx, 1);
      siblings.unshift(node);
      const study = this.getActiveStudy();
      if (study) study.updatedAt = Date.now();
      this._save();
      return true;
    }

    deleteVariationFromHere(node) {
      if (!node || !node.parent) return null;
      const parent = node.parent;
      const idx = parent.children.indexOf(node);
      if (idx === -1) return null;
      parent.children.splice(idx, 1);
      const study = this.getActiveStudy();
      if (study) study.updatedAt = Date.now();
      this._save();
      return parent;
    }

    setNodeComment(node, commentText) {
      if (!node) return;
      node.comment = typeof commentText === 'string' ? commentText : '';
      const study = this.getActiveStudy();
      if (study) study.updatedAt = Date.now();
      this._save();
    }

    setNodeNag(node, nagSymbol) {
      if (!node) return;
      node.nag = node.nag === nagSymbol ? '' : (nagSymbol || '');
      const study = this.getActiveStudy();
      if (study) study.updatedAt = Date.now();
      this._save();
    }

    setNodeAnnotations(node, arrows, highlights) {
      if (!node) return;
      node.arrows = Array.isArray(arrows) ? arrows.map((a) => ({ ...a })) : [];
      node.highlights = Array.isArray(highlights) ? highlights.map((h) => ({ ...h })) : [];
      const study = this.getActiveStudy();
      if (study) study.updatedAt = Date.now();
      this._save();
    }

    getMainlineEnd(node) {
      let curr = node;
      while (curr && curr.children && curr.children.length > 0) {
        curr = curr.children[0];
      }
      return curr;
    }

    exportChapterPgn(chapter, studyTitle = 'Study') {
      if (!chapter) return '';
      const escTag = (v) => String(v || '').replace(/[\r\n]+/g, ' ').replace(/\\/g, '\\\\').replace(/"/g, '\\"');
      const headers = [
        `[Event "${escTag(studyTitle)}: ${escTag(chapter.name)}"]`,
        `[Site "Chess Training Studio"]`,
        `[StudyName "${escTag(studyTitle)}"]`,
        `[ChapterName "${escTag(chapter.name)}"]`,
        `[Orientation "${chapter.orientation === 'b' ? 'black' : 'white'}"]`
      ];
      if (chapter.startFen && chapter.startFen !== ChessApp.DEFAULT_FEN) {
        headers.push(`[FEN "${escTag(chapter.startFen)}"]`);
        headers.push(`[SetUp "1"]`);
      }

      const bodyParts = [];
      const rootNote = serializeAnnotations(chapter.root);
      if (rootNote) bodyParts.push(rootNote);
      const seq = serializeSequence(chapter.root, true);
      if (seq) bodyParts.push(seq);
      bodyParts.push('*');

      return `${headers.join('\n')}\n\n${bodyParts.join(' ')}`;
    }

    exportStudyPgn(study) {
      if (!study || !study.chapters) return '';
      return study.chapters.map((ch) => this.exportChapterPgn(ch, study.title)).join('\n\n');
    }

    importPgnAsStudy(pgnText, fallbackTitle = 'Imported Study') {
      const chunks = splitMultiPgn(pgnText);
      if (chunks.length === 0) {
        throw new Error('No valid PGN chapters found.');
      }
      const chapters = chunks.map((chunk, i) => parseSingleChapterPgn(chunk, i));
      const firstHeadersMatch = chunks[0].match(/\[StudyName\s+"(.*)"\]/);
      const title = (firstHeadersMatch && firstHeadersMatch[1]) || fallbackTitle || 'Imported Study';
      const study = {
        id: uid('st'),
        title: title.trim(),
        createdAt: Date.now(),
        updatedAt: Date.now(),
        chapters
      };
      this.studies.unshift(study);
      this.activeStudyId = study.id;
      this.activeChapterId = study.chapters[0].id;
      this._save();
      return study;
    }

    cancelFetch() {
      if (this._fetchAbort) {
        try { this._fetchAbort.abort(); } catch (_) {}
        this._fetchAbort = null;
      }
    }

    async fetchLichessStudy(urlOrId) {
      const raw = String(urlOrId || '').trim();
      let studyId = null;
      const urlMatch = raw.match(/(?:https?:\/\/)?(?:www\.)?lichess\.org\/study\/([A-Za-z0-9]{8})(?:[/?#]|$)/i);
      if (urlMatch) studyId = urlMatch[1];
      else if (/^[A-Za-z0-9]{8}$/.test(raw)) studyId = raw;
      if (!studyId) {
        throw new Error('Enter a valid Lichess study URL or 8-character ID.');
      }
      this.cancelFetch();
      const abortCtrl = new AbortController();
      this._fetchAbort = abortCtrl;
      const timeoutId = setTimeout(() => abortCtrl.abort(), 15000);
      try {
        const url = `https://lichess.org/api/study/${studyId}.pgn?clocks=false&comments=true&variations=true`;
        const res = await fetch(url, { signal: abortCtrl.signal });
        if (!res.ok) {
          throw new Error(`Lichess returned HTTP ${res.status}. Make sure the study is public.`);
        }
        const pgnText = await res.text();
        return this.importPgnAsStudy(pgnText, `Lichess Study (${studyId})`);
      } catch (err) {
        if (err && err.name === 'AbortError') {
          throw new Error('Lichess study fetch timed out or was cancelled.');
        }
        throw err;
      } finally {
        clearTimeout(timeoutId);
        if (this._fetchAbort === abortCtrl) this._fetchAbort = null;
      }
    }
  }

  ChessApp.StudyManager = StudyManager;
})(window);
