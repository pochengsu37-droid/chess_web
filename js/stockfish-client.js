/**
 * Stockfish 17.1 Lite NNUE Web Worker UCI Controller
 * Manages non-blocking WebAssembly NNUE Stockfish worker with a race-free
 * 5-state UCI queue supporting:
 *  - Play vs. Stockfish Levels 1 to 8 (calibrated Skill Level, depth & movetime)
 *  - Full-strength Live Position Analysis (Evaluation Bar, Best Move & MultiPV lines)
 */
(function (global) {
  'use strict';

  const ChessApp = (global.ChessApp = global.ChessApp || {});

  // Calibrated Stockfish Levels 1–8 (modeled after Lichess Skill Level + Depth curve)
  const STOCKFISH_LEVELS = {
    1: { level: 1, elo: 800,  label: 'Beginner',      skill: 0,  depth: 1,  movetime: 80 },
    2: { level: 2, elo: 1100, label: 'Casual',        skill: 3,  depth: 2,  movetime: 130 },
    3: { level: 3, elo: 1400, label: 'Club',          skill: 6,  depth: 3,  movetime: 200 },
    4: { level: 4, elo: 1700, label: 'Intermediate',  skill: 9,  depth: 5,  movetime: 300 },
    5: { level: 5, elo: 2000, label: 'Advanced',      skill: 12, depth: 8,  movetime: 450 },
    6: { level: 6, elo: 2300, label: 'Candidate',     skill: 15, depth: 11, movetime: 680 },
    7: { level: 7, elo: 2600, label: 'Grandmaster',   skill: 18, depth: 14, movetime: 980 },
    8: { level: 8, elo: 3000, label: 'Maximum',       skill: 20, depth: 18, movetime: 1400 }
  };

  function isWasmSupported() {
    try {
      return (
        typeof WebAssembly === 'object' &&
        WebAssembly.validate(Uint8Array.of(0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00))
      );
    } catch (_) {
      return false;
    }
  }

  /**
   * Convert White-perspective centipawns / mate into Eval Bar percentage [0..100]
   * and formatted display label (+0.4, -1.8, M3, -M2).
   */
  function computeEvalDisplay(evalData) {
    if (!evalData) {
      return { whitePct: 50, text: '0.0', side: 'even' };
    }

    if (evalData.terminal) {
      if (evalData.winner === 'w') return { whitePct: 100, text: '1-0', side: 'w' };
      if (evalData.winner === 'b') return { whitePct: 0, text: '0-1', side: 'b' };
      return { whitePct: 50, text: '½-½', side: 'even' };
    }

    if (typeof evalData.whiteMate === 'number' && evalData.whiteMate !== 0) {
      const m = evalData.whiteMate;
      if (m > 0) {
        return { whitePct: 100, text: `M${m}`, side: 'w' };
      }
      return { whitePct: 0, text: `M${Math.abs(m)}`, side: 'b' };
    }

    if (evalData.sideMate === 0 || (evalData.whiteMate === 0 && evalData.isMateZero)) {
      return { whitePct: evalData.turn === 'b' ? 100 : 0, text: '#', side: evalData.turn === 'b' ? 'w' : 'b' };
    }

    const cp = typeof evalData.whiteCp === 'number' ? evalData.whiteCp : 0;
    // Lichess win-probability sigmoid curve
    const rawWin = 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * cp)) - 1);
    const whitePct = Math.max(4, Math.min(96, rawWin));

    const pawns = cp / 100;
    let text;
    if (Math.abs(pawns) < 0.05) {
      text = '0.0';
    } else {
      const sign = pawns > 0 ? '+' : '';
      text = Math.abs(pawns) >= 10 ? `${sign}${pawns.toFixed(0)}` : `${sign}${pawns.toFixed(1)}`;
    }

    return {
      whitePct,
      text,
      side: cp > 15 ? 'w' : cp < -15 ? 'b' : 'even'
    };
  }

  const NNUE_WORKER_URL = 'js/vendor/stockfish-17.1-lite-single-03e3232.js';

  class StockfishClient {
    constructor(options = {}) {
      this.onStatusChange = options.onStatusChange || (() => {});
      this.worker = null;
      this.backend = 'none';
      // States: 'OFFLINE' | 'LAZY' | 'BOOTING' | 'IDLE' | 'CONFIGURING' | 'SEARCHING' | 'STOPPING'
      this.state = 'OFFLINE';
      this.activeJob = null;
      this.pendingJob = null;
      this._jobSeq = 0;
      this._botTimer = null;
      this._bootTimer = null;
      this._multiPvMap = new Map();
      this._lastConfig = { multipv: null, skill: null, hash: null };

      if (options.lazyBoot && StockfishClient.isNnueSupported()) {
        this.backend = 'SF 17 NNUE';
        this.state = 'LAZY';
        this.onStatusChange({ ready: false, standby: true, backend: this.backend });
      } else {
        this._initWorker();
      }
    }

    ensureStarted() {
      if (this.state === 'LAZY') {
        this._initWorker();
      }
    }

    static isNnueSupported() {
      return Boolean(isWasmSupported() && global.location && global.location.protocol !== 'file:');
    }

    _clearBootTimer() {
      if (this._bootTimer) {
        clearTimeout(this._bootTimer);
        this._bootTimer = null;
      }
    }

    _cancelJob(job, reason = 'cancelled') {
      if (!job || job._settled) return;
      job._settled = true;
      if (job.resolveOnCancel && job.onBestMove) {
        try {
          job.onBestMove(null, [], reason);
        } catch (_) {}
      } else if (job.onError) {
        try {
          job.onError(new Error(reason));
        } catch (_) {}
      } else if (job.onComplete) {
        try {
          job.onComplete(null, []);
        } catch (_) {}
      }
    }

    destroy() {
      this._clearBootTimer();
      if (this._botTimer) {
        clearTimeout(this._botTimer);
        this._botTimer = null;
      }
      const prevActive = this.activeJob;
      const prevPending = this.pendingJob;
      this.activeJob = null;
      this.pendingJob = null;
      this._multiPvMap.clear();
      this.state = 'OFFLINE';
      if (this.worker) {
        try {
          this.worker.terminate();
        } catch (_) {}
        this.worker = null;
      }
      this._cancelJob(prevActive, 'Stockfish worker terminated.');
      this._cancelJob(prevPending, 'Stockfish worker terminated.');
    }

    _initWorker() {
      this._lastConfig = { multipv: null, skill: null, hash: null };
      if (!StockfishClient.isNnueSupported()) {
        this._markUnavailable('Stockfish 17.1 NNUE requires HTTP/HTTPS with WebAssembly.');
        return;
      }

      try {
        this.worker = new Worker(NNUE_WORKER_URL);
        this.backend = 'SF 17 NNUE';
        this._bindWorker();
      } catch (_) {
        this._markUnavailable('Failed to initialize Stockfish 17.1 NNUE worker.');
      }
    }

    _markUnavailable(reason) {
      this._clearBootTimer();
      const prevActive = this.activeJob;
      const prevPending = this.pendingJob;
      this.activeJob = null;
      this.pendingJob = null;
      this._multiPvMap.clear();
      this.state = 'OFFLINE';
      this.onStatusChange({ ready: false, error: reason });
      this._cancelJob(prevActive, reason);
      this._cancelJob(prevPending, reason);
    }

    _bindWorker() {
      this.state = 'BOOTING';
      this.onStatusChange({
        ready: false,
        booting: true,
        backend: this.backend
      });

      this._clearBootTimer();
      this._bootTimer = setTimeout(() => {
        if (this.state === 'BOOTING') {
          if (this.worker) {
            try { this.worker.terminate(); } catch (_) {}
            this.worker = null;
          }
          this._markUnavailable('Stockfish 17.1 NNUE failed to respond during startup.');
        }
      }, 15000);

      this.worker.onmessage = (e) => {
        const line = typeof e.data === 'string' ? e.data.trim() : '';
        if (!line) return;
        this._handleUciLine(line);
      };

      this.worker.onerror = () => {
        if (this.worker) {
          try {
            this.worker.terminate();
          } catch (_) {}
          this.worker = null;
        }
        this._markUnavailable('Stockfish 17.1 NNUE worker encountered an error.');
      };

      this._send('uci');
    }

    /** Set transposition table size in MB (applied before the next search). */
    setHashSize(mb) {
      const v = Math.max(16, Math.min(512, parseInt(mb, 10) || 64));
      this.hashMb = v;
    }

    _send(cmd) {
      if (this.worker) {
        this.worker.postMessage(cmd);
      }
    }

    _dedupeLines(lines) {
      const seen = new Set();
      const out = [];
      for (let i = 0; i < lines.length; i++) {
        const item = lines[i];
        if (!item) continue;
        if (item.bestMoveUci) {
          if (seen.has(item.bestMoveUci)) continue;
          seen.add(item.bestMoveUci);
        }
        out.push(item);
      }
      return out;
    }

    _handleUciLine(line) {
      if (line === 'uciok') {
        this._clearBootTimer();
        this._send(`setoption name Hash value ${this.hashMb || 64}`);
        this._lastConfig.hash = this.hashMb || 64;
        this.state = 'IDLE';
        this.onStatusChange({
          ready: true,
          backend: this.backend
        });
        this._pump();
        return;
      }

      if (line === 'readyok') {
        if (this.state !== 'CONFIGURING') return;

        // If a newer job arrived while configuring, cancel the displaced one and configure the newer one
        if (this.pendingJob) {
          const displaced = this.activeJob;
          this.activeJob = null;
          this.state = 'IDLE';
          this._cancelJob(displaced, 'superseded');
          this._pump();
          return;
        }

        if (!this.activeJob) {
          this.state = 'IDLE';
          return;
        }

        const job = this.activeJob;
        this._send(`position fen ${job.fen}`);
        let goCmd;
        if ((job.type === 'style-bot' || job.type === 'review') && job.movetime) {
          // Pure movetime cap ensures MultiPV never stalls on a deep single-threaded iteration
          goCmd = `go movetime ${job.movetime}`;
        } else if (job.infinite || job.depth === 0) {
          goCmd = 'go infinite';
        } else {
          goCmd = `go depth ${job.depth}`;
          if (job.movetime) {
            goCmd += ` movetime ${job.movetime}`;
          }
        }
        this.state = 'SEARCHING';
        this._send(goCmd);
        return;
      }

      if (line.startsWith('info ')) {
        if (this.state !== 'SEARCHING' || !this.activeJob) return;
        if (!line.includes(' score ') || line.includes('lowerbound') || line.includes('upperbound')) {
          return;
        }
        const parsed = this._parseInfoLine(line, this.activeJob.turn);
        if (!parsed) return;

        if (parsed.bestMoveUci) {
          const prev = this._multiPvMap.get(parsed.multipv);
          if (!prev || parsed.depth >= prev.depth) {
            this._multiPvMap.set(parsed.multipv, parsed);
          }
        }

        if (this.activeJob.onEval) {
          const maxPv = this.activeJob.multipv || 1;
          if (maxPv > 1) {
            if (parsed.bestMoveUci) {
              const rawLines = Array.from(this._multiPvMap.values())
                .filter((item) => item.multipv <= maxPv)
                .sort((a, b) => a.multipv - b.multipv || b.depth - a.depth);
              const lines = this._dedupeLines(rawLines);
              const primary = this._multiPvMap.get(1) || lines[0] || parsed;
              this.activeJob.onEval(primary, lines);
            }
          } else if (parsed.multipv === 1) {
            this.activeJob.onEval(parsed, [parsed]);
          }
        }
        return;
      }

      if (line.startsWith('bestmove ')) {
        const parts = line.split(/\s+/);
        const bestMoveUci = parts[1] && parts[1] !== '(none)' ? parts[1] : null;

        if (this.state === 'STOPPING') {
          const stoppedJob = this.activeJob;
          this.activeJob = null;
          this._multiPvMap.clear();
          this.state = 'IDLE';
          this._cancelJob(stoppedJob, 'stopped');
          this._pump();
          return;
        }

        if (this.state === 'SEARCHING') {
          const finishedJob = this.activeJob;
          const rawCandidates = Array.from(this._multiPvMap.values()).sort(
            (a, b) => a.multipv - b.multipv || b.depth - a.depth
          );
          const candidates = this._dedupeLines(rawCandidates);
          this.activeJob = null;
          this._multiPvMap.clear();
          this.state = 'IDLE';
          if (finishedJob && !finishedJob._settled && finishedJob.onBestMove) {
            finishedJob._settled = true;
            try {
              finishedJob.onBestMove(bestMoveUci, candidates);
            } catch (_) {}
          }
          this._pump();
        }
      }
    }

    _parseInfoLine(line, turn) {
      const depthMatch = line.match(/\bdepth\s+(\d+)/);
      const mpvMatch = line.match(/\bmultipv\s+(\d+)/);
      const cpMatch = line.match(/\bscore\s+cp\s+(-?\d+)/);
      const mateMatch = line.match(/\bscore\s+mate\s+(-?\d+)/);
      const pvMatch = line.match(/\bpv\s+(.+)$/);

      if (!cpMatch && !mateMatch) return null;

      const depth = depthMatch ? parseInt(depthMatch[1], 10) : 1;
      const multipv = mpvMatch ? parseInt(mpvMatch[1], 10) : 1;
      const sign = turn === 'w' ? 1 : -1;

      let sideCp = null;
      let sideMate = null;
      let whiteCp = null;
      let whiteMate = null;

      if (mateMatch) {
        sideMate = parseInt(mateMatch[1], 10);
        whiteMate = sideMate * sign;
      } else if (cpMatch) {
        sideCp = parseInt(cpMatch[1], 10);
        whiteCp = sideCp * sign;
      }

      const pvUci = pvMatch ? pvMatch[1].trim().split(/\s+/) : [];

      return {
        depth,
        multipv,
        turn,
        sideCp,
        sideMate,
        whiteCp,
        whiteMate,
        isMateZero: sideMate === 0,
        bestMoveUci: pvUci[0] || null,
        pvUci
      };
    }

    _enqueueJob(job) {
      if (this._botTimer) {
        clearTimeout(this._botTimer);
        this._botTimer = null;
      }
      if (this.state === 'OFFLINE') {
        this._cancelJob(job, 'Stockfish engine is offline.');
        return;
      }
      if (this.state === 'LAZY') {
        this._initWorker();
      }
      if (this.pendingJob && this.pendingJob !== job) {
        const displaced = this.pendingJob;
        if (displaced.isNewGame) {
          job.isNewGame = true;
        }
        this._cancelJob(displaced, 'superseded');
      }
      this.pendingJob = job;

      if (this.state === 'BOOTING') {
        return;
      }

      if (this.state === 'SEARCHING') {
        this.state = 'STOPPING';
        this._send('stop');
        return;
      }

      if (this.state === 'IDLE') {
        this._pump();
      }
      // If state is 'CONFIGURING' or 'STOPPING', pendingJob will automatically run on readyok / bestmove
    }

    _pump() {
      if (this.state !== 'IDLE' || !this.pendingJob) return;

      const job = this.pendingJob;
      this.pendingJob = null;
      this.activeJob = job;
      this._multiPvMap.clear();
      this.state = 'CONFIGURING';

      if (job.isNewGame) {
        this._send('ucinewgame');
      }

      const multipv = job.multipv || 1;
      const skill = job.skill;

      if (this._lastConfig.multipv !== multipv) {
        this._send(`setoption name MultiPV value ${multipv}`);
        this._lastConfig.multipv = multipv;
      }
      const hashMb = this.hashMb || 64;
      if (this._lastConfig.hash !== hashMb) {
        this._send(`setoption name Hash value ${hashMb}`);
        this._lastConfig.hash = hashMb;
      }
      if (this._lastConfig.skill !== skill) {
        this._send(`setoption name Skill Level value ${skill}`);
        this._lastConfig.skill = skill;
      }
      this._send('isready');
    }

    stop() {
      if (this._botTimer) {
        clearTimeout(this._botTimer);
        this._botTimer = null;
      }
      const prevPending = this.pendingJob;
      this.pendingJob = null;
      this._cancelJob(prevPending, 'stopped');

      if (this.state === 'SEARCHING') {
        this.state = 'STOPPING';
        this._send('stop');
      } else if (this.state === 'CONFIGURING') {
        const prevActive = this.activeJob;
        this.activeJob = null;
        this._cancelJob(prevActive, 'stopped');
      }
    }

    requestAnalysis({ fen, turn, depth = 18, infinite = false, multipv = 1, movetime = null, onEval, onBestMove, onError }) {
      const clampedMultiPv = Math.max(1, Math.min(5, Number(multipv) || 1));
      const isInfinite = Boolean(infinite || depth === 0 || depth === 'infinite');
      this._enqueueJob({
        id: ++this._jobSeq,
        type: 'analyze',
        fen,
        turn,
        skill: 20,
        multipv: clampedMultiPv,
        depth: isInfinite ? 0 : depth,
        infinite: isInfinite,
        movetime: movetime || null,
        isNewGame: false,
        onEval,
        onBestMove,
        onError
      });
    }

    /**
     * Promise-based single-position MultiPV analysis for Game Review.
     * Resolves with { bestMoveUci, candidates, error } where candidates[0..multipv-1]
     * contain { multipv, whiteCp, whiteMate, pvUci, depth }.
     */
    analyzePositionAsync({ fen, turn, depth = 12, movetime = 250, multipv = 2 }) {
      if (this.state === 'OFFLINE') {
        return Promise.resolve({
          bestMoveUci: null,
          candidates: [],
          error: 'Stockfish engine is offline.'
        });
      }
      return new Promise((resolve) => {
        let settled = false;
        let safetyTimer = null;
        let jobRef = null;
        const done = (bestMoveUci, candidates, errMsg) => {
          if (settled) return;
          settled = true;
          if (safetyTimer) {
            clearTimeout(safetyTimer);
            safetyTimer = null;
          }
          resolve({
            bestMoveUci: bestMoveUci || null,
            candidates: Array.isArray(candidates) ? candidates : [],
            error: errMsg || null
          });
        };
        const timeoutMs = Math.max(4000, (movetime || 500) * 8);
        safetyTimer = setTimeout(() => {
          if (jobRef && this.activeJob === jobRef && this.state === 'SEARCHING') {
            jobRef._settled = true;
            this.state = 'STOPPING';
            this._send('stop');
          } else if (jobRef && this.pendingJob === jobRef) {
            this.pendingJob = null;
          }
          done(null, [], 'Stockfish analysis timed out on position.');
        }, timeoutMs);

        jobRef = {
          id: ++this._jobSeq,
          type: 'review',
          fen,
          turn,
          skill: 20,
          multipv,
          depth,
          movetime,
          isNewGame: false,
          resolveOnCancel: true,
          onEval: null,
          onBestMove: (bestMoveUci, candidates, reason) =>
            done(bestMoveUci, candidates, reason || null)
        };
        this._enqueueJob(jobRef);
      });
    }

    requestBotMove({ fen, turn, level = 3, isNewGame = false, onEval, onBestMove, onError }) {
      const cfg = STOCKFISH_LEVELS[level] || STOCKFISH_LEVELS[3];
      const startedAt = Date.now();

      this._enqueueJob({
        id: ++this._jobSeq,
        type: 'bot',
        fen,
        turn,
        skill: cfg.skill,
        multipv: 1,
        depth: cfg.depth,
        movetime: cfg.movetime,
        isNewGame,
        onEval,
        onError,
        onBestMove: (bestMoveUci) => {
          const elapsed = Date.now() - startedAt;
          const delay = Math.max(0, 260 - elapsed);
          if (delay > 0) {
            this._botTimer = setTimeout(() => {
              this._botTimer = null;
              if (onBestMove) onBestMove(bestMoveUci);
            }, delay);
          } else if (onBestMove) {
            onBestMove(bestMoveUci);
          }
        }
      });
    }

    /**
     * MultiPV full-evaluation candidate search for Style-Biased Custom/Friend Bots.
     * Supports user-selectable speed preset: 'fast' | 'balanced' | 'deep'.
     */
    requestStyleBotCandidates({
      fen,
      turn,
      elo = 1500,
      speed = 'balanced',
      isNewGame = false,
      onComplete,
      onError
    }) {
      const clampedElo = Math.max(700, Math.min(2800, elo || 1500));
      const eloNorm = (clampedElo - 700) / 2100;

      let multipv = 4;
      let movetime = Math.round(280 + eloNorm * 320); // ~0.28s–0.60s
      if (speed === 'fast') {
        multipv = 3;
        movetime = Math.round(160 + eloNorm * 140); // ~0.16s–0.30s
      } else if (speed === 'deep') {
        multipv = 5;
        movetime = Math.round(800 + eloNorm * 700); // ~0.80s–1.50s
      }

      const startedAt = Date.now();

      this._enqueueJob({
        id: ++this._jobSeq,
        type: 'style-bot',
        fen,
        turn,
        skill: 20,
        multipv,
        depth: 12,
        movetime,
        isNewGame,
        resolveOnCancel: true,
        onEval: null,
        onError,
        onBestMove: (bestMoveUci, candidates) => {
          const elapsed = Date.now() - startedAt;
          const minPace = speed === 'fast' ? 180 : 260;
          const delay = Math.max(0, minPace - elapsed);
          const deliver = () => {
            this._botTimer = null;
            if (onComplete) onComplete(bestMoveUci, candidates || []);
          };
          if (delay > 0) {
            this._botTimer = setTimeout(deliver, delay);
          } else {
            deliver();
          }
        }
      });
    }
  }

  ChessApp.STOCKFISH_LEVELS = STOCKFISH_LEVELS;
  ChessApp.computeEvalDisplay = computeEvalDisplay;
  ChessApp.StockfishClient = StockfishClient;
})(window);
