#!/usr/bin/env node
/**
 * Review pictures and checks of the phone layout, the map time buttons, the voyage QR code and
 * opening a voyage link:
 *
 *   npm run mobile-shots          (builds the release channel first; MS_REVIEW=1 adds full-height
 *                                  pictures of every tab in help-preview/review/)
 *
 * Uses the harness of scripts/help-shots.mjs (mocked Windy modules and Leaflet on a schematic map,
 * no Windy imagery). The phone page imitates Windy's mobile page for a `mobileUI: 'fullscreen'`
 * plugin as measured on the windy.com client v52.0.1 (phoneHtml() in scripts/help-shots.mjs): the
 * `.plugin-mobile-bottom-slide` bottom sheet (with `.closing-x` and `.resize-handle-height`), the
 * right-hand button column (`section.mobile-ui`), the timeline (`#plugin-mobile-calendar`) and its
 * time bubble (`.timecode`), drawn as simple look-alikes, and sets `rootScope.isMobile` — so
 * src/windy/phoneLayout.ts measures and places exactly as on windy.com.
 *
 * Checks (the run fails on any): drawer from the right, hidden by default with a voyage, never wider
 * than the screen; the tab and the time bar do not overlap Windy's buttons, timeline or time bubble,
 * in portrait and landscape; the time buttons move the timeline (tap = step, long press = 24 h);
 * the ship bubble opens with a tap while the drawer is hidden; QR codes (40 points: one code; 400
 * points: several codes, see also scripts/qr-shots.mjs) decode with jsQR to the voyage link; a voyage link opened in a fresh plugin loads
 * without asking, over another voyage shows the New voyage / Amend this voyage / Append to route / Cancel card
 * (fits the drawer; Cancel keeps, Append adds the waypoints; picture import-voyage-choice-phone.png), and the same link again asks nothing; the pinned ship info block
 * starts bottom-left in the free area on a phone (portrait and landscape) and top-left on desktop, never
 * over the time buttons, the drawer tab, Windy's buttons or the timeline, follows a drag, keeps its place
 * after a reload, is re-placed on rotation and returns to the ship when unpinned; the weather table has
 * a working top scrollbar, a sticky header row and Time column, a Rain column, and rows still click;
 * the ship info block has its buttons in one column at the right edge (collapse, side, pin) when
 * expanded and only the collapse button when collapsed; the side button opens a picker with one arrow
 * per allowed side (desktop a cross of four, phone portrait up / down, landscape left / right, phone
 * arrows at least 48 px), the current side highlighted, inside the map view; an arrow puts the block on
 * exactly that side (also non-adjacent) and closes the picker; the side button again, a press outside,
 * collapsing, pinning and rotation close it, a tap inside it does not; the side is kept after a reload;
 * neither the block nor its tail touches the ship symbol; the side button is hidden while pinned
 * (unpinning returns the block to the chosen side).
 */
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import jsQR from 'jsqr';

import { HARNESS_CSS, HARNESS_JS, landRings, launch, phoneHtml, setSize } from './help-shots.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PREVIEW = join(ROOT, 'help-preview');
const LINK_BASE = 'https://www.windy.com/plugin/voyage-tracker/';
const HOUR = 3600e3;
const log = (...a) => console.log('[mobile-shots]', ...a);
const sleep = ms => new Promise(r => setTimeout(r, ms));

const EXTRA_JS = `
window.__copied = [];
window.__confirms = [];
window.__confirmAnswer = true;
window.confirm = m => { window.__confirms.push(m); return window.__confirmAnswer; };
try { Object.defineProperty(navigator, 'clipboard', { value: { writeText: async t => { window.__copied.push(t); }, readText: async () => '' } }); } catch (e) {}
window.qrRead = () => { const s = document.querySelector('.qr__code svg'); if (!s) return null;
  return { size: Number(s.getAttribute('viewBox').split(' ')[2]), d: s.querySelector('path').getAttribute('d'), px: s.getBoundingClientRect().width,
    count: (document.querySelector('.qr__count') || {}).textContent || '',
    facts: [...document.querySelectorAll('.qr__facts span')].map(e => e.textContent), err: (document.querySelector('.qr__err') || {}).textContent || '' }; };
const box = s => { const e = typeof s === 'string' ? document.querySelector(s) : s; if (!e || e.hidden) return null; const b = e.getBoundingClientRect(); return b.width ? { x: b.left, y: b.top, w: b.width, h: b.height } : null; };
const hit = (a, b) => !!(a && b && a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h);
window.phoneState = () => { const r = document.querySelector('.plugin-mobile-bottom-slide'); const c = document.querySelector('.vt');
  const tab = box('.vt-m-tab'), bar = box('.vt-m-bar'), col = box('.mobile-ui'), cal = box('#plugin-mobile-calendar'), tc = box('.timecode'), rb = r.getBoundingClientRect();
  return { phone: r.classList.contains('vt-m'), hidden: r.classList.contains('vt-m--hidden'), land: r.classList.contains('vt-m--land'),
    drawer: { x: Math.round(rb.x), w: Math.round(rb.width), right: Math.round(rb.right) }, vw: innerWidth, vh: innerHeight,
    tab, bar, col, overlaps: [hit(tab, col) && 'tab/buttons', hit(tab, cal) && 'tab/timeline', hit(tab, tc) && 'tab/time bubble', hit(bar, col) && 'bar/buttons',
      hit(bar, cal) && 'bar/timeline', hit(bar, tc) && 'bar/time bubble', hit(tab, bar) && 'tab/bar'].filter(Boolean),
    narrow: c.classList.contains('vt--narrow'), overflowX: c.scrollWidth - c.clientWidth, ts: W.store.get('timestamp'),
    voyage: (JSON.parse(localStorage.getItem('windy-plugin-voyage-tracker/v1') || '{}').voyage || {}).name || '',
    ship: !!document.querySelector('.vt-ship'), bubble: !!document.querySelector('.vt-bub__box'), bubbleOpen: !!document.querySelector('.vt-bub--open'),
    track: document.querySelectorAll('#mapsvg path[stroke]').length }; };
window.dockState = () => { const d = document.querySelector('.vt-dock'); const b = d && d.children.length ? box(d) : null;
  const a = d && d.dataset.area ? d.dataset.area.split(',').map(Number) : null;
  const tab = box('.vt-m-tab'), bar = box('.vt-m-bar'), col = box('.mobile-ui'), cal = box('#plugin-mobile-calendar'), tc = box('.timecode');
  const st = JSON.parse(localStorage.getItem('windy-plugin-voyage-tracker/v1') || '{}').settings || {};
  return { pinned: !!b, box: b, area: a, vw: innerWidth, vh: innerHeight,
    inside: !!(b && a && b.x >= a[0] - 0.5 && b.y >= a[1] - 0.5 && b.x + b.w <= a[2] + 0.5 && b.y + b.h <= a[3] + 0.5),
    overlaps: [hit(b, tab) && 'tab', hit(b, bar) && 'time bar', hit(b, col) && 'buttons', hit(b, cal) && 'timeline', hit(b, tc) && 'time bubble'].filter(Boolean),
    onShip: !!document.querySelector('.vt-bub-icon .vt-bub'), open: !!document.querySelector('.vt-bub--open'),
    place: st.shipInfoPlace || null, pinnedSetting: !!st.shipInfoPinned }; };
window.dragDock = async (dx, dy) => { const t = document.querySelector('.vt-dock .vt-bub__box'); const r = t.getBoundingClientRect(); const x = r.left + 10, y = r.top + r.height - 6;
  const ev = (type, cx, cy) => t.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 7, isPrimary: true, clientX: cx, clientY: cy, button: 0 }));
  ev('pointerdown', x, y); for (let i = 1; i <= 8; i++) { ev('pointermove', x + dx * i / 8, y + dy * i / 8); await new Promise(r => setTimeout(r, 16)); }
  ev('pointerup', x + dx, y + dy); t.click(); };
window.wxState = async () => { const top = document.querySelector('.wx__top'), sc = document.querySelector('.wx__scroll');
  if (!sc) return null;
  const th = sc.querySelector('th'), td = () => sc.querySelector('tbody td'), rain = [...sc.querySelectorAll('tbody tr')].map(r => r.textContent);
  const out = { topShown: !!top && getComputedStyle(top).display !== 'none', boxW: sc.clientWidth, scrollW: sc.scrollWidth, boxH: sc.clientHeight, scrollH: sc.scrollHeight,
    rainHead: [...sc.querySelectorAll('th')].some(h => h.textContent.trim() === 'Rain'), noRain: rain.some(t => t.includes('No rain')), rated: rain.some(t => /light|moderate|heavy|violent/.test(t)) };
  const thumb = top.querySelector('.wx__thumb'), tl = () => thumb.getBoundingClientRect().left - top.getBoundingClientRect().left;
  sc.scrollLeft = 120; await new Promise(r => setTimeout(r, 120));
  out.topFollows = tl() > 2 && sc.scrollLeft > 0;
  sc.scrollLeft = 0; await new Promise(r => setTimeout(r, 120));
  const tr = thumb.getBoundingClientRect(), pe = (type, x) => top.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 9, clientX: x, clientY: tr.top + 3, button: 0 }));
  pe('pointerdown', tr.left + 5); pe('pointermove', tr.left + 45); pe('pointerup', tr.left + 45); await new Promise(r => setTimeout(r, 120));
  out.boxFollows = sc.scrollLeft > 20 && Math.abs(tl() - 40) < 2;
  out.thumbW = Math.round(tr.width);
  sc.scrollTop = 200; await new Promise(r => setTimeout(r, 120));
  const b = sc.getBoundingClientRect();
  out.headerStays = Math.abs(th.getBoundingClientRect().top - b.top) < 1.5;
  const first = [...sc.querySelectorAll('tbody tr')].find(r => r.getBoundingClientRect().top > b.top + 30).querySelector('td');
  out.timeStays = Math.abs(first.getBoundingClientRect().left - b.left) < 1.5;
  out.timeOpaque = getComputedStyle(first).backgroundColor;
  // a row click still moves the timeline
  const ts0 = W.store.get('timestamp'); first.parentElement.click(); await new Promise(r => setTimeout(r, 120));
  out.rowClick = W.store.get('timestamp') !== ts0 || first.parentElement.classList.contains('sel');
  sc.scrollTop = 0; sc.scrollLeft = 0; return out; };
// the ship info block on the map (or in the dock when pinned): where it stands, its buttons, what touches the ship symbol
window.bubState = () => { const el = document.querySelector('.vt-dock .vt-bub') || document.querySelector('.vt-bub-icon .vt-bub'); if (!el) return null;
  const vis = e => { if (!e) return null; for (let n = e; n && n !== document.body; n = n.parentElement) { const cs = getComputedStyle(n); if (cs.display === 'none' || cs.visibility === 'hidden') return null; }
    const b = e.getBoundingClientRect(); return b.width && b.height ? { x: b.left, y: b.top, w: b.width, h: b.height } : null; };
  const cls = ['up', 'down', 'left', 'right'].find(c => el.classList.contains('vt-bub--' + c));
  const pinned = !!el.closest('.vt-dock');
  const t = pinned ? null : vis(el.querySelector('.vt-bub__tail'));
  // the visible half of the tail (a CSS border triangle in a 14 px box)
  const tail = t && (cls === 'up' ? { ...t, h: 7 } : cls === 'down' ? { ...t, y: t.y + 7, h: 7 } : cls === 'left' ? { ...t, w: 7 } : { ...t, x: t.x + 7, w: 7 });
  const boxR = vis(el.querySelector('.vt-bub__box')), ship = box('.vt-ship');
  const st = JSON.parse(localStorage.getItem('windy-plugin-voyage-tracker/v1') || '{}').settings || {};
  return { side: el.dataset.side, at: { up: 'top', down: 'bottom', left: 'left', right: 'right' }[cls], open: el.classList.contains('vt-bub--open'), pinned, box: boxR, tail, ship,
    btns: { chev: vis(el.querySelector('.vt-bub__btn')), side: vis(el.querySelector('.vt-bub__sideb')), pin: vis(el.querySelector('.vt-bub__pinb')) },
    sideTitle: el.querySelector('.vt-bub__sideb').title, overShip: pinned ? [] : [hit(boxR, ship) && 'block', hit(tail, ship) && 'tail'].filter(Boolean), stored: st.shipInfoSide || null }; };
// the side picker of the block on the map: its arrows and the map view it must stay in
window.pickState = () => { const p = document.querySelector('.vt-bub-icon .vt-bub__pick'); if (!p) return null;
  const r = p.getBoundingClientRect(), m = document.getElementById('map').getBoundingClientRect(), pane = document.querySelector('.vt');
  const view = { left: Math.max(0, m.left), top: Math.max(0, m.top), right: Math.min(innerWidth, m.right), bottom: Math.min(innerHeight, m.bottom) };
  const pr = pane && pane.getBoundingClientRect();
  if (!document.documentElement.classList.contains('vt-phone') && pr && pr.width > 0 && pr.left > innerWidth / 3) view.right = Math.min(view.right, pr.left);
  const sb = document.querySelector('.vt-bub-icon .vt-bub__sideb').getBoundingClientRect(), sy = sb.top + sb.height / 2;
  // attached to its button: level with it, and touching it on the right or on the left (12 px at most between them)
  const gap = Math.min(Math.abs(r.left - sb.right), Math.abs(sb.left - r.right));
  return { attached: sy >= r.top - 2 && sy <= r.bottom + 2 && gap <= 12, gap, btn: { x: sb.left, y: sb.top, w: sb.width, h: sb.height },
    box: { x: r.left, y: r.top, w: r.width, h: r.height }, view,
    inside: r.left >= view.left && r.top >= view.top && r.right <= view.right && r.bottom <= view.bottom,
    arrows: [...p.querySelectorAll('.vt-bub__arw')].map(b => { const q = b.getBoundingClientRect(); return { side: b.dataset.side, title: b.title, on: b.classList.contains('vt-bub__arw--on'), x: q.left, y: q.top, w: q.width, h: q.height }; }) }; };
window.tipState = () => { const t = document.querySelector('.vt-bub-icon .vt-bub__tip'); if (!t) return null;
  const r = t.getBoundingClientRect(), a = document.querySelector('.vt-bub-icon .vt-bub__seabox--on').getBoundingClientRect(), m = document.getElementById('map').getBoundingClientRect();
  const view = { left: Math.max(0, m.left), top: Math.max(0, m.top), right: Math.min(innerWidth, m.right), bottom: Math.min(innerHeight, m.bottom) };
  return { text: t.textContent, font: parseFloat(getComputedStyle(t).fontSize), box: { x: r.left, y: r.top, w: r.width, h: r.height }, anchor: { x: a.left, y: a.top, w: a.width, h: a.height },
    inside: r.left >= view.left && r.top >= view.top && r.right <= view.right && r.bottom <= view.bottom,
    gapY: Math.min(Math.abs(r.top - a.bottom), Math.abs(a.top - r.bottom)), overX: r.left < a.right && r.right > a.left }; };
window.tapTab = () => { const t = document.querySelector('.vt-m-tab'); t.dispatchEvent(new PointerEvent('pointerdown', { clientX: 5, bubbles: true })); t.dispatchEvent(new PointerEvent('pointerup', { clientX: 5, bubbles: true })); };
window.press = async (label, ms) => { const b = [...document.querySelectorAll('.vt-m-bar button')].find(x => x.textContent === label); if (!b) throw new Error('no map button ' + label);
  b.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })); await new Promise(r => setTimeout(r, ms)); b.dispatchEvent(new PointerEvent('pointerup', { bubbles: true })); b.click(); };
`;

function desktopHtml() {
    return `<!doctype html><html><head><meta charset="utf-8"><style>${HARNESS_CSS}</style>
<script src="harness.js"></script></head><body>
<div id="map"><div id="mapinner"><svg id="mapsvg" width="820" height="3000"></svg><div id="markers" class="leaflet-container"></div></div></div>
<div id="pane"><div id="app"></div></div><div id="callouts"></div>
<script type="module">
import Plugin from './plugin.js';
window.__app = new Plugin({ target: document.getElementById('app') });
setTimeout(() => { window.__ready = true; }, 300);
</script></body></html>`;
}

/** Rasterises the QR path (module units) and decodes it with jsQR. */
function decodeQr({ size, d }) {
    const scale = 4;
    const px = size * scale;
    const rgba = new Uint8ClampedArray(px * px * 4).fill(255);
    for (const m of d.matchAll(/M(\d+) (\d+)h(\d+)v1h-\d+z/g)) {
        const [x, y, w] = [Number(m[1]), Number(m[2]), Number(m[3])];
        for (let yy = y * scale; yy < (y + 1) * scale; yy++) {
            for (let xx = x * scale; xx < (x + w) * scale; xx++) {
                rgba.set([0, 0, 0, 255], (yy * px + xx) * 4);
            }
        }
    }
    return jsQR(rgba, px, px)?.data ?? null;
}

const fail = msg => {
    throw new Error(msg);
};

async function main() {
    log('building the plugin (release channel) …');
    const b = spawnSync('npm', ['run', 'build'], { cwd: ROOT, stdio: ['ignore', 'ignore', 'inherit'] });
    if (b.status !== 0) {
        fail('npm run build failed');
    }
    const dir = mkdtempSync(join(tmpdir(), 'vt-mobile-shots-'));
    mkdirSync(PREVIEW, { recursive: true });
    let chrome;
    try {
        copyFileSync(join(ROOT, 'dist/plugin.js'), join(dir, 'plugin.js'));
        writeFileSync(join(dir, 'harness.js'), HARNESS_JS(landRings()) + EXTRA_JS + '\naddEventListener("DOMContentLoaded", drawBase);\n');
        writeFileSync(join(dir, 'phone.html'), phoneHtml());
        writeFileSync(join(dir, 'desktop.html'), desktopHtml());
        chrome = await launch(dir);
        const { cdp } = chrome;
        const page = async (file, flags, open = null) => {
            // the drawer state lives in sessionStorage (same origin for every harness page)
            await cdp.eval('try { sessionStorage.clear(); } catch (e) {}').catch(() => {});
            const loaded = cdp.once('Page.loadEventFired');
            await cdp.send('Page.navigate', { url: `file://${join(dir, file)}?t=${Date.now()}#${flags}` });
            await loaded;
            for (let i = 0; i < 100 && !(await cdp.eval('window.__ready === true')); i++) {
                await sleep(50);
            }
            if (open !== null && file === 'phone.html' && (await cdp.eval('phoneState().hidden')) === open) {
                await cdp.eval('tapTab()');
            }
            await sleep(450);
            const errors = await cdp.eval('window.__errors');
            if (errors.length) {
                fail(`${file}#${flags}: ${errors.join('; ')}`);
            }
        };
        const png = async (name, clip) => {
            const s = await cdp.send('Page.captureScreenshot', { format: 'png', ...(clip ? { clip: { ...clip, scale: 1 } } : {}) });
            writeFileSync(join(PREVIEW, name), Buffer.from(s.data, 'base64'));
            log(name);
        };
        const tab = name => cdp.eval(`tab(${JSON.stringify(name)})`);
        const state = () => cdp.eval('phoneState()');
        const noOverlap = (s, where) => {
            if (s.overlaps.length) {
                fail(`${where}: ${s.overlaps.join(', ')} overlap`);
            }
        };
        const geometry = {};

        // ---------- portrait 390 × 844 ----------
        await setSize(cdp, 390, 844, true);
        await page('phone.html', 'nodev');
        let s = await state();
        log('portrait, default:', JSON.stringify({ hidden: s.hidden, tab: s.tab, bar: s.bar, col: s.col }));
        if (!s.phone || !s.hidden || !s.ship || !s.bar) {
            fail('portrait: drawer not hidden by default with a voyage, or no time bar');
        }
        if (Math.round(s.tab.x + s.tab.w) !== s.vw) {
            fail('portrait: the tab is not on the right edge');
        }
        noOverlap(s, 'portrait');
        geometry.portrait = { viewport: [s.vw, s.vh], tab: s.tab, bar: s.bar, windyButtons: s.col };
        await png('mobile-portrait-closed.png');
        // time buttons: tap = 3 h, long press = 24 h, Now
        const t0 = s.ts;
        await cdp.eval(`press('+3h', 50)`);
        await sleep(100);
        const t1 = (await state()).ts;
        await cdp.eval(`press('+3h', 700)`);
        await sleep(100);
        const t2 = (await state()).ts;
        await cdp.eval(`press('−3h', 50)`);
        await sleep(100);
        const t3 = (await state()).ts;
        log('time buttons:', (t1 - t0) / HOUR, 'h,', (t2 - t1) / HOUR, 'h (long press),', (t3 - t2) / HOUR, 'h');
        if (t1 - t0 !== 3 * HOUR || t2 - t1 !== 24 * HOUR || t3 - t2 !== -3 * HOUR) {
            fail('map time buttons: wrong steps');
        }
        // ship bubble: a tap on it opens it, the drawer stays hidden
        await cdp.eval(`document.querySelector('.vt-bub__box').click()`);
        // the bubble loads its weather rows
        for (let i = 0; i < 40 && (await cdp.eval(`!!document.querySelector('.vt-bub--stale')`)); i++) {
            await sleep(100);
        }
        await sleep(400);
        s = await state();
        if (!s.hidden || !s.bubbleOpen || s.track < 2) {
            fail('drawer hidden: bubble did not open by tap, or track missing');
        }
        await png('mobile-ship-bubble.png');
        // the drawer
        await cdp.eval('tapTab()');
        await sleep(400);
        s = await state();
        log('portrait, open:', JSON.stringify({ drawer: s.drawer, tab: s.tab, bar: s.bar }));
        if (s.hidden || s.bar || s.drawer.right !== s.vw || !s.narrow || s.overflowX > 0) {
            fail('portrait drawer: not open from the right, bar still shown, or content wider than the drawer');
        }
        geometry.portraitOpen = { drawer: s.drawer, tab: s.tab };
        await png('mobile-portrait-open-route.png');
        for (const t of ['Reports', 'Deviation', 'File', 'About']) {
            await tab(t);
            await sleep(150);
            if ((await state()).overflowX > 0) {
                fail(`portrait ${t}: content wider than the drawer`);
            }
            await png(`mobile-portrait-open-${t.toLowerCase()}.png`);
        }
        await tab('Weather');
        await cdp.eval(`(async () => { byText('button', 'Refresh weather').click(); for (let i = 0; i < 400 && !$$('.wx button').some(b => b.textContent.trim() === 'Refresh weather'); i++) await wait(100); await wait(200); })()`);
        for (let i = 0; i < 200 && (await cdp.eval(`/Fetched|Loading/.test(document.querySelector('.wx').textContent)`)); i++) {
            await sleep(100);
        }
        await sleep(300);
        await png('mobile-portrait-open-weather.png');
        const wx = await cdp.eval('wxState()');
        log('weather table (portrait drawer):', JSON.stringify(wx));
        if (!wx || !wx.topShown || !wx.topFollows || !wx.boxFollows || !wx.headerStays || !wx.timeStays || !wx.rainHead || !(wx.noRain || wx.rated) || !wx.rowClick || /rgba\(.*, 0\)|transparent/.test(wx.timeOpaque)) {
            fail('weather table: top scrollbar, sticky header / Time column, rain column or row click wrong');
        }

        // ---------- landscape 844 × 390 ----------
        await setSize(cdp, 844, 390, true);
        await page('phone.html', 'nodev');
        await cdp.eval('zoomTo(96, 124, 24)'); // the whole route in the low landscape window
        await sleep(200);
        s = await state();
        log('landscape, default:', JSON.stringify({ hidden: s.hidden, tab: s.tab, bar: s.bar, col: s.col }));
        if (!s.land || !s.hidden || !s.bar) {
            fail('landscape: not hidden by default or no time bar');
        }
        noOverlap(s, 'landscape');
        geometry.landscape = { viewport: [s.vw, s.vh], tab: s.tab, bar: s.bar, windyButtons: s.col };
        await png('mobile-landscape.png');
        await cdp.eval('tapTab()');
        await sleep(400);
        s = await state();
        if (s.hidden || s.drawer.w > 380 || s.drawer.right !== s.vw || s.overflowX > 0) {
            fail('landscape panel wrong');
        }
        geometry.landscapeOpen = { drawer: s.drawer, tab: s.tab };
        await png('mobile-landscape-open.png');
        await tab('Weather');
        await cdp.eval(`byText('button', 'Refresh weather').click()`);
        await sleep(300);
        for (let i = 0; i < 200 && (await cdp.eval(`/Fetched|Loading/.test(document.querySelector('.wx').textContent)`)); i++) {
            await sleep(100);
        }
        await cdp.eval(`document.querySelector('.wx__top').scrollIntoView({ block: 'start' })`);
        await sleep(200);
        await png('mobile-landscape-open-weather.png');
        const wxl = await cdp.eval('wxState()');
        log('weather table (landscape drawer):', JSON.stringify(wxl));
        if (!wxl || wxl.scrollH <= wxl.boxH || !wxl.headerStays || !wxl.timeStays || !wxl.topFollows || !wxl.boxFollows) {
            fail('weather table (landscape): no own vertical scroll, or header / Time column not sticky');
        }
        // rotate without reload
        await setSize(cdp, 390, 844, true);
        await sleep(500);
        s = await state();
        if (s.land || s.drawer.right !== s.vw) {
            fail('rotation to portrait did not re-layout');
        }
        log('rotated to portrait without reload: drawer', JSON.stringify(s.drawer));

        // ---------- ship info block: one button column (collapse / side / pin) and the side picker ----------
        const bub = () => cdp.eval('bubState()');
        const pick = () => cdp.eval('pickState()');
        const waitRows = async () => {
            for (let i = 0; i < 40 && (await cdp.eval(`!!document.querySelector('.vt-bub--stale')`)); i++) {
                await sleep(100);
            }
            await sleep(250);
        };
        const bubOk = (b, where) => {
            if (!b || !b.box) {
                fail(`${where}: no ship info block`);
            }
            if (b.overShip.length) {
                fail(`${where}: ${b.overShip.join(' and ')} over the ship symbol (${JSON.stringify(b)})`);
            }
        };
        const columnOk = (b, where) => {
            const { chev, side, pin } = b.btns;
            if (!b.open || !chev || !side || !pin) {
                fail(`${where}: expanded block without all three buttons (${JSON.stringify(b.btns)})`);
            }
            const cx = r => r.x + r.w / 2;
            if (Math.abs(cx(chev) - cx(side)) > 1 || Math.abs(cx(side) - cx(pin)) > 1 || !(chev.y + chev.h <= side.y + 0.5 && side.y + side.h <= pin.y + 0.5)) {
                fail(`${where}: buttons not in one column, collapse / side / pin (${JSON.stringify(b.btns)})`);
            }
            if ([chev, side, pin].some(r => r.x < b.box.x || r.x + r.w > b.box.x + b.box.w + 0.5 || r.y < b.box.y - 1.5 || r.y + r.h > b.box.y + b.box.h + 0.5)) {
                fail(`${where}: a button sticks out of the block (${JSON.stringify({ box: b.box, btns: b.btns })})`);
            }
            if (b.sideTitle !== 'Side') {
                fail(`${where}: side button title "${b.sideTitle}"`);
            }
        };
        const collapsedOk = (b, where) => {
            if (b.open || !b.btns.chev || b.btns.side || b.btns.pin) {
                fail(`${where}: the collapsed block shows more than the collapse button (${JSON.stringify(b.btns)})`);
            }
        };
        const atOk = (b, want, where) => {
            if (b.side !== want || b.at !== want) {
                fail(`${where}: expected the block on the ${want} side, got chosen ${b.side}, placed ${b.at}`);
            }
        };
        const TITLES = { top: 'Top', right: 'Right', bottom: 'Bottom', left: 'Left' };
        const cx = r => r.x + r.w / 2;
        const cy = r => r.y + r.h / 2;
        /** Opens the picker with the side button and checks its arrows (allowed sides, layout, highlight, size, inside the view). */
        const openPick = async (allowed, current, where, minSize = 0) => {
            await cdp.eval(`document.querySelector('.vt-bub-icon .vt-bub__sideb').click()`);
            await sleep(200);
            const p = await pick();
            if (!p) {
                fail(`${where}: the side button did not open the picker`);
            }
            const sides = p.arrows.map(a => a.side);
            if (sides.length !== allowed.length || allowed.some(x => !sides.includes(x))) {
                fail(`${where}: picker offers ${sides.join(', ')}, allowed ${allowed.join(', ')}`);
            }
            if (p.arrows.some(a => a.title !== TITLES[a.side])) {
                fail(`${where}: arrow titles ${p.arrows.map(a => a.title).join(', ')}`);
            }
            const on = p.arrows.filter(a => a.on).map(a => a.side);
            if (on.length !== 1 || on[0] !== current) {
                fail(`${where}: highlighted ${on.join(', ') || 'nothing'}, current side ${current}`);
            }
            if (!p.inside) {
                fail(`${where}: the picker sticks out of the map view (${JSON.stringify({ box: p.box, view: p.view })})`);
            }
            if (!p.attached) {
                fail(`${where}: the picker is not next to its button (${JSON.stringify({ box: p.box, btn: p.btn, gap: p.gap })})`);
            }
            if (p.arrows.some(a => a.w < minSize || a.h < minSize)) {
                fail(`${where}: arrows smaller than ${minSize} px (${p.arrows.map(a => `${a.w}×${a.h}`).join(', ')})`);
            }
            const A = Object.fromEntries(p.arrows.map(a => [a.side, a]));
            const near = (a, b) => Math.abs(a - b) <= 1;
            if (allowed.length === 4) {
                const cross = near(cx(A.top), cx(A.bottom)) && near(cy(A.left), cy(A.right)) && A.top.y + A.top.h <= A.left.y + 0.5 && A.left.y + A.left.h <= A.bottom.y + 0.5 &&
                    A.left.x + A.left.w <= A.top.x + 0.5 && A.top.x + A.top.w <= A.right.x + 0.5 && near(cy(A.left), (cy(A.top) + cy(A.bottom)) / 2);
                if (!cross) {
                    fail(`${where}: desktop arrows not in a cross (${JSON.stringify(A)})`);
                }
            } else if (allowed.includes('top')) {
                if (!near(cx(A.top), cx(A.bottom)) || A.top.y + A.top.h > A.bottom.y) {
                    fail(`${where}: up / down not one above the other`);
                }
            } else if (!near(cy(A.left), cy(A.right)) || A.left.x + A.left.w > A.right.x) {
                fail(`${where}: left / right not side by side`);
            }
            return p;
        };
        /** Presses one arrow: the picker closes and the block stands on exactly that side. */
        const choose = async (side, where) => {
            await cdp.eval(`document.querySelector('.vt-bub-icon .vt-bub__arw[data-side="${side}"]').click()`);
            await sleep(250);
            if (await pick()) {
                fail(`${where}: the picker stayed open after choosing ${side}`);
            }
            const b = await bub();
            bubOk(b, `${where}, ${side}`);
            atOk(b, side, `${where}, chose ${side}`);
            return b;
        };
        const closedOk = async (how, where) => {
            if (await pick()) {
                fail(`${where}: ${how} did not close the picker`);
            }
        };
        /** Picture around the ship, the block and the open picker, at 2× so the icons read. */
        const shotBub = async (name, b, p = null, pad = 40) => {
            const rs = [b.box, b.ship, b.tail, p?.box].filter(Boolean);
            const vw = await cdp.eval('innerWidth');
            const vh = await cdp.eval('innerHeight');
            const x0 = Math.max(0, Math.floor(Math.min(...rs.map(r => r.x)) - pad));
            const y0 = Math.max(0, Math.floor(Math.min(...rs.map(r => r.y)) - pad));
            const x1 = Math.min(vw, Math.ceil(Math.max(...rs.map(r => r.x + r.w)) + pad));
            const y1 = Math.min(vh, Math.ceil(Math.max(...rs.map(r => r.y + r.h)) + pad));
            const shot = await cdp.send('Page.captureScreenshot', { format: 'png', clip: { x: x0, y: y0, width: x1 - x0, height: y1 - y0, scale: 2 } });
            writeFileSync(join(PREVIEW, name), Buffer.from(shot.data, 'base64'));
            log(name);
        };
        /**
         * The "today" mark after the sea temperature: the pointer over it shows the note (the value is today's, there is no
         * forecast for the selected date), a press keeps it open, a press elsewhere closes it; it never collapses the block.
         */
        const noteCheck = async (where, minFont, shot) => {
            const T = `document.querySelector('.vt-bub-icon .vt-bub__today--on')`;
            const tipOf = () => cdp.eval('tipState()');
            if (!(await cdp.eval(`!!${T}`))) {
                fail(`${where}: no "today" mark after the sea temperature`);
            }
            if (await tipOf()) {
                fail(`${where}: the note is open before the mark was touched`);
            }
            await cdp.eval(`${T}.dispatchEvent(new MouseEvent('mouseenter'))`);
            await sleep(120);
            let t = await tipOf();
            if (!t || !/^Sea temperature today, \d{1,2} [A-Z][a-z]{2}\./.test(t.text) || !t.text.includes('No forecast for the selected date')) {
                fail(`${where}: the pointer over the mark shows no note, or not the expected text (${JSON.stringify(t)})`);
            }
            if (!t.inside || !t.overX || t.gapY > 10 || t.font < minFont) {
                fail(`${where}: the note is not next to the sea value, sticks out of the view or is too small (${JSON.stringify(t)})`);
            }
            await cdp.eval(`${T}.dispatchEvent(new MouseEvent('mouseleave'))`);
            await sleep(120);
            if (await tipOf()) {
                fail(`${where}: the note stays after the pointer left the mark`);
            }
            await cdp.eval(`${T}.click()`);
            await sleep(120);
            await cdp.eval(`${T}.dispatchEvent(new MouseEvent('mouseleave'))`);
            await sleep(120);
            t = await tipOf();
            const b = await bub();
            if (!t || !b.open) {
                fail(`${where}: a press on the mark does not keep the note open, or it collapsed the block (${JSON.stringify({ note: !!t, open: b.open })})`);
            }
            if (shot) {
                await shotBub(shot, b, t);
            }
            await cdp.eval(`document.getElementById('map').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))`);
            await sleep(120);
            if (await tipOf()) {
                fail(`${where}: a press elsewhere does not close the note`);
            }
            return t.text.split('\n')[0];
        };
        const sidesLog = [];
        const D4 = ['top', 'right', 'bottom', 'left'];
        // desktop: the picker offers all four sides in a cross; an arrow puts the block on that side at once
        await setSize(cdp, 1280, 1000, false);
        await page('desktop.html', 'open,nodev');
        await waitRows();
        let bs = await bub();
        bubOk(bs, 'desktop, top');
        columnOk(bs, 'desktop, top');
        atOk(bs, 'top', 'desktop default');
        if (await pick()) {
            fail('desktop: picker open before the side button was pressed');
        }
        await shotBub('ship-bubble-side-top.png', bs);
        sidesLog.push(`note: ${await noteCheck('desktop note', 12, 'ship-bubble-sea-note.png')}`);
        let pk = await openPick(D4, 'top', 'desktop picker');
        await shotBub('ship-bubble-side-picker-desktop.png', bs, pk);
        // not the next side: top → left directly
        bs = await choose('left', 'desktop');
        columnOk(bs, 'desktop, left');
        sidesLog.push('desktop top → left (direct)');
        await shotBub('ship-bubble-side-left.png', bs);
        await openPick(D4, 'left', 'desktop picker on left');
        bs = await choose('right', 'desktop');
        await shotBub('ship-bubble-side-right.png', bs);
        await openPick(D4, 'right', 'desktop picker on right');
        bs = await choose('bottom', 'desktop');
        await shotBub('ship-bubble-side-bottom.png', bs);
        sidesLog.push('→ right → bottom');
        // closing: the side button again, a press outside, collapsing
        await openPick(D4, 'bottom', 'desktop picker on bottom');
        await cdp.eval(`document.querySelector('.vt-bub-icon .vt-bub__sideb').click()`);
        await sleep(200);
        await closedOk('the side button pressed again', 'desktop');
        await openPick(D4, 'bottom', 'desktop picker, again');
        await cdp.eval(`(() => { const t = document.getElementById('mapsvg'); t.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: 30, clientY: 30 })); t.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: 30, clientY: 30 })); t.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: 30, clientY: 30 })); })()`);
        await sleep(200);
        await closedOk('a press outside', 'desktop');
        if ((await bub()).at !== 'bottom') {
            fail('desktop: the outside press moved the block');
        }
        // a click on the picker itself (between the arrows) closes nothing and changes nothing
        await openPick(D4, 'bottom', 'desktop picker, inside click');
        await cdp.eval(`document.querySelector('.vt-bub-icon .vt-bub__pick').click()`);
        await sleep(200);
        bs = await bub();
        if (!(await pick()) || !bs.open || bs.at !== 'bottom') {
            fail('desktop: a click inside the picker closed it, collapsed the block or moved it');
        }
        await cdp.eval(`document.querySelector('.vt-bub-icon .vt-bub__btn').click()`);
        await sleep(250);
        await closedOk('collapsing the block', 'desktop');
        await cdp.eval(`document.querySelector('.vt-bub-icon .vt-bub__btn').click()`);
        await sleep(250);
        sidesLog.push('closes on: side button, outside press, collapse');
        await sleep(600); // saved 400 ms after the change
        await page('desktop.html', 'open,nodev,keep');
        await waitRows();
        bs = await bub();
        atOk(bs, 'bottom', 'desktop, after a reload');
        if (bs.stored?.desktop !== 'bottom') {
            fail(`desktop: side not stored (${JSON.stringify(bs.stored)})`);
        }
        await openPick(D4, 'bottom', 'desktop picker after reload');
        bs = await choose('top', 'desktop after reload');
        sidesLog.push('bottom kept after reload → top');
        // collapsed: only the collapse button
        await cdp.eval(`document.querySelector('.vt-bub-icon .vt-bub__btn').click()`);
        await sleep(250);
        bs = await bub();
        collapsedOk(bs, 'desktop collapsed');
        bubOk(bs, 'desktop collapsed');
        await shotBub('ship-bubble-side-collapsed.png', bs);
        // pinned: the picker closes, no side button; unpinned: back on the chosen side
        await cdp.eval(`document.querySelector('.vt-bub-icon .vt-bub__btn').click()`);
        await sleep(250);
        await openPick(D4, 'top', 'desktop picker before pin');
        await choose('right', 'desktop before pin');
        await openPick(D4, 'right', 'desktop picker, then pin');
        await cdp.eval(`document.querySelector('.vt-bub-icon .vt-bub__pinb').click()`);
        await sleep(400);
        bs = await bub();
        if (!bs.pinned || bs.btns.side || !bs.btns.chev || !bs.btns.pin || (await cdp.eval(`!!document.querySelector('.vt-bub__pick')`))) {
            fail(`pinned: the side button or the picker is visible, or collapse / pin missing (${JSON.stringify(bs.btns)})`);
        }
        if (!(bs.btns.chev.y + bs.btns.chev.h <= bs.btns.pin.y) || Math.abs(bs.btns.chev.x - bs.btns.pin.x) > 1) {
            fail('pinned: collapse and pin not in one column');
        }
        await cdp.eval(`document.querySelector('.vt-dock .vt-bub__pinb').click()`);
        await sleep(400);
        bs = await bub();
        bubOk(bs, 'unpinned');
        atOk(bs, 'right', 'unpinned');
        sidesLog.push(`pinned: no side button, picker closed; unpinned → ${bs.at}`);
        // phone portrait: up / down only, big arrows
        await setSize(cdp, 390, 844, true);
        await page('phone.html', 'nodev');
        bs = await bub();
        collapsedOk(bs, 'portrait collapsed');
        await cdp.eval(`document.querySelector('.vt-bub-icon .vt-bub__btn').click()`);
        await waitRows();
        bs = await bub();
        bubOk(bs, 'portrait, top');
        columnOk(bs, 'portrait, top');
        atOk(bs, 'top', 'portrait default');
        await shotBub('ship-bubble-side-phone-portrait-top.png', bs);
        await noteCheck('portrait note', 14, 'ship-bubble-sea-note-phone.png');
        pk = await openPick(['top', 'bottom'], 'top', 'portrait picker', 48);
        // a tap on the picker (between the arrows) must not close the block (on a phone a tap on the block toggles it)
        await cdp.eval(`document.querySelector('.vt-bub-icon .vt-bub__pick').click()`);
        await sleep(200);
        if (!(await pick()) || !(await bub()).open) {
            fail('portrait: a tap inside the picker closed it or collapsed the block');
        }
        await shotBub('ship-bubble-side-picker-phone-portrait.png', bs, pk);
        const portraitArrows = pk.arrows.map(a => `${a.side} ${a.w}×${a.h}`).join(', ');
        bs = await choose('bottom', 'portrait');
        columnOk(bs, 'portrait, bottom');
        await shotBub('ship-bubble-side-phone-portrait-bottom.png', bs);
        sidesLog.push(`portrait picker: ${portraitArrows}; top → bottom`);
        // rotating with the picker open: it closes, the block takes a landscape side
        await openPick(['top', 'bottom'], 'bottom', 'portrait picker before rotation', 48);
        await setSize(cdp, 844, 390, true);
        await sleep(500);
        bs = await bub();
        if (await pick()) {
            fail('rotation did not close the picker');
        }
        if (bs.at !== 'left' && bs.at !== 'right') {
            fail(`rotated to landscape: block on the ${bs.at} side`);
        }
        sidesLog.push(`rotated with the picker open → closed, block ${bs.at}`);
        // phone landscape: left / right only, big arrows
        await page('phone.html', 'nodev');
        await cdp.eval('zoomTo(96, 124, 19.5)'); // the ship in the middle of the low window, clear of Windy's timeline
        await sleep(200);
        await cdp.eval(`document.querySelector('.vt-bub-icon .vt-bub__btn').click()`);
        await waitRows();
        bs = await bub();
        bubOk(bs, 'landscape, right');
        columnOk(bs, 'landscape, right');
        atOk(bs, 'right', 'landscape default');
        await shotBub('ship-bubble-side-phone-landscape-right.png', bs);
        pk = await openPick(['left', 'right'], 'right', 'landscape picker', 48);
        await shotBub('ship-bubble-side-picker-phone-landscape.png', bs, pk);
        const landArrows = pk.arrows.map(a => `${a.side} ${a.w}×${a.h}`).join(', ');
        bs = await choose('left', 'landscape');
        columnOk(bs, 'landscape, left');
        await shotBub('ship-bubble-side-phone-landscape-left.png', bs);
        sidesLog.push(`landscape picker: ${landArrows}; right → left`);
        log('ship info side:', sidesLog.join(' · '));
        geometry.bubbleSide = sidesLog;

        // ---------- pinned ship info block ----------
        const dockOk = (d, where) => {
            if (!d.pinned || !d.inside || d.overlaps.length) {
                fail(`${where}: pinned block missing, outside the free area, or over ${d.overlaps.join(', ')} (${JSON.stringify(d)})`);
            }
        };
        await setSize(cdp, 390, 844, true);
        await page('phone.html', 'nodev');
        if (await cdp.eval(`getComputedStyle(document.querySelector('.vt-bub__pinb')).display !== 'none'`)) {
            fail('collapsed block shows the pin button');
        }
        await cdp.eval(`document.querySelector('.vt-bub__pinb').click()`);
        await sleep(500);
        let d = await cdp.eval('dockState()');
        log('pinned, portrait default:', JSON.stringify({ box: d.box, area: d.area }));
        dockOk(d, 'pinned portrait');
        if (d.onShip || Math.abs(d.box.x - d.area[0]) > 1 || Math.abs(d.box.y + d.box.h - d.area[3]) > 1) {
            fail('pinned portrait: not at the bottom-left of the free area');
        }
        await png('mobile-pinned-portrait.png');
        await cdp.eval('dragDock(60, -260)');
        await sleep(700); // saved 400 ms after the change
        const dragged = await cdp.eval('dockState()');
        log('dragged:', JSON.stringify({ box: dragged.box, place: dragged.place }));
        dockOk(dragged, 'pinned after drag');
        if (Math.abs(dragged.box.x - d.box.x - 60) > 2 || Math.abs(dragged.box.y - d.box.y + 260) > 2 || !dragged.place?.phonePortrait || dragged.open !== d.open) {
            fail('drag: block did not follow, place not stored, or the drag toggled the block');
        }
        await page('phone.html', 'nodev,keep');
        await sleep(300);
        d = await cdp.eval('dockState()');
        log('after reload:', JSON.stringify(d.box));
        if (!d.pinned || Math.abs(d.box.x - dragged.box.x) > 1 || Math.abs(d.box.y - dragged.box.y) > 1) {
            fail('pinned place did not survive a reload');
        }
        await setSize(cdp, 844, 390, true);
        await sleep(700);
        d = await cdp.eval('dockState()');
        log('rotated to landscape:', JSON.stringify({ box: d.box, area: d.area }));
        dockOk(d, 'pinned landscape');
        if (Math.abs(d.box.x - d.area[0]) > 1 || Math.abs(d.box.y + d.box.h - d.area[3]) > 1) {
            fail('pinned landscape: not at the bottom-left default');
        }
        await png('mobile-pinned-landscape.png');
        await setSize(cdp, 390, 844, true);
        await sleep(700);
        d = await cdp.eval('dockState()');
        dockOk(d, 'pinned, rotated back');
        if (Math.abs(d.box.x - dragged.box.x) > 1 || Math.abs(d.box.y - dragged.box.y) > 1) {
            fail(`rotated back: the portrait place was not re-applied (${JSON.stringify({ box: d.box, area: d.area })})`);
        }
        await cdp.eval(`document.querySelector('.vt-dock .vt-bub__pinb').click()`);
        await sleep(500);
        d = await cdp.eval('dockState()');
        log('unpinned:', JSON.stringify({ pinned: d.pinned, onShip: d.onShip }));
        if (d.pinned || !d.onShip || d.pinnedSetting) {
            fail('unpin did not return the block to the ship');
        }
        // desktop: top-left under Windy's search, left of the plugin pane
        await setSize(cdp, 1280, 1000, false);
        await page('desktop.html', 'open');
        await cdp.eval(`document.querySelector('.vt-bub__pinb').click()`);
        await sleep(500);
        d = await cdp.eval('dockState()');
        log('pinned, desktop default:', JSON.stringify({ box: d.box, area: d.area, open: d.open }));
        dockOk(d, 'pinned desktop');
        if (Math.abs(d.box.x - d.area[0]) > 1 || Math.abs(d.box.y - d.area[1]) > 1 || d.box.x + d.box.w > 820 || !d.open) {
            fail('pinned desktop: not top-left of the free area, over the pane, or closed');
        }
        await png('desktop-pinned.png', { x: 0, y: 0, width: 820, height: 400 });
        await setSize(cdp, 390, 844, true);
        geometry.pinned = { portraitDefault: true, dragged: dragged.box };

        // ---------- step setting ----------
        await page('phone.html', 'nodev', true);
        await cdp.eval(`(() => { const sel = document.querySelector('.vt__maprow select'); sel.value = '6'; sel.dispatchEvent(new Event('change', { bubbles: true })); })()`);
        await sleep(150);
        await cdp.eval('tapTab()');
        await sleep(400);
        const labels = await cdp.eval(`[...document.querySelectorAll('.vt-m-bar button')].map(b => b.textContent)`);
        const stored = await cdp.eval(`JSON.parse(localStorage.getItem('windy-plugin-voyage-tracker/v1')).settings.mapStepH`);
        log('step 6 h:', labels.join(' '), '· stored', stored);
        if (labels.join(' ') !== '−6h Now +6h' || stored !== 6) {
            fail('step setting not applied or not saved');
        }

        // ---------- voyage link (onopen with a token, as Windy's router does) ----------
        await page('desktop.html', 'forty');
        await tab('File');
        await cdp.eval(`byText('button', 'Copy voyage link').click()`);
        await sleep(300);
        const link40 = await cdp.eval('window.__copied[window.__copied.length - 1]');
        const token = link40.slice(LINK_BASE.length);
        await setSize(cdp, 390, 844, true);
        await page('phone.html', 'empty', true);
        await cdp.eval(`window.__app.onopen({ v: ${JSON.stringify(token)} })`);
        await sleep(900); // the plugin saves 400 ms after a change
        s = await state();
        const c1 = await cdp.eval(`window.__confirms.length + (document.querySelector('.vc') ? 1 : 0)`);
        log('link, first open:', s.voyage, '· asked', c1, '· drawer hidden', s.hidden);
        if (s.voyage !== 'Singapore – Hong Kong' || c1 !== 0 || !s.hidden) {
            fail('link in a fresh plugin: not loaded, asked, or drawer still open');
        }
        await cdp.eval(`window.__app.onopen({ v: ${JSON.stringify(token)} })`);
        await sleep(300);
        if ((await cdp.eval(`window.__confirms.length + (document.querySelector('.vc') ? 1 : 0)`)) !== 0) {
            fail('the same link again asked to replace');
        }
        await page('phone.html', 'nodev', true);
        await cdp.eval(`window.__app.onopen({ v: ${JSON.stringify(token)} })`);
        await sleep(900);
        const card = await cdp.eval(`(() => { const c = document.querySelector('.vc'); if (!c) return null; const r = c.getBoundingClientRect();
          const out = [...c.querySelectorAll('button')].filter(b => { const q = b.getBoundingClientRect(); return q.right > r.right + 0.5 || q.left < r.left - 0.5; }).length;
          c.scrollIntoView({ block: 'center' });
          return { text: c.textContent.replace(/\\s+/g, ' ').trim(), buttons: [...c.querySelectorAll('button')].map(b => b.textContent.trim()), outside: out, overflow: c.scrollWidth > c.clientWidth + 1 }; })()`);
        await sleep(200);
        {
            const b = await cdp.eval(`(() => { const r = document.querySelector('.vc').getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; })()`);
            await png('import-voyage-choice-phone.png', { x: Math.max(0, Math.round(b.x - 10)), y: Math.max(0, Math.round(b.y - 60)), width: Math.round(Math.min(390, b.w + 20)), height: Math.round(Math.min(b.h + 120, 844 - Math.max(0, b.y - 60))) });
        }
        if (card && (card.outside || card.overflow)) {
            fail(`phone: the voyage choice card does not fit the drawer: ${JSON.stringify(card)}`);
        }
        await cdp.eval(`byText('.vc button', 'Cancel').click()`);
        await sleep(900);
        const kept = await cdp.eval(`JSON.parse(localStorage.getItem('windy-plugin-voyage-tracker/v1')).voyage.waypoints.length`);
        log('link over another voyage:', JSON.stringify(card), '· Cancel → waypoints kept', kept);
        if (!card || !/40 waypoints/.test(card.text) || card.buttons.join('|') !== 'New voyage|Amend this voyage|Append to route|Cancel' || kept !== 8) {
            fail('link over another voyage: no choice card, or replaced although cancelled');
        }
        await page('phone.html', 'nodev', true);
        await cdp.eval(`window.__app.onopen({ v: ${JSON.stringify(token)} })`);
        await sleep(900);
        await cdp.eval(`byText('.vc button', 'Append to route').click()`);
        await sleep(900);
        const appended = await cdp.eval(`JSON.parse(localStorage.getItem('windy-plugin-voyage-tracker/v1')).voyage`);
        log('link, Append to route:', appended.name, '·', appended.waypoints.length, 'waypoints');
        if (appended.name !== 'Singapore – Hong Kong' || appended.waypoints.length !== 48) {
            fail('link, Append to route: waypoints not appended or the voyage replaced');
        }

        // ---------- QR: phone (40 points), desktop (40 / 400 points) ----------
        await page('phone.html', 'forty', true);
        await tab('File');
        await cdp.eval(`byText('button', 'Show QR').click()`);
        await sleep(700);
        await cdp.eval(`document.querySelector('.qr').scrollIntoView({ block: 'center' })`);
        await sleep(200);
        const q40 = await cdp.eval('qrRead()');
        const text40 = q40 && decodeQr(q40);
        log('QR 40 points (phone):', q40?.facts.join(' · '), `${q40?.px}px for ${q40?.size} modules`);
        if (text40 !== link40 || q40.px / q40.size < 3) {
            fail('QR 40 points (phone): does not decode to the voyage link, or modules below 3 px');
        }
        await png('qr-mobile.png');
        await setSize(cdp, 1280, 1000, false);
        await page('desktop.html', 'forty');
        await tab('File');
        await cdp.eval(`byText('button', 'Show QR').click()`);
        await sleep(700);
        if (decodeQr(await cdp.eval('qrRead()')) !== link40) {
            fail('QR 40 points (desktop) does not decode to the voyage link');
        }
        let r = await cdp.eval(`(() => { const b = document.querySelector('.qr').getBoundingClientRect(); return { y: b.y, h: b.height }; })()`);
        await png('qr-desktop.png', { x: 820, y: Math.max(0, Math.round(r.y - 140)), width: 460, height: Math.round(r.h + 160) });
        await page('desktop.html', 'huge');
        await tab('File');
        await cdp.eval(`byText('button', 'Show QR').click()`);
        await sleep(1500);
        const d400 = await cdp.eval('qrRead()');
        const text400 = d400 && decodeQr(d400);
        log('QR 400 points (desktop):', d400?.count, '·', d400?.facts.join(' · '), `${d400?.px}px for ${d400?.size} modules`);
        if (!text400 || !text400.startsWith(LINK_BASE) || !/^Code 1 of \d+$/.test(d400.count) || !/^WP 1–\d+ · \d+ points$/.test(d400.facts[0])) {
            fail('QR 400 points: not in several codes or not decodable');
        }
        r = await cdp.eval(`(() => { const b = document.querySelector('.qr').getBoundingClientRect(); return { y: b.y, h: b.height }; })()`);
        await png('qr-400.png', { x: 820, y: Math.max(0, Math.round(r.y - 140)), width: 460, height: Math.round(r.h + 160) });
        // ---------- voyage log: the background recorder writes 3-hourly records to IndexedDB ----------
        await setSize(cdp, 1280, 1000, false);
        await page('desktop.html', 'nodev');
        const readLog = `new Promise(res => { const q = indexedDB.open('windy-plugin-voyage-tracker/v1:log'); q.onerror = () => res(null);
  q.onsuccess = () => { const db = q.result; if (!db.objectStoreNames.contains('records')) { db.close(); return res([]); }
    const g = db.transaction('records').objectStore('records').getAll(); g.onsuccess = () => { db.close(); res(g.result); }; g.onerror = () => { db.close(); res(null); }; }; })`;
        let logRecs = [];
        for (let i = 0; i < 40 && logRecs.length < 4; i++) {
            await sleep(250);
            // records of the current log voyage (its id is kept with the voyage in localStorage)
            const vid = await cdp.eval(`(() => { try { return JSON.parse(localStorage.getItem('windy-plugin-voyage-tracker/v1')).voyageId || ''; } catch (e) { return ''; } })()`);
            logRecs = ((await cdp.eval(readLog)) || []).filter(r => vid && r.v === vid);
        }
        log(`voyage log: ${logRecs.length} records, ${logRecs.map(r => new Date(r.t).toISOString().slice(5, 16)).join(' ')}; one record ${JSON.stringify(logRecs[0] || {}).length} bytes as JSON`);
        // harness clock 2027-08-13 14:00 UTC, forecast from 02:00 → slots 03, 06, 09, 12 UTC
        const okLog = logRecs.length === 4 && logRecs.every(r => r.w && typeof r.w.ms === 'number' && r.wv && typeof r.wv.h === 'number' && typeof r.airK === 'number' && typeof r.seaK === 'number');
        if (!okLog) {
            fail(`voyage log: expected 4 records with wind, waves, air and sea temperature, got ${JSON.stringify(logRecs)}`);
        }
        writeFileSync(join(PREVIEW, 'mobile-checks.json'), JSON.stringify({ geometry, link40, qr400: { link: text400, facts: d400.facts }, voyageLog: logRecs[logRecs.length - 1] }, null, 2));

        // ---------- review only: every tab of the portrait drawer at full content height ----------
        if (process.env.MS_REVIEW) {
            mkdirSync(join(PREVIEW, 'review'), { recursive: true });
            for (const [flags, tabs] of [['nodev', ['Route', 'Reports', 'Weather', 'File', 'About']], ['', ['Deviation']]]) {
                await setSize(cdp, 360, 740, true);
                await page('phone.html', flags, true);
                for (const t of tabs) {
                    await setSize(cdp, 360, 740, true);
                    await tab(t);
                    if (t === 'Weather') {
                        await cdp.eval(`(async () => { byText('button', 'Refresh weather').click(); for (let i = 0; i < 400 && !$$('.wx button').some(b => b.textContent.trim() === 'Refresh weather'); i++) await wait(100); await wait(200); })()`);
                    }
                    await sleep(200);
                    const h = await cdp.eval(`document.querySelector('.vt').scrollHeight + 20`);
                    await setSize(cdp, 360, Math.min(4000, h), true);
                    await sleep(300);
                    const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
                    writeFileSync(join(PREVIEW, 'review', `${t.toLowerCase()}${flags ? '' : '-dev'}.png`), Buffer.from(shot.data, 'base64'));
                }
            }
        }
        log(`previews and checks in ${PREVIEW}`);
    } finally {
        if (chrome) {
            chrome.ws.close();
            chrome.proc.kill();
            await sleep(500);
        }
        rmSync(dir, { recursive: true, force: true });
    }
}

main().catch(e => {
    console.error('[mobile-shots] failed:', e.message);
    process.exit(1);
});
