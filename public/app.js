(() => {
  'use strict';
  const $ = (s) => document.querySelector(s);
  const store = {
    get(k, d) { try { const v = localStorage.getItem('ss.' + k); return v === null ? d : JSON.parse(v); } catch { return d; } },
    set(k, v) { try { localStorage.setItem('ss.' + k, JSON.stringify(v)); } catch {} },
  };

  const PRESETS = [
    'Eugène Atget', 'August Sander', 'Henri Cartier-Bresson', 'W. Eugene Smith', 'Vivian Maier',
    'World Press Photo', 'Nordlichter', 'Brutalismus Architektur', 'Tiefsee Kreaturen', 'James Webb Teleskop',
    'Bauhaus Design', 'Tokyo bei Nacht', 'Island Landschaft',
  ];
  const FILTERS = ['site', 'safe', 'size', 'layout', 'type', 'filetype', 'license', 'limit'];
  const SPEEDS = [20, 12, 8, 5, 2.5];

  const el = {
    home: $('#home'), show: $('#show'), form: $('#searchForm'), q: $('#q'), adv: $('#adv'), advToggle: $('#advToggle'),
    imgs: [$('#imgA'), $('#imgB')], bgs: [$('#bgA'), $('#bgB')], bar: $('#bar'), counter: $('#counter'), showQuery: $('#showQuery'),
    capTitle: $('#capTitle'), capSource: $('#capSource'), caption: $('#caption'), grid: $('#grid'), loader: $('#loader'), loaderText: $('#loaderText'),
    play: $('#btnPlay'), speed: $('#speed'), shuffle: $('#btnShuffle'), ken: $('#btnKen'), toast: $('#toast'), help: $('#help'),
  };

  const S = {
    config: { proxy: true, engines: [], defaultEngine: '' },
    items: [], order: [], pos: 0, active: 0,
    playing: true, speed: store.get('speed', 8), shuffle: false, ken: store.get('ken', false), info: store.get('info', true),
    elapsed: 0, last: 0, loading: false, token: 0, srcCache: new Map(), params: null,
  };

  // ---------------------------------------------------------------- Startseite
  function chip(text, onClick) {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'chip'; b.textContent = text; b.onclick = onClick;
    return b;
  }
  function renderHome() {
    const pl = $('#presetList'); pl.replaceChildren(...PRESETS.map((p) => chip(p, () => { el.q.value = p; el.form.requestSubmit(); })));
    const hist = store.get('history', []);
    $('#history').hidden = !hist.length;
    $('#historyList').replaceChildren(...hist.slice(0, 8).map((h) => chip(h, () => { el.q.value = h; el.form.requestSubmit(); })));
  }
  function addHistory(q) {
    const h = store.get('history', []).filter((x) => x.toLowerCase() !== q.toLowerCase());
    h.unshift(q); store.set('history', h.slice(0, 12));
  }

  el.advToggle.onclick = () => {
    const open = el.adv.hidden;
    el.adv.hidden = !open; el.advToggle.setAttribute('aria-expanded', String(open));
    store.set('advOpen', open);
  };
  if (store.get('advOpen', false)) el.advToggle.click();

  // ---------------------------------------------------------------- Quellen
  const engineSel = $('#engine');
  const engineById = (id) => S.config.engines.find((e) => e.id === id);
  function renderEngines() {
    const groups = new Map();
    for (const e of S.config.engines) {
      const g = e.group || 'Quellen';
      if (!groups.has(g)) { const og = document.createElement('optgroup'); og.label = g; groups.set(g, og); }
      const o = document.createElement('option'); o.value = e.id; o.textContent = e.label;
      groups.get(g).appendChild(o);
    }
    engineSel.replaceChildren(...groups.values());
    const want = store.get('engine', S.config.defaultEngine);
    engineSel.value = engineById(want) ? want : S.config.defaultEngine;
    applyEngine();
  }
  function applyEngine() {
    const e = engineById(engineSel.value);
    $('#engineHint').textContent = e?.hint || '';
    const allowed = new Set(e?.filters || []);
    el.adv.querySelectorAll('[data-filter]').forEach((l) => { l.hidden = !allowed.has(l.dataset.filter); });
  }
  engineSel.addEventListener('change', () => { store.set('engine', engineSel.value); applyEngine(); });

  // gespeicherte Filter wiederherstellen
  const savedFilters = store.get('filters', {});
  for (const f of FILTERS) if (savedFilters[f] != null && el.form.elements[f]) el.form.elements[f].value = savedFilters[f];

  el.form.addEventListener('submit', (e) => {
    e.preventDefault();
    const p = new URLSearchParams();
    p.set('q', el.q.value.trim());
    p.set('engine', engineSel.value);
    const allowed = new Set([...(engineById(engineSel.value)?.filters || []), 'limit']);
    const fsave = {};
    for (const f of FILTERS) { const v = el.form.elements[f].value; fsave[f] = v; if (v && allowed.has(f)) p.set(f, v); }
    store.set('filters', fsave);
    if (!p.get('q')) return;
    history.pushState(null, '', '?' + p.toString());
    start(p);
  });

  $('#helpBtn').onclick = () => el.help.showModal();

  // ---------------------------------------------------------------- Suche
  async function start(params) {
    S.params = params;
    const q = params.get('q');
    addHistory(q);
    document.title = `${q} – zer0s Slideshow`;
    el.home.hidden = true; el.show.hidden = false; el.grid.hidden = true;
    el.showQuery.textContent = q;
    el.showQuery.title = engineById(params.get('engine') || S.config.defaultEngine)?.label || '';
    el.imgs.forEach((i) => { i.classList.remove('on'); i.removeAttribute('src'); });
    el.bgs.forEach((b) => b.classList.remove('on'));
    el.loader.hidden = false; el.loaderText.textContent = 'Suche Bilder …';
    el.loader.querySelector('.spin').hidden = false;
    el.loader.querySelector('.go')?.remove();
    S.token++; const tok = S.token;
    S.items = []; S.srcCache.clear();
    try {
      const api = new URLSearchParams(params);
      const r = await fetch('/api/search?' + api.toString());
      const data = await r.json();
      if (tok !== S.token) return;
      if (!r.ok) throw new Error(data.error || 'Fehler');
      S.items = data.results || [];
      if (!S.items.length) throw new Error('Keine Bilder gefunden.');
    } catch (err) {
      if (tok !== S.token) return;
      el.loaderText.textContent = err.message;
      el.loader.querySelector('.spin').hidden = true;
      const back = document.createElement('button'); back.className = 'go'; back.textContent = 'Zurück zur Suche'; back.onclick = goHome;
      el.loader.appendChild(back);
      return;
    }
    S.shuffle = params.get('shuffle') === '1';
    buildOrder(0);
    S.playing = true; syncUI();
    await showAt(0, 1);
    el.loader.hidden = true;
    wake();
  }

  function buildOrder(keepIdx) {
    const idx = S.items.map((_, i) => i).filter((i) => !S.items[i].bad);
    if (S.shuffle) {
      for (let i = idx.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [idx[i], idx[j]] = [idx[j], idx[i]]; }
      const at = idx.indexOf(keepIdx);
      if (at > 0) { idx.splice(at, 1); idx.unshift(keepIdx); }
      S.pos = 0;
    } else {
      S.pos = Math.max(0, idx.indexOf(keepIdx));
    }
    S.order = idx;
  }

  // ---------------------------------------------------------------- Bilder laden
  const proxied = (u) => '/api/img?u=' + encodeURIComponent(u);
  function tryLoad(src) {
    return new Promise((res, rej) => {
      const im = new Image();
      im.referrerPolicy = 'no-referrer';
      im.decoding = 'async';
      const t = setTimeout(() => { im.src = ''; rej(new Error('timeout')); }, 15000);
      im.onload = () => { clearTimeout(t); (im.naturalWidth > 40 && im.naturalHeight > 40) ? res(src) : rej(new Error('zu klein')); };
      im.onerror = () => { clearTimeout(t); rej(new Error('error')); };
      im.src = src;
    });
  }
  async function resolveSrc(item) {
    if (S.srcCache.has(item)) return S.srcCache.get(item);
    const p = (async () => {
      const cands = [item.image];
      if (S.config.proxy && item.image.startsWith('http')) cands.push(proxied(item.image));
      if (item.thumb && item.thumb !== item.image) cands.push(item.thumb);
      for (const c of cands) { try { return await tryLoad(c); } catch {} }
      throw new Error('unladbar');
    })();
    S.srcCache.set(item, p);
    p.catch(() => {});
    return p;
  }
  function preload() {
    for (let k = 1; k <= 2; k++) {
      const i = S.order[(S.pos + k) % S.order.length];
      if (i != null) resolveSrc(S.items[i]).catch(() => {});
    }
  }

  async function showAt(pos, dir = 1) {
    if (!S.order.length) return;
    const tok = ++S.token;
    S.loading = true;
    let tries = 0;
    pos = ((pos % S.order.length) + S.order.length) % S.order.length;
    while (tries++ < 25 && S.order.length) {
      const item = S.items[S.order[pos]];
      try {
        const src = await resolveSrc(item);
        if (tok !== S.token) return;
        S.pos = pos;
        paint(item, src);
        S.loading = false;
        S.elapsed = 0;
        preload();
        return;
      } catch {
        if (tok !== S.token) return;
        item.bad = true;
        S.order.splice(pos, 1);
        if (dir < 0) pos--;
        pos = ((pos % S.order.length) + S.order.length) % S.order.length;
        updateCounter();
      }
    }
    S.loading = false;
    if (!S.order.length) {
      el.loader.hidden = false; el.loaderText.textContent = 'Keines der Bilder ließ sich laden.';
      el.loader.querySelector('.spin').hidden = true;
    }
  }

  function paint(item, src) {
    const next = 1 - S.active;
    const img = el.imgs[next], bg = el.bgs[next];
    img.src = src; img.alt = item.title || '';
    bg.style.backgroundImage = `url("${src.replace(/"/g, '%22')}")`;
    img.style.setProperty('--dur', (S.speed + 1.5) + 's');
    img.style.setProperty('--kx', (Math.random() * 4 - 2).toFixed(2) + '%');
    img.style.setProperty('--ky', (Math.random() * 4 - 2).toFixed(2) + '%');
    img.style.animation = 'none'; void img.offsetWidth; img.style.animation = '';
    img.classList.add('on'); bg.classList.add('on');
    el.imgs[S.active].classList.remove('on'); el.bgs[S.active].classList.remove('on');
    S.active = next;

    el.capTitle.textContent = item.title || '';
    el.capSource.textContent = [item.creator, item.license, item.source, item.width && item.height ? `${item.width}×${item.height}` : ''].filter(Boolean).join(' · ');
    if (item.page) el.capSource.href = item.page; else el.capSource.removeAttribute('href');
    el.caption.classList.toggle('empty', !item.title && !item.source);
    updateCounter();
    if (!el.grid.hidden) markGrid();
  }
  function updateCounter() { el.counter.textContent = S.order.length ? `${S.pos + 1} / ${S.order.length}` : ''; }

  const next = () => showAt(S.pos + 1, 1);
  const prev = () => showAt(S.pos - 1, -1);

  // ---------------------------------------------------------------- Timer
  function tick(t) {
    const dt = S.last ? t - S.last : 0; S.last = t;
    if (!el.show.hidden && S.playing && !S.loading && el.grid.hidden && S.order.length) {
      S.elapsed += dt;
      const dur = S.speed * 1000;
      el.bar.style.width = Math.min(100, (S.elapsed / dur) * 100) + '%';
      if (S.elapsed >= dur) { S.elapsed = 0; next(); }
    } else if (!S.playing) {
      el.bar.style.width = Math.min(100, (S.elapsed / (S.speed * 1000)) * 100) + '%';
    }
    requestAnimationFrame(tick);
  }
  requestAnimationFrame(tick);

  // ---------------------------------------------------------------- Steuerung
  function syncUI() {
    el.show.classList.toggle('paused', !S.playing);
    el.show.classList.toggle('ken', S.ken);
    el.show.classList.toggle('noinfo', !S.info);
    el.shuffle.classList.toggle('active', S.shuffle);
    el.ken.classList.toggle('active', S.ken);
    for (const b of el.speed.children) b.classList.toggle('active', +b.dataset.s === S.speed);
  }
  function togglePlay() { S.playing = !S.playing; syncUI(); toast(S.playing ? 'Play' : 'Pause'); wake(); }
  function setSpeed(s) {
    S.speed = s; store.set('speed', s); syncUI();
    toast(el.speed.querySelector(`[data-s="${s}"]`)?.textContent || '');
  }
  function toggleShuffle() {
    S.shuffle = !S.shuffle;
    buildOrder(S.order[S.pos]);
    updateUrlFlag('shuffle', S.shuffle ? '1' : '');
    syncUI(); updateCounter(); toast(S.shuffle ? 'Zufall an' : 'Zufall aus');
    if (!el.grid.hidden) renderGrid();
  }
  function toggleKen() { S.ken = !S.ken; store.set('ken', S.ken); syncUI(); toast(S.ken ? 'Ken Burns an' : 'Ken Burns aus'); }
  function toggleInfo() { S.info = !S.info; store.set('info', S.info); syncUI(); }
  function openOriginal() {
    const it = S.items[S.order[S.pos]]; if (!it) return;
    window.open(it.original || it.image, '_blank', 'noopener,noreferrer');
  }
  function toggleFull() {
    const d = document;
    if (d.fullscreenElement || d.webkitFullscreenElement) (d.exitFullscreen || d.webkitExitFullscreen).call(d);
    else { const r = d.documentElement; (r.requestFullscreen || r.webkitRequestFullscreen)?.call(r); }
  }
  function updateUrlFlag(k, v) {
    const p = new URLSearchParams(location.search);
    v ? p.set(k, v) : p.delete(k);
    history.replaceState(null, '', '?' + p.toString());
  }
  async function share() {
    const url = location.href;
    if (navigator.share && matchMedia('(pointer: coarse)').matches) { try { await navigator.share({ title: document.title, url }); return; } catch {} }
    try { await navigator.clipboard.writeText(url); toast('Link kopiert'); } catch { prompt('Link:', url); }
  }
  function goHome() {
    S.token++;
    if (document.fullscreenElement) document.exitFullscreen?.();
    el.show.hidden = true; el.home.hidden = false; el.grid.hidden = true;
    document.title = 'zer0s Slideshow';
    if (location.search) history.pushState(null, '', location.pathname);
    renderHome();
    el.q.focus(); el.q.select();
  }

  // Übersicht
  function renderGrid() {
    el.grid.replaceChildren(...S.order.map((i, p) => {
      const it = S.items[i];
      const b = document.createElement('button');
      b.title = it.title || '';
      const im = document.createElement('img');
      im.loading = 'lazy'; im.referrerPolicy = 'no-referrer'; im.alt = it.title || '';
      im.src = it.thumb || it.image;
      im.onerror = () => { if (S.config.proxy && !im.dataset.p) { im.dataset.p = 1; im.src = proxied(it.image); } else b.remove(); };
      b.appendChild(im);
      b.onclick = () => { toggleGrid(false); showAt(p, 1); };
      return b;
    }));
    markGrid();
  }
  function markGrid() {
    [...el.grid.children].forEach((b, p) => b.classList.toggle('cur', p === S.pos));
    el.grid.children[S.pos]?.scrollIntoView({ block: 'nearest' });
  }
  function toggleGrid(force) {
    const open = force ?? el.grid.hidden;
    el.grid.hidden = !open;
    if (open) renderGrid();
    wake();
  }

  $('#btnHome').onclick = goHome;
  $('#btnPrev').onclick = prev;
  $('#btnNext').onclick = next;
  el.play.onclick = togglePlay;
  el.shuffle.onclick = toggleShuffle;
  el.ken.onclick = toggleKen;
  $('#btnOpen').onclick = openOriginal;
  $('#btnFull').onclick = toggleFull;
  $('#btnShare').onclick = share;
  $('#btnGrid').onclick = () => toggleGrid();
  el.speed.addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return;
    const s = +b.dataset.s;
    if (s === S.speed && matchMedia('(max-width: 760px)').matches) setSpeed(SPEEDS[(SPEEDS.indexOf(s) + 1) % SPEEDS.length]);
    else setSpeed(s);
  });

  document.addEventListener('keydown', (e) => {
    if (el.show.hidden || e.ctrlKey || e.metaKey || e.altKey || el.help.open) return;
    const k = e.key.toLowerCase();
    const map = {
      arrowright: next, arrowleft: prev, ' ': togglePlay, f: toggleFull, s: toggleShuffle, k: toggleKen,
      i: toggleInfo, o: openOriginal, g: () => toggleGrid(), '?': () => el.help.showModal(),
      escape: () => { if (!el.grid.hidden) toggleGrid(false); else if (!document.fullscreenElement) goHome(); },
    };
    if (map[k]) { e.preventDefault(); map[k](); wake(); return; }
    const n = parseInt(k, 10);
    if (n >= 1 && n <= 5) setSpeed(SPEEDS[n - 1]);
  });

  // UI automatisch ausblenden
  let idleT;
  function wake() {
    el.show.classList.remove('idle');
    clearTimeout(idleT);
    idleT = setTimeout(() => { if (S.playing && el.grid.hidden && !el.show.querySelector('.dock:hover')) el.show.classList.add('idle'); }, 2600);
  }
  el.show.addEventListener('mousemove', wake);

  // Touch: wischen & tippen
  let tx = 0, ty = 0, tt = 0;
  const stage = el.show.querySelector('.stage');
  stage.addEventListener('touchstart', (e) => { const t = e.touches[0]; tx = t.clientX; ty = t.clientY; tt = Date.now(); }, { passive: true });
  stage.addEventListener('touchend', (e) => {
    const t = e.changedTouches[0]; const dx = t.clientX - tx, dy = t.clientY - ty;
    if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy)) { dx < 0 ? next() : prev(); wake(); }
    else if (Date.now() - tt < 300 && Math.abs(dx) < 10 && Math.abs(dy) < 10) {
      el.show.classList.contains('idle') ? wake() : el.show.classList.add('idle');
    }
  });
  stage.addEventListener('dblclick', toggleFull);

  // Toast
  let toastT;
  function toast(msg) {
    if (!msg) return;
    el.toast.textContent = msg; el.toast.classList.add('on');
    clearTimeout(toastT); toastT = setTimeout(() => el.toast.classList.remove('on'), 1200);
  }

  // ---------------------------------------------------------------- Routing
  function route() {
    const p = new URLSearchParams(location.search);
    if (p.get('q')) {
      el.q.value = p.get('q');
      if (p.get('engine') && engineById(p.get('engine'))) { engineSel.value = p.get('engine'); applyEngine(); }
      for (const f of FILTERS) if (el.form.elements[f]) el.form.elements[f].value = p.get(f) ?? el.form.elements[f].value;
      if (p.get('speed') && SPEEDS.includes(+p.get('speed'))) S.speed = +p.get('speed');
      start(p);
    } else {
      S.token++;
      el.show.hidden = true; el.home.hidden = false;
      renderHome();
    }
  }
  window.addEventListener('popstate', route);

  async function init() {
    try { S.config = await fetch('/api/config').then((r) => r.json()); } catch {}
    S.config.engines ||= [];
    $('#providerInfo').textContent = 'Werbefrei · selbst gehostet';
    if (S.config.defaultSafe && !savedFilters.safe) el.form.elements.safe.value = S.config.defaultSafe;
    renderEngines();
    syncUI();
    route();
  }
  init();

})();
