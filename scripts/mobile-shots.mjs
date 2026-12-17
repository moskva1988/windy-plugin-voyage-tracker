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
 * plugin as measured on the windy.com client v52.0.1: the `.plugin-mobile-bottom-slide` bottom
 * sheet (with `.closing-x` and `.resize-handle-height`), the right-hand button column
 * (`section.mobile-ui`, bottom 83 px, right 5 px, 50 px wide), the timeline (`#plugin-mobile-calendar`,
 * 45 px above an 18 px legend) and its time bubble (`.timecode`), drawn as grey placeholders, and
 * sets `rootScope.isMobile` — so src/windy/phoneLayout.ts measures and places exactly as on windy.com.
 *
 * Checks (the run fails on any): drawer from the right, hidden by default with a voyage, never wider
 * than the screen; the tab and the time bar do not overlap Windy's buttons, timeline or time bubble,
 * in portrait and landscape; the time buttons move the timeline (tap = step, long press = 24 h);
 * the ship bubble opens with a tap while the drawer is hidden; QR codes (40 points; 400 points,
 * thinned) decode with jsQR to exactly the voyage link; a voyage link opened in a fresh plugin loads
 * without asking, over another voyage asks first, and the same link again asks nothing.
 */
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import jsQR from 'jsqr';

import { HARNESS_CSS, HARNESS_JS, landRings, launch, setSize } from './help-shots.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PREVIEW = join(ROOT, 'help-preview');
const LINK_BASE = 'https://www.windy.com/plugin/voyage-tracker/';
const HOUR = 3600e3;
const log = (...a) => console.log('[mobile-shots]', ...a);
const sleep = ms => new Promise(r => setTimeout(r, ms));

const PHONE_CSS = `
html { overflow: hidden; }
body { width: 100vw !important; height: 100vh !important; overflow: hidden; }
#map, #mapinner, #callouts { width: 100vw !important; height: 100vh !important; }
/* Windy's Leaflet map pane is transformed, so its markers stay inside the map's stacking context */
#map { z-index: 0; isolation: isolate; }
/* Windy's mobile bottom sheet (index.css v52.0.1, abridged) */
.plugin-mobile-bottom-slide { position: fixed; left: 0; right: 0; bottom: 0; top: 35%; box-sizing: border-box; background: #3b3b3b; color: #fff;
  border-radius: 8px 8px 0 0; transition: transform .5s; }
.plugin-mobile-bottom-slide .plugin__mobile-header { display: block; position: absolute; top: 0; left: 0; right: 0; height: 35px; }
.plugin-mobile-bottom-slide .plugin__content { position: absolute; top: 35px; left: 0; right: 0; bottom: 0; overflow-y: auto; padding: 0 25px 100px; }
.plugin-mobile-bottom-slide .plugin__title { font-size: 22px; text-align: center; }
.closing-x { position: absolute; top: 5px; right: 5px; width: 20px; height: 20px; z-index: 10; }
.resize-handle-height { position: absolute; top: 0; left: 80px; right: 80px; height: 24px; z-index: 10; }
/* placeholders for Windy's own phone controls (geometry as measured on windy.com, not the plugin) */
.mobile-ui { position: fixed; right: 5px; bottom: 83px; display: flex; flex-direction: column; gap: 1px; }
.mobile-ui > * { display: block; width: 50px; height: 43px; border-radius: 50%; background: rgba(40, 40, 40, .78); }
.mobile-ui__avatar { height: 45px !important; background: #1d4f91 !important; margin-top: 6px; }
.mobile-ui__hamburger-icon { height: 50px !important; background: #a31c23 !important; margin-top: 12px; }
#plugin-mobile-calendar { position: fixed; left: 0; right: 0; bottom: 18px; height: 45px; background: #2a2a2a; color: #ddd; font: 15px/45px Arial; text-align: center; }
#legend-mobile { position: fixed; left: 0; right: 0; bottom: 0; height: 18px; background: linear-gradient(90deg, #5b5bd6, #3fb0a0, #e0c640, #d65b5b); }
.timecode { position: fixed; bottom: 63px; left: calc(50% - 40px); width: 80px; height: 32px; border-radius: 4px; background: #e8a33a; color: #fff; font: 15px/32px Arial; text-align: center; }
`;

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
window.tapTab = () => { const t = document.querySelector('.vt-m-tab'); t.dispatchEvent(new PointerEvent('pointerdown', { clientX: 5, bubbles: true })); t.dispatchEvent(new PointerEvent('pointerup', { clientX: 5, bubbles: true })); };
window.press = async (label, ms) => { const b = [...document.querySelectorAll('.vt-m-bar button')].find(x => x.textContent === label); if (!b) throw new Error('no map button ' + label);
  b.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })); await new Promise(r => setTimeout(r, ms)); b.dispatchEvent(new PointerEvent('pointerup', { bubbles: true })); b.click(); };
`;

const PHONE_CONTROLS = `<section class="mobile-ui"><span class="mobile-ui__icon"></span><span class="mobile-ui__icon"></span><span class="mobile-ui__icon"></span><div class="mobile-ui__avatar"></div><span class="mobile-ui__hamburger-icon"></span></section>
<div id="plugin-mobile-calendar">Windy timeline (placeholder)</div><div class="timecode">7 AM</div><div id="legend-mobile"></div>`;

function phoneHtml() {
    return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${HARNESS_CSS}${PHONE_CSS}</style>
<script>window.__PHONE = true; window.__MAP_W = innerWidth; window.__MAP_H = innerHeight;</script>
<script src="harness.js"></script></head><body>
<div id="map"><div id="mapinner"><svg id="mapsvg" width="100%" height="3000"></svg><div id="markers"></div></div></div>
${PHONE_CONTROLS}
<span data-plugin="plugins"><div class="plugin-mobile-bottom-slide top-border dark-content open" id="sheet"><div class="closing-x">✕</div><div class="resize-handle-height"></div></div></span>
<div id="callouts"></div>
<script type="module">
import Plugin from './plugin.js';
window.__app = new Plugin({ target: document.getElementById('sheet') });
setTimeout(() => { window.__ready = true; }, 300);
</script></body></html>`;
}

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
        await png('mobile-portrait-open-weather.png');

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
        // rotate without reload
        await setSize(cdp, 390, 844, true);
        await sleep(500);
        s = await state();
        if (s.land || s.drawer.right !== s.vw) {
            fail('rotation to portrait did not re-layout');
        }
        log('rotated to portrait without reload: drawer', JSON.stringify(s.drawer));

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
        const c1 = await cdp.eval('window.__confirms.length');
        log('link, first open:', s.voyage, '· asked', c1, '· drawer hidden', s.hidden);
        if (s.voyage !== 'Singapore – Hong Kong' || c1 !== 0 || !s.hidden) {
            fail('link in a fresh plugin: not loaded, asked, or drawer still open');
        }
        await cdp.eval(`window.__app.onopen({ v: ${JSON.stringify(token)} })`);
        await sleep(300);
        if ((await cdp.eval('window.__confirms.length')) !== 0) {
            fail('the same link again asked to replace');
        }
        await page('phone.html', 'nodev', true);
        await cdp.eval(`window.__confirmAnswer = false; window.__app.onopen({ v: ${JSON.stringify(token)} })`);
        await sleep(900);
        const c2 = await cdp.eval('window.__confirms');
        const kept = await cdp.eval(`JSON.parse(localStorage.getItem('windy-plugin-voyage-tracker/v1')).voyage.waypoints.length`);
        log('link over another voyage:', JSON.stringify(c2[0] ?? ''), '· declined → waypoints kept', kept);
        if (c2.length !== 1 || !/40 waypoints/.test(c2[0]) || kept !== 8) {
            fail('link over another voyage: no question, or replaced although declined');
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
