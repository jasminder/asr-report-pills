// ASR Report Pills — content script for security.apple.com/reports.
// Reads only what the portal already shows in the sidebar; stores history in chrome.storage.local (this browser only).
(() => {
  const KEY = 'asrp.reports.v1';
  const PREF = 'asrp.prefs.v1';
  const ORDER = ['Received', 'Reviewing', 'Need more info', 'Reproduced', 'In progress', 'Resolved', 'Duplicate', 'Closed'];
  const RANK = s => { const i = ORDER.indexOf(s); return i < 0 ? 99 : i; };
  // Page CSP blocks inline style attributes, so colours come from classes in content.css.
  const SC = s => 'asrp-s-' + String(s || '').toLowerCase().replace(/[^a-z]+/g, '-');
  const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  let db = {};                       // id -> {title, status, tab, firstSeen, lastChecked, lastChange, transitions[]}
  let prefs = { filter: 'All', sort: 'portal' };
  let rendering = false, activeTab = null;
  let timer = null, busy = false, pending = false;

  const now = () => new Date().toISOString();
  // When the extension is reloaded or updated, this old copy keeps running in open tabs but can no
  // longer reach chrome.* ("Extension context invalidated"). Detect that and shut this copy down quietly.
  let observer = null, interval = null, dead = false;
  const alive = () => { try { return !dead && !!(chrome.runtime && chrome.runtime.id); } catch (e) { return false; } };
  function shutdown() {
    if (dead) return; dead = true;
    clearTimeout(timer);
    clearTimeout(historyTimer);
    window.removeEventListener('load', schedule);
    window.navigation?.removeEventListener('currententrychange', routeChanged);
    window.removeEventListener('popstate', routeChanged);
    document.removeEventListener('visibilitychange', schedule);

    if (observer) observer.disconnect();
    if (interval) clearInterval(interval);
    window.removeEventListener('resize', schedule);
  }
  const store = {
    get: k => new Promise(r => { if (!alive()) { shutdown(); return r(undefined); }
      try { chrome.storage.local.get(k, v => { if (chrome.runtime.lastError) shutdown(); r(v?.[k]); }); } catch (e) { shutdown(); r(undefined); } }),
    set: (k, v) => new Promise(r => { if (!alive()) { shutdown(); return r(); }
      try { chrome.storage.local.set({ [k]: v }, () => { if (chrome.runtime.lastError) shutdown(); r(); }); } catch (e) { shutdown(); r(); } })
  };

  function ago(iso) {
    if (!iso) return '';
    const s = (Date.now() - new Date(iso)) / 1000;
    if (s < 60) return 'just now';
    if (s < 3600) return Math.floor(s / 60) + 'm ago';
    if (s < 86400) return Math.floor(s / 3600) + 'h ago';
    const d = Math.floor(s / 86400);
    return d < 30 ? d + 'd ago' : new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
  }
  const fmt = iso => new Date(iso).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  const fmtShort = iso => { const d = new Date(iso); return d.toDateString() === new Date().toDateString()
    ? d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }) : fmt(iso); };

  function currentTab() {
    const a = document.querySelector('.tabnav-link.current');
    return a ? a.textContent.trim() : 'Open';
  }

  function readRows() {
    return [...document.querySelectorAll('.items-container > button.item')].map(btn => {
      const idBox = btn.querySelector('.item-id');
      const kids = idBox ? [...idBox.children] : [];
      const parts = kids.map(d => d.textContent.trim());
      const title = (btn.querySelector('.item-title') || {}).textContent || '';
      const note = (kids[1] && kids[1].getAttribute('title')) || '';   // e.g. "may duplicate another researcher's report"
      return { btn, id: parts[0], status: parts[1] || '', title: title.trim(), note };
    }).filter(r => /^OE\d+/.test(r.id || ''));
  }

  async function seedOnce() {
    if (db.__seeded) return;
    try {
      const seed = await fetch(chrome.runtime.getURL('seed.json')).then(r => r.json());
      for (const t of seed.transitions) {
        const r = db[t.id] || (db[t.id] = { transitions: [], firstSeen: t.at });
        const at = new Date(t.at).toISOString();   // normalise to UTC ISO so times compare correctly
        if (!r.transitions.some(x => x.at === at && x.to === t.to)) r.transitions.push({ from: t.from, to: t.to, at, source: 'log' });
        r.transitions.sort((a, b) => new Date(a.at) - new Date(b.at));
        r.lastChange = r.transitions[r.transitions.length - 1].at;
      }
    } catch (e) { /* no seed */ }
    db.__seeded = true;
  }

  async function record(rows) {
    const t = now(), tab = currentTab();
    let changed = !db.__lastChecked || Date.now() - Date.parse(db.__lastChecked) >= 60000;
    for (const { id, status, title, note } of rows) {
      if (!status) continue;
      const r = db[id] || (db[id] = { firstSeen: t, transitions: [] });
      if (r.status !== status || r.title !== title || r.tab !== tab || r.note !== note) changed = true;
      if (r.status && r.status !== status) {
        r.transitions.push({ from: r.status, to: status, at: t, source: 'seen' });
        r.lastChange = t; changed = true;
      } else if (!r.status && !r.lastChange) {
        r.lastChange = null;
      }
      r.status = status; r.title = title; r.tab = tab; r.lastChecked = t; r.note = note;
    }
    if (!changed) return false;
    db.__lastChecked = t;
    await store.set(KEY, db);
    return changed;
  }

  // ---------- list view ----------
  function updateSteps(pills) {
    const strip = pills.parentElement;
    const prev = strip.firstElementChild, next = strip.lastElementChild;
    // Compare the full row with the space available without the arrows.
    const width = pills.lastElementChild?.getBoundingClientRect().right -
      pills.firstElementChild?.getBoundingClientRect().left;
    strip.classList.toggle('asrp-overflow', width > strip.clientWidth + 1);
    prev.disabled = pills.scrollLeft <= 1;
    next.disabled = pills.scrollLeft + pills.clientWidth >= pills.scrollWidth - 1;
  }

  function ensureBar() {
    let bar = document.querySelector('.asrp-bar');
    const controls = document.querySelector('.items-controls');
    if (!controls) return null;
    if (!bar) {
      bar = document.createElement('div');
      bar.className = 'asrp-bar';
      bar.innerHTML = '<div class="asrp-strip">' +
        '<button type="button" class="asrp-step" aria-label="Scroll statuses left"></button>' +
        '<div class="asrp-pills" role="group" aria-label="Filter by status"></div>' +
        '<button type="button" class="asrp-step" aria-label="Scroll statuses right"></button></div>' +
        '<div class="asrp-sub"><span class="asrp-checked"></span>' +
        '<span class="asrp-sort" role="group" aria-label="Sort">' +
        '<button type="button" data-s="portal">Actual</button><button type="button" data-s="changed">Changed</button><button type="button" data-s="status">Status</button>' +
        '</span></div>';
      controls.after(bar);
      bar.querySelector('.asrp-sort').addEventListener('click', e => {
        const s = e.target.dataset.s; if (!s) return;
        prefs.sort = s; store.set(PREF, { sort: prefs.sort }); render();
      });
      const pills = bar.querySelector('.asrp-pills');
      pills.addEventListener('scroll', () => updateSteps(pills), { passive: true });
      pills.addEventListener('wheel', e => {
        if (e.ctrlKey || e.shiftKey || Math.abs(e.deltaX) >= Math.abs(e.deltaY)) return;
        const max = pills.scrollWidth - pills.clientWidth;
        if (max <= 0 || (e.deltaY < 0 ? pills.scrollLeft <= 0 : pills.scrollLeft >= max - 1)) return;
        e.preventDefault();
        pills.scrollLeft += e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? pills.clientWidth : 1);
      }, { passive: false });
      bar.querySelectorAll('.asrp-step').forEach((button, index) => {
        button.addEventListener('click', () => pills.scrollBy({
          left: (index ? 1 : -1) * Math.max(60, pills.clientWidth * .8),
          behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth'
        }));
      });
      pills.addEventListener('click', e => {
        const p = e.target.closest('.asrp-pill'); if (!p) return;
        prefs.filter = p.dataset.f; render();
        pills.querySelector('[aria-pressed="true"]')?.scrollIntoView?.({block:'nearest', inline:'nearest'});
      });
    }
    return bar;
  }

  function render() {
    if (rendering) return;
    rendering = true;
    try {
      const rows = readRows();
      const valid = new Set(rows.map(r => r.btn));
      for (const pad of document.querySelectorAll('[data-asrp-meta]')) {
        const btn = pad.closest('button.item');
        if (valid.has(btn)) continue;
        pad.removeAttribute('data-asrp-meta');
        pad.removeAttribute('data-asrp-fresh');
        pad.removeAttribute('title');
        if (btn) { btn.removeAttribute('data-asrp-hidden'); btn.style.order = ''; }
      }
      const tab = currentTab();
      const tabChanged = activeTab !== tab;
      if (tabChanged) prefs.filter = 'All';
      activeTab = tab;
      if (!rows.length || !document.querySelector('.items-controls')) {
        document.querySelector('.asrp-bar')?.remove();
        return;
      }
      const bar = ensureBar();

      // pills
      const counts = Object.create(null);
      rows.forEach(r => counts[r.status] = (counts[r.status] || 0) + 1);
      const statuses = Object.keys(counts).sort((a, b) => RANK(a) - RANK(b));
      if (prefs.filter !== 'All' && !counts[prefs.filter]) prefs.filter = 'All';
      const pill = (f, n, c) => `<button type="button" class="asrp-pill" data-f="${esc(f)}" aria-pressed="${prefs.filter === f}">` +
        (c ? `<span class="asrp-dot ${SC(f)}"></span>` : '') + `${esc(f)} <span class="asrp-count">${n}</span></button>`;
      const html = pill('All', rows.length) + statuses.map(s => pill(s, counts[s], true)).join('');
      const pillsEl = bar.querySelector('.asrp-pills');
      if (pillsEl._asrpHtml !== html) {
        const focused = pillsEl.contains(document.activeElement) ? document.activeElement.dataset.f : null;
        const left = pillsEl.scrollLeft;
        pillsEl.innerHTML = html;
        pillsEl.scrollLeft = left;
        pillsEl._asrpHtml = html;
        if (focused) [...pillsEl.children].find(b => b.dataset.f === focused)?.focus({preventScroll:true});
      }
      if (tabChanged) pillsEl.scrollLeft = 0;
      updateSteps(pillsEl);
      bar.querySelectorAll('.asrp-sort button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.s === prefs.sort)));
      const checked = bar.querySelector('.asrp-checked');
      const label = checkedAt ? 'Checked ' + fmtShort(checkedAt) : '';
      if (checked.textContent !== label) checked.textContent = label;

      // per-row meta + filter. No nodes are added inside the portal's rows (its renderer owns them):
      // the line is drawn by CSS ::after from data attributes, and filtering is a data attribute too.
      for (const r of rows) {
        const rec = db[r.id] || {};
        const last = (rec.transitions || []).slice(-1)[0];
        const pad = r.btn.querySelector('.item-padded-content');
        const fresh = !!last && (Date.now() - new Date(last.at)) < 86400000;
        const dupKind = r.status === 'Duplicate' ? (/internal/i.test(r.note) ? ' · internal' : /another researcher/i.test(r.note) ? ' · other researcher' : '') : '';
        const text = last
          ? `${last.from} → ${last.to} · ${ago(last.at)}${dupKind}`
          : `Tracking since ${new Date(rec.firstSeen || Date.now()).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}${dupKind}`;
        const setAttr = (el, k, v) => { if (!el) return; if (v === null) { if (el.hasAttribute(k)) el.removeAttribute(k); } else if (el.getAttribute(k) !== v) el.setAttribute(k, v); };
        setAttr(pad, 'data-asrp-meta', text);
        setAttr(pad, 'data-asrp-fresh', fresh ? '1' : null);
        setAttr(pad, 'title', (rec.transitions || []).map(t => `${fmt(t.at)}  ${t.from} → ${t.to}`).join('\n') || 'No change recorded yet');
        setAttr(r.btn, 'data-asrp-hidden', prefs.filter !== 'All' && r.status !== prefs.filter ? '1' : null);
      }

      // sort with CSS order only (never move the portal's own nodes; DOM order = portal order)
      const idx = new Map(rows.map((r, i) => [r, i]));
      const sorted = [...rows].sort((a, b) => {
        if (prefs.sort === 'changed') {
          const ts = id => { const v = (db[id] || {}).lastChange; return v ? new Date(v).getTime() : 0; };
          return ts(b.id) - ts(a.id) || idx.get(a) - idx.get(b);
        }
        if (prefs.sort === 'status') return RANK(a.status) - RANK(b.status) || idx.get(a) - idx.get(b);
        return idx.get(a) - idx.get(b);
      });
      sorted.forEach((r, i) => { if (r.btn.style.order !== String(i)) r.btn.style.order = String(i); });
    } finally {
      rendering = false;
    }
  }

  // ---------- detail view ----------
  // The portal can swap reports without another window load event.
  let historyTimer, historyPath = location.pathname, historyPane, ready = false;
  let waitingForDetail = false;
  function resetHistory() {
    clearTimeout(historyTimer);
    historyTimer = null;
    ready = false;
    document.querySelector('.asrp-history')?.remove();
  }
  function routeChanged() {
    if (historyPath === location.pathname) return;
    waitingForDetail = !!historyPane?.isConnected && !!historyPath.match(/\/reports\/OE\d+/);
    historyPath = location.pathname;
    resetHistory();
    schedule();
  }
  function updateHistory(detailChanged = false) {
    if (!alive()) return shutdown();
    routeChanged();
    const pane = document.querySelector('.item-container');
    if (pane !== historyPane) {
      historyPane = pane;
      resetHistory();
      waitingForDetail = false;
    }
    if (detailChanged) waitingForDetail = false;
    const id = historyPath.match(/\/reports\/(OE\d+)/)?.[1];
    // The title renders before Apple's spinner disappears. Require the
    // actual thread or standalone timeline, not just the title container.
    const visible = el => el && !el.closest('[hidden]') &&
      getComputedStyle(el).display !== 'none' && getComputedStyle(el).visibility !== 'hidden';
    const body = pane?.querySelectorAll('.entries-container, .item-timeline-center-container .item-timeline');
    const populated = body && [...body].some(el => visible(el) && el.textContent.trim() &&
      (!el.matches('.entries-container') || pane.querySelector('.item-details-callout')));
    const loading = '[aria-busy="true"], [role="progressbar"]:not([aria-valuenow]), .loading-spinner, .spinner, .skeleton';
    const titleId = pane?.querySelector('.item-details-callout .item-id')?.textContent.match(/OE\d+/)?.[0];
    if (document.readyState !== 'complete' || !id || !populated || waitingForDetail ||
        (titleId && titleId !== id) || pane.closest('[aria-busy="true"]') ||
        [...pane.querySelectorAll(loading)].some(visible)) {
      resetHistory();
      return;
    }
    if (ready) { renderHistory(); return; }
    // Require a quiet detail pane after the final loading mutation.
    if (historyTimer && !detailChanged) return;
    clearTimeout(historyTimer);
    historyTimer = setTimeout(() => {
      historyTimer = null;
      ready = true;
      updateHistory();
    }, 350);
  }
  function renderHistory() {
    const m = location.pathname.match(/\/reports\/(OE\d+)/);
    // Two portal layouts: (a) no comments: the timeline is absolutely positioned and centred;
    // (b) with comments: an .entries-container thread in normal flow. The card is always OUR node,
    // a direct child of .item-container (never inside the portal's own timeline or thread).
    const container = document.querySelector('.item-container');
    if (!m || !container) {
      document.querySelector('.asrp-history')?.remove();
      return;
    }
    const rec = db[m[1]];
    let card = document.querySelector('.asrp-history');
    if (!rec) { if (card) card.remove(); return; }
    if (card && card.dataset.id !== m[1]) { card.remove(); card = null; }
    if (!card) {
      card = document.createElement('details');
      card.className = 'asrp-history';
      card.dataset.id = m[1];
      card.innerHTML = '<summary>Status history</summary><div class="asrp-body"></div>';
    }
    const tlBox = container.querySelector('.item-timeline-center-container');
    const timeline = tlBox && tlBox.querySelector('.item-timeline');
    const callout = container.querySelector('.item-details-callout');
    // Side margin = where the report title starts inside the pane (so the card spans the same width).
    const sideMargin = () => {
      const title = callout && (callout.querySelector('.item-title-container') || callout.firstElementChild);
      if (!title) return 40;
      return Math.max(16, Math.round(title.getBoundingClientRect().left - container.getBoundingClientRect().left));
    };
    if (tlBox && timeline) {
      if (card.parentElement !== container || container.lastElementChild !== card) container.appendChild(card);
      card.classList.add('asrp-floating');
      // clear inline margins left over from the comments layout (SPA navigation reuses the card)
      if (card.style.marginLeft || card.style.marginRight) { card.style.marginLeft = ''; card.style.marginRight = ''; }
      const place = () => {
        if (!alive() || !tlBox.isConnected || !card.isConnected || !card.classList.contains('asrp-floating')) return;
        const c = container.getBoundingClientRect(), b = tlBox.getBoundingClientRect();
        const top = Math.round(b.bottom - c.top + container.scrollTop + 16);
        const side = sideMargin();                         // full width, aligned with the report title
        const left = side, width = Math.round(container.clientWidth - 2 * side);
        if (card.style.top !== top + 'px') card.style.top = top + 'px';
        if (card.style.left !== left + 'px') card.style.left = left + 'px';
        if (card.style.width !== width + 'px') card.style.width = width + 'px';
      };
      requestAnimationFrame(place);
    } else if (callout) {
      card.classList.remove('asrp-floating');
      ['top', 'left', 'width'].forEach(k => { if (card.style[k]) card.style[k] = ''; });
      if (callout.nextElementSibling !== card) callout.after(card);
      const side = sideMargin() + 'px';
      if (card.style.marginLeft !== side) { card.style.marginLeft = side; card.style.marginRight = side; }
    }
    if (!callout && !(tlBox && timeline)) { card.remove(); return; }
    const items = (rec.transitions || []).map(t =>
      `<li class="${SC(t.to)}">${esc(t.from)} → <b>${esc(t.to)}</b> <span class="asrp-when">· ${fmt(t.at)}${t.source === 'log' ? ' · imported' : ''}</span></li>`).reverse();
    items.push(`<li class="asrp-s-first"><span class="asrp-when">Tracking since ${fmt(rec.firstSeen)}</span></li>`);
    const html = `<ol>${items.join('')}</ol>` +
      `<div class="asrp-foot">Now ${esc(rec.status) || '—'} · last checked ${rec.lastChecked ? fmt(rec.lastChecked) : '—'}</div>`;
    const body = card.querySelector('.asrp-body');
    if (body.innerHTML !== html) body.innerHTML = html;
  }

  // ---------- wiring ----------
  // Only sample the portal on list changes. A clock refresh must never record
  // a stale status from an idle tab over a newer observation.
  let snapshot = '', checkedAt = '';
  async function tick() {
    if (!alive()) return shutdown();
    if (document.hidden) return;
    if (busy) { pending = true; return; }
    busy = true;
    try {
      const rows = readRows();
      const signature = JSON.stringify([currentTab(), ...rows.map(r => [r.id, r.status, r.title, r.note])]);
      if (rows.length && signature !== snapshot) {
        const latest = await store.get(KEY);
        if (!alive()) return;
        if (latest) db = latest;
        // Older imports can contain timezone offsets. Sort by instant.
        for (const [id, report] of Object.entries(db)) {
          if (!id.startsWith('OE') || !report.transitions?.length) continue;
          report.transitions.sort((a,b) => Date.parse(a.at) - Date.parse(b.at));
          report.lastChange = report.transitions.at(-1).at;
        }
        await seedOnce();
        await record(rows);
      }
      if (!alive()) return shutdown();
      checkedAt = now();
      snapshot = signature;
      render();
      updateHistory();
    } finally {
      busy = false;
      if (pending) { pending = false; schedule(); }
    }
  }
  function schedule() {
    if (!alive()) return shutdown();
    if (timer !== null) return;
    timer = setTimeout(() => { timer = null; tick(); }, 200);
  }

  (async () => {
    db = (await store.get(KEY)) || {};
    prefs = Object.assign(prefs, (await store.get(PREF)) || {});
    // A saved filter can hide reports on a different tab or a new visit.
    prefs.filter = 'All';
    if (!alive()) return shutdown();
    observer = new MutationObserver(mutations => {
      if (!window.document) return;
      if (!alive()) return shutdown();
      const own = node => node.nodeType === 1 && node.matches('.asrp-bar, .asrp-history');
      const external = mutations.filter(m => {
        const el = m.target.nodeType === 1 ? m.target : m.target.parentElement;
        if (el?.closest('.asrp-bar, .asrp-history')) return false;
        return m.type !== 'childList' || ![...m.addedNodes, ...m.removedNodes].every(own);
      });
      if (external.length) {
        const detailChanged = external.some(m => {
          const el = m.target.nodeType === 1 ? m.target : m.target.parentElement;
          return !!el?.closest('.item-container');
        });
        if (detailChanged || historyPath !== location.pathname || !historyPane?.isConnected ||
            external.some(m => m.attributeName === 'aria-busy')) updateHistory(detailChanged);
        schedule();
      }
    });
    observer.observe(document.body, { childList: true, subtree: true, characterData: true, attributeFilter: ['aria-busy', 'hidden'] });
    interval = setInterval(tick, 60000);
    document.addEventListener('visibilitychange', schedule);
    window.addEventListener('load', schedule, { once: true });
    window.addEventListener('popstate', routeChanged);
    window.navigation?.addEventListener('currententrychange', routeChanged);
    tick();
    window.addEventListener('resize', schedule);
  })();
})();
