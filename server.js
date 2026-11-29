// theslideshow 2027 – werbefreie, selbst gehostete Bilder-Slideshow
// Keine Dependencies, benötigt Node >= 20 (fetch eingebaut).
'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const dns = require('node:dns').promises;
const net = require('node:net');
const { Readable } = require('node:stream');

const PORT = parseInt(process.env.PORT || '8080', 10);
const PROVIDER = (process.env.PROVIDER || 'duckduckgo').toLowerCase(); // duckduckgo | searxng | google | demo
const SEARXNG_URL = (process.env.SEARXNG_URL || '').replace(/\/+$/, '');
const GOOGLE_API_KEY = process.env.GOOGLE_API_KEY || '';
const GOOGLE_CX = process.env.GOOGLE_CX || '';
const MAX_RESULTS = parseInt(process.env.MAX_RESULTS || '200', 10);
const IMAGE_PROXY = (process.env.IMAGE_PROXY || 'true') !== 'false';
const DEFAULT_SAFE = process.env.DEFAULT_SAFESEARCH || 'moderate';
const CACHE_TTL = parseInt(process.env.CACHE_TTL || '900', 10) * 1000;

const UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36';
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
async function fetchText(url, opts = {}) {
  const r = await fetch(url, { ...opts, headers: { 'User-Agent': UA, 'Accept-Language': 'de-DE,de;q=0.9,en;q=0.8', ...(opts.headers || {}) }, signal: AbortSignal.timeout(15000) });
  if (!r.ok) throw new Error(`HTTP ${r.status} von ${new URL(url).host}`);
  return r.text();
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function buildQuery(o) {
  let q = o.q.trim();
  if (o.site) q += ` site:${o.site.trim()}`;
  if (o.filetype && PROVIDER !== 'google') q += ` filetype:${o.filetype}`;
  return q;
}

// ---------------------------------------------------------------- DuckDuckGo
const DDG_SIZE = { small: 'Small', medium: 'Medium', large: 'Large', xlarge: 'Wallpaper' };
const DDG_TYPE = { photo: 'photo', clipart: 'clipart', lineart: 'line', gif: 'gif', transparent: 'transparent', face: 'photo' };
const DDG_LAYOUT = { square: 'Square', tall: 'Tall', wide: 'Wide' };
const DDG_LICENSE = { public: 'Public', share: 'Share', sharecommercially: 'ShareCommercially', modify: 'Modify', modifycommercially: 'ModifyCommercially' };
const DDG_COLOR = {
  color: 'color', gray: 'Monochrome', red: 'Red', orange: 'Orange', yellow: 'Yellow', green: 'Green',
  teal: 'Teal', blue: 'Blue', purple: 'Purple', pink: 'Pink', white: 'White', black: 'Black', brown: 'Brown',
};
const DDG_SAFE = { strict: '1', moderate: '-1', off: '-2' };

async function ddgVqd(q) {
  const html = await fetchText(`https://duckduckgo.com/?q=${encodeURIComponent(q)}&iax=images&ia=images`);
  const m = html.match(/vqd=["']?([\d-]+)["']?/) || html.match(/vqd%3D([\d-]+)/);
  if (!m) throw new Error('DuckDuckGo-Token (vqd) nicht gefunden');
  return m[1];
}

async function searchDuckDuckGo(o) {
  const q = buildQuery(o);
  const vqd = await ddgVqd(q);
  const f = [
    `size:${DDG_SIZE[o.size] || ''}`,
    `color:${DDG_COLOR[o.color] || ''}`,
    `type:${DDG_TYPE[o.type] || ''}`,
    `layout:${DDG_LAYOUT[o.layout] || ''}`,
    `license:${DDG_LICENSE[o.license] || ''}`,
  ].join(',');
  const safe = DDG_SAFE[o.safe] || DDG_SAFE.moderate;
  let url = `https://duckduckgo.com/i.js?l=${encodeURIComponent(o.region || 'wt-wt')}&o=json&q=${encodeURIComponent(q)}&vqd=${vqd}&f=${encodeURIComponent(f)}&p=${safe === '-2' ? '-1' : '1'}`;
  const headers = { Referer: 'https://duckduckgo.com/', Accept: 'application/json, text/javascript, */*; q=0.01', Cookie: `p=${safe}` };
  const out = [];
  const seen = new Set();
  for (let page = 0; page < 10 && out.length < o.limit && url; page++) {
    let data;
    try { data = JSON.parse(await fetchText(url, { headers })); }
    catch (e) { if (page === 0) throw e; break; }
    for (const r of data.results || []) {
      if (!r.image || seen.has(r.image)) continue;
      seen.add(r.image);
      out.push({ image: r.image, thumb: r.thumbnail, title: r.title || '', page: r.url || '', source: r.source || hostOf(r.url), width: r.width, height: r.height });
    }
    url = data.next ? `https://duckduckgo.com/${data.next}&vqd=${vqd}` : null;
    if (url) await sleep(350);
  }
  return out;
}

// ---------------------------------------------------------------- SearXNG
async function searchSearxng(o) {
  if (!SEARXNG_URL) throw new Error('SEARXNG_URL ist nicht gesetzt');
  const safe = { off: 0, moderate: 1, strict: 2 }[o.safe] ?? 1;
  const out = [];
  const seen = new Set();
  for (let p = 1; p <= 8 && out.length < o.limit; p++) {
    const u = `${SEARXNG_URL}/search?format=json&categories=images&safesearch=${safe}&pageno=${p}&q=${encodeURIComponent(buildQuery(o))}`;
    const data = JSON.parse(await fetchText(u, { headers: { Accept: 'application/json' } }));
    const res = data.results || [];
    if (!res.length) break;
    for (const r of res) {
      const img = r.img_src;
      if (!img || seen.has(img)) continue;
      seen.add(img);
      let w, h;
      const m = String(r.resolution || '').match(/(\d+)\s*[x×]\s*(\d+)/);
      if (m) { w = +m[1]; h = +m[2]; }
      out.push({ image: img, thumb: r.thumbnail_src || img, title: r.title || '', page: r.url || '', source: hostOf(r.url), width: w, height: h });
    }
  }
  return out;
}

// ---------------------------------------------------------------- Google Custom Search
const G_SIZE = { small: 'small', medium: 'medium', large: 'xlarge', xlarge: 'huge' };
const G_TYPE = { face: 'face', photo: 'photo', clipart: 'clipart', lineart: 'lineart', gif: 'animated' };
const G_COLOR = { red: 'red', orange: 'orange', yellow: 'yellow', green: 'green', teal: 'teal', blue: 'blue', purple: 'purple', pink: 'pink', white: 'white', gray: 'gray', black: 'black', brown: 'brown' };
const G_LICENSE = { public: 'cc_publicdomain', share: 'cc_noncommercial', sharecommercially: 'cc_attribute', modify: 'cc_nonderived', modifycommercially: 'cc_sharealike' };

async function searchGoogle(o) {
  if (!GOOGLE_API_KEY || !GOOGLE_CX) throw new Error('GOOGLE_API_KEY und GOOGLE_CX müssen gesetzt sein');
  const out = [];
  const limit = Math.min(o.limit, 100); // Google liefert max. 100
  for (let start = 1; start <= 91 && out.length < limit; start += 10) {
    const p = new URLSearchParams({ key: GOOGLE_API_KEY, cx: GOOGLE_CX, q: buildQuery(o), searchType: 'image', num: '10', start: String(start), safe: o.safe === 'off' ? 'off' : 'active' });
    if (G_SIZE[o.size]) p.set('imgSize', G_SIZE[o.size]);
    if (G_TYPE[o.type]) p.set('imgType', G_TYPE[o.type]);
    if (o.color === 'gray') p.set('imgColorType', 'gray');
    else if (o.color === 'color') p.set('imgColorType', 'color');
    else if (G_COLOR[o.color]) p.set('imgDominantColor', G_COLOR[o.color]);
    if (G_LICENSE[o.license]) p.set('rights', G_LICENSE[o.license]);
    if (o.filetype) p.set('fileType', o.filetype);
    const data = JSON.parse(await fetchText(`https://www.googleapis.com/customsearch/v1?${p}`));
    const items = data.items || [];
    for (const it of items) {
      out.push({ image: it.link, thumb: it.image?.thumbnailLink, title: it.title || '', page: it.image?.contextLink || '', source: it.displayLink || hostOf(it.image?.contextLink), width: it.image?.width, height: it.image?.height });
    }
    if (items.length < 10) break;
  }
  return out;
}

// ---------------------------------------------------------------- Demo (offline, zum Testen)
function searchDemo(o) {
  const n = Math.min(o.limit, 24);
  return Array.from({ length: n }, (_, i) => ({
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
function hostOf(u) { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return ''; } }
function send(res, code, body, type = 'text/plain; charset=utf-8') {
  if (res.headersSent) return res.end();
  res.writeHead(code, { 'Content-Type': type });
  res.end(body);
}
function json(res, code, obj) { send(res, code, JSON.stringify(obj), 'application/json; charset=utf-8'); }

const PROVIDERS = { duckduckgo: searchDuckDuckGo, searxng: searchSearxng, google: searchGoogle, demo: searchDemo };

async function handleSearch(res, params) {
  const o = {
    q: (params.get('q') || '').slice(0, 300),
    site: (params.get('site') || '').replace(/[^a-z0-9.\-]/gi, '').slice(0, 100),
    safe: params.get('safe') || DEFAULT_SAFE,
    size: params.get('size') || 'large',
    color: params.get('color') || '',
    type: params.get('type') || '',
    layout: params.get('layout') || '',
    license: params.get('license') || '',
    filetype: (params.get('filetype') || '').replace(/[^a-z]/gi, '').slice(0, 5),
    region: (params.get('region') || '').replace(/[^a-z\-]/gi, '').slice(0, 10),
    limit: Math.max(1, Math.min(MAX_RESULTS, parseInt(params.get('limit') || String(MAX_RESULTS), 10) || MAX_RESULTS)),
  };
  if (!o.q.trim()) return json(res, 400, { error: 'Suchbegriff fehlt' });
  const provider = PROVIDERS[PROVIDER];
  if (!provider) return json(res, 500, { error: `Unbekannter PROVIDER "${PROVIDER}"` });
  const key = JSON.stringify(o);
  let results = cacheGet(key);
  if (!results) {
    try { results = await provider(o); }
    catch (e) { console.error('[search]', e.message); return json(res, 502, { error: `Suche fehlgeschlagen: ${e.message}` }); }
    if (results.length) cacheSet(key, results);
  }
  json(res, 200, { provider: PROVIDER, proxy: IMAGE_PROXY, count: results.length, results });
}

function serveStatic(req, res, pathname) {
  let p = pathname === '/' ? '/index.html' : pathname;
  const file = path.normalize(path.join(PUBLIC_DIR, p));
  if (!file.startsWith(PUBLIC_DIR)) return send(res, 403, 'Forbidden');
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) {
      // SPA-Fallback
      return fs.createReadStream(path.join(PUBLIC_DIR, 'index.html')).on('open', () => res.writeHead(200, { 'Content-Type': MIME['.html'] })).pipe(res);
    }
    const ext = path.extname(file);
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream', 'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=3600' });
    fs.createReadStream(file).pipe(res);
  });
}

const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x');
  try {
    if (u.pathname === '/api/search') return await handleSearch(res, u.searchParams);
    if (u.pathname === '/api/config') return json(res, 200, { provider: PROVIDER, proxy: IMAGE_PROXY, maxResults: MAX_RESULTS, defaultSafe: DEFAULT_SAFE });
    if (u.pathname === '/api/img') {
      if (!IMAGE_PROXY) return send(res, 404, 'Proxy deaktiviert');
      return await proxyImage(req, res, u.searchParams.get('u') || '');
    }
    if (u.pathname === '/healthz') return send(res, 200, 'ok');
    const dm = u.pathname.match(/^\/demo\/(\d+)\.svg$/);
    if (dm) return send(res, 200, demoSvg(+dm[1], u.searchParams.get('q') || 'Demo'), 'image/svg+xml');
    serveStatic(req, res, u.pathname);
  } catch (e) {
    console.error(e);
    send(res, 500, 'Interner Fehler');
  }
});

server.listen(PORT, () => console.log(`theslideshow läuft auf http://0.0.0.0:${PORT}  (Provider: ${PROVIDER}, Proxy: ${IMAGE_PROXY})`));
for (const s of ['SIGTERM', 'SIGINT']) process.on(s, () => server.close(() => process.exit(0)));
