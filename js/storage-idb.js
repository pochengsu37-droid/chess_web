/**
 * Chess Training Studio • Shared Utilities, Lazy Script Loaders & IndexedDB Storage
 *
 * Exposes:
 *  - ChessApp.escapeHtml(str)
 *  - ChessApp.loadScriptOnce(src)
 *  - ChessApp.ensureOpeningsData()
 *  - ChessApp.ensurePuzzlesData()
 *  - ChessApp.ensureGuessEloData()
 *  - ChessApp.AppStorage (IndexedDB-backed KV with synchronous in-memory read cache
 *    and automatic one-time migration from localStorage for heavy keys)
 */
(function (global) {
  'use strict';

  const ChessApp = (global.ChessApp = global.ChessApp || {});

  // ---------------------------------------------------------------------------
  // HTML Escaping (shared across all modules)
  // ---------------------------------------------------------------------------
  function escapeHtml(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }
  ChessApp.escapeHtml = escapeHtml;

  // ---------------------------------------------------------------------------
  // Lazy Script Loader (works on both http:// and file://)
  // ---------------------------------------------------------------------------
  const _scriptPromises = new Map();

  function loadScriptOnce(src) {
    if (!src) return Promise.reject(new Error('Missing script src'));
    if (_scriptPromises.has(src)) return _scriptPromises.get(src);

    const p = new Promise((resolve, reject) => {
      const existing = document.querySelector(`script[data-lazy-src="${src}"]`);
      if (existing) {
        if (existing.dataset.loaded === '1') {
          resolve(true);
          return;
        }
        existing.addEventListener('load', () => resolve(true), { once: true });
        existing.addEventListener('error', () => reject(new Error(`Failed to load ${src}`)), { once: true });
        return;
      }

      const script = document.createElement('script');
      script.src = src;
      script.async = true;
      script.dataset.lazySrc = src;
      script.onload = () => {
        script.dataset.loaded = '1';
        resolve(true);
      };
      script.onerror = () => {
        _scriptPromises.delete(src);
        script.remove();
        reject(new Error(`Failed to load ${src}`));
      };
      (document.head || document.documentElement).appendChild(script);
    });

    _scriptPromises.set(src, p);
    return p;
  }
  ChessApp.loadScriptOnce = loadScriptOnce;

  function ensureOpeningsData() {
    if (Array.isArray(ChessApp.OPENINGS_CATALOG) && ChessApp.OPENINGS_CATALOG.length > 0) {
      return Promise.resolve(ChessApp.OPENINGS_CATALOG);
    }
    return loadScriptOnce('js/openings-data.js?v=2').then(() => {
      if (ChessApp.OpeningIndex && typeof ChessApp.OpeningIndex.invalidate === 'function') {
        ChessApp.OpeningIndex.invalidate();
      }
      return Array.isArray(ChessApp.OPENINGS_CATALOG) ? ChessApp.OPENINGS_CATALOG : [];
    });
  }

  function ensurePuzzlesData() {
    if (Array.isArray(ChessApp.PUZZLES_CATALOG) && ChessApp.PUZZLES_CATALOG.length > 0) {
      return Promise.resolve(ChessApp.PUZZLES_CATALOG);
    }
    return loadScriptOnce('js/puzzles-data.js?v=19').then(() =>
      Array.isArray(ChessApp.PUZZLES_CATALOG) ? ChessApp.PUZZLES_CATALOG : []
    );
  }

  function ensureGuessEloData() {
    if (Array.isArray(ChessApp.GUESS_ELO_GAMES) && ChessApp.GUESS_ELO_GAMES.length > 0) {
      return Promise.resolve(ChessApp.GUESS_ELO_GAMES);
    }
    return loadScriptOnce('js/guess-elo-data.js?v=2').then(() =>
      Array.isArray(ChessApp.GUESS_ELO_GAMES) ? ChessApp.GUESS_ELO_GAMES : []
    );
  }

  ChessApp.ensureOpeningsData = ensureOpeningsData;
  ChessApp.ensurePuzzlesData = ensurePuzzlesData;
  ChessApp.ensureGuessEloData = ensureGuessEloData;

  // ---------------------------------------------------------------------------
  // IndexedDB-backed KV Store with synchronous memory cache
  // ---------------------------------------------------------------------------
  const DB_NAME = 'ChessTrainingStudioDB';
  const DB_VERSION = 1;
  const STORE_NAME = 'kv';

  const HEAVY_KEYS = [
    'chess_user_courses_v1',
    'chess_user_studies_v1',
    'chess_custom_bots_v1',
    'chess_saved_insights',
    'chess_course_progress_v1'
  ];

  const _cache = new Map();
  let _db = null;
  let _dbUnavailable = false;
  let _hydratePromise = null;
  let _errorListener = null;

  function _notifyError(err, key) {
    if (typeof _errorListener === 'function') {
      try {
        _errorListener(err, key);
      } catch (_) {}
    }
  }

  function _openDb() {
    if (_db) return Promise.resolve(_db);
    if (_dbUnavailable || !global.indexedDB) {
      _dbUnavailable = true;
      return Promise.resolve(null);
    }
    return new Promise((resolve) => {
      let settled = false;
      const done = (val) => {
        if (!settled) {
          settled = true;
          resolve(val);
        }
      };
      try {
        const req = global.indexedDB.open(DB_NAME, DB_VERSION);
        const timer = setTimeout(() => {
          // Never stall app startup if IndexedDB hangs (e.g. restricted/headless profiles)
          _dbUnavailable = true;
          done(null);
        }, 1200);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(STORE_NAME)) {
            db.createObjectStore(STORE_NAME);
          }
        };
        req.onsuccess = () => {
          clearTimeout(timer);
          _db = req.result;
          _db.onversionchange = () => {
            try { _db.close(); } catch (_) {}
            _db = null;
          };
          done(_db);
        };
        req.onerror = () => {
          clearTimeout(timer);
          _dbUnavailable = true;
          done(null);
        };
        req.onblocked = () => {
          clearTimeout(timer);
          done(null);
        };
      } catch (_) {
        _dbUnavailable = true;
        done(null);
      }
    });
  }

  function _idbGetAll(db) {
    return new Promise((resolve, reject) => {
      let tx;
      try {
        tx = db.transaction(STORE_NAME, 'readonly');
        const store = tx.objectStore(STORE_NAME);
        const result = new Map();
        const cursorReq = store.openCursor();
        cursorReq.onsuccess = () => {
          const cursor = cursorReq.result;
          if (cursor) {
            result.set(cursor.key, cursor.value);
            cursor.continue();
          }
        };
        tx.oncomplete = () => resolve(result);
        tx.onerror = () => reject(tx.error || new Error('IndexedDB read failed'));
        tx.onabort = () => reject(tx.error || new Error('IndexedDB read aborted'));
      } catch (err) {
        reject(err);
      }
    });
  }

  function _idbPut(db, key, value) {
    return new Promise((resolve, reject) => {
      try {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        const store = tx.objectStore(STORE_NAME);
        store.put(value, key);
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => reject(tx.error || new Error('IndexedDB write failed'));
        tx.onabort = () => reject(tx.error || new Error('IndexedDB write aborted'));
      } catch (err) {
        reject(err);
      }
    });
  }

  function _idbDelete(db, key) {
    return new Promise((resolve, reject) => {
      try {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        const store = tx.objectStore(STORE_NAME);
        store.delete(key);
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => reject(tx.error || new Error('IndexedDB delete failed'));
        tx.onabort = () => reject(tx.error || new Error('IndexedDB delete aborted'));
      } catch (err) {
        reject(err);
      }
    });
  }

  const AppStorage = {
    HEAVY_KEYS,

    onStorageError(fn) {
      _errorListener = typeof fn === 'function' ? fn : null;
    },

    isUsingIndexedDB() {
      return Boolean(_db && !_dbUnavailable);
    },

    async hydrate(keysToMigrate = HEAVY_KEYS) {
      if (_hydratePromise) return _hydratePromise;
      _hydratePromise = (async () => {
        const db = await _openDb();
        if (!db) return false;
        try {
          const allEntries = await _idbGetAll(db);
          for (const [k, v] of allEntries.entries()) {
            _cache.set(String(k), v);
          }

          // One-time migration from localStorage for heavy keys
          const keys = Array.isArray(keysToMigrate) ? keysToMigrate : HEAVY_KEYS;
          for (const key of keys) {
            if (_cache.has(key)) continue;
            let legacyVal = null;
            try {
              if (global.localStorage) legacyVal = global.localStorage.getItem(key);
            } catch (_) {}
            if (legacyVal !== null) {
              _cache.set(key, legacyVal);
              try {
                await _idbPut(db, key, legacyVal);
                if (global.localStorage) global.localStorage.removeItem(key);
              } catch (err) {
                _notifyError(err, key);
              }
            }
          }
          return true;
        } catch (err) {
          _notifyError(err, 'hydrate');
          return false;
        }
      })();
      return _hydratePromise;
    },

    getItem(key) {
      if (_cache.has(key)) {
        const v = _cache.get(key);
        return v === undefined ? null : String(v);
      }
      try {
        if (global.localStorage) {
          const raw = global.localStorage.getItem(key);
          if (raw !== null) {
            _cache.set(key, raw);
            return raw;
          }
        }
      } catch (_) {}
      return null;
    },

    getJson(key, fallback = null) {
      const raw = this.getItem(key);
      if (raw === null) return fallback;
      try {
        return JSON.parse(raw);
      } catch (_) {
        return fallback;
      }
    },

    setItem(key, value) {
      const strVal = String(value);
      _cache.set(key, strVal);

      if (!_dbUnavailable && global.indexedDB) {
        return _openDb()
          .then((db) => {
            if (db) {
              return _idbPut(db, key, strVal);
            }
            // Fallback to localStorage if IDB could not open
            try {
              if (global.localStorage) global.localStorage.setItem(key, strVal);
              return true;
            } catch (err) {
              _notifyError(err, key);
              return false;
            }
          })
          .catch((err) => {
            _notifyError(err, key);
            return false;
          });
      }

      try {
        if (global.localStorage) {
          global.localStorage.setItem(key, strVal);
        }
        return Promise.resolve(true);
      } catch (err) {
        _notifyError(err, key);
        return Promise.resolve(false);
      }
    },

    setJson(key, value) {
      let raw;
      try {
        raw = JSON.stringify(value);
      } catch (err) {
        _notifyError(err, key);
        return Promise.resolve(false);
      }
      return this.setItem(key, raw);
    },

    removeItem(key) {
      _cache.delete(key);
      try {
        if (global.localStorage) global.localStorage.removeItem(key);
      } catch (_) {}
      if (!_dbUnavailable && global.indexedDB) {
        return _openDb()
          .then((db) => (db ? _idbDelete(db, key) : true))
          .catch((err) => {
            _notifyError(err, key);
            return false;
          });
      }
      return Promise.resolve(true);
    }
  };

  ChessApp.AppStorage = AppStorage;
})(window);
