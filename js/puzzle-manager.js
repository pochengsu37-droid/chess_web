/**
 * Chess Training Studio • Endless Tactical Puzzle Manager
 * Reads ChessApp.PUZZLES_CATALOG dynamically so puzzles-data.js can be lazy-loaded.
 */
(function (global) {
  'use strict';

  const ChessApp = (global.ChessApp = global.ChessApp || {});

  const DIFFICULTIES = ['easy', 'medium', 'hard', 'master'];

  const DIFFICULTY_META = {
    easy: { label: 'Easy', range: '800–1150', desc: 'Mate in 1 & basic forks' },
    medium: { label: 'Medium', range: '1150–1550', desc: 'Mate in 2, pins & skewers' },
    hard: { label: 'Hard', range: '1550–1950', desc: 'Sacrifices & multi-move tactics' },
    master: { label: 'Master', range: '1950+', desc: 'Deep combinations & studies' },
    adaptive: { label: 'Adaptive', range: 'Auto', desc: 'Matches your puzzle rating' }
  };

  function getCatalog() {
    return Array.isArray(ChessApp.PUZZLES_CATALOG) ? ChessApp.PUZZLES_CATALOG : [];
  }

  function shuffleArray(arr) {
    const copy = arr.slice();
    for (let i = copy.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      const tmp = copy[i];
      copy[i] = copy[j];
      copy[j] = tmp;
    }
    return copy;
  }

  function canMirrorHorizontally(fen) {
    const parts = String(fen || '').split(' ');
    if (parts.length < 4) return false;
    return parts[2] === '-' && parts[3] === '-';
  }

  function mirrorFileChar(ch) {
    const files = 'abcdefgh';
    const idx = files.indexOf(ch);
    return idx >= 0 ? files[7 - idx] : ch;
  }

  function mirrorUciMove(uci) {
    if (!uci || uci.length < 4) return uci;
    const f1 = mirrorFileChar(uci[0]);
    const r1 = uci[1];
    const f2 = mirrorFileChar(uci[2]);
    const r2 = uci[3];
    const promo = uci.length > 4 ? uci[4] : '';
    return `${f1}${r1}${f2}${r2}${promo}`;
  }

  function mirrorRankFen(rankStr) {
    return rankStr.split('').reverse().join('');
  }

  function mirrorPuzzleHorizontally(puzzle) {
    if (!canMirrorHorizontally(puzzle.fen)) return puzzle;
    const parts = puzzle.fen.split(' ');
    parts[0] = parts[0].split('/').map(mirrorRankFen).join('/');
    return {
      ...puzzle,
      id: `${puzzle.id}-m`,
      fen: parts.join(' '),
      setup: puzzle.setup ? mirrorUciMove(puzzle.setup) : null,
      moves: puzzle.moves.map(mirrorUciMove)
    };
  }

  class EndlessPuzzleManager {
    constructor() {
      this.queues = new Map();
      this.lastPuzzleId = null;
    }

    getAvailableThemes() {
      const set = new Set();
      for (const p of getCatalog()) {
        if (Array.isArray(p.themes)) {
          for (const t of p.themes) set.add(t);
        }
      }
      return Array.from(set).sort();
    }

    getPool(difficulty, playerRating = 1200, theme = 'all', missedIds = []) {
      const PUZZLES = getCatalog();
      if (theme === 'missed') {
        const cleanIds = new Set(missedIds.map((id) => id.replace(/-m$/, '')));
        return PUZZLES.filter((p) => cleanIds.has(p.id));
      }

      let pool;
      if (difficulty === 'adaptive') {
        if (playerRating < 1150) pool = PUZZLES.filter((p) => p.difficulty === 'easy');
        else if (playerRating < 1550) pool = PUZZLES.filter((p) => p.difficulty === 'medium');
        else if (playerRating < 1950) pool = PUZZLES.filter((p) => p.difficulty === 'hard');
        else pool = PUZZLES.filter((p) => p.difficulty === 'master');
      } else if (DIFFICULTIES.includes(difficulty)) {
        pool = PUZZLES.filter((p) => p.difficulty === difficulty);
      } else {
        pool = PUZZLES;
      }

      if (theme && theme !== 'all') {
        const themed = pool.filter((p) => Array.isArray(p.themes) && p.themes.includes(theme));
        if (themed.length > 0) return themed;
        const anyDiffThemed = PUZZLES.filter(
          (p) => Array.isArray(p.themes) && p.themes.includes(theme)
        );
        if (anyDiffThemed.length > 0) return anyDiffThemed;
      }

      return pool;
    }

    nextPuzzle(difficulty = 'easy', playerRating = 1200, theme = 'all', missedIds = []) {
      const basePool = this.getPool(difficulty, playerRating, theme, missedIds);
      if (basePool.length === 0) return null;

      const diffKey =
        difficulty === 'adaptive'
          ? `adaptive-${playerRating < 1150 ? 'e' : playerRating < 1550 ? 'm' : playerRating < 1950 ? 'h' : 'x'}`
          : difficulty;
      const key = `${diffKey}:${theme}`;

      let queue = this.queues.get(key);
      if (!queue || queue.length === 0) {
        queue = shuffleArray(basePool);
        if (queue.length > 1 && queue[0].id === this.lastPuzzleId) {
          const first = queue.shift();
          queue.push(first);
        }
        this.queues.set(key, queue);
      }

      const raw = queue.shift();
      this.lastPuzzleId = raw.id;

      if (Math.random() < 0.4 && canMirrorHorizontally(raw.fen)) {
        return mirrorPuzzleHorizontally(raw);
      }
      return { ...raw, moves: raw.moves.slice() };
    }

    nextRushPuzzle(rushScore = 0) {
      let diff = 'easy';
      if (rushScore >= 15) diff = 'master';
      else if (rushScore >= 9) diff = 'hard';
      else if (rushScore >= 4) diff = 'medium';
      return this.nextPuzzle(diff, 1200, 'all', []);
    }
  }

  ChessApp.PUZZLE_DIFFICULTIES = DIFFICULTY_META;
  ChessApp.EndlessPuzzleManager = EndlessPuzzleManager;
})(window);
