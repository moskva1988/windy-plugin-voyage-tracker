#!/usr/bin/env node
/**
 * Checks and review pictures of the voyage QR code in several parts and of route sections:
 *
 *   node scripts/qr-shots.mjs      (builds the release channel first; pictures in help-preview/)
 *
 * Uses the harness of scripts/help-shots.mjs (mocked Windy modules, schematic map) with the #named
 * demo voyage: 204 points, every one named, with GC legs, leg speeds and stays.
 *
 * Checks (the run fails on any): the desktop panel shows "Code 1 of N" (N ≥ 2) and steps through the
 * codes; the WP ranges of the codes follow each other from WP 1 to WP 204; every code decodes (jsQR)
 * to a voyage link; fed in order to a phone plugin that has another voyage (part 1 → New voyage,
 * parts 2…N → the part card → Append to route) they give exactly the original route (positions to
 * 1e-5°, names, ports, leg types, speeds, stays) and the flash messages ask for the next part; a part
 * scanned again / out of order shows the red card with Cancel only and changes nothing; a section
 * (Send → Section, WP a to b) is one code that continues a route ending at WP a−1; From ship is
 * offered and starts at the last passed waypoint. Pictures: qr-parts.png (desktop panel with the
 * counter), qr-part-card-phone.png, qr-part-mismatch-phone.png, qr-section.png.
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
const log = (...a) => console.log('[qr-shots]', ...a);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const fail = msg => {
    throw new Error(msg);
};

const EXTRA_JS = `
window.__confirms = [];
window.confirm = m => { window.__confirms.push(m); return true; };
window.qrRead = () => { const s = document.querySelector('.qr__code svg'); if (!s) return null;
  return { size: Number(s.getAttribute('viewBox').split(' ')[2]), d: s.querySelector('path').getAttribute('d'), px: s.getBoundingClientRect().width,
    count: (document.querySelector('.qr__count') || {}).textContent || '',
    facts: [...document.querySelectorAll('.qr__facts span')].map(e => e.textContent), err: (document.querySelector('.qr__err') || {}).textContent || '' }; };
window.stored = () => JSON.parse(localStorage.getItem('windy-plugin-voyage-tracker/v1') || '{}').voyage || null;
window.flashText = () => (document.querySelector('.vt__msg') || {}).textContent || '';
window.cardRead = () => { const c = document.querySelector('.vc'); if (!c) return null; const r = c.getBoundingClientRect();
  const out = [...c.querySelectorAll('button')].filter(b => { const q = b.getBoundingClientRect(); return q.right > r.right + 0.5 || q.left < r.left - 0.5; }).length;
  return { part: c.classList.contains('vc--part'), title: (c.querySelector('.vc__head b') || {}).textContent || '', sum: (c.querySelector('.vc__sum') || {}).textContent.trim(),
    ok: (c.querySelector('.vc__ok') || {}).textContent || '', bad: (c.querySelector('.vc__bad') || {}).textContent || '',
    buttons: [...c.querySelectorAll('button')].map(b => b.textContent.trim()), outside: out, overflow: c.scrollWidth > c.clientWidth + 1,
    box: { x: r.left, y: r.top, w: r.width, h: r.height } }; };
window.setRange = async (a, b) => { const [f, t] = document.querySelectorAll('.qr__range input');
  t.value = String(b); t.dispatchEvent(new Event('change', { bubbles: true })); await new Promise(r => setTimeout(r, 50));
  f.value = String(a); f.dispatchEvent(new Event('change', { bubbles: true })); };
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

/** A waypoint as compared: position to 1e-5°, the attributes that must survive. */
const norm = w => ({
    lat: Math.round(w.lat * 1e5),
    lon: Math.round(w.lon * 1e5),
    name: w.name || '',
    kind: w.kind === 'port' ? 'port' : 'wp',
    leg: w.leg === 'GC' ? 'GC' : 'RL',
    speedKn: w.speedKn ?? null,
    stayHours: w.stayHours || 0,
});

function sameRoute(got, want, where) {
    const a = got.map(norm);
    const b = want.map(norm);
    if (a.length !== b.length) {
        fail(`${where}: ${a.length} waypoints, expected ${b.length}`);
    }
    const i = a.findIndex((w, k) => JSON.stringify(w) !== JSON.stringify(b[k]));
    if (i >= 0) {
        fail(`${where}: WP ${i + 1} differs: ${JSON.stringify(a[i])} vs ${JSON.stringify(b[i])}`);
    }
}

async function main() {
    log('building the plugin (release channel) …');
    const b = spawnSync('npm', ['run', 'build'], { cwd: ROOT, stdio: ['ignore', 'ignore', 'inherit'] });
    if (b.status !== 0) {
        fail('npm run build failed');
    }
    const dir = mkdtempSync(join(tmpdir(), 'vt-qr-shots-'));
    mkdirSync(PREVIEW, { recursive: true });
    let chrome;
    try {
        copyFileSync(join(ROOT, 'dist/plugin.js'), join(dir, 'plugin.js'));
        writeFileSync(join(dir, 'harness.js'), HARNESS_JS(landRings()) + EXTRA_JS + '\naddEventListener("DOMContentLoaded", drawBase);\n');
        writeFileSync(join(dir, 'phone.html'), phoneHtml());
        writeFileSync(join(dir, 'desktop.html'), desktopHtml());
        chrome = await launch(dir);
        const { cdp } = chrome;
        const page = async (file, flags) => {
            await cdp.eval('try { sessionStorage.clear(); } catch (e) {}').catch(() => {});
            const loaded = cdp.once('Page.loadEventFired');
            await cdp.send('Page.navigate', { url: `file://${join(dir, file)}?t=${Date.now()}#${flags}` });
            await loaded;
            for (let i = 0; i < 100 && !(await cdp.eval('window.__ready === true')); i++) {
                await sleep(50);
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
        const openPhoneDrawer = async () => {
            const hidden = await cdp.eval(`document.querySelector('.plugin-mobile-bottom-slide').classList.contains('vt-m--hidden')`);
            if (hidden) {
                await cdp.eval(`(() => { const t = document.querySelector('.vt-m-tab'); t.dispatchEvent(new PointerEvent('pointerdown', { clientX: 5, bubbles: true })); t.dispatchEvent(new PointerEvent('pointerup', { clientX: 5, bubbles: true })); })()`);
                await sleep(400);
            }
        };
        const qr = () => cdp.eval('qrRead()');
        const panelClip = async () => {
            const r = await cdp.eval(`(() => { const b = document.querySelector('.qr').getBoundingClientRect(); return { y: b.y + scrollY, h: b.height }; })()`);
            return { x: 820, y: Math.max(0, Math.round(r.y - 20)), width: 460, height: Math.round(r.h + 40) };
        };

        // ---------- sender: desktop panel, 204 named points ----------
        await setSize(cdp, 1280, 1400, false);
        await page('desktop.html', 'named');
        const original = await cdp.eval('JSON.parse(JSON.stringify(voyage.waypoints))');
        if (original.length !== 204 || original.some(w => !w.name)) {
            fail('harness: the #named voyage is not 204 named points');
        }
        await tab('File');
        await cdp.eval(`byText('button', 'Show QR').click()`);
        await sleep(1500);
        let q = await qr();
        const m = /^Code 1 of (\d+)$/.exec(q?.count || '');
        if (!m || Number(m[1]) < 2) {
            fail(`desktop: no "Code 1 of N" counter (${JSON.stringify(q && { count: q.count, facts: q.facts, err: q.err })})`);
        }
        const total = Number(m[1]);
        const parts = [];
        for (let i = 0; i < total; i++) {
            if (i > 0) {
                await cdp.eval(`document.querySelector('.qr__nav[aria-label="Next code"]').click()`);
                await sleep(150);
                q = await qr();
            }
            const link = decodeQr(q);
            const r = /^WP (\d+)–(\d+) · (\d+) points$/.exec(q.facts[0] || '');
            if (q.count !== `Code ${i + 1} of ${total}` || !link || !link.startsWith(LINK_BASE) || !r) {
                fail(`desktop code ${i + 1}: counter "${q.count}", facts ${JSON.stringify(q.facts)}, decoded ${!!link}`);
            }
            if (q.px / q.size < 3) {
                fail(`desktop code ${i + 1}: modules below 3 px`);
            }
            parts.push({ link, first: Number(r[1]), last: Number(r[2]), points: Number(r[3]), facts: q.facts, modules: q.size - 8 });
            if (i === 1) {
                await png('qr-parts.png', await panelClip());
            }
        }
        const nextDisabled = await cdp.eval(`document.querySelector('.qr__nav[aria-label="Next code"]').disabled`);
        const contiguous = parts.every((p, i) => p.points === p.last - p.first + 1 && (i === 0 ? p.first === 1 : p.first === parts[i - 1].last + 1)) && parts[total - 1].last === 204;
        log(`desktop: 204 named points → ${total} codes: ${parts.map(p => `WP ${p.first}–${p.last} (${p.link.length} ch, ${p.modules} modules)`).join(', ')}`);
        if (!contiguous || !nextDisabled) {
            fail('desktop: WP ranges of the codes do not follow each other from 1 to 204, or › still enabled on the last code');
        }
        // From ship: offered (the harness clock is after the ETD, before the arrival)
        const shipBtn = await cdp.eval(`(() => { const b = [...document.querySelectorAll('.qr__send button')].find(x => x.textContent.trim() === 'From ship'); return { disabled: b.disabled, title: b.parentElement.title }; })()`);
        await cdp.eval(`[...document.querySelectorAll('.qr__send button')].find(x => x.textContent.trim() === 'From ship').click()`);
        await sleep(1500);
        q = await qr();
        const shipRange = await cdp.eval(`[...document.querySelectorAll('.qr__range input')].map(i => i.value + (i.disabled ? ' (fixed)' : ''))`);
        log(`From ship: enabled ${!shipBtn.disabled} · range ${shipRange.join(' to ')} · ${q.count || '1 code'} · ${q.facts.join(' · ')}`);
        const shipFirst = Number((/^WP (\d+)–/.exec(q.facts[0] || '') || [])[1]);
        if (shipBtn.disabled || !(shipFirst >= 2) || shipRange[0] !== `${shipFirst} (fixed)` || shipRange[1] !== '204 (fixed)') {
            fail('From ship: not offered, or does not start at a passed waypoint');
        }
        // Section: one code, WP a … b with a = part 1's last + 1
        const sa = parts[0].last + 1;
        const sb = sa + 19;
        await cdp.eval(`[...document.querySelectorAll('.qr__send button')].find(x => x.textContent.trim() === 'Section').click()`);
        await sleep(100);
        await cdp.eval(`setRange(${sa}, ${sb})`);
        await sleep(1500);
        q = await qr();
        const secLink = q && decodeQr(q);
        log(`Section WP ${sa} to ${sb}: ${q?.count || '1 code'} · ${q?.facts.join(' · ')}`);
        if (!secLink || q.count || q.facts[0] !== `WP ${sa}–${sb} · 20 points`) {
            fail('Section: not one code with the chosen range');
        }
        await png('qr-section.png', await panelClip());

        // ---------- receiver: phone, over another voyage ----------
        await setSize(cdp, 390, 844, true);
        const open = async link => {
            await cdp.eval(`window.__app.onopen({ v: ${JSON.stringify(link.slice(LINK_BASE.length))} })`);
            await sleep(700);
        };
        const click = async label => {
            await cdp.eval(`byText('.vc button', ${JSON.stringify(label)}).click()`);
            await sleep(900); // the plugin saves 400 ms after a change
        };
        const cardShot = async name => {
            await cdp.eval(`document.querySelector('.vc').scrollIntoView({ block: 'center' })`);
            await sleep(200);
            const c = await cdp.eval('cardRead()');
            await png(name, { x: 0, y: Math.max(0, Math.round(c.box.y - 50)), width: 390, height: Math.round(Math.min(c.box.h + 110, 844 - Math.max(0, c.box.y - 50))) });
        };
        const cardFits = (c, where) => {
            if (!c || c.outside || c.overflow) {
                fail(`${where}: the card does not fit the drawer: ${JSON.stringify(c)}`);
            }
        };

        await page('phone.html', 'nodev');
        await openPhoneDrawer();
        await open(parts[0].link);
        let c = await cdp.eval('cardRead()');
        if (!c || c.part || !c.buttons.includes('New voyage')) {
            fail(`phone, part 1: no whole-voyage card (${JSON.stringify(c)})`);
        }
        await click('New voyage');
        let flash = await cdp.eval('flashText()');
        log(`phone, part 1 → New voyage: "${flash}"`);
        if (!flash.endsWith(` — scan part 2 of ${total}`)) {
            fail('phone, part 1: the flash does not ask for part 2');
        }
        for (let i = 1; i < total; i++) {
            await openPhoneDrawer();
            await open(parts[i].link);
            c = await cdp.eval('cardRead()');
            cardFits(c, `part ${i + 1}`);
            const want = { title: `Route part ${i + 1} of ${total}`, sum: `WP ${parts[i].first}–${parts[i].last} · ${parts[i].points} points`, ok: 'Continues the route here', buttons: 'Append to route|Cancel' };
            const got = { title: c.title, sum: c.sum, ok: c.ok, buttons: c.buttons.join('|') };
            if (JSON.stringify(got) !== JSON.stringify(want)) {
                fail(`phone, part ${i + 1}: card ${JSON.stringify(got)}, expected ${JSON.stringify(want)}`);
            }
            if (i === 1) {
                await cardShot('qr-part-card-phone.png');
            }
            await click('Append to route');
            flash = await cdp.eval('flashText()');
            log(`phone, part ${i + 1} → Append to route: "${flash}"`);
            const wantFlash = i < total - 1 ? `Part ${i + 1} of ${total} appended: ${parts[i].points} points — scan part ${i + 2}` : `Part ${total} of ${total} appended: 204 points in the route`;
            if (flash !== wantFlash) {
                fail(`phone, part ${i + 1}: flash "${flash}", expected "${wantFlash}"`);
            }
        }
        let v = await cdp.eval('stored()');
        sameRoute(v.waypoints, original, 'phone, all parts');
        log(`phone: all ${total} parts → ${v.waypoints.length} waypoints, equal to the original (positions 1e-5°, names, ports, legs, speeds, stays) · name "${v.name}" · ${v.reports.length} report(s)`);
        // part 2 again: the red card, Cancel only, nothing changed
        await openPhoneDrawer();
        await open(parts[1].link);
        c = await cdp.eval('cardRead()');
        cardFits(c, 'part 2 again');
        const wantBad = `Starts at WP ${parts[1].first}. Route here ends at WP 204.`;
        log(`phone, part 2 again: ${JSON.stringify({ title: c.title, bad: c.bad, buttons: c.buttons })}`);
        if (c.bad !== wantBad || c.ok || c.buttons.join('|') !== 'Cancel') {
            fail(`phone, part 2 again: expected the red card "${wantBad}" with Cancel only`);
        }
        await cardShot('qr-part-mismatch-phone.png');
        await click('Cancel');
        v = await cdp.eval('stored()');
        sameRoute(v.waypoints, original, 'phone, after Cancel');
        // wrong order: part 1, then the last part
        await page('phone.html', 'empty');
        await openPhoneDrawer();
        await open(parts[0].link);
        flash = await cdp.eval('flashText()');
        await open(parts[total - 1].link);
        c = await cdp.eval('cardRead()');
        log(`phone, empty → part 1 loads ("${flash}"); then part ${total}: ${JSON.stringify({ bad: c?.bad, buttons: c?.buttons })}`);
        if (!c || c.bad !== `Starts at WP ${parts[total - 1].first}. Route here ends at WP ${parts[0].last}.` || c.buttons.join('|') !== 'Cancel') {
            fail('phone, wrong order: no red card');
        }
        await click('Cancel');
        if ((await cdp.eval('stored()')).waypoints.length !== parts[0].last) {
            fail('phone, wrong order: the route changed');
        }
        // section: continues the route that ends at WP a−1 (part 1)
        await open(secLink);
        c = await cdp.eval('cardRead()');
        log(`phone, section after part 1: ${JSON.stringify({ title: c?.title, sum: c?.sum, ok: c?.ok, buttons: c?.buttons })}`);
        if (!c || c.title !== 'Route section' || c.sum !== `WP ${sa}–${sb} · 20 points` || c.ok !== 'Continues the route here') {
            fail('phone, section: wrong card');
        }
        await click('Append to route');
        flash = await cdp.eval('flashText()');
        v = await cdp.eval('stored()');
        sameRoute(v.waypoints, original.slice(0, sb), 'phone, section appended');
        log(`phone, section → Append to route: "${flash}" · ${v.waypoints.length} waypoints, equal to WP 1–${sb} of the original`);
        if (flash !== `Section appended: WP ${sa}–${sb}`) {
            fail('phone, section: wrong flash');
        }
        writeFileSync(join(PREVIEW, 'qr-checks.json'), JSON.stringify({ total, parts: parts.map(p => ({ first: p.first, last: p.last, chars: p.link.length, modules: p.modules })), section: { from: sa, to: sb, chars: secLink.length } }, null, 2));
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
    console.error('[qr-shots] failed:', e.message);
    process.exit(1);
});
