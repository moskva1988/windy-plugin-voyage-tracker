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
 * the ship bubble opens with a tap while the drawer is hidden; QR codes (40 points; 400 points,
 * thinned) decode with jsQR to exactly the voyage link; a voyage link opened in a fresh plugin loads
 * without asking, over another voyage shows the Replace voyage / Append to route / Cancel card (Cancel
 * keeps, Append adds the waypoints), and the same link again asks nothing; the pinned ship info block
 * starts bottom-left in the free area on a phone (portrait and landscape) and top-left on desktop, never
 * over the time buttons, the drawer tab, Windy's buttons or the timeline, follows a drag, keeps its place
 * after a reload, is re-placed on rotation and returns to the ship when unpinned; the weather table has
 * a working top scrollbar, a sticky header row and Time column, a Rain column, and rows still click.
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
window.tapTab = () => { const t = document.querySelector('.vt-m-tab'); t.dispatchEvent(new PointerEvent('pointerdown', { clientX: 5, bubbles: true })); t.dispatchEvent(new PointerEvent('pointerup', { clientX: 5, bubbles: true })); };
window.press = async (label, ms) => { const b = [...document.querySelectorAll('.vt-m-bar button')].find(x => x.textContent === label); if (!b) throw new Error('no map button ' + label);
  b.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })); await new Promise(r => setTimeout(r, ms)); b.dispatchEvent(new PointerEvent('pointerup', { bubbles: true })); b.click(); };
`;

function desktopHtml() {
    return `<!doctype html><html><head><meta charset="utf-8"><style>${HARNESS_CSS}</style>
<script src="harness.js"></script></head><body>
<div id="map"><div id="mapinner"><svg id="mapsvg" width="820" height="3000"></svg><div id="markers"></div></div></div>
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

        // ---------- pinned ship info block ----------
        const dockOk = (d, where) => {
            if (!d.pinned || !d.inside || d.overlaps.length) {
                fail(`${where}: pinned block missing, outside the free area, or over ${d.overlaps.join(', ')} (${JSON.stringify(d)})`);
            }
        };
        await setSize(cdp, 390, 844, true);
        await page('phone.html', 'nodev');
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
        const card = await cdp.eval(`(() => { const c = document.querySelector('.vc'); return c ? { text: c.textContent.replace(/\\s+/g, ' ').trim(), buttons: [...c.querySelectorAll('button')].map(b => b.textContent.trim()) } : null; })()`);
        await cdp.eval(`byText('.vc button', 'Cancel').click()`);
        await sleep(900);
        const kept = await cdp.eval(`JSON.parse(localStorage.getItem('windy-plugin-voyage-tracker/v1')).voyage.waypoints.length`);
        log('link over another voyage:', JSON.stringify(card), '· Cancel → waypoints kept', kept);
        if (!card || !/40 waypoints/.test(card.text) || card.buttons.join('|') !== 'Replace voyage|Append to route|Cancel' || kept !== 8) {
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
        log('QR 400 points (desktop):', d400?.facts.join(' · '), `${d400?.px}px for ${d400?.size} modules`);
        if (!text400 || !text400.startsWith(LINK_BASE) || !/^400 → \d+ points$/.test(d400.facts[0])) {
            fail('QR 400 points: not thinned or not decodable');
        }
        r = await cdp.eval(`(() => { const b = document.querySelector('.qr').getBoundingClientRect(); return { y: b.y, h: b.height }; })()`);
        await png('qr-thinned.png', { x: 820, y: Math.max(0, Math.round(r.y - 140)), width: 460, height: Math.round(r.h + 160) });
        writeFileSync(join(PREVIEW, 'mobile-checks.json'), JSON.stringify({ geometry, link40, qr400: { link: text400, facts: d400.facts } }, null, 2));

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
