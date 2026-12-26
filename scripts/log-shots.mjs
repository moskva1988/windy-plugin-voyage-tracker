#!/usr/bin/env node
/**
 * Review pictures and checks of the voyage log (Log tab):
 *
 *   node scripts/log-shots.mjs      (builds the release channel first)
 *
 * Uses the harness of scripts/help-shots.mjs (mocked Windy modules and Leaflet on a schematic map,
 * no Windy imagery; same Chrome flags, the usage counter host blocked). The harness clock is
 * 2027-08-13 14:00 UTC and its point forecast starts at 02:00, so the background recorder writes the
 * 03, 06, 09 and 12 UTC records; the demo voyage has a position report at 12:00.
 *
 * Writes help-preview/log-tab.png (desktop, all voyages: a position report selected, the ship and
 * its block at that moment; the Show list opened as a list box for the picture),
 * help-preview/log-tab-past-voyage.png (a past voyage shown after the voyage was replaced),
 * help-preview/log-tab-phone.png (phone drawer, portrait) and help-preview/log-report.png (the
 * report of the past voyage, report positions marked on the track).
 * Checks (the run fails on any), in a real page with real IndexedDB: the records appear with the
 * position report as a report row with its weather; the seven tabs sit in one row on the desktop
 * pane and in the phone drawer (portrait and landscape); selecting a record moves the ship and shows
 * "Log <time>" and the logged values in an amber block; selecting it again, leaving the tab or
 * moving the timeline returns the live ship; selecting the report row puts the ship at the reported
 * position; the report is one HTML page with the table, the forecast note and the chart; Clear log
 * asks first; a report entered with a time before already written slots moves the later records and
 * leaves the earlier ones as they were; loading the same voyage again offers New voyage / Amend this
 * voyage, and Amend keeps the log id, records and reports and adds the incoming report; a route file
 * offers New voyage / Amend this voyage / Append to route; after New voyage, "This voyage" is the new voyage, the
 * past voyage is offered by name in Show with its records and report rows, and its Voyage report
 * carries its own name, vessel, report rows and the positions note; clearing the past voyage
 * removes that voyage only; New voyage from a route file has a new id, no reports, the same vessel
 * and speed. Also writes help-preview/import-voyage-choice.png and import-route-choice.png.
 */
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { HARNESS_JS, harnessHtml, landRings, launch, phoneHtml, setSize } from './help-shots.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PREVIEW = join(ROOT, 'help-preview');
const log = (...a) => console.log('[log-shots]', ...a);
const sleep = ms => new Promise(r => setTimeout(r, ms));
let failed = false;
const fail = msg => {
    failed = true;
    console.error('[log-shots] FAIL:', msg);
};

const EXTRA_JS = `
window.__blobs = [];
URL.createObjectURL = b => { window.__blobs.push(b); return 'about:blank#blob'; };
HTMLAnchorElement.prototype.click = function () {};
window.$$ = (s, r = document) => [...r.querySelectorAll(s)];
window.byText = (sel, text) => $$(sel).find(e => e.textContent.trim() === text);
window.tab = name => byText('.vt__tab', name).click();
window.tapTab = () => { const t = document.querySelector('.vt-m-tab'); t.dispatchEvent(new PointerEvent('pointerdown', { clientX: 5, bubbles: true })); t.dispatchEvent(new PointerEvent('pointerup', { clientX: 5, bubbles: true })); };
window.tabRow = () => { const t = $$('.vt__tab'); const tops = new Set(t.map(e => Math.round(e.getBoundingClientRect().top)));
  const bar = document.querySelector('.vt__tabs').getBoundingClientRect();
  return { n: t.length, labels: t.map(e => e.textContent.trim()), rows: tops.size, clipped: t.filter(e => e.scrollWidth > e.clientWidth + 1).map(e => e.textContent.trim()),
    font: getComputedStyle(t[0]).fontSize, barW: Math.round(bar.width), used: Math.round(t.reduce((s, e) => s + e.getBoundingClientRect().width, 0)) }; };
window.setVal = (el, v) => { el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); };
window.shipLL = () => { const m = [...MARKERS].find(x => x.el.querySelector('.vt-ship--plan')); return m ? m.ll : null; };
window.curId = () => { try { return JSON.parse(localStorage.getItem('windy-plugin-voyage-tracker/v1')).voyageId || null; } catch (e) { return null; } };
window.readIdb = () => new Promise(res => { const q = indexedDB.open('windy-plugin-voyage-tracker/v1:log'); q.onerror = () => res(null);
  q.onsuccess = () => { const db = q.result; const names = ['records', 'reports', 'voyages'].filter(n => db.objectStoreNames.contains(n));
    if (names.length < 3) { db.close(); return res({ records: [], reports: [], voyages: [] }); }
    const t = db.transaction(names); const out = {};
    names.forEach(n => { const g = t.objectStore(n).getAll(); g.onsuccess = () => { out[n] = g.result; }; });
    t.oncomplete = () => { db.close(); res(out); }; t.onerror = () => { db.close(); res(null); }; }; });
window.showOpts = () => $$('.lg__bar select')[1] ? [...$$('.lg__bar select')[1].options].map(o => ({ value: o.value, label: o.textContent.trim(), sel: o.selected })) : [];
window.setShow = v => setVal($$('.lg__bar select')[1], v);
window.logState = () => { const rows = $$('.lg tbody tr'); const bub = document.querySelector('.vt-bub');
  const ship = document.querySelector('.vt-ship-icon');
  return { rows: rows.map(r => ({ cls: r.className, title: r.title || '', text: r.textContent.replace(/\\s+/g, ' ').trim() })),
    bubble: bub ? { log: bub.classList.contains('vt-bub--log'), text: bub.querySelector('.vt-bub__box').textContent.replace(/\\s+/g, ' ').trim() } : null,
    ship: ship ? ship.style.left + ',' + ship.style.top : null, text: (document.querySelector('.lg') || {}).textContent }; };
`;

async function main() {
    log('building the plugin (release channel) …');
    const b = spawnSync('npm', ['run', 'build'], { cwd: ROOT, stdio: ['ignore', 'ignore', 'inherit'] });
    if (b.status !== 0) {
        throw new Error('npm run build failed');
    }
    const dir = mkdtempSync(join(tmpdir(), 'vt-log-shots-'));
    mkdirSync(PREVIEW, { recursive: true });
    let chrome;
    try {
        copyFileSync(join(ROOT, 'dist/plugin.js'), join(dir, 'plugin.js'));
        writeFileSync(join(dir, 'harness.js'), HARNESS_JS(landRings()) + EXTRA_JS + '\naddEventListener("DOMContentLoaded", drawBase);\n');
        writeFileSync(join(dir, 'index.html'), harnessHtml());
        writeFileSync(join(dir, 'phone.html'), phoneHtml());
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
            await sleep(300);
        };
        const png = async (name, clip) => {
            const s = await cdp.send('Page.captureScreenshot', { format: 'png', ...(clip ? { clip: { ...clip, scale: 1 } } : {}) });
            writeFileSync(join(PREVIEW, name), Buffer.from(s.data, 'base64'));
            log(name);
        };
        const errors = async where => {
            const e = await cdp.eval('window.__errors');
            if (e.length) {
                fail(`${where}: ${e.join('; ')}`);
            }
        };
        const rowCheck = (r, where) => {
            log(`${where}: ${r.n} tabs, ${r.rows} row(s), font ${r.font}, ${r.used}/${r.barW} px${r.clipped.length ? `, clipped ${r.clipped.join(', ')}` : ''}`);
            if (r.n !== 7 || r.rows !== 1 || r.clipped.length || r.labels.join(',') !== 'Route,Reports,Log,Deviation,Weather,File,About') {
                fail(`${where}: tabs not in one row or not in order: ${JSON.stringify(r)}`);
            }
        };

        // ---------- desktop ----------
        const isRec = r => r.cls.includes('clickable') && !r.cls.includes('rep');
        const isRep = r => r.cls.includes('rep');
        const H = 3600e3;
        const T0 = Date.UTC(2027, 7, 13);
        const reportBlob = async () => {
            await cdp.eval(`byText('.lg button', 'Voyage report').click()`);
            await sleep(300);
            return cdp.eval(`(async () => { const b = window.__blobs[window.__blobs.length - 1]; return b ? await b.text() : ''; })()`);
        };
        const waitRows = async (test, tries = 60) => {
            let st;
            for (let i = 0; i < tries; i++) {
                await sleep(250);
                st = await cdp.eval('logState()');
                if (test(st)) {
                    break;
                }
            }
            return st;
        };
        const idbOf = async id => {
            const d = (await cdp.eval('readIdb()')) || { records: [], reports: [], voyages: [] };
            return { records: d.records.filter(r => r.v === id).sort((a, b) => a.t - b.t), reports: d.reports.filter(r => r.v === id).sort((a, b) => a.t - b.t), card: d.voyages.find(c => c.id === id), all: d };
        };

        await setSize(cdp, 1280, 1000, false);
        await page('index.html', 'nodev,open');
        await cdp.eval(`tab('Log')`);
        let st = await waitRows(x => x.rows.filter(isRec).length >= 4 && x.rows.some(r => isRep(r) && /kn F\d/.test(r.text)));
        log('rows:', st.rows.map(r => r.text.slice(0, 60)).join(' | '));
        let recRows = st.rows.filter(isRec);
        let repRows = st.rows.filter(isRep);
        if (recRows.length !== 4 || repRows.length !== 1 || !repRows[0].text.includes('Report · 13.5 kn')) {
            fail(`desktop: expected 4 records and 1 position report, got ${JSON.stringify(st.rows)}`);
        }
        if (!recRows.every(r => /kn F\d/.test(r.text) && /° \/ /.test(r.text))) {
            fail('desktop: records without wind or temperature');
        }
        if (!/kn F\d/.test(repRows[0]?.text || '') || !/° \/ /.test(repRows[0]?.text || '')) {
            fail(`desktop: the position report row has no weather: ${repRows[0]?.text}`);
        }
        rowCheck(await cdp.eval('tabRow()'), 'desktop pane');
        const oldId = await cdp.eval('curId()');
        const first = await idbOf(oldId);
        log(`voyage id ${oldId}: ${first.records.length} records, ${first.reports.length} report entries, card ${JSON.stringify(first.card)}`);
        if (!oldId || first.records.length !== 4 || first.reports.length !== 1 || !first.reports[0].w || first.card?.name !== 'Singapore – Hong Kong' || first.card?.vessel !== 'MV Example') {
            fail('desktop: voyage id, records, report entry with weather or voyage card not in IndexedDB');
        }
        const live = st.ship;
        const recSel = `$$('.lg tbody tr.clickable:not(.rep)')`;
        await cdp.eval(`${recSel}[2].click()`);
        await sleep(500);
        st = await cdp.eval('logState()');
        log('selected:', JSON.stringify(st.bubble), 'ship', live, '→', st.ship);
        if (!st.bubble?.log || !/Log.{0,12}13 Aug 09:00 UTC/.test(st.bubble.text) || !/Temp/.test(st.bubble.text) || st.ship === live || !st.rows[2].cls.includes('sel')) {
            fail(`desktop: selected record not shown on the map: ${JSON.stringify(st.bubble)} ship ${st.ship}`);
        }
        // again → live
        await cdp.eval(`${recSel}[2].click()`);
        await sleep(400);
        st = await cdp.eval('logState()');
        if (st.bubble?.log || st.ship !== live) {
            fail('desktop: second click did not return the live ship');
        }
        // timeline → live
        await cdp.eval(`${recSel}[1].click()`);
        await sleep(300);
        await cdp.eval(`W.store.set('timestamp', W.store.get('timestamp') + 3 * 3600e3)`);
        await sleep(400);
        st = await cdp.eval('logState()');
        if (st.bubble?.log || st.rows.some(r => r.cls.includes('sel'))) {
            fail('desktop: moving the timeline did not return the live ship');
        }
        // leaving the tab → live
        await cdp.eval(`${recSel}[1].click()`);
        await sleep(300);
        await cdp.eval(`tab('Route')`);
        await sleep(400);
        st = await cdp.eval('logState()');
        if (st.bubble?.log) {
            fail('desktop: leaving the tab did not return the live ship');
        }
        await cdp.eval(`tab('Log')`);
        await sleep(400);
        // the report row → the ship at the reported position (6.90 N 107.80 E), the report's weather in the block
        await cdp.eval(`$$('.lg tbody tr.rep')[0].click()`);
        await sleep(500);
        st = await cdp.eval('logState()');
        let ll = await cdp.eval('shipLL()');
        log('report row selected: ship at', JSON.stringify(ll), JSON.stringify(st.bubble));
        if (!ll || Math.abs(ll[0] - 6.9) > 1e-6 || Math.abs(ll[1] - 107.8) > 1e-6 || !st.bubble?.log || !/Log.{0,12}13 Aug 12:00 UTC/.test(st.bubble.text) || !/Wind/.test(st.bubble.text)) {
            fail(`desktop: report row did not put the ship at the reported position: ${JSON.stringify(ll)}`);
        }
        await cdp.eval(`$$('.lg tbody tr.rep')[0].click()`);
        await sleep(300);

        // report
        let html = await reportBlob();
        if (!html.includes('<h1>Voyage log</h1>') || !html.includes('forecast model values from Windy') || !html.includes('class="chart"') || (html.match(/<tr class="rep">/g) || []).length !== 1) {
            fail('report: title, forecast note, chart or position report missing');
        }
        log(`report: ${(html.length / 1024).toFixed(1)} KB`);

        // Clear log asks first; Cancel keeps
        await cdp.eval(`byText('.lg button', 'Clear log').click()`);
        await sleep(200);
        const q = await cdp.eval(`(document.querySelector('.lg__q') || {}).textContent || ''`);
        await cdp.eval(`byText('.lg__confirm button', 'Cancel').click()`);
        await sleep(200);
        const after = (await cdp.eval('logState()')).rows.filter(isRec).length;
        log(`clear: asks "${q}", Cancel keeps ${after}`);
        if (q !== 'Clear 5 records?' || after !== 4) {
            fail('clear: no confirmation or Cancel removed records');
        }
        await errors('desktop');

        // ---------- a report entered with a time before slots already written ----------
        const before = (await idbOf(oldId)).records;
        const r06 = before.find(r => r.t === T0 + 6 * H);
        const r09 = before.find(r => r.t === T0 + 9 * H);
        const repLat = +((r06.lat + r09.lat) / 2 + 0.6).toFixed(4);
        const repLon = +((r06.lon + r09.lon) / 2).toFixed(4);
        await cdp.eval(`tab('Reports')`);
        await sleep(200);
        await cdp.eval(`(() => { const i = $$('.vt__grid input'); setVal(i[0], '2027-08-13'); setVal(i[1], '07:30'); setVal(i[2], '${repLat} ${repLon}'); })()`);
        await sleep(100);
        await cdp.eval(`byText('.vt__row button', 'Add report').click()`);
        let moved;
        for (let i = 0; i < 60; i++) {
            await sleep(250);
            moved = await idbOf(oldId);
            if (moved.records.find(r => r.t === T0 + 9 * H)?.rc && moved.reports.some(e => e.t === T0 + 7.5 * H && e.wxAt)) {
                break;
            }
        }
        const same = t => JSON.stringify(before.find(r => r.t === t)) === JSON.stringify(moved.records.find(r => r.t === t));
        const m09 = moved.records.find(r => r.t === T0 + 9 * H);
        const e0730 = moved.reports.find(e => e.t === T0 + 7.5 * H);
        log(`early report 07:30 at ${repLat} ${repLon}: 03 ${same(T0 + 3 * H) ? 'kept' : 'CHANGED'}, 06 ${same(T0 + 6 * H) ? 'kept' : 'CHANGED'}, 09 ${r09.lat},${r09.lon} → ${m09?.lat},${m09?.lon} (rc ${!!m09?.rc}, wind ${m09?.w?.ms}), 12 ${same(T0 + 12 * H) ? 'kept (at the 12:00 report)' : 'changed'}; report entry wind ${e0730?.w?.ms}`);
        if (!same(T0 + 3 * H) || !same(T0 + 6 * H) || !m09?.rc || Math.abs(m09.lat - r09.lat) < 0.05 || !m09.w || !e0730?.w) {
            fail('early report: earlier records changed, or the later record not recalculated, or weather missing');
        }
        await cdp.eval(`tab('Log')`);
        st = await waitRows(x => x.rows.filter(isRep).length === 2);
        const row09 = st.rows.find(r => isRec(r) && r.text.startsWith('13 Aug 09:00'));
        log('log after the early report:', st.rows.map(r => r.text.slice(0, 40) + (r.title ? ' [' + r.title + ']' : '')).join(' | '));
        if (st.rows.filter(isRep).length !== 2 || !row09?.title.includes('Recalculated') || !row09.text.includes('↻')) {
            fail('early report: no second report row or the recalculated row is not marked');
        }

        // ---------- the same voyage loaded again (e.g. from the phone): the operator is asked; Amend keeps the log voyage ----------
        const pasteRouteBox = async text => {
            await cdp.eval(`tab('Route')`);
            await sleep(200);
            await cdp.eval(`(() => { const d = document.querySelector('.vt__details'); d.open = true; setVal(d.querySelector('textarea'), ${JSON.stringify(text)}); })()`);
            await sleep(100);
            await cdp.eval(`byText('button', 'Replace waypoints').click()`);
            await sleep(500);
        };
        const cardOf = sel => cdp.eval(`(() => { const c = document.querySelector('${sel}'); if (!c) return null; const r = c.getBoundingClientRect();
          return { buttons: [...c.querySelectorAll('button')].map(b => b.textContent.trim()), hot: [...c.querySelectorAll('button.button--variant-orange')].map(b => b.textContent.trim()), x: r.left, y: r.top, w: r.width, h: r.height }; })()`);
        const paneShot = async (name, c) => png(name, { x: 820, y: Math.max(0, Math.round(c.y - 8)), width: 460, height: Math.round(c.h + 16) });
        {
            const same = JSON.parse(await cdp.eval(`localStorage.getItem('windy-plugin-voyage-tracker/v1')`)).voyage;
            // the other device has a 10:30 report this one has not, and lacks the 07:30 one entered here
            same.reports = [{ time: '2027-08-13T10:30:00Z', lat: 6.75, lon: 107.75 }, { time: '2027-08-13T12:00:00Z', lat: 6.9, lon: 107.8, speedKn: 13.5 }];
            await pasteRouteBox(JSON.stringify(same));
            const vc = await cardOf('.vc');
            log('whole voyage over this voyage: card', JSON.stringify(vc && vc.buttons));
            if (!vc || !vc.buttons.includes('New voyage') || !vc.buttons.includes('Amend this voyage')) {
                fail(`whole-voyage card: New voyage / Amend this voyage not both offered: ${JSON.stringify(vc)}`);
            }
            if (vc) {
                await paneShot('import-voyage-choice.png', vc);
            }
            await cdp.eval(`byText('.vc button', 'Amend this voyage').click()`);
            await sleep(200);
            const flashTxt = await cdp.eval(`(document.body.textContent.match(/Voyage amended from[^.]*\./) || [''])[0]`);
            let am;
            for (let i = 0; i < 60; i++) {
                await sleep(250);
                am = await idbOf(oldId);
                if (am.reports.length === 3 && am.reports.every(e => e.wxAt)) {
                    break;
                }
            }
            const idAfter = await cdp.eval('curId()');
            log(`Amend this voyage: id ${idAfter === oldId ? 'kept' : 'CHANGED'}; ${am.records.length} records, report entries ${am.reports.map(e => new Date(e.t).toISOString().slice(11, 16)).join(' ')}; message "${flashTxt}"`);
            if (idAfter !== oldId || am.records.length !== 4 || am.reports.length !== 3 || !am.records.some(r => r.t === T0 + 3 * H)) {
                fail('Amend this voyage: the log id changed, or old records / reports were lost, or the incoming report is missing');
            }
        }

        // ---------- a route file over this voyage: the operator is asked (New voyage from a route is checked at the end) ----------
        {
            await pasteRouteBox('A 06 00.0 N 107 00.0 E\nB 10 00.0 N 110 00.0 E');
            const ip = await cardOf('.ip');
            log('route over this voyage: buttons', JSON.stringify(ip && ip.buttons), 'highlighted', JSON.stringify(ip && ip.hot));
            if (!ip || !ip.buttons.includes('New voyage') || !ip.buttons.includes('Amend this voyage') || !ip.buttons.includes('Append to route') || ip.hot.join() !== 'Amend this voyage') {
                fail(`route card: New voyage / Amend this voyage / Append to route not offered, or Amend not highlighted: ${JSON.stringify(ip)}`);
            }
            if (ip) {
                await paneShot('import-route-choice.png', ip);
            }
            await cdp.eval(`byText('.ip button', 'Cancel').click()`);
            await sleep(300);
        }

        // ---------- New voyage (a different voyage) ----------
        const nextVoyage = { format: 'voyage-tracker', version: 1, name: 'Hong Kong – Manila', vessel: 'MV Second', etd: '2027-08-13T02:00:00Z', defaultSpeedKn: 12,
            waypoints: [{ lat: 22.3, lon: 114.2, name: 'Hong Kong', kind: 'port' }, { lat: 14.6, lon: 119.9, name: 'Manila Bay' }], reports: [] };
        await pasteRouteBox(JSON.stringify(nextVoyage));
        await cdp.eval(`byText('.vc button', 'New voyage').click()`);
        await sleep(600);
        await cdp.eval(`tab('Log')`);
        const newId = await cdp.eval('curId()');
        st = await waitRows(x => x.rows.filter(isRec).length >= 4);
        const opts = await cdp.eval('showOpts()');
        log(`replaced: voyage id ${oldId} → ${newId}; This voyage: ${st.rows.length} rows (${st.rows.map(r => r.text.slice(0, 32)).join(' | ')}); Show: ${opts.map(o => o.label).join(' / ')}`);
        const thisRows = st.rows;
        const newRecs = (await idbOf(newId)).records;
        if (!newId || newId === oldId || thisRows.some(isRep) || thisRows.filter(isRec).length !== newRecs.length || opts[0]?.label !== 'This voyage' || opts[opts.length - 1]?.label !== 'All voyages') {
            fail('replace: no new voyage id, or "This voyage" shows the old voyage');
        }
        if (!newRecs.length || newRecs.some(r => r.lat < 14)) {
            fail('replace: the new voyage has no records of its own');
        }
        const pastOpt = opts.find(o => o.value === oldId);
        if (!pastOpt || pastOpt.label !== 'Singapore – Hong Kong') {
            fail(`replace: the past voyage is not offered by name in Show: ${JSON.stringify(opts)}`);
        }
        // the past voyage
        await cdp.eval(`setShow(${JSON.stringify(oldId)})`);
        st = await waitRows(x => x.rows.filter(isRep).length === 3, 20);
        log(`past voyage: ${st.rows.filter(isRec).length} records, ${st.rows.filter(isRep).length} report rows`);
        if (st.rows.filter(isRec).length !== 4 || st.rows.filter(isRep).length !== 3) {
            fail('past voyage: its records and report rows are not shown');
        }
        await png('log-tab-past-voyage.png');
        html = await reportBlob();
        const repTr = (html.match(/<tr class="rep">/g) || []).length;
        const marks = (html.match(/class="logrep"/g) || []).length;
        log(`past voyage report: name ${html.includes('Singapore – Hong Kong')}, vessel MV Example ${html.includes('MV Example')}, MV Second ${html.includes('MV Second')}, ${repTr} report rows, ${marks} report marks, positions note ${html.includes('Positions between position reports are calculated from the route and speed.')}`);
        if (!html.includes('<td>Singapore – Hong Kong</td>') || !html.includes('<td>MV Example</td>') || html.includes('MV Second') || repTr !== 3 || marks !== 3 || !html.includes('Positions between position reports are calculated from the route and speed.')) {
            fail('past voyage report: name, vessel, report rows, marks or the positions note wrong');
        }
        const pastHtml = html;

        // all voyages: picture with a report row selected and the Show list opened as a list box (harness only)
        await cdp.eval(`setShow('all')`);
        await sleep(400);
        await cdp.eval(`$$('.lg tbody tr.rep').at(-1).click()`);
        await sleep(500);
        ll = await cdp.eval('shipLL()');
        if (!ll || Math.abs(ll[0] - 6.9) > 1e-6 || Math.abs(ll[1] - 107.8) > 1e-6) {
            fail(`all voyages: the past voyage's report row did not put the ship at its position: ${JSON.stringify(ll)}`);
        }
        await cdp.eval(`(() => { const s = $$('.lg__bar select')[1]; s.size = s.options.length; s.style.verticalAlign = 'top'; })()`);
        await sleep(200);
        await png('log-tab.png');
        await cdp.eval(`(() => { const s = $$('.lg__bar select')[1]; s.size = 0; s.style.verticalAlign = ''; })()`);
        await cdp.eval(`$$('.lg tbody tr.rep').at(-1).click()`);
        await sleep(300);

        // clearing the past voyage removes only it
        await cdp.eval(`setShow(${JSON.stringify(oldId)})`);
        await sleep(300);
        await cdp.eval(`byText('.lg button', 'Clear log').click()`);
        await sleep(200);
        const q2 = await cdp.eval(`(document.querySelector('.lg__q') || {}).textContent || ''`);
        await cdp.eval(`byText('.lg__confirm button', 'Clear').click()`);
        await sleep(600);
        const gone = await idbOf(oldId);
        const kept = await idbOf(newId);
        const opts2 = await cdp.eval('showOpts()');
        log(`clear past voyage: asks "${q2}"; left of it ${gone.records.length} records, ${gone.reports.length} reports, card ${!!gone.card}; new voyage keeps ${kept.records.length} records, card ${!!kept.card}; Show: ${opts2.map(o => o.label).join(' / ')} (shown: ${opts2.find(o => o.sel)?.label})`);
        if (q2 !== 'Clear 7 records?' || gone.records.length || gone.reports.length || gone.card || kept.records.length !== newRecs.length || !kept.card || opts2.some(o => o.value === oldId)) {
            fail('clear past voyage: not exactly that voyage removed');
        }
        await errors('desktop, voyages');

        // ---------- New voyage from a route file: no reports, vessel and speed kept, a new log id ----------
        {
            await cdp.eval(`tab('Reports')`);
            await sleep(200);
            await cdp.eval(`(() => { const i = $$('.vt__grid input'); setVal(i[0], '2027-08-13'); setVal(i[1], '10:00'); setVal(i[2], '19.5 116.5'); })()`);
            await sleep(100);
            await cdp.eval(`byText('.vt__row button', 'Add report').click()`);
            for (let i = 0; i < 40 && !(await idbOf(newId)).reports.length; i++) {
                await sleep(250);
            }
            await pasteRouteBox('C 21 00.0 N 115 00.0 E\nD 18 00.0 N 118 00.0 E');
            await cdp.eval(`byText('.ip button', 'New voyage').click()`);
            await sleep(900);
            const stored = JSON.parse(await cdp.eval(`localStorage.getItem('windy-plugin-voyage-tracker/v1')`));
            const prev = await idbOf(newId);
            log(`New voyage from a route: id ${stored.voyageId === newId ? 'KEPT' : 'new'}, ${stored.voyage.reports.length} reports, vessel ${stored.voyage.vessel}, speed ${stored.voyage.defaultSpeedKn}, ${stored.voyage.waypoints.length} waypoints; previous voyage keeps ${prev.records.length} records, ${prev.reports.length} report entries`);
            if (stored.voyageId === newId || stored.voyage.reports.length || stored.voyage.deviation || stored.voyage.vessel !== 'MV Second' || stored.voyage.defaultSpeedKn !== 12 || stored.voyage.waypoints.length !== 2 || prev.reports.length !== 1 || !prev.records.length) {
                fail('New voyage from a route: kept the id or the reports, lost vessel / speed, or the previous voyage lost its entries');
            }
        }
        await errors('desktop, imports');

        writeFileSync(join(dir, 'report.html'), pastHtml);
        await setSize(cdp, 900, 1000, false);
        {
            const loaded = cdp.once('Page.loadEventFired');
            await cdp.send('Page.navigate', { url: `file://${join(dir, 'report.html')}` });
            await loaded;
            await sleep(300);
            const h = await cdp.eval('document.documentElement.scrollHeight');
            await setSize(cdp, 900, Math.min(3000, h), false);
            await sleep(200);
            await png('log-report.png');
        }

        // ---------- phone ----------
        for (const [w, h, name] of [
            [390, 844, 'portrait'],
            [844, 390, 'landscape'],
        ]) {
            await setSize(cdp, w, h, true);
            await page('phone.html', 'nodev');
            if (await cdp.eval(`document.querySelector('.plugin-mobile-bottom-slide').classList.contains('vt-m--hidden')`)) {
                await cdp.eval('tapTab()');
                await sleep(600);
            }
            await cdp.eval(`tab('Log')`);
            await sleep(600);
            rowCheck(await cdp.eval('tabRow()'), `phone ${name}`);
            if (name === 'portrait') {
                // the reloaded harness voyage is a new log voyage: wait for its records and report row
                const ph = await waitRows(x => x.rows.filter(isRec).length >= 4 && x.rows.some(isRep));
                log(`phone: ${ph.rows.filter(isRec).length} records, ${ph.rows.filter(isRep).length} report row(s)`);
                await cdp.eval(`document.querySelector('.vt__tabs').scrollIntoView({ block: 'start' })`);
                await sleep(200);
                await png('log-tab-phone.png');
            }
            await errors(`phone ${name}`);
        }
    } finally {
        if (chrome) {
            chrome.ws.close();
            chrome.proc.kill();
            await sleep(500);
        }
        rmSync(dir, { recursive: true, force: true });
    }
    if (failed) {
        process.exit(1);
    }
    log(`previews in ${PREVIEW}`);
}

main().catch(e => {
    console.error('[log-shots] failed:', e.message);
    process.exit(1);
});
