/**
 * Lichess-style Opening Explorer (Masters & Lichess Online databases).
 * Uses https://explorer.lichess.ovh with in-memory FEN caching, debouncing,
 * and AbortController cancellation.
 *
 * Masters works without authentication. Lichess Online requires a free
 * personal API token (stored in localStorage under "chess_lichess_token").
 */
(function (global) {
  'use strict';

  const ChessApp = (global.ChessApp = global.ChessApp || {});
  const BASE = 'https://explorer.lichess.ovh';
  const TOKEN_KEY = 'chess_lichess_token';
  const SPEEDS = ['bullet', 'blitz', 'rapid', 'classical'];
  const RATINGS = [1600, 1800, 2000, 2200, 2500];

  function fmtCount(n) {
    if (!Number.isFinite(n)) return '0';
    if (n >= 1e9) return (n / 1e9).toFixed(1) + 'B';
    if (n >= 1e6) return (n / 1e6).toFixed(1) + 'M';
    if (n >= 1e4) return (n / 1e3).toFixed(0) + 'k';
    return n.toLocaleString();
  }

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function wdlBarHtml(w, d, b) {
    const total = w + d + b;
    if (!total) return '<div class="exp-bar-empty">—</div>';
    const wp = Math.round((w / total) * 100);
    const bp = Math.min(100 - wp, Math.round((b / total) * 100));
    const dp = Math.max(0, 100 - wp - bp);
    return `
      <div class="exp-bar" title="White ${wp}% • Draw ${dp}% • Black ${bp}%">
        ${wp > 0 ? `<span class="exp-bar-w" style="width:${wp}%">${wp >= 16 ? wp + '%' : ''}</span>` : ''}
        ${dp > 0 ? `<span class="exp-bar-d" style="width:${dp}%">${dp >= 16 ? dp + '%' : ''}</span>` : ''}
        ${bp > 0 ? `<span class="exp-bar-b" style="width:${bp}%">${bp >= 16 ? bp + '%' : ''}</span>` : ''}
      </div>`;
  }

  ChessApp.createOpeningExplorer = function createOpeningExplorer(container, opts) {
    if (!container) return null;
    const onPlayMove = (opts && opts.onPlayMove) || (() => {});

    let source = 'masters'; // 'masters' | 'lichess'
    let speeds = new Set(['blitz', 'rapid', 'classical']);
    let ratings = new Set([2000, 2200, 2500]);
    let lastFen = '';
    let cache = new Map();
    let debounceTimer = null;
    let controller = null;
    let needsAuth = false;
    let rateLimitedUntil = 0;

    container.innerHTML = `
      <div class="exp-controls">
        <div class="exp-source-toggle" role="tablist" aria-label="Explorer database">
          <button type="button" class="exp-src-btn active" data-exp-src="masters">Masters</button>
          <button type="button" class="exp-src-btn" data-exp-src="lichess">Lichess</button>
        </div>
        <button type="button" class="exp-filter-toggle hidden" data-exp-toggle-filters title="Rating &amp; speed filters">Filters</button>
      </div>
      <div class="exp-filters hidden" data-exp-filters>
        <div class="exp-filter-row">
          <span class="exp-filter-label">Speed</span>
          ${SPEEDS.map((s) => `<button type="button" class="exp-chip${speeds.has(s) ? ' active' : ''}" data-exp-speed="${s}">${s}</button>`).join('')}
        </div>
        <div class="exp-filter-row">
          <span class="exp-filter-label">Rating</span>
          ${RATINGS.map((r) => `<button type="button" class="exp-chip${ratings.has(r) ? ' active' : ''}" data-exp-rating="${r}">${r}+</button>`).join('')}
        </div>
        <div class="exp-filter-row exp-token-row">
          <input type="password" class="code-input exp-token-input" data-exp-token placeholder="Lichess API token (optional)" spellcheck="false" />
          <button type="button" class="btn btn-xs" data-exp-save-token>Save</button>
        </div>
      </div>
      <div class="exp-summary" data-exp-summary></div>
      <div class="exp-content" data-exp-content>
        <div class="exp-placeholder">Open Explorer in Analyze mode to see master moves.</div>
      </div>
    `;

    const summaryEl = container.querySelector('[data-exp-summary]');
    const contentEl = container.querySelector('[data-exp-content]');
    const filtersEl = container.querySelector('[data-exp-filters]');
    const filterToggleBtn = container.querySelector('[data-exp-toggle-filters]');
    const tokenInput = container.querySelector('[data-exp-token]');
    function readToken() {
      try {
        return localStorage.getItem(TOKEN_KEY) || '';
      } catch (_) {
        return '';
      }
    }
    tokenInput.value = readToken();

    function cacheKey(fen) {
      // First 4 FEN fields capture transpositions while preserving castling & en passant rights
      const normFen = String(fen || '').split(' ').slice(0, 4).join(' ');
      if (source === 'masters') return `m|${normFen}`;
      return `l|${[...speeds].sort().join(',')}|${[...ratings].sort().join(',')}|${normFen}`;
    }

    function buildUrl(fen) {
      const q = new URLSearchParams({ fen });
      if (source === 'masters') {
        q.set('moves', '15');
        q.set('topGames', '6');
        return `${BASE}/masters?${q.toString()}`;
      }
      q.set('speeds', [...speeds].join(','));
      q.set('ratings', [...ratings].join(','));
      q.set('moves', '15');
      q.set('topGames', '6');
      return `${BASE}/lichess?${q.toString()}`;
    }

    function renderData(data) {
      const total = (data.white || 0) + (data.draws || 0) + (data.black || 0);
      const op = data.opening ? `<strong>${esc(data.opening.eco)}</strong> ${esc(data.opening.name)}` : 'Starting / Unclassified';
      summaryEl.innerHTML = `<span class="exp-opening">${op}</span><span class="exp-total">${fmtCount(total)} games</span>`;

      const moves = Array.isArray(data.moves) ? data.moves : [];
      if (!moves.length) {
        contentEl.innerHTML = '<div class="exp-placeholder">No games found in this position.</div>';
        return;
      }

      let html = '<table class="exp-table"><thead><tr><th>Move</th><th class="num">Games</th><th>Results (W / D / B)</th></tr></thead><tbody>';
      for (const m of moves) {
        const g = (m.white || 0) + (m.draws || 0) + (m.black || 0);
        const title = m.averageRating ? `Avg Elo: ${m.averageRating}` : '';
        html += `<tr class="exp-move-row" data-uci="${esc(m.uci)}" title="${esc(title)}">
          <td class="exp-san">${esc(m.san)}</td>
          <td class="num exp-games">${fmtCount(g)}</td>
          <td class="exp-bar-cell">${wdlBarHtml(m.white || 0, m.draws || 0, m.black || 0)}</td>
        </tr>`;
      }
      html += '</tbody></table>';

      const topGames = Array.isArray(data.topGames) ? data.topGames : [];
      if (topGames.length) {
        html += '<div class="exp-section-title">Top Games</div><div class="exp-games-list">';
        for (const g of topGames) {
          const w = g.white || {};
          const b = g.black || {};
          const res = g.winner === 'white' ? '1-0' : g.winner === 'black' ? '0-1' : '½-½';
          const href = g.id ? `https://lichess.org/${encodeURIComponent(g.id)}` : '#';
          html += `<a class="exp-game-item" href="${href}" target="_blank" rel="noopener noreferrer">
            <span class="exp-game-players">${esc(w.name || '?')} <span class="exp-elo">(${esc(w.rating || '?')})</span> vs ${esc(b.name || '?')} <span class="exp-elo">(${esc(b.rating || '?')})</span></span>
            <span class="exp-game-meta">${esc(res)} • ${esc(g.year || '')}</span>
          </a>`;
        }
        html += '</div>';
      }
      contentEl.innerHTML = html;
    }

    function renderAuthPrompt() {
      summaryEl.innerHTML = '<span class="exp-opening">Lichess Online Database</span><span class="exp-total">Token required</span>';
      contentEl.innerHTML = `
        <div class="exp-placeholder exp-auth-msg">
          Lichess requires a free API token for the online player explorer.<br />
          Create a read-only token at <a href="https://lichess.org/account/oauth/token" target="_blank" rel="noopener noreferrer">lichess.org/account/oauth/token</a>,
          open <strong>Filters</strong> above, paste it, and click <strong>Save</strong>.<br />
          <em>(The <strong>Masters</strong> database works without a token.)</em>
        </div>`;
      filtersEl.classList.remove('hidden');
    }

    function cancel() {
      clearTimeout(debounceTimer);
      debounceTimer = null;
      if (controller) {
        try { controller.abort(); } catch (_) {}
        controller = null;
      }
    }

    async function fetchPosition(fen, force) {
      if (!fen) return;
      const key = cacheKey(fen);
      if (!force && cache.has(key)) {
        renderData(cache.get(key));
        return;
      }
      if (Date.now() < rateLimitedUntil) {
        const secs = Math.max(1, Math.ceil((rateLimitedUntil - Date.now()) / 1000));
        contentEl.innerHTML = `<div class="exp-placeholder">Rate limited by Lichess. Retry in ~${secs}s.</div>`;
        return;
      }
      if (controller) controller.abort();
      controller = new AbortController();
      const myCtrl = controller;
      const timeoutId = setTimeout(() => myCtrl.abort(), 12000);
      contentEl.innerHTML = '<div class="exp-placeholder">Loading explorer…</div>';

      const headers = {};
      if (source === 'lichess') {
        const tok = readToken().trim();
        if (tok) headers.Authorization = `Bearer ${tok}`;
      }

      try {
        const res = await fetch(buildUrl(fen), { headers, signal: myCtrl.signal });
        if (myCtrl !== controller) return;
        if (res.status === 401) {
          needsAuth = true;
          renderAuthPrompt();
          return;
        }
        if (res.status === 429) {
          rateLimitedUntil = Date.now() + 60000;
          contentEl.innerHTML = '<div class="exp-placeholder">Rate limited by Lichess. Cooling down for 60s…</div>';
          return;
        }
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        if (myCtrl !== controller) return;
        needsAuth = false;
        cache.set(key, data);
        if (cache.size > 200) cache.delete(cache.keys().next().value);
        renderData(data);
      } catch (err) {
        if (err && err.name === 'AbortError') return;
        contentEl.innerHTML = `<div class="exp-placeholder">Explorer unavailable (${esc(err.message || 'network error')}).</div>`;
      } finally {
        clearTimeout(timeoutId);
        if (controller === myCtrl) controller = null;
      }
    }

    function update(fen, force) {
      lastFen = fen;
      cancel();
      if (!force && cache.has(cacheKey(fen))) {
        renderData(cache.get(cacheKey(fen)));
        return;
      }
      debounceTimer = setTimeout(() => fetchPosition(fen, force), 180);
    }

    container.addEventListener('click', (e) => {
      const row = e.target.closest('.exp-move-row');
      if (row && row.dataset.uci) {
        onPlayMove(row.dataset.uci);
        return;
      }
      const srcBtn = e.target.closest('[data-exp-src]');
      if (srcBtn) {
        source = srcBtn.dataset.expSrc === 'lichess' ? 'lichess' : 'masters';
        container.querySelectorAll('[data-exp-src]').forEach((b) => {
          b.classList.toggle('active', b.dataset.expSrc === source);
        });
        filterToggleBtn.classList.toggle('hidden', source !== 'lichess');
        if (source === 'masters') filtersEl.classList.add('hidden');
        if (lastFen) update(lastFen, false);
        return;
      }
      if (e.target.closest('[data-exp-toggle-filters]')) {
        filtersEl.classList.toggle('hidden');
        return;
      }
      const spBtn = e.target.closest('[data-exp-speed]');
      if (spBtn) {
        const s = spBtn.dataset.expSpeed;
        if (speeds.has(s) && speeds.size > 1) speeds.delete(s);
        else speeds.add(s);
        spBtn.classList.toggle('active', speeds.has(s));
        if (lastFen) update(lastFen, false);
        return;
      }
      const rtBtn = e.target.closest('[data-exp-rating]');
      if (rtBtn) {
        const r = Number(rtBtn.dataset.expRating);
        if (ratings.has(r) && ratings.size > 1) ratings.delete(r);
        else ratings.add(r);
        rtBtn.classList.toggle('active', ratings.has(r));
        if (lastFen) update(lastFen, false);
        return;
      }
      if (e.target.closest('[data-exp-save-token]')) {
        const val = tokenInput.value.trim();
        try {
          if (val) localStorage.setItem(TOKEN_KEY, val);
          else localStorage.removeItem(TOKEN_KEY);
        } catch (_) {}
        cache.clear();
        if (lastFen) update(lastFen, true);
      }
    });

    return { update, cancel, getNeedsAuth: () => needsAuth };
  };
})(window);
