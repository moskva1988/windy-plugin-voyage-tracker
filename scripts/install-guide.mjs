#!/usr/bin/env node
/**
 * "How to install Voyage Tracker in Windy" — the printable install guide (A4 PDF, English and Russian).
 *
 *   npm run install-guide                       # PDFs from the stored screenshots, no link
 *   npm run install-guide -- --link <url>       # the same, with the real install link in step 4
 *   npm run install-guide -- --capture          # first re-photograph windy.com (EN + RU) and the plugin
 *
 * Output: docs/install/Voyage-Tracker-Install-EN.pdf and -RU.pdf.
 * Sources: docs/install/src/content.mjs (texts, page layout), docs/install/src/guide.css,
 * docs/install/src/shots/{en,ru}/*.png + shots.json (screenshots, callout boxes and the exact Windy UI
 * strings read from the page in that language).
 *
 * --capture: Chrome (this Mac's, or $CHROME) runs headless with a throw-away profile, not logged in,
 * the UI language set through the browser language (--lang / --accept-lang), device scale factor 2.
 * One load of https://www.windy.com/plugins per language; then the script only clicks what a reader
 * would click (Menu, "Install Windy Plugin", "Load plugin directly from URL") and types a FICTITIOUS
 * placeholder into the URL field. It never presses the install button and never logs in.
 * Then the phone layout per language (375 × 812, ?forceDevice=mobile, touch): menu button, Login in the
 * menu, the "Extend your Windy" block; it opens the gallery and the URL box there only to compare their
 * controls with the computer's (nothing is typed).
 * The last picture (the plugin open on its About tab) comes from the help harness of
 * scripts/help-shots.mjs (mocked Windy, schematic map, built dist/plugin.js) — no windy.com imagery.
 * The PDFs are printed with the same Chrome (Page.printToPDF). No dependencies beyond Node ≥ 22.
 */
import { spawn, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { Cdp, HARNESS_JS, harnessHtml, landRings } from './help-shots.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const CHROME = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const OUT = join(ROOT, 'docs/install');
const SRC = join(OUT, 'src');
const SHOTS = join(SRC, 'shots');
const SHOTS_JSON = join(SRC, 'shots.json');
const PLACEHOLDER = 'https://windy-plugins.com/…/windy-plugin-voyage-tracker/…/plugin.min.js';
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';

function cleanup(dir) {
    try {
        rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
    } catch (e) {
        console.warn('[install-guide] could not remove', dir, e.message);
    }
}
const log = (...a) => console.log('[install-guide]', ...a);
const sleep = ms => new Promise(r => setTimeout(r, ms));

function args() {
    const a = process.argv.slice(2);
    const o = { capture: false, link: '' };
    for (let i = 0; i < a.length; i++) {
        if (a[i] === '--capture') {
            o.capture = true;
        } else if (a[i] === '--link') {
            o.link = a[++i] || '';
        } else if (a[i].startsWith('--link=')) {
            o.link = a[i].slice(7);
        } else {
            throw new Error(`unknown argument: ${a[i]}`);
        }
    }
    if (o.link && !/^https:\/\/\S+$/.test(o.link)) {
        throw new Error(`--link must be an https:// URL, got "${o.link}"`);
    }
    return o;
}

// ------------------------------------------------------------------ Chrome

async function startChrome(dir, extra = []) {
    const profile = join(dir, 'profile');
    const proc = spawn(
        CHROME,
        [
            '--headless=new',
            // our own pictures and checks must not be counted as users: the usage counter is unreachable here
            '--host-resolver-rules=MAP *.workers.dev 0.0.0.0',
            '--no-first-run',
            '--no-default-browser-check',
            '--hide-scrollbars',
            '--remote-debugging-port=0',
            `--user-data-dir=${profile}`,
            ...extra,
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
    const ws = new WebSocket(list.find(t => t.type === 'page').webSocketDebuggerUrl);
    await new Promise((res, rej) => {
        ws.addEventListener('open', res, { once: true });
        ws.addEventListener('error', rej, { once: true });
    });
    const cdp = new Cdp(ws);
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    return {
        cdp,
        async close() {
            ws.close();
            const gone = new Promise(r => proc.once('exit', r));
            proc.kill();
            await Promise.race([gone, sleep(5000)]);
            await sleep(300);
        },
    };
}

async function navigate(cdp, url, timeout = 30000) {
    const loaded = cdp.once('Page.loadEventFired');
    await cdp.send('Page.navigate', { url });
    await Promise.race([loaded, sleep(timeout).then(() => { throw new Error(`load timeout: ${url}`); })]);
}

async function waitFor(cdp, expr, what, ms = 20000) {
    for (let t = 0; t < ms; t += 250) {
        if (await cdp.eval(`!!(${expr})`)) {
            return;
        }
        await sleep(250);
    }
    throw new Error(`timed out waiting for ${what}`);
}

/** A real mouse click in the middle of the element `expr` evaluates to (as a reader would click). */
async function click(cdp, expr) {
    const b = await cdp.eval(`(() => { const e = ${expr}; if (!e) return null; e.scrollIntoView({ block: 'nearest' }); const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    if (!b) {
        throw new Error(`nothing to click: ${expr}`);
    }
    for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) {
        await cdp.send('Input.dispatchMouseEvent', { type, x: b.x, y: b.y, button: 'left', clickCount: type === 'mouseMoved' ? 0 : 1 });
    }
    // move the pointer away so no hover effect shows in the pictures
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 2, y: 500 });
}

async function png(cdp, file, clip) {
    const s = await cdp.send('Page.captureScreenshot', {
        format: 'png',
        clip: { x: clip.x, y: clip.y, width: clip.w, height: clip.h, scale: 1 },
        captureBeyondViewport: false,
    });
    writeFileSync(file, Buffer.from(s.data, 'base64'));
}

// ------------------------------------------------------------------ windy.com capture

/** In-page helpers (Windy's own DOM; selectors checked on v51.5.0). */
const WINDY_JS = String.raw`
window.__vg = {
  r(el) { const b = el.getBoundingClientRect(); return { x: b.left, y: b.top, w: b.width, h: b.height }; },
  rel(r, c) { return { x: +(r.x - c.x).toFixed(1), y: +(r.y - c.y).toFixed(1), w: +r.w.toFixed(1), h: +r.h.toFixed(1) }; },
  txt(el) { return el ? el.textContent.replace(/[\uE000-\uF8FF]/g, '').replace(/\s+/g, ' ').trim() : ''; }, // without icon-font glyphs
  menuBtn: () => document.querySelector('.rhitem--main-menu'),
  login: () => document.querySelector('.rhpane__top-icons__login'),
  menuItem: () => document.querySelector('[data-testid="install-plugin"]'),
  loadLink: () => document.querySelector('a[href="#load"]'),
  box: () => { const i = [...document.querySelectorAll('input[type=text]')].find(e => e.value.startsWith('https://windy-plugins.com') || e.value.includes('voyage')); return i && i.closest('section'); },
};
`;

/** Windy UI strings (language file) that the guide quotes but cannot photograph now. */
const LANG_KEYS = ['PLUGINS_INSTALLED', 'PLUGINS_ERROR_INSTALLING', 'PLUGINS_UNINSTALL', 'PLUGINS_CONFIRM_UNINSTALL', 'OPEN_PLUGIN',
    'MSG_EXTERNAL_PLUGIN_UPDATE_AVAILABLE', 'YES', 'NO', 'PLUGINS_LOAD_URL', 'PLUGINS_URL', 'PLUGINS_INSTALL_UNTRUSTED', 'PLUGINS_UNTRUSTED'];

async function captureWindy(lang, outDir) {
    const dir = mkdtempSync(join(tmpdir(), `vt-install-${lang}-`));
    const accept = lang === 'ru' ? 'ru-RU,ru' : 'en-US,en';
    const chrome = await startChrome(dir, [
        '--enable-unsafe-swiftshader', '--use-angle=swiftshader', // Windy's map needs WebGL
        '--screen-info={0,0 2880x1800 devicePixelRatio=2}', // a desktop-sized screen (else Windy picks its mobile UI)
        '--window-size=1280,860',
        `--lang=${lang === 'ru' ? 'ru-RU' : 'en-US'}`, `--accept-lang=${accept}`,
        `--user-agent=${UA}`, // without "HeadlessChrome"
    ]);
    const { cdp } = chrome;
    const shots = {};
    try {
        await navigate(cdp, 'https://www.windy.com/plugins');
        await cdp.eval(WINDY_JS);
        await waitFor(cdp, '__vg.loadLink() && __vg.menuBtn() && __vg.login()', 'the Windy plugins page');
        await sleep(6000); // map tiles and labels
        const env = await cdp.eval(`({ lang: document.documentElement.lang, title: document.title, langs: navigator.languages.join(','), dpr: devicePixelRatio,
            w: innerWidth, h: innerHeight, desktop: document.body.classList.contains('platform-desktop') && !document.body.classList.contains('onmobile-ui') })`);
        log(`${lang}: page lang="${env.lang}", title "${env.title}", navigator.languages ${env.langs}, ${env.w}×${env.h} @${env.dpr}x`);
        if (env.lang !== lang || !env.desktop || env.dpr !== 2) {
            throw new Error(`${lang}: Windy did not render the desktop UI in "${lang}" (${JSON.stringify(env)})`);
        }
        const ui = { pageLang: env.lang, pageTitle: env.title };

        // close the gallery pane (the red button is the Menu button; with a pane open it closes it)
        await click(cdp, '__vg.menuBtn()');
        await sleep(1500);
        await cdp.eval(WINDY_JS);
        // ---- step 1: Login (and the Menu button beside it)
        {
            const r = await cdp.eval(`(() => { const l = __vg.r(__vg.login()), m = __vg.r(__vg.menuBtn());
                const c = { x: Math.round(Math.min(l.x, m.x) - 300), y: 0, w: 0, h: Math.round(m.y + m.h + 18) }; c.w = innerWidth - c.x;
                return { clip: c, login: __vg.rel(l, c), menu: __vg.rel(m, c), loginText: __vg.txt(__vg.login()), menuText: __vg.txt(__vg.menuBtn()) }; })()`);
            await png(cdp, join(outDir, 'step1-login.png'), r.clip);
            shots.login = { file: 'step1-login.png', w: r.clip.w, h: r.clip.h, callouts: [{ rect: r.login }] };
            ui.login = r.loginText;
            ui.menu = r.menuText;
        }
        // ---- step 2: Menu → Install Windy Plugin
        await click(cdp, '__vg.menuBtn()');
        await waitFor(cdp, '__vg.menuItem() && __vg.menuItem().getBoundingClientRect().width > 0', 'the open menu');
        await sleep(1200);
        {
            const r = await cdp.eval(`(() => { const it = __vg.menuItem(), nav = it.closest('nav') || it.parentElement.parentElement, m = __vg.r(__vg.menuBtn()), n = __vg.r(nav);
                const c = { x: Math.round(m.x - 16), y: 0, w: 0, h: Math.round(Math.max(n.y + n.h, m.y + m.h) + 14) }; c.w = innerWidth - c.x;
                return { clip: c, item: __vg.rel(__vg.r(it), c), text: __vg.txt(it) }; })()`);
            await png(cdp, join(outDir, 'step2-menu.png'), r.clip);
            shots.menu = { file: 'step2-menu.png', w: r.clip.w, h: r.clip.h, callouts: [{ rect: r.item }] };
            ui.installWindyPlugin = r.text;
        }
        // ---- step 3: the gallery, opened the way a reader opens it (click the menu item)
        await click(cdp, "__vg.menuItem().querySelector('.title') || __vg.menuItem()");
        await waitFor(cdp, '__vg.loadLink() && __vg.loadLink().getBoundingClientRect().width > 0', 'the plugin gallery');
        await sleep(2500);
        {
            const r = await cdp.eval(`(() => { const a = __vg.loadLink(), nav = a.parentElement, pane = a.closest('[class*=rhpane], [id*=plugin]') || nav.parentElement;
                const p = __vg.r(pane), ar = __vg.r(a), first = [...pane.querySelectorAll('*')].find(e => e.getBoundingClientRect().top > ar.y + ar.h + 8 && e.getBoundingClientRect().height > 60);
                const c = { x: Math.round(Math.max(p.x, innerWidth - 420)), y: 0, w: 0, h: Math.round(ar.y + ar.h + 70) }; c.w = innerWidth - c.x;
                const title = [...pane.querySelectorAll('*')].find(e => e.children.length === 0 && e.getBoundingClientRect().top < ar.y - 60 && e.textContent.trim().length > 3);
                return { clip: c, link: __vg.rel(ar, c), text: __vg.txt(a), title: __vg.txt(title) }; })()`);
            await png(cdp, join(outDir, 'step3-gallery.png'), r.clip);
            shots.gallery = { file: 'step3-gallery.png', w: r.clip.w, h: r.clip.h, callouts: [{ rect: r.link }] };
            ui.loadUrl = r.text;
            ui.galleryTitle = r.title;
        }
        // ---- steps 4 and 5: the "load from URL" box, with a fictitious placeholder typed in
        await click(cdp, '__vg.loadLink()');
        await waitFor(cdp, '__vg.box()', 'the "load from URL" box');
        await sleep(1200);
        {
            const r = await cdp.eval(`(() => { const box = __vg.box(), inp = box.querySelector('input[type=text]'), label = box.querySelector('label'),
                btn = [...box.querySelectorAll('.button')].pop(), warn = box.querySelector('p'), ex = inp.nextElementSibling;
                const before = inp.value;
                inp.focus(); inp.value = ${JSON.stringify(PLACEHOLDER)}; inp.dispatchEvent(new Event('input', { bubbles: true })); inp.setSelectionRange(0, 0); inp.scrollLeft = 0; inp.blur();
                const b = __vg.r(box), il = __vg.r(label), ii = __vg.r(inp), ie = __vg.r(ex);
                const c4 = { x: Math.round(b.x - 10), y: Math.round(il.y - 14), w: Math.round(b.w + 20), h: 0 }; c4.h = Math.round(ie.y + ie.h + 14 - c4.y);
                const c5 = { x: Math.round(b.x - 10), y: Math.round(b.y - 10), w: Math.round(b.w + 20), h: Math.round(b.h + 20) };
                return { c4, c5, input: __vg.rel(ii, c4), button: __vg.rel(__vg.r(btn), c5), label: __vg.txt(label).replace(/:$/, ''), btn: __vg.txt(btn),
                  warn: __vg.txt(warn), example: __vg.txt(ex), prefilled: before }; })()`);
            await sleep(400);
            await png(cdp, join(outDir, 'step4-url.png'), r.c4);
            await png(cdp, join(outDir, 'step5-install.png'), r.c5);
            shots.url = { file: 'step4-url.png', w: r.c4.w, h: r.c4.h, callouts: [{ rect: r.input }] };
            shots.install = { file: 'step5-install.png', w: r.c5.w, h: r.c5.h, callouts: [{ rect: r.button }] };
            Object.assign(ui, { urlLabel: r.label, installUntrusted: r.btn, warning: r.warn, example: r.example, prefilled: r.prefilled });
        }
        // ---- strings from Windy's language file (for messages that appear only after installing)
        ui.lang = await cdp.eval(String.raw`(async () => {
            const keys = ${JSON.stringify(LANG_KEYS)}, out = {};
            const urls = [...new Set(performance.getEntriesByType('resource').map(e => e.name).filter(n => /windy\.com\/v\/[^?]*\.js$/.test(n)))];
            urls.sort((a, b) => (/\/lang\//.test(b) ? 1 : 0) - (/\/lang\//.test(a) ? 1 : 0));
            for (const u of urls) { const t = await (await fetch(u)).text();
              for (const k of keys) { if (out[k]) continue; const m = new RegExp('[,{]' + k + ':(?:\`([^\`]*)\`|"((?:[^"\\\\]|\\\\.)*)")').exec(t); if (m) out[k] = (m[1] ?? m[2]); } }
            return out; })()`);
        // sanity: the page really is in the intended language
        const english = ui.loadUrl === 'Load plugin directly from URL';
        if ((lang === 'ru') === english || !ui.installUntrusted || !ui.urlLabel || !ui.installWindyPlugin) {
            throw new Error(`${lang}: unexpected UI strings ${JSON.stringify(ui)}`);
        }
        log(`${lang}: ${Object.keys(shots).length} screenshots, UI: "${ui.login}", "${ui.menu}", "${ui.installWindyPlugin}", "${ui.loadUrl}", "${ui.urlLabel}", "${ui.installUntrusted}"`);
        return { shots, ui };
    } finally {
        await chrome.close();
        cleanup(dir);
    }
}

// ------------------------------------------------------------------ windy.com on a phone

const PHONE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';

/** A finger tap at the middle of the element `expr` evaluates to. */
async function tap(cdp, expr) {
    const b = await cdp.eval(`(() => { const e = ${expr}; if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.left + Math.min(r.width / 2, 60), y: r.top + r.height / 2 }; })()`);
    if (!b) {
        throw new Error(`nothing to tap: ${expr}`);
    }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: b.x, y: b.y }] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}

/**
 * The phone layout of windy.com (375 × 812, `?forceDevice=mobile`, not logged in): the menu button at
 * the bottom right, Login at the top of the menu, and the "Extend your Windy" block near the end of
 * the menu with "Install Windy Plugin". Then checks that the gallery and the "load from URL" box show
 * the same controls as on a computer (steps 3–5), without typing anything into them.
 */
async function capturePhone(lang, outDir, desktopUi) {
    const dir = mkdtempSync(join(tmpdir(), `vt-install-phone-${lang}-`));
    const accept = lang === 'ru' ? 'ru-RU,ru' : 'en-US,en';
    const chrome = await startChrome(dir, [
        '--enable-unsafe-swiftshader', '--use-angle=swiftshader',
        `--lang=${lang === 'ru' ? 'ru-RU' : 'en-US'}`, `--accept-lang=${accept}`, `--user-agent=${PHONE_UA}`,
    ]);
    const { cdp } = chrome;
    const shots = {};
    try {
        await cdp.send('Emulation.setDeviceMetricsOverride', { width: 375, height: 812, deviceScaleFactor: 2, mobile: true, screenWidth: 375, screenHeight: 812 });
        await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
        await navigate(cdp, 'https://www.windy.com/?forceDevice=mobile');
        await cdp.eval(WINDY_JS);
        await waitFor(cdp, "typeof W !== 'undefined' && W.rootScope && W.rootScope.isMobile && document.querySelector('.mobile-ui__hamburger-icon')", 'the Windy phone page');
        await sleep(6000);
        const env = await cdp.eval(`({ lang: document.documentElement.lang, w: innerWidth, h: innerHeight, dpr: devicePixelRatio, avatar: !!document.querySelector('.mobile-ui__avatar') })`);
        log(`${lang} phone: page lang="${env.lang}", ${env.w}×${env.h} @${env.dpr}x`);
        if (env.lang !== lang || env.w !== 375 || env.dpr !== 2) {
            throw new Error(`${lang}: Windy did not render the phone UI in "${lang}" (${JSON.stringify(env)})`);
        }
        const ui = {};
        // ---- the red menu button (bottom right, no label)
        {
            const r = await cdp.eval(`(() => { const m = __vg.r(document.querySelector('.mobile-ui__hamburger-icon'));
                const c = { x: 375 - 150, y: Math.round(m.y - 250), w: 150, h: 0 }; c.h = Math.round(Math.min(812, m.y + m.h + 120) - c.y);
                return { clip: c, menu: __vg.rel(m, c), label: __vg.txt(document.querySelector('.mobile-ui__hamburger-icon')) }; })()`);
            await png(cdp, join(outDir, 'phone1-menu-button.png'), r.clip);
            shots.phoneMenu = { file: 'phone1-menu-button.png', w: r.clip.w, h: r.clip.h, callouts: [{ rect: r.menu }] };
            ui.menuButtonLabel = r.label;
        }
        // ---- the menu: Login at the top
        await tap(cdp, "document.querySelector('.mobile-ui__hamburger-icon')");
        await waitFor(cdp, "document.querySelector('[data-testid=\"install-plugin\"]')", 'the open phone menu');
        await sleep(2000);
        {
            const r = await cdp.eval(`(() => { const it = document.querySelector('[data-testid="install-plugin"]'), menu = it.closest('.plugin__content'), login = menu.querySelector('a');
                const m = __vg.r(menu), l = __vg.r(login);
                const c = { x: Math.round(m.x), y: 0, w: Math.round(375 - m.x), h: Math.round(l.y + l.h + 14) };
                return { clip: c, login: __vg.rel(l, c), text: __vg.txt(login) }; })()`);
            await png(cdp, join(outDir, 'phone2-login.png'), r.clip);
            shots.phoneLogin = { file: 'phone2-login.png', w: r.clip.w, h: r.clip.h, callouts: [{ rect: r.login }] };
            ui.login = r.text;
        }
        // ---- scrolled almost to the end: the "Extend your Windy" block
        await cdp.eval(`document.querySelector('[data-testid="install-plugin"]').scrollIntoView({ block: 'center' })`);
        await sleep(1200);
        {
            const r = await cdp.eval(`(() => { const it = document.querySelector('[data-testid="install-plugin"]'), sec = it.closest('section'), head = sec.querySelector('.mm-section__subtitle');
                const s = __vg.r(sec), menu = __vg.r(it.closest('.plugin__content'));
                const top = Math.min(s.y, __vg.r(head).y); const c = { x: Math.round(menu.x), y: Math.round(top - 10), w: Math.round(375 - menu.x), h: Math.round(s.y + s.h + 10 - (top - 10)) };
                return { clip: c, item: __vg.rel(__vg.r(it), c), block: __vg.txt(head), text: __vg.txt(it) }; })()`);
            await png(cdp, join(outDir, 'phone3-extend.png'), r.clip);
            shots.phoneExtend = { file: 'phone3-extend.png', w: r.clip.w, h: r.clip.h, callouts: [{ rect: r.item }] };
            ui.extendBlock = r.block;
            ui.installWindyPlugin = r.text;
        }
        // ---- the gallery and the "load from URL" box: the same controls as on a computer?
        await tap(cdp, "document.querySelector('[data-testid=\"install-plugin\"]')");
        await waitFor(cdp, '__vg.loadLink() && __vg.loadLink().getBoundingClientRect().width > 0', 'the phone plugin gallery');
        await sleep(1500);
        ui.loadUrl = await cdp.eval('__vg.txt(__vg.loadLink())');
        await tap(cdp, '__vg.loadLink()');
        await waitFor(cdp, "[...document.querySelectorAll('input[type=text]')].some(e => e.value.startsWith('https://windy-plugins.com'))", 'the phone "load from URL" box');
        await sleep(800);
        const box = await cdp.eval(`(() => { const i = [...document.querySelectorAll('input[type=text]')].find(e => e.value.startsWith('https://windy-plugins.com')), b = i.closest('section');
            return { label: __vg.txt(b.querySelector('label')).replace(/:$/, ''), btn: __vg.txt([...b.querySelectorAll('.button')].pop()) }; })()`);
        ui.urlLabel = box.label;
        ui.installUntrusted = box.btn;
        ui.sameAsDesktop = ui.loadUrl === desktopUi.loadUrl && ui.urlLabel === desktopUi.urlLabel && ui.installUntrusted === desktopUi.installUntrusted
            && ui.installWindyPlugin === desktopUi.installWindyPlugin;
        if (!ui.extendBlock || !ui.installWindyPlugin || !ui.login) {
            throw new Error(`${lang} phone: unexpected UI strings ${JSON.stringify(ui)}`);
        }
        log(`${lang} phone: "${ui.login}", "${ui.extendBlock}" → "${ui.installWindyPlugin}", steps 3–5 same as on a computer: ${ui.sameAsDesktop}`);
        return { shots, ui };
    } finally {
        await chrome.close();
        cleanup(dir);
    }
}

// ------------------------------------------------------------------ the plugin (help harness)

async function capturePlugin(outDir) {
    if (!existsSync(join(ROOT, 'dist/plugin.js'))) {
        log('dist/plugin.js missing — building the plugin …');
        const r = spawnSync('npm', ['run', 'build'], { cwd: ROOT, stdio: ['ignore', 'ignore', 'inherit'] });
        if (r.status !== 0) {
            throw new Error('npm run build failed');
        }
    }
    const dir = mkdtempSync(join(tmpdir(), 'vt-install-plugin-'));
    let chrome;
    try {
        copyFileSync(join(ROOT, 'dist/plugin.js'), join(dir, 'plugin.js'));
        writeFileSync(join(dir, 'harness.js'), HARNESS_JS(landRings()) + '\naddEventListener("DOMContentLoaded", drawBase);\n');
        writeFileSync(join(dir, 'index.html'), harnessHtml());
        chrome = await startChrome(dir, ['--disable-gpu', '--allow-file-access-from-files', '--font-render-hinting=none']);
        const { cdp } = chrome;
        await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 1400, deviceScaleFactor: 2, mobile: false });
        await navigate(cdp, pathToFileURL(join(dir, 'index.html')).href + '#nodev');
        await waitFor(cdp, 'window.__ready === true', 'the harness');
        const r = await cdp.eval(`(async () => {
            await tab('About');
            await wait(150);
            const g = $('.vt__guide'), tabs = $('.vt__tabs'), pane = rect('#pane');
            const top = Math.max(0, rect(document.querySelector('#app')).y), gb = rect(g);
            const clip = { x: pane.x, y: top, w: pane.w, h: Math.round(gb.y + gb.h + 14 - top) };
            const labels = $$('.vt__tab').map(e => e.textContent.trim());
            return { clip, guide: { x: gb.x - clip.x, y: gb.y - clip.y, w: gb.w, h: gb.h }, about: rect(byText('.vt__tab', 'About')), guideText: g.textContent.trim(), labels, errors: __errors };
        })()`);
        if (r.errors.length) {
            throw new Error(`harness: ${r.errors.join('; ')}`);
        }
        const tabRel = { x: r.about.x - r.clip.x, y: r.about.y - r.clip.y, w: r.about.w, h: r.about.h };
        await png(cdp, join(outDir, 'step6-plugin.png'), r.clip);
        log(`plugin: tabs ${r.labels.join(' | ')}; guide button "${r.guideText}"`);
        return { file: 'step6-plugin.png', w: r.clip.w, h: r.clip.h, callouts: [{ rect: tabRel, n: 'a' }, { rect: r.guide, n: 'b' }], guideText: r.guideText, aboutText: 'About' };
    } finally {
        if (chrome) {
            await chrome.close();
        }
        cleanup(dir);
    }
}

async function capture() {
    const data = { captured: new Date().toISOString(), windyVersion: '', languages: {} };
    const pluginDir = join(SHOTS, 'common');
    mkdirSync(pluginDir, { recursive: true });
    data.plugin = await capturePlugin(pluginDir);
    for (const lang of ['en', 'ru']) {
        const d = join(SHOTS, lang);
        mkdirSync(d, { recursive: true });
        data.languages[lang] = await captureWindy(lang, d);
        const phone = await capturePhone(lang, d, data.languages[lang].ui);
        Object.assign(data.languages[lang].shots, phone.shots);
        data.languages[lang].phone = phone.ui;
    }
    writeFileSync(SHOTS_JSON, JSON.stringify(data, null, 1) + '\n');
    log(`screenshots and ${SHOTS_JSON} written`);
}

// ------------------------------------------------------------------ PDF

async function buildPdfs(link) {
    if (!existsSync(SHOTS_JSON)) {
        throw new Error(`${SHOTS_JSON} missing — run with --capture first`);
    }
    const data = JSON.parse(readFileSync(SHOTS_JSON, 'utf8'));
    const { renderGuide } = await import(pathToFileURL(join(SRC, 'content.mjs')).href + `?t=${Date.now()}`);
    const css = readFileSync(join(SRC, 'guide.css'), 'utf8');
    const supportUrl = /SUPPORT_LINK_URL = '([^']*)'/.exec(readFileSync(join(ROOT, 'src/lib/support.ts'), 'utf8'))?.[1] || '';
    const dir = mkdtempSync(join(tmpdir(), 'vt-install-pdf-'));
    let chrome;
    try {
        chrome = await startChrome(dir, ['--disable-gpu', '--allow-file-access-from-files']);
        const { cdp } = chrome;
        for (const lang of ['en', 'ru']) {
            const html = renderGuide({ lang, data, css, link, supportUrl, shotsUrl: pathToFileURL(SHOTS).href });
            const file = join(dir, `guide-${lang}.html`);
            writeFileSync(file, html);
            if (process.env.GUIDE_HTML) {
                writeFileSync(join(process.env.GUIDE_HTML, `guide-${lang}.html`), html);
            }
            await navigate(cdp, pathToFileURL(file).href);
            await cdp.eval('document.fonts.ready.then(() => Promise.all([...document.images].map(i => i.decode().catch(() => null))))');
            const pages = await cdp.eval(`(() => { const p = [...document.querySelectorAll('.page')];
                return p.map(e => ({ over: e.scrollHeight - e.clientHeight })); })()`);
            const over = pages.filter(p => p.over > 1);
            if (over.length) {
                const msg = `${lang}: content overflows page(s) ${pages.map((p, i) => (p.over > 1 ? `${i + 1} by ${p.over} px` : '')).filter(Boolean).join(', ')} — shorten the text or shrink a picture`;
                if (!process.env.GUIDE_ALLOW_OVERFLOW) {
                    throw new Error(msg);
                }
                console.warn('[install-guide] WARNING', msg);
            }
            const pdf = await cdp.send('Page.printToPDF', { printBackground: true, preferCSSPageSize: true, displayHeaderFooter: false });
            const out = join(OUT, `Voyage-Tracker-Install-${lang.toUpperCase()}.pdf`);
            writeFileSync(out, Buffer.from(pdf.data, 'base64'));
            log(`${out} (${pages.length} pages${link ? ', with the install link' : ''})`);
        }
    } finally {
        if (chrome) {
            await chrome.close();
        }
        cleanup(dir);
    }
}

async function main() {
    const o = args();
    if (o.capture) {
        await capture();
    }
    await buildPdfs(o.link);
}

main().catch(e => {
    console.error('[install-guide] failed:', e.message);
    process.exit(1);
});
