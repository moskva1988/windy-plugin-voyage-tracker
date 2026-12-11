/** Deviation report: symbol thinning, chart/table consistency, weather / no-weather, antimeridian. */
import { describe, expect, it } from 'vitest';
import { sampleBoth } from '../src/core/deviation';
import { LAND_110M } from '../src/core/land110m.generated';
import {
    assessmentText,
    BF8_KN,
    buildDeviationReport,
    exposure,
    hoursAbove,
    makeFrame,
    plottedRows,
    project,
    reportData,
    selectFrames,
    thinStride,
    waveBand,
    WAVE_BANDS,
    windBand,
    WIND_BANDS,
    windBarb,
} from '../src/core/report';
import { deviationExtent, framePictures, frameRows, scaleLegend, weatherFrameSvg } from '../src/core/report';
import type { ReportWeather } from '../src/core/report';
import { resolveDeviation } from '../src/core/deviation';
import { AREA_MARGIN, chooseGrid, chooseSquareGrid, fieldHorizon, gridExtent, gridNodes, makeGrid, makeSquareGrid, pageLayout, paginate, pictureSideMm, sliceAt, squareExtent } from '../src/core/field';
import type { WeatherField } from '../src/core/field';
import type { Voyage } from '../src/core/voyage';
import type { WxPoint } from '../src/core/weather';

const H = 3600_000;
const ETD = Date.UTC(2027, 0, 10, 0, 0);

/** Bay of Biscay: Ushant → Finisterre, deviation to the west around weather. */
function biscay(): Voyage {
    return {
        name: 'Rotterdam – Lisbon',
        vessel: 'MV Test',
        etd: ETD,
        defaultSpeedKn: 12,
        waypoints: [
            { lat: 48.5, lon: -5.8, name: 'Ushant' },
            { lat: 43.5, lon: -9.6, name: 'Finisterre' },
            { lat: 38.7, lon: -9.5, name: 'Lisbon', kind: 'port' },
        ],
        reports: [],
        deviation: {
            departure: { kind: 'waypoint', index: 0 },
            points: [
                { lat: 47.5, lon: -9.5, name: 'W1' },
                { lat: 45.0, lon: -11.5, stayHours: 6 },
            ],
            rejoin: 1,
        },
    };
}

describe('thinning of numbered chart symbols', () => {
    it('chooses the smallest stride that keeps consecutive symbols apart', () => {
        const line = Array.from({ length: 10 }, (_, i) => ({ x: i * 10, y: 0 }));
        expect(thinStride([line], 9)).toBe(1);
        expect(thinStride([line], 25)).toBe(3);
        expect(plottedRows(10, 3)).toEqual([0, 3, 6, 9]);
    });
    it('a ship that does not move (heaving-to) does not force thinning', () => {
        const t = [
            { x: 0, y: 0 },
            { x: 30, y: 0 },
            { x: 30, y: 0 },
            { x: 30, y: 0 },
            { x: 60, y: 0 },
        ];
        expect(thinStride([t], 25)).toBe(1);
    });
    it('the stride satisfies both tracks', () => {
        const fast = Array.from({ length: 7 }, (_, i) => ({ x: i * 30, y: 0 }));
        const slow = Array.from({ length: 7 }, (_, i) => ({ x: i * 12, y: 50 }));
        expect(thinStride([fast, slow], 25)).toBe(3);
    });
});

function weatherFor(v: Voyage, step: number): ReportWeather {
    const rows = sampleBoth(v, step);
    const cell = (i: number, base: number): WxPoint['wind'] => ({ ms: base + i, gustMs: base + i + 5, dir: 270 });
    const plan: WxPoint[] = rows.map((r, i) => ({ time: r.time, lat: r.plan.lat, lon: r.plan.lon, wind: cell(i, 20), waves: { h: 6 + i * 0.1, dir: 280, period: 11 } }));
    const dev: WxPoint[] = rows.map((r, i) => ({ time: r.time, lat: r.dev.lat, lon: r.dev.lon, wind: cell(i, 12), waves: { h: 3 + i * 0.1, dir: 280, period: 10 } }));
    return { windModel: 'ecmwf', waveModel: 'ecmwfWaves', loadedAt: ETD - 2 * H, plan, dev };
}

describe('report HTML', () => {
    it('numbers on the chart are the plotted table rows; both tracks drawn; land drawn', () => {
        const v = biscay();
        const html = buildDeviationReport(v, { stepHours: 3, reason: 'TC "ALPHA" <warning>', tz: null, generatedAt: ETD, weather: weatherFor(v, 3) });
        expect(html.startsWith('<!DOCTYPE html>')).toBe(true);
        expect(html).toContain('TC &quot;ALPHA&quot; &lt;warning&gt;');
        expect(html).not.toMatch(/<script/i);
        expect(html).toMatch(/<path class="trk-plan" d="M/);
        expect(html).toMatch(/<path class="trk-dev" d="M/);
        expect(html).toMatch(/<path class="land" d="M/);
        const chart = html.slice(html.indexOf('<svg class="chart"'), html.indexOf('</svg>', html.indexOf('<svg class="chart"')));
        const chartNums = [...chart.matchAll(/class="sym-t"[^>]*>(\d+)</g)].map(m => Number(m[1]));
        const steps = html.slice(html.indexOf('<section class="steps"'));
        const tableRows = [...steps.matchAll(/<tr( class="plot")?><td class="num">(\d+)( ●)?<\/td>/g)].map(m => ({ n: Number(m[2]), plotted: !!m[3] }));
        expect(tableRows.length).toBeGreaterThan(5);
        expect(tableRows.map(r => r.n)).toEqual(tableRows.map((_, i) => i + 1));
        const plotted = new Set(tableRows.filter(r => r.plotted).map(r => r.n));
        expect(chartNums.length).toBeGreaterThan(0);
        for (const n of chartNums) {
            expect(plotted.has(n)).toBe(true);
        }
        // every plotted row appears on the chart at least once (unless the ship stood still)
        expect(new Set(chartNums).size).toBeGreaterThanOrEqual(plotted.size - 3);
        // weather in the table and maxima in the summary
        expect(html).toContain('Max wind');
        expect(html).not.toContain('No weather was loaded');
        expect(html).toMatch(/270° \d+ kn/);
        expect(html).toContain('class="barb"');
    });
    it('without weather the report is still produced, with a note and dashes', () => {
        const html = buildDeviationReport(biscay(), { stepHours: 6, reason: '', tz: 120, generatedAt: ETD, fuelTPerDay: 30 });
        expect(html).toContain('No weather was loaded');
        expect(html).toContain('Not loaded');
        expect(html).toContain('UTC+2');
        expect(html).toContain('Extra fuel');
        expect(html).toContain('Not for navigation');
        expect(html).toContain('Generated by Voyage Tracker');
        expect(html).not.toContain('class="barb"');
    });
    it('weather loaded for another track position is not used (stale after an edit)', () => {
        const v = biscay();
        const wx = weatherFor(v, 3);
        v.deviation!.points[1] = { lat: 44.0, lon: -13.0 };
        const d = reportData(v, { stepHours: 3, reason: '', tz: null, generatedAt: ETD, weather: wx });
        if (typeof d === 'string') throw new Error(d);
        const later = d.rows.filter(r => r.time > ETD + 20 * H);
        expect(later.every(r => r.devWx === undefined)).toBe(true);
        expect(d.rows[0].planWx).toBeDefined();
    });
    it('the extent is the deviation section, not the whole voyage', () => {
        const v = biscay();
        v.waypoints.push({ lat: 1.3, lon: 103.8, name: 'Singapore' });
        const d = reportData(v, { stepHours: 6, reason: '', tz: null, generatedAt: ETD });
        if (typeof d === 'string') throw new Error(d);
        expect(d.frame.lon0).toBeGreaterThan(-20);
        expect(d.frame.lon1).toBeLessThan(0);
    });
    it('antimeridian: continuous extent across 180°', () => {
        const v: Voyage = {
            name: 'Pacific',
            etd: ETD,
            defaultSpeedKn: 14,
            waypoints: [
                { lat: 30, lon: 175 },
                { lat: 30, lon: -175 },
                { lat: 30, lon: -165 },
            ],
            reports: [],
            deviation: { departure: { kind: 'waypoint', index: 0 }, points: [{ lat: 26, lon: 179 }, { lat: 26, lon: -177 }], rejoin: 1 },
        };
        const d = reportData(v, { stepHours: 6, reason: '', tz: null, generatedAt: ETD });
        if (typeof d === 'string') throw new Error(d);
        expect(d.frame.lon0).toBeLessThan(180);
        expect(d.frame.lon1).toBeGreaterThan(180);
        expect(d.frame.lon1 - d.frame.lon0).toBeLessThan(30);
        const html = buildDeviationReport(v, { stepHours: 6, reason: '', tz: null, generatedAt: ETD });
        expect(html).toContain('180°');
    });
});

describe('chart helpers', () => {
    it('Mercator frame: north up, x linear in longitude', () => {
        const f = makeFrame([
            { lat: 10, lon: 100 },
            { lat: 20, lon: 110 },
        ]);
        const a = project(f, 10, 100);
        const b = project(f, 20, 110);
        expect(b.y).toBeLessThan(a.y);
        expect(b.x).toBeGreaterThan(a.x);
        const m = project(f, 10, 105);
        expect(m.x).toBeCloseTo((a.x + b.x) / 2, 6);
    });
    it('wind barb: 65 kn = 1 pennant + 1 full + 1 half barb', () => {
        const s = windBarb(0, 0, 270, 65, false);
        expect(s).toContain('class="barb pen"');
        expect((s.match(/l-?[\d.]/g) ?? []).length).toBe(2);
    });
    it('the land outline is compact', () => {
        expect(LAND_110M.join('').length).toBeLessThan(40_000);
    });
});

describe('weather bands, exposure, frames, assessment', () => {
    it('wind bands by Beaufort (WMO limits) and wave bands', () => {
        // BF 6 starts at 10.8 m/s = 21.0 kn, BF 8 at 17.2 m/s = 33.4 kn, BF 10 at 24.5 m/s = 47.6 kn
        expect([20.9, 21.1, 33.3, 33.5, 47.5, 47.7, 70].map(windBand)).toEqual([0, 1, 1, 2, 2, 3, 3]);
        expect(BF8_KN).toBeCloseTo(33.43, 2);
        expect([2.4, 2.5, 3.9, 4, 5.9, 6, 10].map(waveBand)).toEqual([0, 1, 1, 2, 2, 3, 3]);
        expect(WIND_BANDS).toHaveLength(4);
        expect(new Set(WAVE_BANDS.map(b => b.fill)).size).toBe(4);
    });
    it('hours above a threshold: each row counts until the next, cut at the end time', () => {
        const t = [0, 6, 12, 18, 24].map(h => h * H);
        expect(hoursAbove(t, [10, 40, 40, 10, 50], 34, 24 * H)).toEqual({ hours: 12, known: 24 });
        expect(hoursAbove(t, [40, 40, 40, 40, 40], 34, 15 * H)).toEqual({ hours: 15, known: 15 });
        expect(hoursAbove(t, [undefined, 40, undefined, 10, 50], 34, 24 * H)).toEqual({ hours: 6, known: 12 });
    });
    it('frame selection: cap, keeps first, last and the max-wind row', () => {
        const c = Array.from({ length: 30 }, (_, i) => i * 2); // 0, 2, … 58
        const f = selectFrames(c, 33, 12);
        expect(f).toHaveLength(12);
        expect(f[0]).toBe(0);
        expect(f[f.length - 1]).toBe(58);
        expect(f).toContain(33);
        expect([...f].sort((a, b) => a - b)).toEqual(f);
        expect(selectFrames([0, 3, 6], 4, 12)).toEqual([0, 3, 4, 6]);
        expect(selectFrames([0, 3, 6], undefined, 2)).toEqual([0, 6]);
    });
    it('assessment and exposure with weather', () => {
        const v = biscay();
        const d = reportData(v, { stepHours: 3, reason: '', tz: null, generatedAt: ETD, weather: weatherFor(v, 3) });
        if (typeof d === 'string') throw new Error(d);
        const a = assessmentText(d, null);
        expect(a).toMatch(/^On the planned track the vessel would meet wind up to \d+ kn \(BF \d+\) and significant wave height up to [\d.]+ m/);
        expect(a).toMatch(/On the deviation the maximum is \d+ kn \(BF \d+\) and [\d.]+ m\./);
        expect(a).toMatch(/The deviation adds \d+ NM and delays the arrival by/);
        const e = exposure(d);
        expect(e.plan.wind.hours).toBeGreaterThan(e.dev.wind.hours);
        expect(e.plan.wave.hours).toBeGreaterThan(0);
    });
    it('assessment without weather says so', () => {
        const d = reportData(biscay(), { stepHours: 6, reason: '', tz: null, generatedAt: ETD });
        if (typeof d === 'string') throw new Error(d);
        const a = assessmentText(d, null);
        expect(a).toMatch(/^The forecast was not loaded/);
        expect(a).not.toMatch(/kn/);
        expect(exposure(d).plan.wind.known).toBe(0);
    });
});

describe('report with own weather frames', () => {
    /** Synthetic field: wind grows towards 46.3N 6.6W, waves with it; time series every 3 h for 4 days. */
    function field(v: Voyage): WeatherField {
        const r = resolveDeviation(v);
        if (!r.ok) throw new Error(r.error);
        const grid = makeGrid(deviationExtent(r.value), 'normal');
        const ts = Array.from({ length: 33 }, (_, i) => ETD + i * 3 * H);
        const nodes = gridNodes(grid).map(p => {
            const d = Math.hypot(p.lat - 46.3, (p.lon + 6.6) * 0.7);
            const ms = Math.max(4, 30 - d * 6);
            const land = p.lat > 43.6 && p.lat < 44.5 && p.lon > -8 && p.lon < -2;
            return { ts, wind: ts.map(() => ms), windDir: ts.map(() => 250), waves: ts.map(() => (land ? null : ms / 3)), wavesDir: ts.map(() => 260) };
        });
        return { grid, nodes, model: 'ecmwfWaves (wind ECMWF)', loadedAt: ETD - H };
    }
    const count = (html: string, re: RegExp) => (html.match(re) ?? []).length;
    const opts = { stepHours: 6, reason: '', tz: null, generatedAt: ETD } as const;
    it('no layers: no section, but the chart gets the tinted field background', () => {
        const v = biscay();
        const html = buildDeviationReport(v, { ...opts, field: field(v) });
        expect(html).not.toContain('<section class="frames">');
        expect(html).toMatch(/Background: forecast wind field at/);
        expect(html).toMatch(/<image href="data:image\/png;base64,/);
    });
    it('one layer: a frame per selected row with field, barbs, max mark, ships, legend and grid note', () => {
        const v = biscay();
        const f = field(v);
        const html = buildDeviationReport(v, { ...opts, field: f, frameLayers: ['wind'] });
        const d = reportData(v, opts);
        if (typeof d === 'string') throw new Error(d);
        const n = framePictures(d, f, ['wind']).length;
        expect(n).toBe(Math.min(8, frameRows(d, f).length));
        expect(count(html, /<figure class="fr"/g)).toBe(n);
        expect(count(html, /<svg class="wxf"/g)).toBe(n);
        expect(html).toContain('class="barb barb--frame');
        expect(html).toMatch(/max \d+ kn/);
        expect(html).toContain('class="legend-bar"');
        expect(html).toMatch(/Grid spacing about \d+ NM/);
        expect(html).toMatch(/may be under-represented/);
        expect(html).not.toContain('© Windy.com');
        expect(html).not.toMatch(/<script/i);
    });
    it('two layers: wind and waves for every selected row; waves show arrows and spot values', () => {
        const v = biscay();
        const f = field(v);
        const html = buildDeviationReport(v, { ...opts, field: f, frameLayers: ['wind', 'waves'] });
        const d = reportData(v, opts);
        if (typeof d === 'string') throw new Error(d);
        expect(count(html, /<figure class="fr"/g)).toBe(2 * Math.min(8, frameRows(d, f).length));
        expect(html).toContain('class="warr"');
        expect(html).toMatch(/class="spot"[^>]*>\d+\.\d</);
        expect(html).toMatch(/max \d+\.\d m/);
    });
    it('forecast horizon from the data: frames only inside it, table thinned beyond, assessment says reassess', () => {
        const v = biscay();
        const f = field(v);
        // the field ends 15 h after ETD → horizon = last time with values
        f.nodes = f.nodes.map(nd => nd && { ...nd, ts: (nd.ts as number[]).slice(0, 6), wind: (nd.wind as number[]).slice(0, 6), waves: (nd.waves as Array<number | null>).slice(0, 6) });
        expect(fieldHorizon(f)).toBe(ETD + 15 * H);
        const d = reportData(v, { ...opts, stepHours: 3, field: f });
        if (typeof d === 'string') throw new Error(d);
        expect(d.horizon).toBe(ETD + 15 * H);
        const fr = frameRows(d, f);
        expect(fr.length).toBeGreaterThan(0);
        expect(fr.every(i => d.rows[i].time <= ETD + 15 * H)).toBe(true);
        const html = buildDeviationReport(v, { ...opts, stepHours: 3, field: f, frameLayers: ['wind'] });
        expect(html).not.toContain('No forecast for this time');
        expect(html).toMatch(/forecast available until 2027-01-10 15:00 UTC/);
        expect(html).toMatch(/reassess when a newer forecast is available/);
        expect(html).toMatch(/<tr class="sep"><td colspan="13">Beyond the forecast/);
        // beyond the horizon one row per 24 h
        const steps = html.slice(html.indexOf('<section class="steps"'), html.indexOf('</section>', html.indexOf('<section class="steps"')));
        const times = [...steps.matchAll(/<tr(?: class="plot")?><td class="num">(\d+)/g)].map(m => d.rows[Number(m[1]) - 1].time);
        const beyond = times.filter(t => t > ETD + 15 * H);
        for (let i = 1; i < beyond.length - 1; i++) expect(beyond[i] - beyond[i - 1]).toBeGreaterThanOrEqual(24 * H - 1);
        expect(times.filter(t => t <= ETD + 15 * H).length).toBe(d.rows.filter(r => r.time <= ETD + 15 * H).length);
    });
    it('no point forecasts: values from the field, marked ≈; the header never says "Not loaded"', () => {
        const v = biscay();
        delete v.vessel;
        const f = field(v);
        const d = reportData(v, { ...opts, field: f });
        if (typeof d === 'string') throw new Error(d);
        expect(d.rows[1].planWx?.approx).toBe(true);
        expect(d.rows[1].planWx?.windKn).toBeGreaterThan(0);
        expect(d.maxima.plan.wind).toBeDefined();
        const html = buildDeviationReport(v, { ...opts, field: f });
        expect(html).toMatch(/≈\d{3}° \d+ kn/);
        expect(html).toContain('≈ = no point forecast for that position');
        expect(html).not.toContain('Not loaded');
        expect(html).not.toContain('<th>Vessel</th>');
        expect(html).toMatch(/On the planned track the vessel would meet wind up to/);
    });
    it('partial point forecasts: the rows that have them use them, the others fall back', () => {
        const v = biscay();
        const f = field(v);
        const wx = weatherFor(v, 6);
        wx.plan = wx.plan.slice(0, 3);
        wx.dev = [];
        const d = reportData(v, { ...opts, field: f, weather: wx });
        if (typeof d === 'string') throw new Error(d);
        expect(d.rows[0].planWx?.approx).toBeUndefined();
        expect(d.rows[4].planWx?.approx).toBe(true);
        expect(d.rows[0].devWx?.approx).toBe(true);
    });
    it('frame SVG: the departure frame shows both ships', () => {
        const v = biscay();
        const f = field(v);
        const d = reportData(v, opts);
        if (typeof d === 'string') throw new Error(d);
        const svg = weatherFrameSvg(d, f, sliceAt(f, d.rows[2].time)!, 'wind');
        expect(svg).toMatch(/>P<\/text>/);
        expect(svg).toMatch(/>D<\/text>/);
        expect(svg).toContain('class="trk-dev"');
        expect(svg).toContain('class="land land--frame"');
    });
    it('own scale legends', () => {
        expect(scaleLegend('wind')).toContain('BF 8');
        expect(scaleLegend('waves')).toMatch(/>m<\/text>/);
    });
});

describe('table: arrived ships, no forecast at all', () => {
    it('an arrived ship is shown once, then its side is blank', () => {
        // short plan that ends before the deviation ship reaches the rejoin
        const v = biscay();
        v.waypoints = v.waypoints.slice(0, 2).concat([{ lat: 46.5, lon: -7.0, name: 'End' }]);
        v.deviation = { departure: { kind: 'waypoint', index: 0 }, points: [{ lat: 47.5, lon: -11.5 }, { lat: 45.0, lon: -13.0, stayHours: 24 }], rejoin: 2 };
        const html = buildDeviationReport(v, { stepHours: 3, reason: 'x', tz: null, generatedAt: ETD });
        expect((html.match(/<b>arrived<\/b>/g) ?? []).length).toBeLessThanOrEqual(2); // once per ship at most
        expect(html).toContain('<td colspan="5" class="blank"></td>');
        expect(html).not.toMatch(/>arrived<br>/);
    });
    it('without any forecast the table is positions only, one row per 24 h', () => {
        const html = buildDeviationReport(biscay(), { stepHours: 3, reason: 'x', tz: null, generatedAt: ETD });
        expect(html).toContain('No forecast loaded: positions only, one row per 24 h');
        expect(html).toContain('Not loaded');
        expect(html).toMatch(/The forecast was not loaded/);
    });
});

describe('grid choice', () => {
    it('Normal coarser than 120 NM switches to Fine; very large areas are flagged coarse', () => {
        const small = chooseGrid({ west: -12, east: -4, south: 42, north: 49 });
        expect(small.detail).toBe('normal');
        expect(small.autoFine).toBe(false);
        expect(small.coarse).toBe(false);
        const mid = chooseGrid({ west: -30, east: 0, south: 30, north: 50 });
        expect(mid.autoFine).toBe(true);
        expect(mid.detail).toBe('fine');
        const huge = chooseGrid({ west: -60, east: 10, south: 0, north: 55 });
        expect(huge.coarse).toBe(true);
        expect(huge.spacingNm).toBeGreaterThan(150);
    });
    it('the field area is limited to what the ships sail before the forecast ends', () => {
        const r = resolveDeviation(biscay());
        if (!r.ok) throw new Error(r.error);
        const all = deviationExtent(r.value);
        const part = deviationExtent(r.value, ETD + 6 * H);
        expect(part.south).toBeGreaterThan(all.south);
    });
});

describe('weather pages: steps, pages, square pictures', () => {
    function longField(v: Voyage): WeatherField {
        const r = resolveDeviation(v);
        if (!r.ok) throw new Error(r.error);
        const extent = squareExtent(deviationExtent(r.value, undefined, 0), AREA_MARGIN.normal);
        const grid = makeSquareGrid(extent, 'normal');
        const ts = Array.from({ length: 40 }, (_, i) => ETD + i * 3 * H);
        const nodes = gridNodes(grid).map(p => ({ ts, wind: ts.map(() => 10 + Math.abs(p.lat - 46) * 3), windDir: ts.map(() => 250), waves: ts.map(() => 2), wavesDir: ts.map(() => 260) }));
        return { grid, nodes, model: 'test', loadedAt: ETD, extent };
    }
    const opts = { stepHours: 3, reason: '', tz: null, generatedAt: ETD } as const;
    it('step count: at most N steps, first / strongest wind / last covered kept', () => {
        const v = biscay();
        const f = longField(v);
        const d = reportData(v, { ...opts, field: f });
        if (typeof d === 'string') throw new Error(d);
        for (const n of [4, 6, 8, 12, 16]) {
            const rows = frameRows(d, f, n);
            expect(rows.length).toBe(Math.min(n, d.rows.length));
            expect(rows[0]).toBe(0);
            expect(rows[rows.length - 1]).toBe(d.rows.length - 1);
        }
    });
    it('exactly N pictures per page, 1 and 2 layers, wind and waves of a step adjacent', () => {
        const v = biscay();
        const f = longField(v);
        for (const per of [1, 2, 4, 6] as const) {
            for (const layers of [['wind'], ['wind', 'waves']] as Array<Array<'wind' | 'waves'>>) {
                const html = buildDeviationReport(v, { ...opts, field: f, frameLayers: layers, frameSteps: 6, perPage: per });
                const pages = html.split('<section class="wxpage">').slice(1);
                const total = 6 * layers.length;
                expect(pages.length).toBe(Math.ceil(total / per));
                pages.forEach((pg, i) => {
                    const n = (pg.match(/<figure class="fr"/g) ?? []).length;
                    expect(n).toBe(i < pages.length - 1 ? per : total - per * (pages.length - 1));
                    expect(pg).toContain('class="fr-legend"');
                });
                if (layers.length === 2) {
                    const heads = [...html.matchAll(/<span class="fr-num">(\d+)<\/span>[^<]*· ([A-Za-z]+)/g)].map(m => `${m[1]}${m[2]}`);
                    expect(heads[0].replace('Wind', '')).toBe(heads[1].replace('Waves', ''));
                }
            }
        }
    });
    it('every picture is square and sized for its page layout', () => {
        expect(pageLayout(6)).toEqual({ cols: 2, rows: 3 });
        expect(paginate([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
        const sides = ([1, 2, 4, 6] as const).map(p => pictureSideMm(p));
        expect(sides[0]).toBeGreaterThan(sides[1]);
        expect(sides[1]).toBeGreaterThan(sides[2]);
        expect(sides[2]).toBeGreaterThan(sides[3]);
        expect(sides[0]).toBeLessThanOrEqual(186);
        // 2 × 3 fits in the page height with captions
        expect(3 * (sides[3] + 11) + 2 * 4).toBeLessThanOrEqual(238);
        const v = biscay();
        const f = longField(v);
        const d = reportData(v, { ...opts, field: f });
        if (typeof d === 'string') throw new Error(d);
        const svg = weatherFrameSvg(d, f, sliceAt(f, d.rows[3].time)!, 'wind', 60);
        const vb = /viewBox="0 0 ([\d.]+) ([\d.]+)"/.exec(svg)!;
        expect(Number(vb[2])).toBeCloseTo(Number(vb[1]), 0);
        expect(svg).toContain('style="width:60mm;height:60.0mm"');
        expect(svg).toMatch(/class="pill/);
        // more barbs on a large picture than on a small one
        const barbs = (x: string) => (x.match(/class="barb barb--frame/g) ?? []).length;
        expect(barbs(weatherFrameSvg(d, f, sliceAt(f, d.rows[3].time)!, 'wind', 180))).toBeGreaterThan(barbs(svg) * 4);
    });
});

describe('square area and n × n grid', () => {
    const mercY = (lat: number) => Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360));
    const sideX = (e: { west: number; east: number }) => ((e.east - e.west) * Math.PI) / 180;
    const sideY = (e: { south: number; north: number }) => mercY(e.north) - mercY(e.south);
    it('square in Mercator, centred, side = larger dimension × (1 + margin)', () => {
        const b = { west: -12, east: -4, south: 43, north: 48 };
        const n = squareExtent(b, AREA_MARGIN.normal);
        expect(sideX(n)).toBeCloseTo(sideY(n), 9);
        expect(sideX(n)).toBeCloseTo(sideX(b) * 1.6, 9);
        expect((n.west + n.east) / 2).toBeCloseTo(-8, 9);
        const w = squareExtent(b, AREA_MARGIN.wide);
        expect(sideX(w)).toBeCloseTo(sideX(b) * 2.2, 9);
    });
    it('across the antimeridian: continuous longitudes', () => {
        const e = squareExtent({ west: 175, east: 190, south: 20, north: 28 }, 0.6);
        expect(e.west).toBeLessThan(180);
        expect(e.east).toBeGreaterThan(180);
        expect(sideX(e)).toBeCloseTo(sideY(e), 9);
        const g = makeSquareGrid(e);
        expect(gridNodes(g).every(p => p.lon >= -180 && p.lon <= 180)).toBe(true);
    });
    it('high latitude: stays within ±80° and square', () => {
        const e = squareExtent({ west: -30, east: 10, south: 70, north: 78 }, 0.6);
        expect(e.north).toBeLessThanOrEqual(80 + 1e-9);
        expect(sideX(e)).toBeCloseTo(sideY(e), 9);
    });
    it('n × n grid covers the square: Normal 9 × 9, Fine 12 × 12, auto Fine / coarse', () => {
        const e = squareExtent({ west: -12, east: -4, south: 43, north: 48 }, 0.6);
        const g = makeSquareGrid(e, 'normal');
        expect([g.nx, g.ny]).toEqual([9, 9]);
        const x = gridExtent(g);
        expect(x.west).toBeLessThanOrEqual(e.west);
        expect(x.east).toBeGreaterThanOrEqual(e.east);
        expect(x.south).toBeLessThanOrEqual(e.south);
        expect(x.north).toBeGreaterThanOrEqual(e.north);
        expect(makeSquareGrid(e, 'fine').nx * makeSquareGrid(e, 'fine').ny).toBe(144);
        const big = chooseSquareGrid(squareExtent({ west: -40, east: 0, south: 30, north: 50 }, 0.6));
        expect(big.autoFine).toBe(true);
        expect(big.grid.nx).toBe(12);
        expect(big.coarse).toBe(true);
    });
});
