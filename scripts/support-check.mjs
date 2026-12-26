#!/usr/bin/env node
/**
 * Harness check of the "support the author" card against the BUILT plugin (default dist/plugin.js,
 * or the file given as the first argument), with the real clock: the help-shots harness page
 * (mocked Windy, no network), fresh or older localStorage, the voyage pasted through the real import
 * path. "Later" cases move the clock one minute on, past the open delay.
 *
 *   npm run build && node scripts/support-check.mjs [path/to/plugin.js] [--real]
 *
 * --real waits 61 s of real time instead of moving the clock (only the cases that need the wait,
 * about 5 min). Needs Chrome (as help-shots). Exit code 1 when a case fails.
 */
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const ARGS = process.argv.slice(2);
const REAL = ARGS.includes('--real');
const PLUGIN = resolve(ARGS.find(a => !a.startsWith('--')) || join(ROOT, 'dist/plugin.js'));
const { launch, setSize, harnessHtml, HARNESS_JS, landRings } = await import('./help-shots.mjs');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const JSON_TEXT = '{"format":"voyage-tracker","version":1,"name":"Support test","etd":"2026-12-01T00:00:00Z","defaultSpeedKn":12,"waypoints":[{"lat":51.98,"lon":4.05,"name":"Rotterdam","kind":"port"},{"lat":50.10,"lon":-1.00},{"lat":49.90,"lon":-5.50,"name":"Lizard"}],"reports":[{"time":"2026-12-01T18:00:00Z","lat":51.20,"lon":1.70}]}';
const dir = mkdtempSync(join(tmpdir(), 'vt-support-check-'));
copyFileSync(PLUGIN, join(dir, 'plugin.js'));
let js = HARNESS_JS(landRings()).replace('Date.now = () => NOW;', '').split('\n').filter(l => !/\blocalStorage\./.test(l)).join('\n'); // every line of the harness that presets or restores stored state: each case brings its own
writeFileSync(join(dir, 'harness.js'), js + '\naddEventListener("DOMContentLoaded", drawBase);\n');
const OLD_VOYAGE = { format: 'voyage-tracker', version: 1, name: 'Old voyage', etd: '2026-12-10T06:00:00Z', defaultSpeedKn: 14, waypoints: [{ lat: 1.2, lon: 103.85, name: 'Singapore', kind: 'port' }, { lat: 22.2, lon: 114.15, name: 'Hong Kong', kind: 'port' }], reports: [] };
const OLD_UPDATE = { triedAt: Date.now() - 3 * 3600e3, checkedAt: Date.now() - 3 * 3600e3, latest: { version: '0.2.1', installUrl: 'https://windy-plugins.com/18311901/windy-plugin-voyage-tracker/0.2.1/plugin.min.js', released: '2026-12-10', notes: 'Update check in About' } };
const STATES = {
  fresh: null,
  old021: { voyage: OLD_VOYAGE, settings: { weatherStepHours: 6, followShip: false, helpSeen: true, wpNumbers: true, shipInfo: true, update: OLD_UPDATE } },
  hadVoyage: { voyage: OLD_VOYAGE, settings: { weatherStepHours: 6, followShip: false, helpSeen: true } },
};
// a minute later than the plugin opened: the clock moved on, or (--real) a real 61 s wait
const LATER = REAL ? 'wait61s' : `(() => { const real = Date.now.bind(Date); Date.now = () => real() + 61000; })()`;
const PAGE_HELPERS = `
window.__confirms = []; window.confirm = m => (window.__confirms.push(m), true);
Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { readText: async () => ${JSON.stringify(JSON_TEXT)}, writeText: async () => {} } });
window.T = {
  wait: ms => new Promise(r => setTimeout(r, ms)),
  tab: async n => { [...document.querySelectorAll('.vt__tab')].find(b => b.textContent.trim() === n).click(); await T.wait(150); },
  click: async t => { const b = [...document.querySelectorAll('button')].find(b => b.textContent.trim() === t); if (!b) throw new Error('no button ' + t); b.click(); await T.wait(400); },
  snap: async label => {
    const st = JSON.parse(localStorage.getItem('windy-plugin-voyage-tracker/v1') || '{}');
    const out = { label, card: !!document.querySelector('.vts'), help: !!document.querySelector('.vth'), preview: !!document.querySelector('.ip'), strip: !!document.querySelector('.vtu'),
      msg: (document.querySelector('.vt__msg') || {}).textContent, status: (document.querySelector('.vt__status .vt__muted') || {}).textContent,
      confirms: __confirms.length, errors: __errors.slice(), support: (st.settings || {}).support, voyageName: st.voyage && st.voyage.name, reports: st.voyage && st.voyage.reports && st.voyage.reports.length };
    return out;
  },
  about: async () => { const prev = [...document.querySelectorAll('.vt__tab')].find(b => b.classList.contains('active')).textContent.trim(); await T.tab('About'); const l = (document.querySelector('.vt__supstate') || {}).textContent; await T.tab(prev); return l; },
};`;

const CASES = {
    owner: ['fresh', [`closeX`, `paste`, LATER, `save`], r => r.card && r.counted && /^Support prompt: shown /.test(r.about)],
    tooEarly: ['fresh', [`closeX`, `paste`, `save`], r => !r.card && !r.counted && r.about === 'Support prompt: ready'],
    guideOpen: ['fresh', [`paste`, LATER, `save`], r => !r.card && !r.counted && r.help],
    baselineSaved: ['hadVoyage', [`paste`, `wait1s`], r => r.stored && r.stored.seen && r.stored.seen.key === r.pastedKey],
    hostCssHides: ['hadVoyage', [`css`, `paste`, LATER, `save`], r => r.card && r.visible && r.counted],
    hostLayerCovers: ['hadVoyage', [`cover`, `paste`, LATER, `save`], r => !r.card && !r.counted && r.about === 'Support prompt: ready'],
    oldUpdateState: ['old021', [`paste`, LATER, `save`], r => r.card && r.counted],
};
const STEP = {
    closeX: `(async () => { document.querySelector('.vth__x').click(); await T.wait(200); })()`,
    // over a voyage the plugin asks New voyage / Amend this voyage / Append to route / Cancel (a card, not confirm())
    paste: `(async () => { await T.tab('File'); await T.click('Paste voyage'); await T.wait(300); if (document.querySelector('.vc')) { await T.click('New voyage'); await T.wait(300); } })()`,
    wait1s: `T.wait(1000)`,
    css: `(() => { const s = document.createElement('style'); s.textContent = '.vts, [role=dialog] { display: none !important; opacity: 0 !important; }'; document.head.appendChild(s); })()`,
    // a host layer in the browser's top layer (above any z-index), not blocking the page
    cover: `(() => { const d = document.createElement('div'); d.popover = 'manual'; d.style.cssText = 'position:fixed;inset:0;width:100vw;height:100vh;margin:0;border:0;background:rgba(0,0,0,0.01)'; document.body.appendChild(d); d.showPopover(); })()`,
    save: `(async () => { await T.tab('File'); await T.click('Save voyage JSON'); await T.wait(300); window.__about = await T.about(); })()`,
};
const chrome = await launch(dir);
const { cdp } = chrome;
let failed = 0;
try {
    await cdp.send('Browser.setDownloadBehavior', { behavior: 'deny' });
    await setSize(cdp, 1280, 900);
    for (const [name, [stateName, steps, ok]] of Object.entries(CASES)) {
        if (REAL && !steps.includes(LATER)) {
            continue;
        }
        const st = STATES[stateName];
        writeFileSync(join(dir, `state-${name}.js`), `localStorage.clear(); ${st ? `localStorage.setItem('windy-plugin-voyage-tracker/v1', ${JSON.stringify(JSON.stringify(st))});` : ''}\n${PAGE_HELPERS}`);
        writeFileSync(join(dir, `${name}.html`), harnessHtml().replace('<script src="harness.js"></script>', `<script src="state-${name}.js"></script><script src="harness.js"></script>`));
        const loaded = cdp.once('Page.loadEventFired');
        await cdp.send('Page.navigate', { url: `file://${join(dir, name + '.html')}` });
        await loaded;
        await sleep(800);
        for (const s of steps) {
            if (s === 'wait61s') {
                await sleep(61000);
            } else {
                await cdp.eval(STEP[s] ?? s);
            }
        }
        const r = await cdp.eval(`(() => {
            const c = document.querySelector('.vts'); const b = c && c.getBoundingClientRect();
            const stored = (JSON.parse(localStorage.getItem('windy-plugin-voyage-tracker/v1') || '{}').settings || {}).support;
            return { card: !!c, visible: !!b && b.width > 100 && getComputedStyle(c).display !== 'none', help: !!document.querySelector('.vth'),
                counted: !!(stored && stored.promptedAt), stored, about: window.__about, pastedKey: '5e260e87', errors: __errors };
        })()`);
        const pass = ok(r) && !r.errors.length;
        failed += pass ? 0 : 1;
        console.log(`${pass ? 'ok  ' : 'FAIL'} ${name}  card=${r.card} counted=${r.counted} about="${r.about ?? ''}"${pass ? '' : ' ' + JSON.stringify(r)}`);
    }
} finally {
    chrome.ws.close();
    chrome.proc.kill();
    await sleep(500);
    rmSync(dir, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
