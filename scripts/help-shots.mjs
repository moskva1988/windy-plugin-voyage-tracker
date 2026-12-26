#!/usr/bin/env node
/**
 * Generates the pictures of the illustrated guide (src/help/helpImages.generated.ts) from the
 * BUILT plugin, and preview PNGs for review (help-preview/).
 *
 *   npm run help-shots
 *
 * How: builds the plugin, writes a throw-away harness page (temp folder) that loads
 * dist/plugin.js against mocked Windy modules (`W`) and a mocked Leaflet (`L`) that draws on a
 * plain schematic map (sea colour, Natural Earth land outline shipped with the plugin, the
 * plugin's own lines / markers / ships, and a harness-drawn "storm area"). No Windy imagery is
 * used. A fixed demo voyage (Singapore → Hong Kong, a noon report, a deviation around the storm)
 * and a fixed clock make the output deterministic. Chrome (the one installed on this Mac, or
 * $CHROME) runs headless with a temporary profile and is driven through the DevTools protocol
 * with Node's built-in WebSocket (Node ≥ 22) — no puppeteer / playwright. Numbered callouts are
 * drawn by the harness around the real elements, so they follow UI changes. Images are WebP.
 */
import { spawn, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const CHROME = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const OUT_MODULE = join(ROOT, 'src/help/helpImages.generated.ts');
const PREVIEW = join(ROOT, 'help-preview');
const QUALITY = Number(process.env.HELP_QUALITY || 62);
const WIN_W = 1280;
const WIN_H = 1400;

const log = (...a) => console.log('[help-shots]', ...a);
const sleep = ms => new Promise(r => setTimeout(r, ms));

function build() {
    const r = spawnSync('npm', ['run', 'build'], { cwd: ROOT, stdio: ['ignore', 'ignore', 'inherit'] });
    if (r.status !== 0) {
        throw new Error('npm run build failed');
    }
}

// ------------------------------------------------------------------ minimal CDP client

export class Cdp {
    constructor(ws) {
        this.ws = ws;
        this.id = 0;
        this.pending = new Map();
        this.listeners = [];
        ws.addEventListener('message', ev => {
            const m = JSON.parse(typeof ev.data === 'string' ? ev.data : Buffer.from(ev.data).toString());
            if (m.id && this.pending.has(m.id)) {
                const { res, rej } = this.pending.get(m.id);
                this.pending.delete(m.id);
                m.error ? rej(new Error(`${m.error.message} ${m.error.data ?? ''}`)) : res(m.result);
            } else if (m.method) {
                this.listeners = this.listeners.filter(l => !(l.method === m.method && (l.cb(m.params), l.once)));
            }
        });
    }
    send(method, params = {}) {
        const id = ++this.id;
        this.ws.send(JSON.stringify({ id, method, params }));
        return new Promise((res, rej) => this.pending.set(id, { res, rej }));
    }
    once(method) {
        return new Promise(res => this.listeners.push({ method, cb: res, once: true }));
    }
    async eval(expression) {
        const r = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
        if (r.exceptionDetails) {
            throw new Error(`page: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`);
        }
        return r.result.value;
    }
}

export async function launch(dir) {
    const profile = join(dir, 'profile');
    const proc = spawn(
        CHROME,
        [
            '--headless=new',
            // our own pictures and checks must not be counted as users: the usage counter is unreachable here
            // (VT_COUNTER_TEST=1 lets one mark through, for an end-to-end check; delete that row afterwards)
            ...(process.env.VT_COUNTER_TEST === '1' ? [] : ['--host-resolver-rules=MAP *.workers.dev 0.0.0.0']),
            '--disable-gpu',
            '--no-first-run',
            '--no-default-browser-check',
            '--hide-scrollbars',
            '--allow-file-access-from-files',
            '--force-device-scale-factor=1',
            '--font-render-hinting=none',
            '--remote-debugging-port=0',
            `--user-data-dir=${profile}`,
            'about:blank',
        ],
        { stdio: 'ignore' },
    );
    const portFile = join(profile, 'DevToolsActivePort');
    for (let i = 0; i < 150 && !existsSync(portFile); i++) {
        await sleep(100);
    }
    if (!existsSync(portFile)) {
        proc.kill();
        throw new Error(`Chrome did not start (${CHROME})`);
    }
    await sleep(200);
    const port = readFileSync(portFile, 'utf8').split('\n')[0].trim();
    const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
    const page = list.find(t => t.type === 'page');
    const ws = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((res, rej) => {
        ws.addEventListener('open', res, { once: true });
        ws.addEventListener('error', rej, { once: true });
    });
    const cdp = new Cdp(ws);
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    return { proc, cdp, ws };
}

export async function setSize(cdp, width, height, mobile = false) {
    await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile });
}

async function open(cdp, url) {
    return open_(cdp, url);
}

async function open_(cdp, url) {
    const loaded = cdp.once('Page.loadEventFired');
    await cdp.send('Page.navigate', { url });
    await Promise.race([loaded, sleep(15000).then(() => { throw new Error(`load timeout: ${url}`); })]);
    for (let i = 0; i < 100; i++) {
        if (await cdp.eval('window.__ready === true')) {
            return;
        }
        await sleep(50);
    }
    throw new Error(`harness not ready: ${await cdp.eval('JSON.stringify(window.__errors)')}`);
}

// ------------------------------------------------------------------ harness page

export function landRings() {
    const src = readFileSync(join(ROOT, 'src/core/land110m.generated.ts'), 'utf8');
    const m = /LAND_110M: string\[\] = (\[.*\]);/s.exec(src);
    return m ? m[1] : '[]';
}

/**
 * The page around the plugin imitates what Windy gives a plugin. Values MEASURED on windy.com (client
 * v52.0.1, 2026-12-17, computed styles of the built DEV plugin loaded into the page, desktop pane and
 * `?forceDevice=mobile`); the rules are written here, Windy's stylesheet is not copied. Windy has NO
 * rule for `button--variant-orange`: those buttons look like every other `.button` (dark red).
 */
const WINDY_FONT = '-apple-system, system-ui, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", sans-serif';
export const HARNESS_CSS = `
html, body { margin: 0; padding: 0; background: #222; }
body { width: ${WIN_W}px; height: ${WIN_H}px; overflow: hidden; font-family: ${WINDY_FONT}; font-size: 14px; line-height: normal; }
/* Windy's base reset */
body, div, dl, dt, dd, ul, ol, li, pre, form, fieldset, input, textarea, blockquote, th, td, table { margin: 0; padding: 0; }
table { border-collapse: collapse; }
td { text-align: center; }
select, textarea, input { font-family: ${WINDY_FONT}; }
#map { position: absolute; left: 0; top: 0; width: 820px; height: ${WIN_H}px; overflow: hidden; background: #a9cde0; }
#mapinner { position: absolute; left: 0; top: 0; width: 820px; height: 100%; }
#mapsvg { position: absolute; left: 0; top: 0; }
/* as on windy.com: the markers live in a Leaflet container that is as wide as the map and 0 px high */
#markers { position: absolute; left: 0; top: 0; width: 100%; height: 0; }
#markers > div { position: absolute; }
/* Windy's right-hand pane (plugin-rhpane dark-content): 460 px, content padding 25 / 25 / 100 */
#pane { position: absolute; left: 820px; top: 0; width: 460px; min-height: ${WIN_H}px; box-sizing: border-box; padding: 0;
  background: rgb(60, 60, 60); color: rgb(236, 236, 236); }
#pane > #app > .plugin__content { padding: 25px 25px 100px; }
.plugin__content { color: rgb(236, 236, 236); background-color: rgb(60, 60, 60); box-sizing: border-box; }
.plugin__content p { margin-top: 0.5em; line-height: 1.5; }
#callouts { position: absolute; left: 0; top: 0; width: ${WIN_W}px; height: ${WIN_H}px; pointer-events: none; z-index: 99999; }
.plugin__mobile-header { display: none; }
.plugin__title { line-height: 1; position: relative; text-align: left; color: rgb(255, 243, 225); margin-bottom: 25px; font-size: 28px; font-weight: 300; }
.plugin__title--chevron-back { cursor: pointer; max-width: fit-content; }
/* Windy draws a "<" from its icon font, 0.7 em, before the title */
.plugin__title--chevron-back::before { content: ''; display: inline-block; width: 0.3em; height: 0.3em; margin: 0 0.5em 0 0.15em; border-left: 0.09em solid currentColor;
  border-bottom: 0.09em solid currentColor; transform: rotate(45deg); vertical-align: middle; position: relative; top: -0.08em; }
/* Windy's .button (dark-content: --color-ui-primary #9d0300, --color-white #f8f8f8); .size-xs = 10 px */
.button { cursor: pointer; appearance: none; text-align: center; box-sizing: border-box; color: #f8f8f8; background-color: #9d0300; border: 0; border-radius: 2em;
  outline: none; justify-content: center; align-items: center; margin: 0.5em; padding: 0.25em 1em; font-weight: 300; line-height: normal; display: inline-flex; position: relative; }
.size-xs { font-size: 10px; }
.co-box { position: absolute; border: 2.5px solid #ff3d00; border-radius: 5px; box-shadow: 0 0 0 1px rgba(0,0,0,0.6); }
.co-num { position: absolute; width: 24px; height: 24px; margin: -12px 0 0 -12px; border-radius: 50%; background: #ffd600; border: 2px solid #000;
  box-sizing: border-box; color: #000; font: bold 13px/20px Arial, sans-serif; text-align: center; box-shadow: 0 1px 3px rgba(0,0,0,0.6); }
.storm-lbl { font: bold 14px Arial, sans-serif; fill: #b00020; paint-order: stroke; stroke: #fff; stroke-width: 3px; }
`;

/** In-page code: mocks, schematic map, demo voyage, shot logic. */
export const HARNESS_JS = (land) => String.raw`
window.__errors = [];
addEventListener('error', e => __errors.push(String(e.message)));
addEventListener('unhandledrejection', e => __errors.push('rej: ' + String(e.reason && e.reason.message || e.reason)));
const NOW = Date.UTC(2027, 7, 13, 14, 0);
Date.now = () => NOW;
const TS = Date.UTC(2027, 7, 15, 0, 0);
const flags = location.hash.slice(1).split(',');

// ---------- schematic map (Mercator, 100°E–120°E) ----------
let LON0 = 100, LON1 = 120;
// the phone harness (scripts/mobile-shots.mjs) sets window.__MAP_W to the page width
const MAP_W = window.__MAP_W || 820;
const merc = lat => Math.log(Math.tan(Math.PI / 4 + lat * Math.PI / 360));
let K = MAP_W / ((LON1 - LON0) * Math.PI / 180);
let YTOP = merc(25);
const proj = (lat, lon) => [(lon - LON0) * Math.PI / 180 * K, (YTOP - merc(lat)) * K];
const NS = 'http://www.w3.org/2000/svg';
function svgEl(tag, attrs, parent) { const e = document.createElementNS(NS, tag); for (const k in attrs) e.setAttribute(k, attrs[k]); parent && parent.appendChild(e); return e; }
function decode(s, f) { const out = []; let i = 0, lat = 0, lon = 0; const dec = () => { let r = 0, sh = 0, b; do { b = s.charCodeAt(i++) - 63; r |= (b & 31) << sh; sh += 5; } while (b >= 32); return r & 1 ? ~(r >> 1) : r >> 1; };
  while (i < s.length) { lat += dec(); lon += dec(); out.push([lat / f, lon / f]); } return out; }
function drawBase() {
  const root = document.getElementById('mapsvg');
  let svg = document.getElementById('basemap');
  if (svg) svg.remove();
  svg = svgEl('g', { id: 'basemap' }, null);
  root.insertBefore(svg, root.firstChild);
  const land = svgEl('g', {}, svg);
  for (const s of ${land}) {
    const pts = decode(s, 100);
    if (!pts.some(p => p[1] > 90 && p[1] < 130 && p[0] > -15 && p[0] < 35)) continue;
    svgEl('path', { d: 'M' + pts.map(p => proj(p[0], p[1]).map(v => v.toFixed(1)).join(' ')).join('L') + 'Z', fill: '#e3dcc9', stroke: '#8f8a7a', 'stroke-width': 1 }, land);
  }
  const g = svgEl('g', { stroke: '#7fa9bf', 'stroke-width': 0.8, fill: 'none' }, svg);
  for (let lon = 90; lon <= 130; lon += 5) { const x = proj(0, lon)[0]; svgEl('path', { d: 'M' + x + ' 0V3000' }, g); }
  for (let lat = -10; lat <= 35; lat += 5) { const y = proj(lat, 100)[1]; svgEl('path', { d: 'M0 ' + y + 'H' + MAP_W }, g); }
  // storm area (harness drawing, not plugin UI)
  const c = [13.8, 113.0], rNm = 150, ring = [];
  for (let a = 0; a <= 360; a += 10) { const lat = c[0] + rNm / 60 * Math.cos(a * Math.PI / 180); const lon = c[1] + rNm / 60 * Math.sin(a * Math.PI / 180) / Math.cos(c[0] * Math.PI / 180); ring.push(proj(lat, lon)); }
  svgEl('path', { d: 'M' + ring.map(p => p.join(' ')).join('L') + 'Z', fill: 'rgba(220,0,40,0.22)', stroke: '#b00020', 'stroke-width': 2, 'stroke-dasharray': '7 5' }, svg);
  const [lx, ly] = proj(c[0] + 0.3, c[1] - 0.3);
  const t = svgEl('text', { x: lx, y: ly, class: 'storm-lbl', 'text-anchor': 'middle' }, svg); t.textContent = 'Storm area';
}
window.shiftMap = dy => { document.getElementById('mapinner').style.transform = 'translateY(' + dy + 'px)'; };

// ---------- mocked Leaflet ----------
class Layer { addTo() { return this; } on(ev, f) { return this; } }
const LINES = new Set(), MARKERS = new Set(), MOVE = [];
/** Harness-only "zoom": a new extent, everything re-projected, then Leaflet's moveend. */
window.zoomTo = (lon0, lon1, latTop) => {
  LON0 = lon0; LON1 = lon1; K = MAP_W / ((LON1 - LON0) * Math.PI / 180); YTOP = merc(latTop);
  drawBase();
  LINES.forEach(l => l.setLatLngs(l.ll));
  MARKERS.forEach(m => m.setLatLng(m.ll));
  MOVE.forEach(f => f());
};
class Polyline extends Layer {
  constructor(ll, o) { super(); LINES.add(this); this.o = o; this.p = svgEl('path', { fill: 'none', stroke: o.color, 'stroke-width': o.weight, 'stroke-opacity': o.opacity ?? 1, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', ...(o.dashArray ? { 'stroke-dasharray': o.dashArray } : {}) }, document.getElementById('mapsvg')); this.setLatLngs(ll); }
  setLatLngs(ll) { this.ll = ll; this.p.setAttribute('d', ll.length ? 'M' + ll.map(p => proj(p[0], p[1]).map(v => v.toFixed(1)).join(' ')).join('L') : ''); }
  remove() { this.p.remove(); LINES.delete(this); }
}
class DivIcon { constructor(o) { this.o = o; } }
class Marker extends Layer {
  constructor(ll, o) { super(); this.o = o; const ic = o.icon.o; this.el = document.createElement('div'); this.el.className = ic.className || ''; this.el.innerHTML = ic.html;
    this.el.style.width = ic.iconSize[0] + 'px'; this.el.style.height = ic.iconSize[1] + 'px'; this.el.style.zIndex = String(100 + (o.zIndexOffset || 0));
    document.getElementById('markers').appendChild(this.el); MARKERS.add(this); this.setLatLng(ll); }
  setLatLng(ll) { this.ll = ll; const [x, y] = proj(ll[0], ll[1]); const a = this.o.icon.o.iconAnchor; this.el.style.left = (x - a[0]) + 'px'; this.el.style.top = (y - a[1]) + 'px'; }
  getLatLng() { return { lat: this.ll[0], lng: this.ll[1] }; }
  getElement() { return this.el; }
  remove() { this.el.remove(); MARKERS.delete(this); }
}
class LatLngBounds { constructor(p) { this.p = p; } isValid() { return this.p.length > 0; } getWest() { return LON0; } getEast() { return LON1; } getNorth() { return 25; } getSouth() { return 0; } }
window.L = { Polyline, Marker, DivIcon, LatLngBounds };

// ---------- mocked Windy ----------
const storeVals = { timestamp: TS, product: 'ecmwf', overlay: flags.includes('rainlayer') ? 'rain' : 'wind' };
const storeCbs = {};
/** Harness weather: stronger near the storm centre 13.8N 113E (m/s, direction FROM). */
const stormWx = (lat, lon) => { const d = Math.hypot(lat - 13.8, (lon - 113) * 0.97); return { d, ms: Math.max(5, 30 - d * 4.5), dir: 40 + d * 8 }; };
window.W = {
  broadcast: { emit() {}, on() { return 1; }, off() {} },
  // Windy's lat/lon interpolator for the rendered overlay (formats as seen on windy.com)
  interpolator: { getLatLonInterpolatorSync: () => async ({ lat, lon }) => {
    const { ms, dir } = stormWx(lat, lon), r = dir * Math.PI / 180, ov = storeVals.overlay;
    if (ov === 'wind') return [-ms * Math.sin(r), -ms * Math.cos(r), 0];
    if (ov === 'waves') return [-9 * Math.sin(Math.PI / 3), -9 * Math.cos(Math.PI / 3), Math.max(1, ms / 4.2)];
    if (ov === 'rain') return [Math.max(0, 9 - stormWx(lat, lon).d * 2.5), 1, 0];
    return [NaN, NaN, NaN]; } },
  products: { ecmwf: { calendar: { start: NOW - 6 * 3600e3, end: NOW + 10 * 86400e3 } } },
  store: { get: k => storeVals[k], set: (k, v) => { storeVals[k] = v; (storeCbs[k] || []).forEach(f => f(v)); return v; }, on: (k, f) => { (storeCbs[k] = storeCbs[k] || []).push(f); return 1; }, off() {} },
  fetch: { getPointForecastData: async (model, p, inc) => {
      const ts = []; for (let i = 0; i < 80; i++) ts.push(NOW - 12 * 3600e3 + i * 3 * 3600e3);
      // stronger near the storm centre 13.8N 113E
      const { d, ms: base } = stormWx(p.lat, p.lon);
      const wind = ts.map((_, i) => base + (i % 4) * 0.8), waves = ts.map(() => Math.max(1, base / 4.2));
      return { data: { data: { ts, wind, windGust: wind.map(x => x * 1.35), windDir: ts.map(() => 40 + d * 8), waves, wavesDir: ts.map(() => 60), wavesPeriod: ts.map(() => 9),
        swell1: ts.map(() => 1.6), swell1Dir: ts.map(() => 210), swell1Period: ts.map(() => 11), precipAmount: ts.map((_, i) => (flags.includes('violent') ? 80 : 1) * Math.max(0, ({ gfs: 6, icon: 3 }[model] ?? 9) - d * 2.5 - (i % 3) * 0.8)), icon: ts.map(() => d < 1.5 ? 21 : 3),
        // air temperature (K) per step; the header with the point's sea surface temperature (K) comes ONLY when the
        // third argument asks for it ({ header: true }) - measured on windy.com 2026-12-25: with null the answer is the data alone
        temperature: ts.map((_, i) => 301.2 - d * 0.4 + (i % 8 < 4 ? 0.6 : -0.6)) }, ...(inc && inc.header ? { header: { model, sst: 302.4 - d * 0.3 } } : {}) } }; } },
  map: { map: { on(ev, f) { if (ev === 'moveend') MOVE.push(f); }, off() {}, getCenter: () => ({ lat: 12, lng: (LON0 + LON1) / 2 }), panTo() {}, fitBounds() {}, getBounds: () => new LatLngBounds([1]),
    latLngToContainerPoint: ll => { const [x, y] = proj(ll[0], ll[1]); return { x, y }; }, getSize: () => ({ x: MAP_W, y: window.__MAP_H || ${WIN_H} }) } },
  singleclick: { singleclick: { on() {}, off() {} }, register() {}, release() {} },
  // Windy's device flags; the phone harness sets __PHONE (the plugin then uses its phone drawer)
  rootScope: { isMobile: !!window.__PHONE, isTablet: false, isDesktop: !window.__PHONE },
};

// ---------- version file (no network): the published version, or a newer one with #update ----------
const LATEST = v => ({ version: v, installUrl: 'https://windy-plugins.com/18311901/windy-plugin-voyage-tracker/' + v + '/plugin.min.js', released: '2027-08-12', notes: 'Update check in About' });
const realFetch = window.fetch.bind(window);
window.fetch = (u, o) => /raw\.githubusercontent\.com/.test(String(u))
  ? (flags.includes('offline') ? Promise.reject(new TypeError('Failed to fetch')) : Promise.resolve(new Response(JSON.stringify(LATEST(flags.includes('update') ? '0.2.2' : '0.2.0')), { status: 200 })))
  : realFetch(u, o);

// ---------- demo voyage ----------
const voyage = { format: 'voyage-tracker', version: 1, name: 'Singapore – Hong Kong', vessel: 'MV Example', etd: '2027-08-12T06:00:00Z', defaultSpeedKn: 14,
  waypoints: [
    { lat: 1.20, lon: 103.85, name: 'Singapore', kind: 'port' },
    { lat: 1.35, lon: 104.45, name: 'Horsburgh' },
    { lat: 2.90, lon: 105.20 },
    { lat: 6.50, lon: 107.50 },
    { lat: 11.00, lon: 111.00 },
    { lat: 16.50, lon: 114.00 },
    { lat: 20.50, lon: 114.60, name: 'Off Dangan' },
    { lat: 22.20, lon: 114.15, name: 'Hong Kong', kind: 'port' } ],
  reports: [ { time: '2027-08-13T12:00:00Z', lat: 6.90, lon: 107.80, speedKn: 13.5 } ],
  deviation: { departure: { time: '2027-08-14T06:00:00Z' }, defaultSpeedKn: 14, points: [ { lat: 11.6, lon: 109.5 }, { lat: 15.6, lon: 110.6, stayHours: 6 } ] } };
if (flags.includes('nodev')) delete voyage.deviation;
if (flags.includes('huge') || flags.includes('forty')) {
  // an ECDIS-style dense route: 400 points (or 40) with sub-cable-length jitter, for the QR code
  const n = flags.includes('huge') ? 400 : 40, w = voyage.waypoints, out = [];
  const per = Math.ceil((n - w.length) / (w.length - 1));
  for (let i = 0; i < w.length - 1 && out.length < n; i++) { out.push(w[i]); for (let k = 1; k <= per && out.length < n - (w.length - 1 - i); k++) { const t = k / (per + 1); out.push({ lat: +(w[i].lat + (w[i + 1].lat - w[i].lat) * t + 0.08 * Math.sin(t * 6) + ((i * 31 + k * 7) % 5) * 0.0002).toFixed(5), lon: +(w[i].lon + (w[i + 1].lon - w[i].lon) * t).toFixed(5) }); } }
  out.push(w[w.length - 1]);
  voyage.waypoints = out; delete voyage.deviation;
}
if (flags.includes('named')) {
  // a long voyage grown by several "Append to route": 204 points, every one named, with GC legs, leg speeds and stays (scripts/qr-shots.mjs: the QR code in several parts)
  const n = 204, w = voyage.waypoints, out = [];
  const per = Math.ceil((n - w.length) / (w.length - 1));
  for (let i = 0; i < w.length - 1 && out.length < n; i++) { out.push(w[i]); for (let k = 1; k <= per && out.length < n - (w.length - 1 - i); k++) { const t = k / (per + 1); out.push({ lat: +(w[i].lat + (w[i + 1].lat - w[i].lat) * t + 0.08 * Math.sin(t * 6) + ((i * 31 + k * 7) % 5) * 0.0002).toFixed(5), lon: +(w[i].lon + (w[i + 1].lon - w[i].lon) * t).toFixed(5) }); } }
  out.push(w[w.length - 1]);
  out.forEach((p, i) => { if (!p.name) p.name = 'Alter course ' + String(i + 1).padStart(3, '0'); if (i % 9 === 4) p.leg = 'GC'; if (i % 17 === 6) p.speedKn = 12.5; if (i % 40 === 20) p.stayHours = 2; });
  voyage.waypoints = out; delete voyage.deviation;
}
if (flags.includes('many')) {
  // a dense route (as from an ECDIS): 9 points per leg
  const w = voyage.waypoints, out = [];
  for (let i = 0; i < w.length - 1; i++) { out.push(w[i]); for (let k = 1; k < 9; k++) out.push({ lat: +(w[i].lat + (w[i + 1].lat - w[i].lat) * k / 9 + 0.05 * Math.sin(k)).toFixed(3), lon: +(w[i].lon + (w[i + 1].lon - w[i].lon) * k / 9).toFixed(3) }); }
  out.push(w[w.length - 1]);
  voyage.waypoints = out;
  delete voyage.deviation; voyage.reports = [];
}
// #keep: a reload keeps what the plugin stored (mobile-shots: the pinned block's place)
const __kept = flags.includes('keep') ? localStorage.getItem('windy-plugin-voyage-tracker/v1') : null;
localStorage.clear();
// #empty: no stored voyage (first start); the guide stays closed
if (flags.includes('empty')) localStorage.setItem('windy-plugin-voyage-tracker/v1', JSON.stringify({ settings: { weatherStepHours: 6, followShip: false, helpSeen: true } }));
else localStorage.setItem('windy-plugin-voyage-tracker/v1', JSON.stringify({ voyage, settings: { weatherStepHours: 6, followShip: false, helpSeen: !flags.includes('help'), shipInfoOpen: flags.includes('open') } }));
if (__kept) localStorage.setItem('windy-plugin-voyage-tracker/v1', __kept);
addEventListener('DOMContentLoaded', () => document.body.classList.add('zoom6'));

// ---------- helpers for the shots ----------
const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];
const byText = (sel, t) => { const e = $$(sel).find(x => x.textContent.trim().startsWith(t)); if (!e) throw new Error('not found: ' + sel + ' "' + t + '"'); return e; };
const wait = ms => new Promise(r => setTimeout(r, ms));
const setVal = (el, v) => { el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); };
const rect = el => { const b = (typeof el === 'string' ? $(el) : el).getBoundingClientRect(); return { x: b.left, y: b.top, w: b.width, h: b.height }; };
const union = (...rs) => { const x = Math.min(...rs.map(r => r.x)), y = Math.min(...rs.map(r => r.y)); return { x, y, w: Math.max(...rs.map(r => r.x + r.w)) - x, h: Math.max(...rs.map(r => r.y + r.h)) - y }; };
const tab = async name => { byText('.vt__tab', name).click(); await wait(80); };
const PANE = { x: 820, w: 460 };
const paneClip = (top, bottom) => ({ x: PANE.x, y: Math.max(0, Math.round(top)), w: PANE.w, h: Math.round(bottom - Math.max(0, top)) });

function drawCallouts(list, clip) {
  const layer = $('#callouts'); layer.innerHTML = '';
  for (const c of list) {
    const r = c.rect, pad = 3;
    const box = document.createElement('div'); box.className = 'co-box';
    Object.assign(box.style, { left: (r.x - pad) + 'px', top: (r.y - pad) + 'px', width: (r.w + 2 * pad - 5) + 'px', height: (r.h + 2 * pad - 5) + 'px' });
    layer.appendChild(box);
    const n = document.createElement('div'); n.className = 'co-num'; n.textContent = String(c.n);
    // number at the top-left corner (default), 'right' top-right, 'right-bottom' bottom-right, 'outside-left' left of the box, mid-height
    let cx = c.at === 'right' || c.at === 'right-bottom' ? r.x + r.w + pad : c.at === 'outside-left' ? r.x - pad - 15 : r.x - pad;
    let cy = c.at === 'right-bottom' ? r.y + r.h + pad : c.at === 'outside-left' ? r.y + r.h / 2 : r.y - pad;
    cx = Math.min(Math.max(cx, clip.x + 13), clip.x + clip.w - 13); cy = Math.min(Math.max(cy, clip.y + 13), clip.y + clip.h - 13);
    Object.assign(n.style, { left: cx + 'px', top: cy + 'px' });
    layer.appendChild(n);
  }
}

const SHOTS = {
  async load() {
    await tab('Route');
    const det = $('.vt__details'); det.open = true; await wait(50);
    setVal($('.vt__details textarea'), 'SINGAPORE  01 12.0 N 103 51.0 E\nHORSBURGH  01 21.0 N 104 27.0 E\n06 30.0 N 107 30.0 E\n11 00.0 N 111 00.0 E\n16 30.0 N 114 00.0 E\nHONG KONG  22 12.0 N 114 09.0 E');
    byText('button', 'Replace waypoints').click(); await wait(400);
    await tab('File');
    const ip = $('.ip');
    const sec = $$('.vt__section')[0];
    const clip = paneClip(rect('.vt__tabs').y - 6, rect(sec).y + rect(sec).h + 6);
    return { clip, callouts: [
      { n: 1, rect: rect('.vt__file'), at: 'right' },
      { n: 2, rect: rect(byText('.vt__section button', 'Paste voyage')) },
      { n: 3, rect: union(...$$('.ip > div').slice(0, 3).map(rect)) },
      { n: 4, rect: $$('.ip button').some(b => b.textContent.trim() === 'Append to route') ? union(rect(byText('.ip button', 'New voyage')), rect(byText('.ip button', 'Append to route'))) : rect(byText('.ip button', 'Load route')) } ] };
  },
  async plan() {
    await tab('Route');
    byText('.vt__tzsel button', 'LT').click(); await wait(50);
    setVal($('.vt__tzsel select'), '480'); await wait(80);
    const labels = $$('.vt__grid label');
    const rows = $$('.wpl__row');
    const clip = paneClip(rect('.vt__status').y - 6, rect(rows[2]).y + rect(rows[2]).h + 6);
    return { clip, callouts: [
      { n: 1, rect: rect('.vt__tzsel') },
      { n: 2, rect: union(rect(labels[2]), rect(labels[3])) },
      { n: 3, rect: rect(labels[4]) },
      { n: 4, rect: rect(rows[2].querySelector('.wpl__line--small')) } ] };
  },
  async follow() {
    // the block opened (#open) with its Temp row loaded, then the side picker opened
    for (let i = 0; i < 80 && !$('.vt-bub__row--temp'); i++) await wait(100);
    await wait(150);
    const st = $('.vt__status');
    const lines = [...st.children].slice(0, 4);
    const stBottom = rect(st).y + rect(st).h;
    const ship0 = rect('.vt-ship--plan');
    // the ship near the bottom of the status box, its open block above it
    window.shiftMap(Math.round(stBottom - 4 - (ship0.y + ship0.h / 2)));
    await wait(60);
    $('.vt-bub__sideb').click();
    await wait(120);
    const ship = rect('.vt-ship--plan'), box = rect('.vt-bub__box');
    const x = Math.round(Math.max(0, Math.min(ship.x, box.x) - 40));
    const clip = { x, y: 0, w: 1280 - x, h: Math.round(Math.max(stBottom, ship.y + ship.h) + 40) };
    return { clip, scale: 0.85, callouts: [
      { n: 1, rect: ship, at: 'outside-left' },
      { n: 2, rect: union(...lines.map(rect)) },
      { n: 3, rect: rect('.vt__timeline') },
      { n: 4, rect: rect('.vt__follow') },
      { n: 5, rect: rect('.vt-bub__rows'), at: 'outside-left' },
      { n: 6, rect: union(rect('.vt-bub__btns'), rect('.vt-bub__pick')), at: 'right-bottom' } ] };
  },
  async weather() {
    await tab('Weather');
    byText('button', 'Refresh weather').click();
    await wait(300);
    for (let i = 0; i < 200 && !$$('.wx button').some(b => b.textContent.trim() === 'Refresh weather'); i++) await wait(100);
    await wait(100);
    const rows = $$('.wx tbody tr');
    rows[2].click(); await wait(80);
    // the table scrolls sideways under the sticky Time column: show the Rain column
    const sc = $('.wx__scroll'), rh = $$('.wx th').find(h => h.textContent.trim() === 'Rain');
    sc.scrollLeft = rh.offsetLeft + rh.offsetWidth - sc.clientWidth + 2; sc.dispatchEvent(new Event('scroll')); await wait(80);
    const clip = paneClip(rect('.vt__tabs').y - 6, rect(rows[6]).y + rect(rows[6]).h + 4);
    return { clip, callouts: [
      { n: 1, rect: rect('.wx__bar label') },
      { n: 2, rect: rect(byText('.wx__bar button', 'Refresh weather')) },
      { n: 3, rect: rect(rows[2]) },
      { n: 4, rect: rect(byText('.wx__bar button', 'Copy table')) } ] };
  },
  async report() {
    await tab('Reports');
    const inputs = $$('.vt__grid input');
    setVal(inputs[0], '2027-08-14'); setVal(inputs[1], '12:00'); setVal(inputs[2], '10 41.5 N 110 44.0 E'); setVal(inputs[3], '14');
    await wait(50);
    const labels = $$('.vt__grid label');
    const table = $('.vt__table');
    const clip = paneClip(rect('.vt__tabs').y - 6, rect(table).y + rect(table).h + 6);
    return { clip, callouts: [
      { n: 1, rect: union(rect(labels[0]), rect(labels[1])) },
      { n: 2, rect: rect(labels[2]) },
      { n: 3, rect: rect(labels[3]) },
      { n: 4, rect: rect(byText('.vt__row button', 'Add report')) } ] };
  },
  async deviation() {
    await tab('Deviation');
    const top = rect('.dv__box').y - 8;
    const bottom = rect('.dv__sum').y + rect('.dv__sum').h + 8;
    // put the deviation section of the map beside the pane crop
    const p1 = rect($$('.vt-dev')[1]);
    window.shiftMap(Math.round((top + bottom) / 2 - (p1.y + 60)));
    await wait(30);
    const xs = [...$$('.vt-dev'), ...$$('.vt-bub__box')].map(e => rect(e).x);
    const x0 = Math.round(Math.max(0, Math.min(...xs) - 30));
    const clip = { x: x0, y: Math.round(top), w: 1280 - x0, h: Math.round(bottom - top) };
    const marker2 = $$('.vt-dev').find(e => e.textContent.trim().startsWith('D2'));
    return { clip, scale: 0.8, callouts: [
      { n: 1, rect: rect(byText('.dv button', 'Add points on map')) },
      { n: 2, rect: rect(marker2) },
      { n: 3, rect: rect($$('.dv__pt')[1].querySelectorAll('.dv__line--small')[0]) },
      { n: 4, rect: union(rect('.dv__cmp'), rect('.dv__sum')) } ] };
  },
  async export() {
    await tab('Deviation');
    setVal($('.dv textarea'), 'Typhoon MAWAR (JTWC warning 12, 14 Aug 0600 UTC): track and 34 kn radius cross the route WP5–WP6.');
    await wait(50);
    const h = byText('.dv__h', 'Export the route');
    const btn = byText('.dv button', 'Deviation report');
    const line = h.nextElementSibling;
    const sels = line.querySelectorAll('select');
    const clip = paneClip(rect(h).y - 8, rect(btn).y + rect(btn).h + 8);
    return { clip, callouts: [
      { n: 1, rect: rect(sels[0]) },
      { n: 2, rect: rect(line.querySelector('button')) },
      { n: 3, rect: rect('.dv textarea') },
      { n: 4, rect: rect(btn) } ] };
  },
  async save() {
    await tab('File');
    const secs = $$('.vt__section');
    const clip = paneClip(rect('.vt__tabs').y - 6, rect(secs[1]).y + rect(secs[1]).h + 6);
    return { clip, callouts: [
      { n: 1, rect: rect(byText('button', 'Save voyage JSON')) },
      { n: 2, rect: rect(byText('button', 'Copy voyage link')) },
      { n: 3, rect: rect(byText('button', 'Show QR')) },
      { n: 4, rect: union(rect('.vt__file'), rect(byText('button', 'Paste voyage'))) } ] };
  },
  async log() {
    await tab('Log');
    // the background recorder writes the 03 to 12 UTC records and the position report of 12:00
    for (let i = 0; i < 250 && $$('.lg tbody tr.clickable').length < 5; i++) await wait(100);
    await wait(300);
    const labels = $$('.lg__bar label');
    const act = $('.lg__actions');
    const clip = paneClip(rect('.vt__tabs').y - 6, rect(act).y + rect(act).h + 6);
    return { clip, callouts: [
      { n: 1, rect: rect(labels[0]) },
      { n: 2, rect: rect(labels[1]) },
      { n: 3, rect: rect('.lg__scroll') },
      { n: 4, rect: rect(act) } ] };
  },
  async qr() {
    await tab('File');
    byText('button', 'Show QR').click();
    for (let i = 0; i < 100 && !$('.qr__code svg'); i++) await wait(100);
    await wait(150);
    // a long voyage (#named, 204 points) goes in several codes: show the second
    const next = $('.qr__nav[aria-label="Next code"]');
    if (next) {
      next.click();
      for (let i = 0; i < 100 && !(($('.qr__count') || {}).textContent || '').startsWith('Code 2'); i++) await wait(50);
      await wait(200);
    }
    const hide = byText('button', 'Hide QR'), q = $('.qr');
    const clip = paneClip(rect(hide).y - 8, rect(q).y + rect(q).h + 6);
    return { clip, scale: 0.75, callouts: [
      { n: 1, rect: rect(hide) },
      { n: 2, rect: union(rect('.qr__send'), rect('.qr__range')) },
      { n: 3, rect: rect('.qr__code'), at: 'right' },
      { n: 4, rect: rect('.qr__pager') } ] };
  },
};

/** Phone page only: the drawer hidden (tab, map time buttons, ship bubble) or open (header, map-button settings). */
window.phoneShot = async open => {
  const t = $('.vt-m-tab');
  const isOpen = () => !$('.vt-m--hidden');
  if (isOpen() !== open) { t.dispatchEvent(new PointerEvent('pointerdown', { clientX: 5, bubbles: true })); t.dispatchEvent(new PointerEvent('pointerup', { clientX: 5, bubbles: true })); }
  await wait(500);
  const clip = { x: 0, y: 0, w: innerWidth, h: innerHeight };
  if (!open) {
    drawCallouts([{ n: 1, rect: rect(t) }, { n: 2, rect: rect('.vt-m-bar') }, { n: 3, rect: rect('.vt-bub__box'), at: 'right' }], clip);
  } else {
    const b = $$('.vt__mbtn');
    drawCallouts([{ n: 4, rect: union(rect(b[0]), rect(b[1])) }, { n: 5, rect: rect('.vt__maprow') }], clip);
  }
  await wait(30);
  return { clip, errors: __errors };
};

window.wpMap = async (lon0, lon1, latTop) => {
  window.zoomTo(lon0, lon1, latTop);
  await wait(80);
  return document.querySelectorAll('.vt-num').length;
};

/** Review picture of the ship info bubble(s): optional timeline time, then a crop around ships and bubbles. */
window.bubbleShot = async (iso) => {
  if (iso) { W.store.set('timestamp', Date.parse(iso)); }
  await wait(400);
  for (let i = 0; i < 40 && $('.vt-bub--stale'); i++) await wait(100);
  await wait(100);
  const els = [...$$('.vt-ship'), ...$$('.vt-bub__box')];
  if (!els.length) throw new Error('no ship / bubble');
  const u = union(...els.map(rect)), pad = 70;
  const x = Math.max(0, Math.round(u.x - pad)), y = Math.max(0, Math.round(u.y - pad));
  return { clip: { x, y, w: Math.min(820, Math.round(u.x + u.w + pad)) - x, h: Math.round(u.h + 2 * pad) }, stale: !!$('.vt-bub--stale'), text: $$('.vt-bub__box').map(e => e.innerText.replace(/\s+/g, ' ')), errors: __errors };
};

window.runShot = async id => {
  const r = await SHOTS[id]();
  drawCallouts(r.callouts, r.clip);
  await wait(30);
  return { clip: r.clip, scale: r.scale || 1, errors: __errors };
};
`;

export function harnessHtml() {
    return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${HARNESS_CSS}</style>
<script src="harness.js"></script></head><body>
<div id="map"><div id="mapinner"><svg id="mapsvg" width="820" height="3000"></svg><div id="markers" class="leaflet-container"></div></div></div>
<div id="pane"><div id="app"></div></div>
<div id="callouts"></div>
<script type="module">
import Plugin from './plugin.js';
document.querySelector('#mapsvg') && (window.__base = true);
new Plugin({ target: document.getElementById('app') });
setTimeout(() => { window.__ready = true; }, 300);
</script>
<script>/* base map after the plugin mounted (lines are added later, on top) */</script>
</body></html>`;
}

// ------------------------------------------------------------------ phone page (also used by scripts/mobile-shots.mjs)

/**
 * Windy's phone page around a `mobileUI: 'fullscreen'` plugin, as measured on windy.com (client
 * v52.0.1, 375 × 812, `?forceDevice=mobile`, not logged in): the bottom sheet the plugin is mounted
 * in (#3c3c3c, 14 px), the right-hand button column (four plain white icons, 43 px each, then the
 * red round menu button 50 px, 10 px lower; 83 px from the bottom, 5 px from the right), the
 * timeline (45 px, above an 18 px colour legend) and its gold time bubble. Windy's own controls are
 * simple look-alikes (the icons are text symbols), the plugin is the real built one.
 */
export const PHONE_CSS = `
html { overflow: hidden; }
body { width: 100vw !important; height: 100vh !important; overflow: hidden; }
#map, #mapinner, #callouts { width: 100vw !important; height: 100vh !important; }
/* Windy's Leaflet map pane is transformed, so its markers stay inside the map's stacking context */
#map { z-index: 0; isolation: isolate; }
.plugin-mobile-bottom-slide { position: fixed; left: 0; right: 0; bottom: 0; top: 35%; box-sizing: border-box; background: rgb(60, 60, 60); color: rgb(236, 236, 236);
  font-size: 14px; border-radius: 8px 8px 0 0; transition: transform .5s; }
.plugin-mobile-bottom-slide .plugin__mobile-header { display: block; position: absolute; top: 0; left: 0; right: 0; height: 35px; }
.plugin-mobile-bottom-slide .plugin__content { position: absolute; top: 35px; left: 0; right: 0; bottom: 0; overflow-y: auto; padding: 0 25px 100px; }
.plugin-mobile-bottom-slide .plugin__title { font-size: 22px; text-align: center; }
.closing-x { position: absolute; top: 5px; right: 5px; width: 20px; height: 20px; z-index: 10; }
.resize-handle-height { position: absolute; top: 0; left: 80px; right: 80px; height: 24px; z-index: 10; }
.mobile-ui { position: fixed; right: 5px; bottom: 83px; display: flex; flex-direction: column; }
.mobile-ui > * { display: block; width: 50px; height: 43.2px; color: #fff; font: 26px/43px Arial, sans-serif; text-align: center; text-shadow: 0 0 3px rgba(0, 0, 0, .8); }
.mobile-ui__hamburger-icon { height: 50px !important; margin-top: 10px; border-radius: 50%; background: #9d0300; font: bold 30px/48px Arial, sans-serif !important;
  box-shadow: 0 0 0 3px rgba(0, 0, 0, .25), 0 1px 6px rgba(0, 0, 0, .6); }
#plugin-mobile-calendar { position: fixed; left: 0; right: 0; bottom: 18px; height: 45px; background: rgb(64, 64, 64); color: #f0f0f0; font: 17px/45px ${WINDY_FONT}; }
#plugin-mobile-calendar .cal-play { position: absolute; left: 0; top: 0; width: 60px; height: 45px; font-size: 24px; text-align: center; }
#plugin-mobile-calendar .cal-day { position: absolute; left: 110px; }
#plugin-mobile-calendar .cal-next { position: absolute; left: 260px; padding-left: 10px; background: rgb(52, 52, 52); right: 0; }
#legend-mobile { position: fixed; left: 0; right: 0; bottom: 0; height: 18px; background: linear-gradient(90deg, #6262c8, #3f7fd0, #3fb0a0, #5ac35a, #c8c840, #d68a4a, #c84a6a); }
.timecode { position: fixed; bottom: 63px; left: calc(50% - 40px); width: 80px; height: 32px; border-radius: 6px 6px 0 0; background: #d49500; color: #fff; font: 17px/32px ${WINDY_FONT}; text-align: center; }
`;

export const PHONE_CONTROLS = `<section class="mobile-ui"><span class="mobile-ui__icon">⌂</span><span class="mobile-ui__icon">⚲</span><span class="mobile-ui__icon">⚑</span><span class="mobile-ui__icon">♡</span><span class="mobile-ui__hamburger-icon">≡</span></section>
<div id="plugin-mobile-calendar"><span class="cal-play">▶</span><span class="cal-day">Friday 13</span><span class="cal-next">Saturday 14</span></div><div class="timecode">3 PM</div><div id="legend-mobile"></div>`;

/** The phone harness page: harness.js (HARNESS_JS + extras) and plugin.js next to it. */
export function phoneHtml() {
    return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${HARNESS_CSS}${PHONE_CSS}</style>
<script>window.__PHONE = true; window.__MAP_W = innerWidth; window.__MAP_H = innerHeight;</script>
<script src="harness.js"></script></head><body>
<div id="map"><div id="mapinner"><svg id="mapsvg" width="100%" height="3000"></svg><div id="markers" class="leaflet-container"></div></div></div>
${PHONE_CONTROLS}
<span data-plugin="plugins"><div class="plugin-mobile-bottom-slide top-border dark-content open" id="sheet"><div class="closing-x">✕</div><div class="resize-handle-height"></div></div></span>
<div id="callouts"></div>
<script type="module">
import Plugin from './plugin.js';
window.__app = new Plugin({ target: document.getElementById('sheet') });
setTimeout(() => { window.__ready = true; }, 300);
</script></body></html>`;
}

// ------------------------------------------------------------------ main

const SECTIONS = ['load', 'plan', 'follow', 'weather', 'report', 'log', 'deviation', 'export', 'save', 'qr'];
/** Pictures made on the phone page: two phone screens side by side */
const PHONE_SECTIONS = ['phone'];
const PHONE_W = 375;
const PHONE_H = 812;
const PHONE_SCALE = 0.7;

async function main() {
    log('building the plugin …');
    build();
    const dir = mkdtempSync(join(tmpdir(), 'vt-help-shots-'));
    let chrome;
    try {
        copyFileSync(join(ROOT, 'dist/plugin.js'), join(dir, 'plugin.js'));
        // base map is drawn before the plugin (lines/markers go on top)
        writeFileSync(join(dir, 'harness.js'), HARNESS_JS(landRings()) + '\naddEventListener("DOMContentLoaded", drawBase);\n');
        writeFileSync(join(dir, 'index.html'), harnessHtml());
        if (process.env.HELP_DEBUG) {
            writeFileSync(process.env.HELP_DEBUG, readFileSync(join(dir, 'harness.js')));
        }
        chrome = await launch(dir);
        const { cdp } = chrome;
        await setSize(cdp, WIN_W, WIN_H);
        const images = {};
        let total = 0;
        for (const id of SECTIONS) {
            const flags = id === 'qr' ? 'named' : id === 'follow' ? 'nodev,open' : ['load', 'plan', 'weather', 'report', 'log', 'save'].includes(id) ? 'nodev' : '';
            await open(cdp, `file://${join(dir, 'index.html')}?shot=${id}#${flags}`);
            const r = await cdp.eval(`runShot(${JSON.stringify(id)})`);
            if (r.errors.length) {
                throw new Error(`${id}: ${r.errors.join('; ')}`);
            }
            const clip = { x: r.clip.x, y: r.clip.y, width: r.clip.w, height: r.clip.h, scale: r.scale };
            const shot = await cdp.send('Page.captureScreenshot', { format: 'webp', quality: QUALITY, clip });
            // the same picture as PNG, for review (help-preview/guide-<id>.png)
            mkdirSync(PREVIEW, { recursive: true });
            const pv = await cdp.send('Page.captureScreenshot', { format: 'png', clip });
            writeFileSync(join(PREVIEW, `guide-${id}.png`), Buffer.from(pv.data, 'base64'));
            const w =Math.round(r.clip.w * r.scale);
            const h = Math.round(r.clip.h * r.scale);
            const bytes = Buffer.from(shot.data, 'base64').length;
            total += bytes;
            images[id] = { src: `data:image/webp;base64,${shot.data}`, w, h };
            log(`${id}: ${w}×${h}, ${(bytes / 1024).toFixed(1)} KB`);
        }
        // phone: the drawer hidden and open, side by side
        writeFileSync(join(dir, 'phone.html'), phoneHtml());
        await cdp.send('Emulation.setDeviceMetricsOverride', { width: PHONE_W, height: PHONE_H, deviceScaleFactor: 1, mobile: true });
        const screens = [];
        for (const open of [false, true]) {
            await open_(cdp, `file://${join(dir, 'phone.html')}?phone=${open}#nodev`);
            const r = await cdp.eval(`phoneShot(${open})`);
            if (r.errors.length) {
                throw new Error(`phone: ${r.errors.join('; ')}`);
            }
            const s = await cdp.send('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width: PHONE_W, height: PHONE_H, scale: PHONE_SCALE } });
            screens.push(s.data);
        }
        {
            const sw = Math.round(PHONE_W * PHONE_SCALE), sh = Math.round(PHONE_H * PHONE_SCALE), gap = 10;
            writeFileSync(join(dir, 'pair.html'), `<!doctype html><html><head><style>html,body{margin:0;background:#fff}img{position:absolute;top:0;width:${sw}px;height:${sh}px}</style></head><body>
<img src="data:image/png;base64,${screens[0]}" style="left:0"><img src="data:image/png;base64,${screens[1]}" style="left:${sw + gap}px"></body></html>`);
            await setSize(cdp, 2 * sw + gap, sh);
            const loaded = cdp.once('Page.loadEventFired');
            await cdp.send('Page.navigate', { url: `file://${join(dir, 'pair.html')}` });
            await loaded;
            await sleep(150);
            const shot = await cdp.send('Page.captureScreenshot', { format: 'webp', quality: QUALITY, clip: { x: 0, y: 0, width: 2 * sw + gap, height: sh, scale: 1 } });
            const bytes = Buffer.from(shot.data, 'base64').length;
            total += bytes;
            images.phone = { src: `data:image/webp;base64,${shot.data}`, w: 2 * sw + gap, h: sh };
            const pv = await cdp.send('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width: 2 * sw + gap, height: sh, scale: 1 } });
            writeFileSync(join(PREVIEW, 'guide-phone.png'), Buffer.from(pv.data, 'base64'));
            log(`phone: ${2 * sw + gap}×${sh}, ${(bytes / 1024).toFixed(1)} KB`);
        }
        await setSize(cdp, WIN_W, WIN_H);
        const body = `// GENERATED by scripts/help-shots.mjs — do not edit. Run \`npm run help-shots\` to regenerate.
// Renders of the plugin's own UI against a schematic map (no Windy imagery). WebP, quality ${QUALITY}.
export interface HelpImage {
    src: string;
    w: number;
    h: number;
}
export const HELP_IMAGES: Record<string, HelpImage> = ${JSON.stringify(images, null, 1)};
`;
        writeFileSync(OUT_MODULE, body);
        log(`images: ${(total / 1024).toFixed(1)} KB binary, ${(body.length / 1024).toFixed(1)} KB as module → ${OUT_MODULE}`);

        // ---------- previews for review ----------
        log('rebuilding with the new pictures …');
        build();
        copyFileSync(join(ROOT, 'dist/plugin.js'), join(dir, 'plugin.js'));
        mkdirSync(PREVIEW, { recursive: true });
        await setSize(cdp, WIN_W, 800);
        await open(cdp, `file://${join(dir, 'index.html')}?preview=1#help,nodev`);
        await sleep(300);
        if (!(await cdp.eval('!!document.querySelector(".vth")'))) {
            throw new Error('the guide did not open on first run');
        }
        const png = async name => {
            const s = await cdp.send('Page.captureScreenshot', { format: 'png' });
            writeFileSync(join(PREVIEW, name), Buffer.from(s.data, 'base64'));
        };
        await png('modal-top.png');
        await cdp.eval(`(() => { const b = document.querySelector('.vth__body'); const s = document.getElementById('vth-deviation'); b.scrollTop = s.offsetTop - b.offsetTop - 6; })()`);
        await sleep(200);
        await png('modal-scrolled.png');
        await setSize(cdp, 390, 760, true);
        // a phone-sized page (the harness window is 1280 px wide; Windy's mobile page is not)
        await cdp.eval(`(() => { document.body.style.width = '390px'; document.body.style.height = '760px'; for (const id of ['map', 'pane', 'callouts']) document.getElementById(id).style.display = 'none'; document.querySelector('.vth__body').scrollTop = 0; })()`);
        await sleep(300);
        await png('modal-mobile.png');
        // waypoint numbers on the (harness) map at two zoom levels
        await setSize(cdp, WIN_W, WIN_H);
        await open(cdp, `file://${join(dir, 'index.html')}?wpmap=1#many`);
        const shots = [];
        for (const [a, b, top, label] of [[100, 120, 25, 'zoomed out (20° wide)'], [108, 113, 14, 'zoomed in (5° wide)']]) {
            const n = await cdp.eval(`wpMap(${a}, ${b}, ${top})`);
            const s = await cdp.send('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width: 820, height: 900, scale: 0.7 } });
            shots.push({ label: `${label}: ${n} numbered circles of 64 waypoints`, data: s.data });
        }
        writeFileSync(join(dir, 'wp.html'), `<!doctype html><html><head><meta charset="utf-8"><style>body{margin:0;padding:12px;font:14px Arial;background:#fff;width:1180px}.g{display:flex;gap:16px}figure{margin:0}figcaption{font-weight:bold;margin:4px 0}</style></head><body><div class="g">${shots.map(x => `<figure><figcaption>${x.label}</figcaption><img src="data:image/png;base64,${x.data}"></figure>`).join('')}</div></body></html>`);
        await setSize(cdp, 1204, 700);
        {
            const loaded = cdp.once('Page.loadEventFired');
            await cdp.send('Page.navigate', { url: `file://${join(dir, 'wp.html')}` });
            await loaded;
            await sleep(200);
            await png('map-wp-numbers.png');
        }
        // ship info bubble on the (harness) map, at 2x so the text can be read
        await setSize(cdp, WIN_W, WIN_H);
        for (const [name, flags, iso] of [
            ['ship-bubble-collapsed.png', 'nodev', null],
            ['ship-bubble-collapsed-rain.png', 'nodev,rainlayer', null],
            ['ship-bubble-expanded.png', 'nodev,open', null],
            ['ship-bubble-violent.png', 'nodev,open,violent', null],
            ['ship-bubble-two-ships.png', 'open', '2027-08-14T09:00:00Z'],
        ]) {
            await open(cdp, `file://${join(dir, 'index.html')}?bubble=${name}#${flags}`);
            const r = await cdp.eval(`bubbleShot(${JSON.stringify(iso)})`);
            if (r.errors.length) {
                throw new Error(`${name}: ${r.errors.join('; ')}`);
            }
            const s = await cdp.send('Page.captureScreenshot', { format: 'png', clip: { x: r.clip.x, y: r.clip.y, width: r.clip.w, height: r.clip.h, scale: 2 } });
            writeFileSync(join(PREVIEW, name), Buffer.from(s.data, 'base64'));
            log(`${name}: ${r.text.join(' | ')}${r.stale ? ' (stale)' : ''}`);
        }
        // contact sheet
        const sheet = `<!doctype html><html><head><meta charset="utf-8"><style>body{margin:0;padding:16px;background:#fff;font:14px Arial,sans-serif;width:1240px}
.g{display:grid;grid-template-columns:repeat(2,600px);gap:20px}figure{margin:0}img{max-width:600px;border:1px solid #bbb}figcaption{font-weight:bold;margin:4px 0}</style></head><body>
<div class="g">${[...SECTIONS, ...PHONE_SECTIONS].map((id, i) => `<figure><figcaption>${i + 1}. ${id} — ${images[id].w}×${images[id].h}</figcaption><img src="${images[id].src}"></figure>`).join('')}</div></body></html>`;
        writeFileSync(join(dir, 'sheet.html'), sheet);
        await setSize(cdp, 1272, 800);
        const loaded = cdp.once('Page.loadEventFired');
        await cdp.send('Page.navigate', { url: `file://${join(dir, 'sheet.html')}` });
        await loaded;
        const height = await cdp.eval('document.documentElement.scrollHeight');
        await setSize(cdp, 1272, height);
        await sleep(200);
        await png('contact-sheet.png');
        log(`previews in ${PREVIEW}`);
    } finally {
        if (chrome) {
            chrome.ws.close();
            chrome.proc.kill();
            await sleep(500);
        }
        rmSync(dir, { recursive: true, force: true });
    }
}

// run only when executed directly (scripts/install-guide.mjs imports the harness from here)
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    main().catch(e => {
        console.error('[help-shots] failed:', e.message);
        process.exit(1);
    });
}
