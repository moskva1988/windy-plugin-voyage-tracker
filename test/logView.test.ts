import { describe, expect, it } from 'vitest';
import { buildLogReport, FORECAST_NOTE, POSITIONS_NOTE } from '../src/core/logReport';
import {
    clearCount,
    showOptions,
    logModels,
    logPeriod,
    logRows,
    rainOf,
    recordShip,
    recordWx,
    reportText,
    swellText,
    tempText,
    waveText,
    windText,
} from '../src/core/logView';
import type { LogRecord, ReportEntry, VoyageCard } from '../src/core/voyageLog';

const H = 3600_000;
const T0 = Date.UTC(2027, 7, 13, 0, 0);

const rec = (h: number, v = 'A', extra: Partial<LogRecord> = {}): LogRecord => ({
    t: T0 + h * H,
    v,
    lat: h / 10,
    lon: 100 + h / 10,
    wm: 'ecmwf',
    vm: 'ecmwfWaves',
    at: T0 + h * H,
    ...extra,
});
const rep = (h: number, v = 'A', extra: Partial<ReportEntry> = {}): ReportEntry => ({ t: T0 + h * H, v, lat: 1, lon: 2, at: T0 + h * H, ...extra });
const cards: VoyageCard[] = [
    { id: 'A', name: 'Voyage A', vessel: 'MV A', etd: T0 - 24 * H, first: 0, last: 0 },
    { id: 'B', name: 'Voyage B', first: 0, last: 0 },
];

describe('log rows', () => {
    const records = [rec(6), rec(3), rec(9, 'B'), rec(0, 'B')];
    const reports = [rep(6, 'A', { kn: 13.5 }), rep(4), rep(5, 'B')];

    it('one voyage: its records and reports in time order, a report after a record at the same time', () => {
        const rows = logRows(records, reports, 'A', cards);
        expect(rows.map(r => `${r.kind}@${r.kind === 'head' ? r.voyage : (r.t - T0) / H}`)).toEqual(['rec@3', 'report@4', 'rec@6', 'report@6']);
        const last = rows[3];
        expect(last.kind === 'report' && last.rep.kn).toBe(13.5);
        // a past voyage shows its own reports
        expect(logRows(records, reports, 'B', cards).map(r => `${r.kind}@${r.kind === 'head' ? '' : (r.t - T0) / H}`)).toEqual(['rec@0', 'report@5', 'rec@9']);
    });

    it('all voyages: one heading per voyage (name from the card), voyages by first entry', () => {
        const rows = logRows(records, reports, null, cards);
        expect(rows.map(r => (r.kind === 'head' ? `head:${r.name}:${r.count}` : `${r.kind}@${(r.t - T0) / H}`))).toEqual([
            'head:Voyage B:2',
            'rec@0',
            'report@5',
            'rec@9',
            'head:Voyage A:2',
            'rec@3',
            'report@4',
            'rec@6',
            'report@6',
        ]);
        expect(new Set(rows.map(r => r.key)).size).toBe(rows.length);
    });

    it('reports alone make rows; nothing of the voyage: no rows', () => {
        expect(logRows([], [rep(4)], 'A', cards).map(r => r.kind)).toEqual(['report']);
        expect(logRows([rec(3, 'B')], [], 'A', cards)).toEqual([]);
    });

    it('course from the neighbouring entries (rhumb line)', () => {
        const rows = logRows([rec(0, 'A', { lat: 0, lon: 100 }), rec(3, 'A', { lat: 0, lon: 101 }), rec(6, 'A', { lat: 1, lon: 101 })], [], 'A');
        const c = rows.map(r => (r.kind === 'rec' ? r.course : NaN));
        expect(c[0]).toBeCloseTo(90, 6);
        expect(c[1]).toBeGreaterThan(0);
        expect(c[1]).toBeLessThan(90);
        expect(c[2]).toBeCloseTo(0, 6);
        expect(logRows([rec(0)], [], 'A')[0]).toMatchObject({ course: 0 });
        // a report between two records counts as a neighbour
        const r2 = logRows([rec(0, 'A', { lat: 0, lon: 100 }), rec(6, 'A', { lat: 0, lon: 102 })], [rep(3, 'A', { lat: 1, lon: 101 })], 'A');
        expect(r2[1]).toMatchObject({ kind: 'report', course: expect.closeTo(90, 6) });
    });

    it('what Clear log removes: records and reports of the voyage shown, or all', () => {
        expect(clearCount(records, reports, 'A')).toBe(4);
        expect(clearCount(records, reports, null)).toBe(7);
        expect(clearCount(records, reports, '')).toBe(0);
    });

    it('Show list: this voyage, past voyages with entries (date when names repeat), all voyages', () => {
        const cs: VoyageCard[] = [
            { id: 'cur', name: 'Same', etd: Date.UTC(2027, 7, 20), first: 0, last: 0 },
            { id: 'p1', name: 'Same', etd: Date.UTC(2027, 6, 1), first: 0, last: 0 },
            { id: 'p2', name: 'Other', first: 0, last: 0 },
            { id: 'p3', name: 'Empty', first: 0, last: 0 },
        ];
        const opts = showOptions(cs, [rec(0, 'p1'), rec(3, 'cur'), rec(9, 'p2')], [rep(12, 'p1')], 'cur');
        expect(opts).toEqual([
            { value: 'voyage', label: 'This voyage' },
            { value: 'p1', label: 'Same · 2027-07-01' },
            { value: 'p2', label: 'Other' },
            { value: 'all', label: 'All voyages' },
        ]);
    });
});

describe('cell texts (kn, m, s, °C)', () => {
    it('wind, waves, swell as the Weather table', () => {
        expect(windText({ ms: 10, dir: 45 })).toBe('NE 19 kn F5');
        expect(windText({ ms: 10 })).toBe('19 kn F5');
        expect(windText({ dir: 45 })).toBe('—');
        expect(windText(undefined)).toBe('—');
        expect(waveText({ h: 2.06, dir: 70, period: 8.4 })).toBe('2.1 m ENE 8 s');
        expect(waveText({ dir: 70 })).toBe('—');
        expect(swellText({ swellH: 1.6, swellPeriod: 11, swellDir: 200 })).toBe('1.6 m 11 s');
        expect(swellText({ h: 1 })).toBe('—');
    });

    it('temperature air / sea', () => {
        expect(tempText(301.15, 302.15)).toBe('28° / 29°');
        expect(tempText(301.15, undefined)).toBe('28° / —');
        expect(tempText(undefined, 302.15)).toBe('— / 29°');
        expect(tempText(undefined, undefined)).toBe('—');
    });

    it('rain as the Weather table, report row text', () => {
        expect(rainOf({ rainMmH: 0 }).text).toBe('No rain');
        expect(rainOf(undefined).text).toBe('—');
        expect(rainOf({ rainMmH: 3, thunder: true }).thunder).toBe(true);
        expect(reportText(undefined)).toBe('Position report');
        expect(reportText(12)).toBe('Position report · new speed 12 kn');
    });
});

describe('selected record on the map', () => {
    const r = rec(6, 'A', { st: 'under way', kn: 13.5, w: { ms: 10, gustMs: 14, dir: 45, rainMmH: 1, thunder: true }, wv: { h: 2, dir: 60, period: 8, swellH: 1.5, swellDir: 200, swellPeriod: 11 }, airK: 300, seaK: 301 });

    it('logged values in the ship info terms', () => {
        expect(recordWx(r)).toEqual({
            windMs: 10,
            gustMs: 14,
            windDir: 45,
            rainMmH: 1,
            thunder: true,
            waveH: 2,
            waveDir: 60,
            wavePeriod: 8,
            swellH: 1.5,
            swellDir: 200,
            swellPeriod: 11,
            airK: 300,
            seaK: 301,
        });
        expect(recordWx(rec(0)).windMs).toBeUndefined();
    });

    it('ship marker at the logged position', () => {
        expect(recordShip(r, 33)).toMatchObject({ lat: r.lat, lon: r.lon, course: 33, speedKn: 13.5, status: 'under way' });
        expect(recordShip(rec(0), 0)).toMatchObject({ speedKn: 0, status: 'under way' });
    });

    it('period and models', () => {
        expect(logPeriod([])).toBeUndefined();
        expect(logPeriod([rec(6), rec(3)])).toEqual({ from: T0 + 3 * H, to: T0 + 6 * H });
        expect(logModels([rec(6, 'A', { wm: 'gfs', vm: 'gfsWaves' }), rec(3), rec(9)])).toEqual(['ECMWF (wind), ecmwfWaves (waves)', 'GFS (wind), gfsWaves (waves)']);
    });
});

describe('voyage log report', () => {
    const records = [rec(3, 'X', { w: { ms: 10, dir: 45, rainMmH: 0 }, airK: 300 }), rec(6, 'X', { rc: T0 + 7 * H }), rec(0, 'B')];
    const reports = [rep(4, 'X', { lat: 1, lon: 101, kn: 12, w: { ms: 5, dir: 90 }, wm: 'gfs', vm: 'gfsWaves' })];
    const xc: VoyageCard[] = [{ id: 'X', name: 'A <x>', vessel: 'MV Test', first: 0, last: 0 }, ...cards];

    it('one voyage: header, notes, chart, table with the position report and its weather', () => {
        const html = buildLogReport({ voyage: 'A <x>', vessel: 'MV Test', rows: logRows(records, reports, 'X', xc), tz: null, generatedAt: T0 + 7 * H });
        expect(html.startsWith('<!DOCTYPE html>')).toBe(true);
        expect(html).toContain('<h1>Voyage log</h1>');
        expect(html).toContain('A &lt;x&gt;');
        expect(html).not.toContain('A <x>');
        expect(html).toContain('MV Test');
        expect(html).toContain('2027-08-13 03:00 — 2027-08-13 06:00 UTC');
        expect(html).toContain('2 (every 3 h) · 1 position report');
        expect(html).toContain('ECMWF (wind), ecmwfWaves (waves)');
        expect(html).toContain('GFS (wind), gfsWaves (waves)');
        expect(html).toContain(FORECAST_NOTE);
        expect(html).toContain(POSITIONS_NOTE);
        expect(html).toContain('class="chart"');
        expect((html.match(/<tr class="rep">/g) ?? []).length).toBe(1);
        expect((html.match(/class="logrep"/g) ?? []).length).toBe(1);
        expect(html).toContain('Position report · new speed 12 kn');
        expect(html).toContain('E 10 kn F3'); // the report's own weather
        expect(html).toContain('NE 19 kn F5');
        expect(html).toContain('No rain');
        expect(html).toContain('27° / —');
        expect(html).toContain('title="Recalculated after a position report"');
        expect(html).toContain('@page { size: A4 portrait');
    });

    it('all voyages: a group row per voyage, ship time when chosen', () => {
        const html = buildLogReport({ voyage: null, rows: logRows(records, reports, null, xc), tz: 480, generatedAt: T0 });
        expect(html).toContain('All voyages (2)');
        expect((html.match(/<tr class="grp">/g) ?? []).length).toBe(2);
        expect(html).toContain('Voyage B');
        expect(html).toContain('Log (UTC+8)');
        expect(html).toContain('2027-08-13 08:00'); // 00:00 UTC on the ship's clock
    });

    it('no records', () => {
        const html = buildLogReport({ voyage: 'A', rows: [], tz: null, generatedAt: T0 });
        expect(html).toContain('No records.');
        expect(html).not.toContain('class="chart"');
    });
});
