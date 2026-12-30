/**
 * Maia 2 Browser ONNX Client
 * - Downloads Maia 2 (maia2-rapid.fp16.onnx, ~41 MB) only after explicit user action.
 * - Caches the model binary in IndexedDB so returning sessions load locally.
 * - Supports deleting the cached model from IndexedDB at any time.
 * - Runs inference via onnxruntime-web + @indiefoundry/maia2-onnx.
 */
(function (global) {
  'use strict';

  const ChessApp = (global.ChessApp = global.ChessApp || {});

  const DB_NAME = 'chess_app_maia_db';
  const STORE_NAME = 'models';
  const MODEL_KEY = 'maia2-rapid-fp16';
  const MODEL_URL =
    'https://huggingface.co/xynokio/maia2-rapid-onnx/resolve/main/maia2-rapid.fp16.onnx';
  const ORT_ESM_URL = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.21.0/dist/ort.min.mjs';
  const ORT_WASM_PATH = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.21.0/dist/';
  const MAIA_ESM_URL = 'https://cdn.jsdelivr.net/npm/@indiefoundry/maia2-onnx/+esm';

  const MAIA_LEVELS = [
    { elo: 1100, label: 'Beginner' },
    { elo: 1300, label: 'Casual' },
    { elo: 1500, label: 'Club' },
    { elo: 1700, label: 'Intermediate' },
    { elo: 1900, label: 'Advanced' },
    { elo: 2100, label: 'Master' }
  ];

  function openModelDB() {
    return new Promise((resolve, reject) => {
      if (!global.indexedDB) {
        reject(new Error('IndexedDB is not supported in this browser.'));
        return;
      }
      const req = global.indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error || new Error('Failed to open IndexedDB.'));
    });
  }

  async function _txClose(db, tx) {
    return new Promise((resolve, reject) => {
      tx.oncomplete = () => {
        try { db.close(); } catch (_) {}
        resolve();
      };
      tx.onabort = () => {
        try { db.close(); } catch (_) {}
        reject(tx.error || new Error('IndexedDB transaction aborted.'));
      };
      tx.onerror = () => {
        try { db.close(); } catch (_) {}
        reject(tx.error || new Error('IndexedDB transaction error.'));
      };
    });
  }

  async function hasCachedModelRecord() {
    const db = await openModelDB();
    try {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      let count = 0;
      const req = store.count(MODEL_KEY);
      const done = _txClose(db, tx);
      req.onsuccess = () => { count = req.result || 0; };
      await done;
      return count > 0;
    } catch (err) {
      try { db.close(); } catch (_) {}
      throw err;
    }
  }

  async function readCachedModelBytes() {
    const db = await openModelDB();
    try {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      let result = null;
      const req = store.get(MODEL_KEY);
      const done = _txClose(db, tx);
      req.onsuccess = () => { result = req.result || null; };
      await done;
      return result;
    } catch (err) {
      try { db.close(); } catch (_) {}
      throw err;
    }
  }

  async function writeCachedModelBytes(arrayBuffer) {
    const db = await openModelDB();
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      store.put(arrayBuffer, MODEL_KEY);
      await _txClose(db, tx);
    } catch (err) {
      try { db.close(); } catch (_) {}
      throw err;
    }
  }

  async function deleteCachedModelBytes() {
    const db = await openModelDB();
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      store.delete(MODEL_KEY);
      await _txClose(db, tx);
    } catch (err) {
      try { db.close(); } catch (_) {}
      throw err;
    }
  }

  class MaiaClient {
    constructor() {
      this.status = 'idle'; // 'idle' | 'downloading' | 'initializing' | 'ready' | 'error'
      this.session = null;
      this.maia = null;
      this.maiaModule = null;
      this.ortModule = null;
      this.activeToken = 0;
      this.isThinking = false;
      this.cachedSizeBytes = 0;
      this._initPromise = null;
      this._downloadAbortController = null;
      this._inferQueue = Promise.resolve();
    }

    isReady() {
      return this.status === 'ready' && !!this.maia;
    }

    _runSerializedInference(fn) {
      const next = this._inferQueue.then(fn, fn);
      this._inferQueue = next.then(() => undefined, () => undefined);
      return next;
    }

    _clampElo(elo) {
      const n = Number(elo) || 1500;
      return Math.max(1100, Math.min(2100, Math.round(n / 100) * 100));
    }

    async hasCachedModel() {
      try {
        return await hasCachedModelRecord();
      } catch (_) {
        return false;
      }
    }

    async _ensureRuntimeModules() {
      if (!this.ortModule) {
        this.ortModule = await import(ORT_ESM_URL);
        if (this.ortModule.env && this.ortModule.env.wasm) {
          this.ortModule.env.wasm.wasmPaths = ORT_WASM_PATH;
          this.ortModule.env.wasm.numThreads = 1;
          // Use proxy worker only when cross-origin isolated or safe fallback
          this.ortModule.env.wasm.proxy = false;
        }
      }
      if (!this.maiaModule) {
        this.maiaModule = await import(MAIA_ESM_URL);
      }
    }

    async _releaseSession() {
      if (this.session && typeof this.session.release === 'function') {
        try {
          await this.session.release();
        } catch (_) {}
      }
      this.session = null;
      this.maia = null;
    }

    async _initSessionFromBytes(arrayBuffer, onProgress) {
      this.status = 'initializing';
      if (typeof onProgress === 'function') {
        onProgress({ phase: 'initializing', percent: 100, message: 'Initializing Maia neural network…' });
      }
      await this._ensureRuntimeModules();
      await this._releaseSession();
      const ort = this.ortModule;
      const uint8 = new Uint8Array(arrayBuffer);

      const session = await ort.InferenceSession.create(uint8, {
        executionProviders: ['wasm']
      });

      this.session = session;
      this.maia = this.maiaModule.createMaia({ session, Tensor: ort.Tensor });
      this.cachedSizeBytes = arrayBuffer.byteLength;
      this.status = 'ready';

      if (typeof onProgress === 'function') {
        onProgress({ phase: 'ready', percent: 100, message: 'Maia 2 ready' });
      }
    }

    async initFromCache(onProgress) {
      if (this.isReady()) return true;
      if (this._initPromise) return this._initPromise;
      this._initPromise = (async () => {
        try {
          const bytes = await readCachedModelBytes();
          if (!bytes || !bytes.byteLength) {
            return false;
          }
          await this._initSessionFromBytes(bytes, onProgress);
          return true;
        } catch (err) {
          this.status = 'error';
          throw err;
        } finally {
          this._initPromise = null;
        }
      })();
      return this._initPromise;
    }

    async downloadAndInit(onProgress) {
      if (this.isReady()) return true;
      if (this._initPromise) return this._initPromise;

      this._initPromise = (async () => {
        // Check cache first
        const cached = await readCachedModelBytes();
        if (cached && cached.byteLength > 0) {
          try {
            await this._initSessionFromBytes(cached, onProgress);
            return true;
          } catch (err) {
            this.status = 'error';
            throw err;
          }
        }

        const abortCtrl = new AbortController();
        this._downloadAbortController = abortCtrl;
        this.status = 'downloading';
        if (typeof onProgress === 'function') {
          onProgress({ phase: 'downloading', percent: 0, loaded: 0, total: 0, message: 'Connecting to model host…' });
        }

        try {
          const resp = await fetch(MODEL_URL, { signal: abortCtrl.signal });
          if (!resp.ok) {
            throw new Error(`Model download failed (HTTP ${resp.status})`);
          }

          const total = parseInt(resp.headers.get('Content-Length') || '0', 10) || 42524714;
          const reader = resp.body && resp.body.getReader ? resp.body.getReader() : null;
          let arrayBuffer;

          if (reader) {
            const chunks = [];
            let loaded = 0;
            while (true) {
              const { done, value } = await reader.read();
              if (done) break;
              if (abortCtrl.signal.aborted) {
                throw new DOMException('Download cancelled', 'AbortError');
              }
              chunks.push(value);
              loaded += value.byteLength;
              const percent = total > 0 ? Math.min(99, Math.round((loaded / total) * 100)) : 0;
              if (typeof onProgress === 'function') {
                onProgress({
                  phase: 'downloading',
                  percent,
                  loaded,
                  total,
                  message: `Downloading Maia 2… ${(loaded / (1024 * 1024)).toFixed(1)} / ${(total / (1024 * 1024)).toFixed(1)} MB (${percent}%)`
                });
              }
            }
            const combined = new Uint8Array(loaded);
            let offset = 0;
            for (const chunk of chunks) {
              combined.set(chunk, offset);
              offset += chunk.byteLength;
            }
            arrayBuffer = combined.buffer;
          } else {
            arrayBuffer = await resp.arrayBuffer();
          }

          if (abortCtrl.signal.aborted) {
            throw new DOMException('Download cancelled', 'AbortError');
          }

          await writeCachedModelBytes(arrayBuffer);
          await this._initSessionFromBytes(arrayBuffer, onProgress);
          return true;
        } catch (err) {
          this.status = err && err.name === 'AbortError' ? 'idle' : 'error';
          throw err;
        } finally {
          if (this._downloadAbortController === abortCtrl) {
            this._downloadAbortController = null;
          }
        }
      })().finally(() => {
        this._initPromise = null;
      });

      return this._initPromise;
    }

    async deleteCachedModel() {
      this.stop();
      await this._releaseSession();
      this.cachedSizeBytes = 0;
      this.status = 'idle';
      await deleteCachedModelBytes();
    }

    cancelPending() {
      this.stop();
    }

    stop() {
      this.activeToken++;
      this.isThinking = false;
      if (this._downloadAbortController) {
        try {
          this._downloadAbortController.abort();
        } catch (_) {}
        this._downloadAbortController = null;
      }
    }

    /**
     * Extract a plain { [uci]: probability } map from a Maia predict() result.
     */
    _extractPolicyMap(pred) {
      const map = {};
      if (!pred) return map;

      const addEntry = (uci, p) => {
        if (typeof uci !== 'string' || uci.length < 4) return;
        const prob = Number(p);
        if (!Number.isFinite(prob) || prob <= 0) return;
        map[uci] = prob;
      };

      if (pred.policy && typeof pred.policy === 'object') {
        if (pred.policy instanceof Map) {
          for (const [k, v] of pred.policy.entries()) addEntry(k, v);
        } else {
          for (const [k, v] of Object.entries(pred.policy)) addEntry(k, v);
        }
        if (Object.keys(map).length > 0) return map;
      }

      if (Array.isArray(pred.moves)) {
        for (const item of pred.moves) {
          if (item && typeof item === 'object') {
            addEntry(item.uci || item.move, item.p ?? item.prob ?? item.probability ?? 0);
          }
        }
        if (Object.keys(map).length > 0) return map;
      }

      if (pred instanceof Map) {
        for (const [k, v] of pred.entries()) addEntry(k, v);
      } else if (typeof pred === 'object') {
        for (const [k, v] of Object.entries(pred)) {
          if (typeof v === 'number') addEntry(k, v);
        }
      }
      return map;
    }

    /**
     * Run Maia 2 inference and return a { [uci]: probability } map for hybrid scoring.
     * Serialized so concurrent session.run() calls never collide.
     * Returns null if not ready, cancelled, or on error.
     */
    async predictDistribution(fen, maiaElo = 1500, opponentElo = 1500) {
      if (!this.isReady()) return null;
      const token = this.activeToken;
      return this._runSerializedInference(async () => {
        if (!this.isReady() || token !== this.activeToken) return null;
        try {
          const clampedMaia = this._clampElo(maiaElo);
          const clampedOpp = this._clampElo(opponentElo);
          const pred = await this.maia.predict(fen, clampedMaia, clampedOpp);
          if (token !== this.activeToken) return null;
          const map = this._extractPolicyMap(pred);
          return Object.keys(map).length > 0 ? map : null;
        } catch (_) {
          return null;
        }
      });
    }

    async requestMove({ fen, maiaElo = 1500, opponentElo = 1500, onBestMove, onError }) {
      if (!this.isReady()) {
        if (typeof onError === 'function') {
          onError(new Error('Maia 2 model is not loaded yet.'));
        }
        return;
      }

      const token = ++this.activeToken;
      this.isThinking = true;

      return this._runSerializedInference(async () => {
        if (token !== this.activeToken || !this.isReady()) return;
        try {
          const startedAt = performance.now();
          const clampedMaia = this._clampElo(maiaElo);
          const clampedOpp = this._clampElo(opponentElo);
          const pred = await this.maia.predict(fen, clampedMaia, clampedOpp);
          if (token !== this.activeToken) return;

          let chosenUci = null;
          if (this.maiaModule && typeof this.maiaModule.sampleMove === 'function') {
            const sampled = this.maiaModule.sampleMove(pred, { minP: 0.02 });
            chosenUci = typeof sampled === 'string' ? sampled : sampled && sampled.uci ? sampled.uci : null;
          }
          if (!chosenUci && pred && Array.isArray(pred.moves) && pred.moves.length > 0) {
            const top = pred.moves[0];
            chosenUci = typeof top === 'string' ? top : top && (top.uci || top.move) ? top.uci || top.move : null;
          }

          const elapsed = performance.now() - startedAt;
          const remainingDelay = Math.max(0, 260 - elapsed);
          if (remainingDelay > 0) {
            await new Promise((r) => setTimeout(r, remainingDelay));
          }
          if (token !== this.activeToken) return;

          this.isThinking = false;
          if (typeof onBestMove === 'function' && chosenUci) {
            onBestMove(chosenUci, pred);
          } else if (!chosenUci && typeof onError === 'function') {
            onError(new Error('Maia did not return a valid move.'));
          }
        } catch (err) {
          if (token !== this.activeToken) return;
          this.isThinking = false;
          if (typeof onError === 'function') {
            onError(err);
          }
        }
      });
    }
  }

  ChessApp.MAIA_LEVELS = MAIA_LEVELS;
  ChessApp.MaiaClient = MaiaClient;
})(window);
