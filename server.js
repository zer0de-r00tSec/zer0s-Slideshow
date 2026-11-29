// zer0s Slideshow – werbefreie, selbst gehostete Bilder-Slideshow
// Keine Dependencies, benötigt Node >= 20 (fetch eingebaut).
'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const dns = require('node:dns').promises;
const net = require('node:net');
const { Readable } = require('node:stream');

const PORT = parseInt(process.env.PORT || '8080', 10);
const SEARXNG_URL = (process.env.SEARXNG_URL || '').replace(/\/+$/, '');
const ENABLE_DEMO = process.env.ENABLE_DEMO === 'true' || (process.env.PROVIDER || '').toLowerCase() === 'demo';
const MAX_RESULTS = parseInt(process.env.MAX_RESULTS || '200', 10);
const IMAGE_PROXY = (process.env.IMAGE_PROXY || 'true') !== 'false';
const DEFAULT_SAFE = process.env.DEFAULT_SAFESEARCH || 'moderate';
const CACHE_TTL = parseInt(process.env.CACHE_TTL || '900', 10) * 1000;

const UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36';
// Wikimedia verlangt einen aussagekräftigen User-Agent
const BOT_UA = 'zer0s-slideshow/1.1 (+https://github.com/zer0de-r00tSec/zer0s-Slideshow)';
const PUBLIC_DIR = path.join(__dirname, 'public');
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.ico': 'image/x-icon', '.json': 'application/json', '.webmanifest': 'application/manifest+json',
};

// ---------------------------------------------------------------- Cache
const cache = new Map();
function cacheGet(k) {
  const e = cache.get(k);
  if (!e) return null;
  if (Date.now() > e.exp) { cache.delete(k); return null; }
  return e.val;
}
function cacheSet(k, val) {
  if (cache.size > 300) cache.delete(cache.keys().next().value);
  cache.set(k, { val, exp: Date.now() + CACHE_TTL });
}

// ---------------------------------------------------------------- Helpers
async function fetchJson(url, headers = {}) {
  const r = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'application/json', 'Accept-Language': 'de-DE,de;q=0.9,en;q=0.8', ...headers }, signal: AbortSignal.timeout(15000) });
  if (!r.ok) throw new Error(`HTTP ${r.status} von ${new URL(url).host}`);
  return r.json();
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const stripHtml = (s) => String(s || '').replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim();
function hostOf(u) { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return ''; } }

// Filter, die keine Quelle selbst kann, werden anhand der Bildmaße nachgefiltert
function postFilter(items, o) {
  return items.filter((it) => {
    const w = +it.width || 0, h = +it.height || 0;
    if (!w || !h) return true;
    const m = Math.max(w, h);
    if (o.size === 'small' && m > 800) return false;
    if (o.size === 'medium' && (m < 400 || m > 1600)) return false;
    if (o.size === 'large' && m < 1000) return false;
    if (o.size === 'xlarge' && m < 1900) return false;
    const r = w / h;
    if (o.layout === 'wide' && r < 1.15) return false;
    if (o.layout === 'tall' && r > 0.87) return false;
    if (o.layout === 'square' && (r < 0.87 || r > 1.15)) return false;
    return true;
  });
}
function dedupe(items) {
  const seen = new Set();
  return items.filter((it) => (it.image && !seen.has(it.image) ? seen.add(it.image) : false));
}

// ---------------------------------------------------------------- SearXNG (Google/Bing/… über eigene Instanz)
async function searchSearxng(o) {
  const safe = { off: 0, moderate: 1, strict: 2 }[o.safe] ?? 1;
  let q = o.q.trim();
  if (o.site) q += ` site:${o.site}`;
  if (o.filetype) q += ` filetype:${o.filetype}`;
  const out = [];
  for (let p = 1; p <= 10 && out.length < o.limit * 1.5; p++) {
    const which = o.sxEngine ? `engines=${encodeURIComponent(o.sxEngine)}` : 'categories=images';
    const u = `${SEARXNG_URL}/search?format=json&${which}&language=all&safesearch=${safe}&pageno=${p}&q=${encodeURIComponent(q)}`;
    let data;
    try { data = await fetchJson(u); }
    catch (e) {
      if (p > 1) break;
      if (/HTTP 403/.test(e.message)) throw new Error('SearXNG verweigert JSON – in settings.yml unter search.formats "json" eintragen');
      if (/HTTP 429/.test(e.message)) throw new Error('SearXNG drosselt – in settings.yml server.limiter auf false setzen');
      if (!/^HTTP/.test(e.message)) throw new Error(`nicht erreichbar unter ${SEARXNG_URL} – läuft der Container, stimmt SEARXNG_URL?`);
      throw e;
    }
    const res = data.results || [];
    if (!res.length) {
      // Suchmaschine hat geblockt/Timeout → verständlich melden statt "keine Bilder"
      if (p === 1 && data.unresponsive_engines?.length) {
        const why = data.unresponsive_engines.map((x) => (o.sxEngine ? x[1] : `${prettyEngine(x[0])}: ${x[1]}`)).join(', ');
        throw new Error(`antwortet gerade nicht (${why}) – andere Suchmaschine wählen`);
      }
      break;
    }
    for (const r of res) {
      if (!r.img_src) continue;
      let w, h;
      const m = String(r.resolution || '').match(/(\d+)\s*[x×]\s*(\d+)/);
      if (m) { w = +m[1]; h = +m[2]; }
      out.push({ image: r.img_src, original: r.img_src, thumb: r.thumbnail_src || r.img_src, title: stripHtml(r.title), page: r.url || '', source: hostOf(r.url), width: w, height: h });
    }
  }
  return out;
}

// Aktive Bild-Suchmaschinen direkt bei SearXNG erfragen (/config), 10 min gecacht.
// So tauchen nach SearXNG-Updates neue/reparierte Suchmaschinen automatisch auf.
const SX_ORDER = ['google images', 'bing images', 'duckduckgo images', 'brave.images', 'qwant images', 'startpage images', 'yandex images', 'mojeek images'];
const SX_NAMES = { 'google images': 'Google', 'bing images': 'Bing', 'duckduckgo images': 'DuckDuckGo', 'brave.images': 'Brave', 'qwant images': 'Qwant', 'yandex images': 'Yandex', 'startpage images': 'Startpage', 'wikicommons.images': 'Wikimedia Commons', 'google cse images': 'Google CSE', 'flickr_api': 'Flickr' };
function prettyEngine(name) {
  if (SX_NAMES[name]) return SX_NAMES[name];
  const base = String(name).replace(/[._ ]?images?$/i, '').replace(/[._]+/g, ' ').trim();
  return base.replace(/\b\w/g, (c) => c.toUpperCase()) || name;
}
let sxCache = { at: 0, list: [] };
async function searxngEngines() {
  if (!SEARXNG_URL) return [];
  if (Date.now() - sxCache.at < 10 * 60 * 1000) return sxCache.list;
  try {
    const cfg = await fetchJson(`${SEARXNG_URL}/config`);
    const list = (cfg.engines || [])
      .filter((e) => e.enabled !== false && (e.categories || []).includes('images'))
      .filter((e) => !['wikicommons.images', 'openverse'].includes(e.name)) // gibt es direkt als eigene Quelle
      .map((e) => e.name)
      .sort((a, b) => {
        const ia = SX_ORDER.indexOf(a), ib = SX_ORDER.indexOf(b);
        if (ia !== ib) return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
        return prettyEngine(a).localeCompare(prettyEngine(b));
      });
    sxCache = { at: Date.now(), list };
  } catch (e) {
    console.error('[searxng] Suchmaschinen-Liste nicht abrufbar:', e.message);
    sxCache = { at: Date.now() - 9 * 60 * 1000, list: sxCache.list }; // in 1 min erneut versuchen
  }
  return sxCache.list;
}

// ---------------------------------------------------------------- Openverse (offene API, CC-Bilder, u. a. Flickr)
const OV_SIZE = { small: 'small', medium: 'medium', large: 'large', xlarge: 'large' };
const OV_RATIO = { wide: 'wide', tall: 'tall', square: 'square' };
const OV_CAT = { photo: 'photograph', illustration: 'illustration', art: 'digitized_artwork' };
const OV_EXT = { jpg: 'jpg', png: 'png', gif: 'gif', svg: 'svg' };
const OV_LIC = { public: { license: 'cc0,pdm' }, commercial: { license_type: 'commercial' }, modify: { license_type: 'modification' }, modifycommercially: { license_type: 'commercial,modification' } };

async function searchOpenverse(o) {
  const out = [];
  const pages = Math.min(12, Math.ceil(o.limit / 20) + 1);
  for (let page = 1; page <= pages && out.length < o.limit * 1.3; page++) {
    const p = new URLSearchParams({ q: o.q.trim(), page_size: '20', page: String(page), mature: o.safe === 'off' ? 'true' : 'false' });
    if (OV_SIZE[o.size]) p.set('size', OV_SIZE[o.size]);
    if (OV_RATIO[o.layout]) p.set('aspect_ratio', OV_RATIO[o.layout]);
    if (OV_CAT[o.type]) p.set('category', OV_CAT[o.type]);
    if (OV_EXT[o.filetype]) p.set('extension', OV_EXT[o.filetype]);
    for (const [k, v] of Object.entries(OV_LIC[o.license] || {})) p.set(k, v);
    let data;
    try { data = await fetchJson(`https://api.openverse.org/v1/images/?${p}`, { 'User-Agent': BOT_UA }); }
    catch (e) { if (page === 1) throw e; break; }
    for (const r of data.results || []) {
      const lic = r.license ? `CC ${String(r.license).toUpperCase()}${r.license_version ? ' ' + r.license_version : ''}`.replace('CC CC0', 'CC0').replace('CC PDM', 'Public Domain') : '';
      out.push({ image: r.url, original: r.url, thumb: r.thumbnail || r.url, title: r.title || '', page: r.foreign_landing_url || '', source: r.source || r.provider || hostOf(r.url), creator: r.creator || '', license: lic, width: r.width, height: r.height });
    }
    if (page >= (data.page_count || 1)) break;
  }
  return out;
}

// ---------------------------------------------------------------- Wikimedia Commons (riesiges Archiv, frei lizenziert)
const WM_MIME = { jpg: 'image/jpeg', png: 'image/png', gif: 'image/gif', svg: 'image/svg+xml', webp: 'image/webp', tif: 'image/tiff' };

async function searchWikimedia(o) {
  let q = o.q.trim();
  q += WM_MIME[o.filetype] ? ` filemime:${WM_MIME[o.filetype]}` : ' filetype:bitmap';
  const out = [];
  let offset = 0;
  for (let i = 0; i < 6 && out.length < o.limit * 1.3 && offset != null; i++) {
    const p = new URLSearchParams({
      action: 'query', format: 'json', formatversion: '2', generator: 'search', gsrsearch: q, gsrnamespace: '6',
      gsrlimit: '50', gsroffset: String(offset), prop: 'imageinfo', iiprop: 'url|size|extmetadata', iiurlwidth: '1920',
      iiextmetadatafilter: 'ObjectName|Artist|LicenseShortName',
    });
    let data;
    try { data = await fetchJson(`https://commons.wikimedia.org/w/api.php?${p}`, { 'User-Agent': BOT_UA }); }
    catch (e) { if (i === 0) throw e; break; }
    const pages = (data.query?.pages || []).sort((a, b) => (a.index || 0) - (b.index || 0));
    for (const pg of pages) {
      const ii = pg.imageinfo?.[0];
      if (!ii?.url) continue;
      const md = ii.extmetadata || {};
      const title = stripHtml(md.ObjectName?.value) || pg.title.replace(/^File:/, '').replace(/\.[a-z0-9]+$/i, '').replace(/_/g, ' ');
      out.push({ image: ii.thumburl || ii.url, original: ii.url, thumb: ii.thumburl ? ii.thumburl.replace('/1920px-', '/400px-') : ii.url, title, page: ii.descriptionurl || '', source: 'Wikimedia Commons', creator: stripHtml(md.Artist?.value).slice(0, 80), license: stripHtml(md.LicenseShortName?.value), width: ii.width, height: ii.height });
    }
    offset = data.continue?.gsroffset ?? null;
    if (offset != null) await sleep(150);
  }
  return out;
}

// ---------------------------------------------------------------- Mix: Wikimedia + Openverse abwechselnd
async function searchMix(o) {
  const [a, b] = await Promise.allSettled([searchWikimedia(o), searchOpenverse(o)]);
  const A = a.status === 'fulfilled' ? a.value : [], B = b.status === 'fulfilled' ? b.value : [];
  if (!A.length && !B.length) throw (a.reason || b.reason || new Error('Keine Treffer'));
  const out = [];
  for (let i = 0; i < Math.max(A.length, B.length); i++) { if (A[i]) out.push(A[i]); if (B[i]) out.push(B[i]); }
  return out;
}

// ---------------------------------------------------------------- Demo (offline, zum Testen)
function searchDemo(o) {
  return Array.from({ length: 24 }, (_, i) => ({
    image: `/demo/${i}.svg?q=${encodeURIComponent(o.q)}`, thumb: `/demo/${i}.svg?q=${encodeURIComponent(o.q)}`,
    title: `${o.q} – Demo-Bild ${i + 1}`, page: '', source: 'demo.local', width: 1920, height: 1080,
  }));
}
function demoSvg(i, q) {
  const h1 = (i * 47) % 360, h2 = (h1 + 60 + i * 13) % 360;
  const esc = String(q).replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' }[c]));
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1920" height="1080" viewBox="0 0 1920 1080">
<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="hsl(${h1},70%,45%)"/><stop offset="1" stop-color="hsl(${h2},70%,20%)"/></linearGradient></defs>
<rect width="1920" height="1080" fill="url(#g)"/>
<circle cx="${400 + i * 53 % 1100}" cy="${300 + i * 37 % 500}" r="${180 + i * 11 % 200}" fill="hsla(${h2},90%,70%,.25)"/>
<text x="960" y="540" font-family="sans-serif" font-size="120" font-weight="700" fill="#fff" text-anchor="middle" dominant-baseline="middle">${esc}</text>
<text x="960" y="680" font-family="sans-serif" font-size="56" fill="rgba(255,255,255,.7)" text-anchor="middle">#${i + 1}</text></svg>`;
}

// ---------------------------------------------------------------- Quellen-Registry (wird ans Frontend gemeldet)
const ENGINES = {
  searxng: { label: 'Alle Suchmaschinen', group: 'Websuche (SearXNG)', hint: 'Google, Bing, DuckDuckGo & Co. gemischt über deine SearXNG-Instanz', fn: searchSearxng, filters: ['site', 'safe', 'size', 'layout', 'filetype'], enabled: !!SEARXNG_URL },
  mix: { group: 'Freie Archive', label: 'Frei (Commons + Openverse)', hint: 'Frei lizenzierte Bilder, kein Key nötig', fn: searchMix, filters: ['size', 'layout', 'filetype'], enabled: true },
  wikimedia: { group: 'Freie Archive', label: 'Wikimedia Commons', hint: 'Über 100 Mio. freie Bilder, stark bei Kunst & Geschichte', fn: searchWikimedia, filters: ['size', 'layout', 'filetype'], enabled: true },
  openverse: { group: 'Freie Archive', label: 'Openverse', hint: 'Creative-Commons-Bilder (Flickr u. a.), englische Begriffe finden mehr', fn: searchOpenverse, filters: ['safe', 'size', 'layout', 'filetype', 'type', 'license'], enabled: true },
  demo: { group: 'Test', label: 'Demo (offline)', hint: 'Testbilder ohne Internet', fn: searchDemo, filters: [], enabled: ENABLE_DEMO },
};
const enabledEngines = () => Object.entries(ENGINES).filter(([, e]) => e.enabled).map(([id]) => id);
const SX_PREFIX = 'sx:';
let DEFAULT_ENGINE = (process.env.DEFAULT_ENGINE || process.env.PROVIDER || '').toLowerCase();
// erlaubt auch z. B. DEFAULT_ENGINE="sx:google images" oder einfach "google"
if (DEFAULT_ENGINE && !ENGINES[DEFAULT_ENGINE] && SEARXNG_URL && !DEFAULT_ENGINE.startsWith(SX_PREFIX)) {
  const hit = Object.entries(SX_NAMES).find(([, v]) => v.toLowerCase() === DEFAULT_ENGINE);
  if (hit) DEFAULT_ENGINE = SX_PREFIX + hit[0];
}
if (!ENGINES[DEFAULT_ENGINE]?.enabled && !(DEFAULT_ENGINE.startsWith(SX_PREFIX) && SEARXNG_URL)) DEFAULT_ENGINE = SEARXNG_URL ? 'searxng' : 'mix';

async function engineList() {
  const out = [];
  for (const id of enabledEngines()) {
    const e = ENGINES[id];
    out.push({ id, label: e.label, group: e.group, hint: e.hint, filters: e.filters });
    if (id === 'searxng') {
      for (const name of await searxngEngines()) {
        out.push({ id: SX_PREFIX + name, label: prettyEngine(name), group: e.group, hint: `Nur ${prettyEngine(name)} über deine SearXNG-Instanz`, filters: e.filters });
      }
    }
  }
  return out;
}

// ---------------------------------------------------------------- Bild-Proxy (gegen Hotlink-Sperren, mit SSRF-Schutz)
function isPrivateIp(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
  }
  const v = ip.toLowerCase();
  if (v.startsWith('::ffff:')) return isPrivateIp(v.slice(7));
  return v === '::1' || v === '::' || v.startsWith('fc') || v.startsWith('fd') || v.startsWith('fe80');
}

async function proxyImage(req, res, target) {
  let u;
  try { u = new URL(target); } catch { return send(res, 400, 'Ungültige URL'); }
  if (!/^https?:$/.test(u.protocol)) return send(res, 400, 'Nur http/https');
  try {
    const addrs = net.isIP(u.hostname) ? [{ address: u.hostname }] : await dns.lookup(u.hostname, { all: true });
    if (addrs.some((a) => isPrivateIp(a.address))) return send(res, 403, 'Private Adressen sind gesperrt');
  } catch { return send(res, 502, 'DNS-Fehler'); }
  try {
    const r = await fetch(u, { headers: { 'User-Agent': UA, Accept: 'image/avif,image/webp,image/*,*/*;q=0.8', Referer: `${u.protocol}//${u.host}/` }, redirect: 'follow', signal: AbortSignal.timeout(20000) });
    const ct = r.headers.get('content-type') || '';
    if (!r.ok || !ct.startsWith('image/')) return send(res, 502, 'Kein Bild');
    const len = parseInt(r.headers.get('content-length') || '0', 10);
    if (len > 40 * 1024 * 1024) return send(res, 413, 'Bild zu groß');
    res.writeHead(200, { 'Content-Type': ct, 'Cache-Control': 'public, max-age=86400', ...(len ? { 'Content-Length': len } : {}) });
    Readable.fromWeb(r.body).on('error', () => res.destroy()).pipe(res);
  } catch { send(res, 502, 'Bild konnte nicht geladen werden'); }
}

// ---------------------------------------------------------------- HTTP
function send(res, code, body, type = 'text/plain; charset=utf-8') {
  if (res.headersSent) return res.end();
  res.writeHead(code, { 'Content-Type': type });
  res.end(body);
}
function json(res, code, obj) { send(res, code, JSON.stringify(obj), 'application/json; charset=utf-8'); }

async function handleSearch(res, params) {
  const engineId = (params.get('engine') || DEFAULT_ENGINE).toLowerCase();
  let engine = ENGINES[engineId];
  let sxEngine = '';
  if (engineId.startsWith(SX_PREFIX) && SEARXNG_URL) {
    sxEngine = engineId.slice(SX_PREFIX.length);
    if (!(await searxngEngines()).includes(sxEngine)) return json(res, 400, { error: `${prettyEngine(sxEngine)} ist in deinem SearXNG nicht aktiv` });
    engine = { ...ENGINES.searxng, label: prettyEngine(sxEngine) };
  }
  if (!engine?.enabled) return json(res, 400, { error: `Quelle "${engineId}" ist nicht verfügbar` });
  const allowed = new Set(engine.filters);
  const pick = (k, d = '') => (allowed.has(k) ? params.get(k) || d : d);
  const o = {
    q: (params.get('q') || '').slice(0, 300),
    site: pick('site').replace(/[^a-z0-9.\-]/gi, '').slice(0, 100),
    safe: pick('safe', DEFAULT_SAFE),
    size: pick('size'),
    layout: pick('layout'),
    type: pick('type'),
    license: pick('license'),
    filetype: pick('filetype').replace(/[^a-z]/gi, '').slice(0, 5),
    sxEngine,
    limit: Math.max(1, Math.min(MAX_RESULTS, parseInt(params.get('limit') || String(MAX_RESULTS), 10) || MAX_RESULTS)),
  };
  if (!o.q.trim()) return json(res, 400, { error: 'Suchbegriff fehlt' });
  const key = engineId + JSON.stringify(o);
  let results = cacheGet(key);
  if (!results) {
    try { results = dedupe(postFilter(await engine.fn(o), o)).slice(0, o.limit); }
    catch (e) { console.error(`[search:${engineId}]`, e.message); return json(res, 502, { error: `${engine.label}: ${e.message}` }); }
    if (results.length) cacheSet(key, results);
    console.log(`[search:${engineId}] "${o.q}" → ${results.length} Bilder`);
  }
  json(res, 200, { engine: engineId, count: results.length, results });
}

// index.html bekommt Versions-Parameter an app.js/style.css (Hash des Inhalts),
// damit Browser nach einem Update nie altes JavaScript aus dem Cache verwenden.
const ASSET_VERSION = (() => {
  const h = require('node:crypto').createHash('sha1');
  for (const f of ['app.js', 'style.css']) { try { h.update(fs.readFileSync(path.join(PUBLIC_DIR, f))); } catch {} }
  return h.digest('hex').slice(0, 10);
})();
const INDEX_HTML = fs.readFileSync(path.join(PUBLIC_DIR, 'index.html'), 'utf8')
  .replace('src="/app.js"', `src="/app.js?v=${ASSET_VERSION}"`)
  .replace('href="/style.css"', `href="/style.css?v=${ASSET_VERSION}"`);

function sendIndex(res) {
  res.writeHead(200, { 'Content-Type': MIME['.html'], 'Cache-Control': 'no-cache, must-revalidate' });
  res.end(INDEX_HTML);
}

function serveStatic(req, res, pathname, search) {
  if (pathname === '/' || pathname === '/index.html') return sendIndex(res);
  const file = path.normalize(path.join(PUBLIC_DIR, pathname));
  if (!file.startsWith(PUBLIC_DIR)) return send(res, 403, 'Forbidden');
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) return sendIndex(res);
    const ext = path.extname(file);
    // Versionierte Dateien dürfen lange gecacht werden, alles andere wird jedes Mal geprüft
    const cc = search.has('v') ? 'public, max-age=31536000, immutable' : 'no-cache';
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream', 'Cache-Control': cc, 'Last-Modified': st.mtime.toUTCString() });
    fs.createReadStream(file).pipe(res);
  });
}

const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x');
  try {
    if (u.pathname === '/api/search') return await handleSearch(res, u.searchParams);
    if (u.pathname === '/api/config') {
      return json(res, 200, {
        defaultEngine: DEFAULT_ENGINE, proxy: IMAGE_PROXY, maxResults: MAX_RESULTS, defaultSafe: DEFAULT_SAFE,
        engines: await engineList(),
      });
    }
    if (u.pathname === '/api/img') {
      if (!IMAGE_PROXY) return send(res, 404, 'Proxy deaktiviert');
      return await proxyImage(req, res, u.searchParams.get('u') || '');
    }
    if (u.pathname === '/healthz') return send(res, 200, 'ok');
    const dm = u.pathname.match(/^\/demo\/(\d+)\.svg$/);
    if (dm && ENABLE_DEMO) return send(res, 200, demoSvg(+dm[1], u.searchParams.get('q') || 'Demo'), 'image/svg+xml');
    serveStatic(req, res, u.pathname, u.searchParams);
  } catch (e) {
    console.error(e);
    send(res, 500, 'Interner Fehler');
  }
});

server.listen(PORT, () => console.log(`zer0s Slideshow läuft auf http://0.0.0.0:${PORT}  (Quellen: ${enabledEngines().join(', ')}; Standard: ${DEFAULT_ENGINE}; Proxy: ${IMAGE_PROXY})`));
for (const s of ['SIGTERM', 'SIGINT']) process.on(s, () => server.close(() => process.exit(0)));
