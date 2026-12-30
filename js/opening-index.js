/**
 * Chess Training Studio • Shared Opening Index (SAN + Transposition FEN Lookup)
 * Replaces 5 duplicated per-module SAN-only opening indexes.
 */
(function (global) {
  'use strict';

  const ChessApp = (global.ChessApp = global.ChessApp || {});

  let _cachedCatalogRef = null;
  let _cachedCatalogLen = -1;
  let _sanMap = null;
  let _fenMap = null;
  let _nameByEco = null;

  function _normalizeSanKey(str) {
    return String(str || '')
      .replace(/\{[^}]*\}/g, ' ')
      .replace(/\b\d+\.(\.\.)?/g, ' ')
      .replace(/\.\.\./g, ' ')
      .replace(/[+#!?]+/g, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function _fenKey3(fen) {
    if (!fen || typeof fen !== 'string') return '';
    const parts = fen.split(' ');
    return parts.length >= 3 ? `${parts[0]} ${parts[1]} ${parts[2]}` : fen;
  }

  function _ensureSanMap() {
    const catalog = Array.isArray(ChessApp.OPENINGS_CATALOG) ? ChessApp.OPENINGS_CATALOG : [];
    if (_sanMap && _cachedCatalogRef === catalog && _cachedCatalogLen === catalog.length) {
      return _sanMap;
    }

    _cachedCatalogRef = catalog;
    _cachedCatalogLen = catalog.length;
    _sanMap = new Map();
    _nameByEco = new Map();
    _fenMap = null; // rebuild lazily on first FEN query

    for (const fam of catalog) {
      if (!fam || !Array.isArray(fam.variations)) continue;
      for (const v of fam.variations) {
        if (!v || !v.pgn) continue;
        const normKey = _normalizeSanKey(v.pgn);
        if (!normKey) continue;
        const meta = {
          eco: v.eco || '',
          family: fam.name || '',
          name: fam.name || '',
          variation: v.v || '',
          fullName: v.v && v.v !== 'Main Line' ? `${fam.name}: ${v.v}` : fam.name || '',
          pgn: v.pgn,
          n: v.n || 0,
          pct: v.pct || 0
        };
        if (!_sanMap.has(normKey)) {
          _sanMap.set(normKey, meta);
        }
        if (meta.eco && !_nameByEco.has(meta.eco)) {
          _nameByEco.set(meta.eco, fam.name || meta.fullName);
        }
      }
    }
    return _sanMap;
  }

  function _ensureFenMap() {
    _ensureSanMap();
    if (_fenMap) return _fenMap;

    const map = new Map();
    const Engine = ChessApp.ChessEngine;
    const catalog = Array.isArray(ChessApp.OPENINGS_CATALOG) ? ChessApp.OPENINGS_CATALOG : [];
    if (!Engine || catalog.length === 0) {
      _fenMap = map;
      return map;
    }

    for (const fam of catalog) {
      if (!fam || !Array.isArray(fam.variations)) continue;
      for (const v of fam.variations) {
        if (!v || !v.pgn) continue;
        const cleanPgn = _normalizeSanKey(v.pgn);
        if (!cleanPgn) continue;
        const tokens = cleanPgn.split(' ');
        const eng = new Engine(ChessApp.DEFAULT_FEN);
        let ok = true;
        for (let i = 0; i < tokens.length; i++) {
          const mv = eng.makeMove(tokens[i]);
          if (!mv) {
            ok = false;
            break;
          }
        }
        if (!ok) continue;
        const key = _fenKey3(eng.getFEN());
        if (!key) continue;
        const prev = map.get(key);
        const meta = {
          eco: v.eco || '',
          family: fam.name || '',
          name: fam.name || '',
          variation: v.v || '',
          fullName: v.v && v.v !== 'Main Line' ? `${fam.name}: ${v.v}` : fam.name || '',
          pgn: v.pgn,
          n: v.n || 0,
          pct: v.pct || 0
        };
        if (!prev || (meta.n > prev.n) || (meta.variation === 'Main Line' && prev.variation !== 'Main Line')) {
          map.set(key, meta);
        }
      }
    }

    _fenMap = map;
    return map;
  }

  const OpeningIndex = {
    invalidate() {
      _cachedCatalogRef = null;
      _cachedCatalogLen = -1;
      _sanMap = null;
      _fenMap = null;
      _nameByEco = null;
    },

    normalizeSanKey: _normalizeSanKey,
    fenKey3: _fenKey3,

    getBookMap() {
      return _ensureSanMap();
    },

    lookupBySanSequence(sanList) {
      if (!Array.isArray(sanList) || sanList.length === 0) return null;
      const map = _ensureSanMap();
      const key = _normalizeSanKey(sanList.join(' '));
      return map.get(key) || null;
    },

    lookupByFen(fen) {
      if (!fen) return null;
      const map = _ensureFenMap();
      return map.get(_fenKey3(fen)) || null;
    },

    normalizeOpeningName(rawName, eco) {
      _ensureSanMap();
      const cleaned = String(rawName || '')
        .replace(/[\u2018\u2019]/g, "'")
        .replace(/\s+/g, ' ')
        .trim();
      if (cleaned && cleaned !== '?') {
        const colonIdx = cleaned.indexOf(':');
        return colonIdx > 0 ? cleaned.slice(0, colonIdx).trim() : cleaned;
      }
      if (eco && _nameByEco && _nameByEco.has(eco)) {
        return _nameByEco.get(eco);
      }
      return cleaned || 'Unknown Opening';
    }
  };

  ChessApp.OpeningIndex = OpeningIndex;
})(window);
