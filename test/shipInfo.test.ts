import { describe, expect, it } from 'vitest';
import {
    arrowRotation,
    dirFromUV,
    expandedRows,
    fmtDir,
    layoutBubbles,
    lerpDir,
    mergeWx,
    overlayName,
    overlayRow,
    placeBubble,
    pointKey,
    rainRating,
    rainChance,
    rainDrops,
    rainRow,
    rainSamples,
    precipMarks,
    roundTo,
    SHIP_CLEAR,
    TAIL,
    wxFromRows,
    wxFromSeries,
} from '../src/core/shipInfo';
import type { LoadedWxRow, Placement, Pt, Size } from '../src/core/shipInfo';

const H = 3600_000;

describe('directions and arrows', () => {
    it('direction FROM of a (u, v) vector, as Windy computes it', () => {
        expect(dirFromUV(0, -5)).toBeCloseTo(0, 9); // blowing south → from north
        expect(dirFromUV(-5, 0)).toBeCloseTo(90, 9); // blowing west → from east
        expect(dirFromUV(0, 5)).toBeCloseTo(180, 9);
        expect(dirFromUV(5, 0)).toBeCloseTo(270, 9);
        // windy.com: [-7.61, -4.37] → utils.wind2obj dir 60 (floored to 10°)
        expect(Math.floor(dirFromUV(-7.614, -4.366) / 10) * 10).toBe(60);
    });
    it('arrow points where the wind blows / the waves go', () => {
        expect(arrowRotation(0)).toBe(180);
        expect(arrowRotation(245)).toBe(65);
        expect(arrowRotation(270)).toBe(90);
        expect(arrowRotation(359.6)).toBe(180);
    });
    it('three-digit degrees', () => {
        expect(fmtDir(5)).toBe('005°');
        expect(fmtDir(359.7)).toBe('000°');
        expect(fmtDir(-10)).toBe('350°');
    });
    it('shortest-arc interpolation', () => {
        expect(lerpDir(350, 10, 0.5)).toBeCloseTo(0, 9);
        expect(lerpDir(10, 350, 0.25)).toBeCloseTo(5, 9);
        expect(lerpDir(90, 180, 0.5)).toBeCloseTo(135, 9);
    });
});

describe('rain rating', () => {
    it('thresholds by rate (mm/h)', () => {
        expect(rainRating(0)).toBe('dry');
        expect(rainRating(0.099)).toBe('dry');
        expect(rainRating(0.1)).toBe('light');
        expect(rainRating(2.49)).toBe('light');
        expect(rainRating(2.5)).toBe('moderate');
        expect(rainRating(10)).toBe('heavy');
        expect(rainRating(49.9)).toBe('heavy');
        expect(rainRating(50)).toBe('violent');
    });
    it('droplets out of 3 per threshold', () => {
        expect([0, 0.099, 0.1, 2.49, 2.5, 9.99, 10, 49, 50, 200].map(rainDrops)).toEqual([0, 0, 1, 1, 2, 2, 3, 3, 3, 3]);
    });
    it('rain row: chance, droplets and word; mm/h only in the hover title', () => {
        expect(rainRow('Rain', 1.24, 70)).toEqual({ kind: 'rain', label: 'Rain', value: '70 %', drops: 1, word: 'light', title: '1.2 mm/h' });
        expect(rainRow('Rain', 60)).toMatchObject({ value: '', drops: 3, word: 'violent' });
        // primary model dry but other models wet: "dry" with the percentage
        expect(rainRow('Rain', 0, 40)).toMatchObject({ value: '40 %', drops: 0, word: 'dry' });
        expect(rainRow('Rain', 3, undefined, true, true)).toMatchObject({ drops: 2, word: 'moderate', snow: true, thunder: true });
        expect(rainRow('Rain', undefined)).toEqual({ kind: 'rain', label: 'Rain', value: '—' });
        expect(rainRow('Rain', undefined, 30).value).toBe('30 %');
    });
});

describe('collapsed line from the Windy interpolator', () => {
    it('wind [u, v] m/s', () => {
        const r = overlayRow('wind', [-7.614, -4.366, 0]);
        expect(r.label).toBe('Wind');
        expect(r.value).toBe('060° 17 kn');
        expect(r.arrow).toBe(240);
        expect(r.kind).toBe('wind');
    });
    it('gust [m/s]', () => {
        expect(overlayRow('gust', [11.43, 0, 0]).value).toBe('22 kn');
    });
    it('waves / swell / wind waves [u, v, height], |(u, v)| = period', () => {
        const r = overlayRow('waves', [-4.85, -2.867, 1.491]);
        expect(r.value).toBe('1.5 m 6 s 059°');
        expect(r.kind).toBe('waves');
        expect(overlayRow('swell1', [-5.647, -2.227, 0.902]).label).toBe('Swell 1');
        expect(overlayRow('swell1', [-5.647, -2.227, 0.902]).kind).toBe('swell');
        expect(overlayRow('wwaves', [-4.34, -2.35, 1.19]).label).toBe('Wind waves');
    });
    it('rain [mm per 3 h] → droplets and word, no percentage, rate as title', () => {
        expect(overlayRow('rain', [0.0612, 1, 0])).toMatchObject({ value: '', drops: 0, word: 'dry', title: '0.0 mm/h' });
        expect(overlayRow('rain', [9, 1, 0])).toMatchObject({ value: '', drops: 2, word: 'moderate', title: '3.0 mm/h' });
        expect(overlayRow('rain', null)).toMatchObject({ value: '—' });
        expect(overlayRow('rain', null).drops).toBeUndefined();
    });
    it('current: speed and set (direction TO), arrow the same way', () => {
        const r = overlayRow('currents', [0, 0.5144, 0]); // setting north at 1 kn
        expect(r.value).toBe('1.0 kn 000°');
        expect(r.arrow).toBe(0);
        expect(overlayRow('currents', [-0.0752, 0.2814, 0]).value).toBe('0.6 kn 345°');
    });
    it('temperature K → °C, pressure Pa → hPa', () => {
        expect(overlayRow('temp', [301.773, 0, 0]).value).toBe('28.6 °C');
        expect(overlayRow('pressure', [101319.1, 0, 0]).value).toBe('1013 hPa');
    });
    it('no data → dash, never zero', () => {
        expect(overlayRow('wind', null).value).toBe('—');
        expect(overlayRow('wind', [NaN, NaN, 0]).value).toBe('—');
        expect(overlayRow('waves', -1).value).toBe('—');
        expect(overlayRow('currents', undefined).arrow).toBeUndefined();
    });
    it('other overlays: name and dash', () => {
        const r = overlayRow('clouds', [55, 0, 0]);
        expect(r).toEqual({ kind: 'other', label: 'Clouds', value: '—' });
        expect(overlayName('somethingNew')).toBe('SomethingNew');
    });
});

describe('expanded rows', () => {
    it('formats wind with Beaufort and gust, waves, swell, rain', () => {
        const rows = expandedRows({
            windMs: 9.26,
            gustMs: 13.4,
            windDir: 245,
            waveH: 2.42,
            wavePeriod: 8.6,
            waveDir: 230,
            swellH: 1.8,
            swellPeriod: 11.2,
            swellDir: 200,
            rainMmH: 1.2,
        });
        expect(rows.map(r => [r.label, r.value, r.small ?? ''])).toEqual([
            ['Wind', '245° 18 kn F5', 'G 26'],
            ['Waves', '2.4 m 9 s 230°', ''],
            ['Swell', '1.8 m 11 s 200°', ''],
            ['Rain', '', ''],
        ]);
        expect(rows.map(r => r.arrow)).toEqual([65, 50, 20, undefined]);
        expect(rows[3]).toMatchObject({ drops: 1, word: 'light', title: '1.2 mm/h' });
        expect(expandedRows({ rainMmH: 0, rainChance: 40 })[3]).toMatchObject({ value: '40 %', word: 'dry', drops: 0 });
    });
    it('missing values show dashes and no arrows', () => {
        const rows = expandedRows({ windMs: 5 });
        expect(rows[0].value).toBe('10 kn F3');
        expect(rows[0].arrow).toBeUndefined();
        expect(rows.slice(1).map(r => r.value)).toEqual(['—', '—', '—']);
        expect(rows.slice(1).every(r => r.arrow === undefined)).toBe(true);
    });
    it('merge fills only missing fields', () => {
        expect(mergeWx({ windMs: 5, waveH: 1 }, { windMs: 9, rainMmH: 0.4 })).toEqual({ windMs: 5, waveH: 1, rainMmH: 0.4 });
    });
});

describe('weather at the ship from loaded route rows', () => {
    const t0 = Date.UTC(2027, 0, 1, 0);
    // track: due north from 10N 110E at 10 kn
    const posAt = (t: number) => ({ lat: 10 + ((t - t0) / H) * (10 / 60), lon: 110 });
    const row = (h: number, extra: Partial<LoadedWxRow> = {}): LoadedWxRow => ({
        time: t0 + h * H,
        ...posAt(t0 + h * H),
        wind: { ms: 10 + h, dir: h === 0 ? 350 : 10, gustMs: 14 + h, rainMmH: 1 },
        waves: { h: 2, period: 8, dir: 200, swellH: 1, swellPeriod: 11, swellDir: 210 },
        ...extra,
    });
    const rows = [row(0), row(6), row(12)];
    it('interpolates in time between the bracketing rows', () => {
        const w = wxFromRows(rows, t0 + 3 * H, 6 * H, posAt)!;
        expect(w.windMs).toBeCloseTo(13, 9);
        expect(w.windDir).toBeCloseTo(0, 6); // 350 → 10, half way
        expect(w.waveH).toBe(2);
        expect(w.rainMmH).toBe(1);
    });
    it('exact row time uses that row', () => {
        expect(wxFromRows(rows, t0 + 6 * H, 6 * H, posAt)!.windMs).toBe(16);
        expect(wxFromRows(rows, t0 + 12 * H, 6 * H, posAt)!.windMs).toBe(22);
    });
    it('rejects rows further apart than the table step, outside, or off this track', () => {
        expect(wxFromRows(rows, t0 + 3 * H, 3 * H, posAt)).toBeNull();
        expect(wxFromRows(rows, t0 - H, 6 * H, posAt)).toBeNull();
        expect(wxFromRows(rows, t0 + 13 * H, 6 * H, posAt)).toBeNull();
        const moved = (t: number) => ({ ...posAt(t), lon: 110.2 });
        expect(wxFromRows(rows, t0 + 3 * H, 6 * H, moved)).toBeNull();
        expect(wxFromRows([], t0, 6 * H, posAt)).toBeNull();
    });
    it('a value missing on one side stays missing; rows without any value are not used', () => {
        const r2 = [row(0), row(6, { waves: { h: undefined } })];
        const w = wxFromRows(r2, t0 + 2 * H, 6 * H, posAt)!;
        expect(w.waveH).toBeUndefined();
        expect(w.windMs).toBeCloseTo(12, 9);
        const empty = [row(0, { wind: {}, waves: {} }), row(6, { wind: {}, waves: {} })];
        expect(wxFromRows(empty, t0 + 2 * H, 6 * H, posAt)).toBeNull();
    });
});

describe('weather at the ship from a point-forecast series', () => {
    const t0 = Date.UTC(2027, 0, 1, 0);
    const s = {
        ts: [t0, t0 + 3 * H, t0 + 6 * H],
        wind: [10, 16, null],
        windGust: [14, 20, null],
        windDir: [350, 10, null],
        precipAmount: [0, 3, 6],
        waves: [2, 3, null],
        wavesPeriod: [8, 9, null],
        wavesDir: [200, 220, null],
        swell1: [1, 1.2, null],
        swell1Dir: [210, 210, null],
        swell1Period: [11, 11, null],
    };
    it('interpolates between steps; rain = step amount ÷ step hours', () => {
        const w = wxFromSeries(s, t0 + 1.5 * H)!;
        expect(w.windMs).toBeCloseTo(13, 9);
        expect(w.windDir).toBeCloseTo(0, 9);
        expect(w.waveH).toBeCloseTo(2.5, 9);
        expect(w.swellH).toBeCloseTo(1.1, 9);
        expect(w.rainMmH).toBeCloseTo(0.5, 9); // 0 mm/h → 1 mm/h
    });
    it('outside the series → null (no forecast); null values → missing', () => {
        expect(wxFromSeries(s, t0 - 1)).toBeNull();
        expect(wxFromSeries(s, t0 + 7 * H)).toBeNull();
        expect(wxFromSeries(undefined, t0)).toBeNull();
        const w = wxFromSeries(s, t0 + 6 * H)!;
        expect(w.windMs).toBeUndefined();
        expect(w.rainMmH).toBe(2);
        expect(wxFromSeries(s, t0 + 4 * H)!.windMs).toBeUndefined();
    });
});

describe('cache key', () => {
    it('rounds to the grid without float noise', () => {
        expect(roundTo(12.345, 0.1)).toBe(12.3);
        expect(roundTo(12.35001, 0.1)).toBe(12.4);
        expect(roundTo(-0.04, 0.1)).toBe(0);
        expect(roundTo(103.87, 0.25)).toBe(103.75);
    });
    it('same key inside a 0.1° cell, different outside; longitude normalised', () => {
        expect(pointKey('ecmwfWaves', 12.31, 110.04, 0.1)).toBe(pointKey('ecmwfWaves', 12.34, 109.96, 0.1));
        expect(pointKey('ecmwfWaves', 12.31, 110.04, 0.1)).toBe('ecmwfWaves:12.30:110.00');
        expect(pointKey('ecmwfWaves', 12.36, 110.04, 0.1)).not.toBe(pointKey('ecmwfWaves', 12.31, 110.04, 0.1));
        expect(pointKey('gfs', 1, 190, 0.1)).toBe('gfs:1.00:-170.00');
        expect(pointKey('ecmwf', 1.13, 2.13, 0.25)).toBe('ecmwf:1.25:2.25');
    });
});

describe('bubble layout', () => {
    const view: Size = { w: 800, h: 600 };
    const box: Size = { w: 150, h: 60 };
    type R = { x: number; y: number; w: number; h: number };
    const rect = (s: Pt, b: Size, p: Placement): R => ({ x: s.x + p.left, y: s.y + p.top - (p.up ? 0 : TAIL), w: b.w, h: b.h + TAIL });
    const overlap = (a: R, b: R) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
    const clearOfShip = (r: R, s: Pt) => !(s.x > r.x - SHIP_CLEAR + 2 && s.x < r.x + r.w + SHIP_CLEAR - 2 && s.y > r.y - SHIP_CLEAR + 2 && s.y < r.y + r.h + SHIP_CLEAR - 2);

    it('one ship: centred above, tail at the ship, ship not covered', () => {
        const s = { x: 400, y: 300 };
        const p = placeBubble(s, box, view);
        expect(p).toEqual({ up: true, left: -75, top: -(SHIP_CLEAR + TAIL + 60), tailX: 75 });
        expect(s.y + p.top + box.h + TAIL).toBeLessThanOrEqual(s.y - SHIP_CLEAR);
    });
    it('near the top edge it goes below; near the sides it stays inside, tail still at the ship', () => {
        expect(placeBubble({ x: 400, y: 40 }, box, view).up).toBe(false);
        const l = placeBubble({ x: 30, y: 300 }, box, view);
        expect(30 + l.left).toBeGreaterThanOrEqual(6);
        expect(l.tailX).toBe(-l.left);
        const r = placeBubble({ x: 780, y: 300 }, box, view);
        expect(780 + r.left + box.w).toBeLessThanOrEqual(800);
        expect(r.tailX).toBeLessThanOrEqual(box.w - 14);
    });
    it('two ships far apart: both centred above', () => {
        const [a, b] = layoutBubbles([{ x: 200, y: 300 }, { x: 600, y: 300 }], [box, box], view);
        expect(a.left).toBe(-75);
        expect(b.left).toBe(-75);
        expect(a.up && b.up).toBe(true);
    });
    it('two ships close side by side: opposite sides, no overlap', () => {
        const ships = [{ x: 400, y: 300 }, { x: 440, y: 310 }];
        const p = layoutBubbles(ships, [box, box], view);
        expect(p[0].left).toBeLessThan(-75); // extends left
        expect(p[1].left).toBeGreaterThan(-75); // extends right
        expect(overlap(rect(ships[0], box, p[0]), rect(ships[1], box, p[1]))).toBe(false);
    });
    it('two ships almost on top of each other: one above, one below, neither covers a ship', () => {
        for (const ships of [
            [{ x: 400, y: 300 }, { x: 405, y: 305 }],
            [{ x: 405, y: 300 }, { x: 400, y: 280 }],
        ]) {
            const p = layoutBubbles(ships, [box, box], view);
            expect(p[0].up).not.toBe(p[1].up);
            const r0 = rect(ships[0], box, p[0]);
            const r1 = rect(ships[1], box, p[1]);
            expect(overlap(r0, r1)).toBe(false);
            for (const s of ships) {
                expect(clearOfShip(r0, s) && clearOfShip(r1, s)).toBe(true);
            }
        }
    });
});

describe('chance of rain from model agreement', () => {
    it('weights the step at the time double and rounds to 10 %', () => {
        // A wet at all three steps (4/4), B wet only at the middle (2/4), C dry (0/4) → 6/12 = 50 %
        expect(rainChance([{ prev: 1, mid: 1, next: 1 }, { prev: 0, mid: 0.5, next: 0 }, { prev: 0, mid: 0, next: 0 }])).toBe(50);
        // A wet everywhere, B wet before and after only: (4 + 2) / 8 = 75 % → 80 %
        expect(rainChance([{ prev: 1, mid: 1, next: 1 }, { prev: 1, mid: 0, next: 1 }])).toBe(80);
        // 0.1 mm/h counts as rain, 0.09 does not
        expect(rainChance([{ mid: 0.1 }, { mid: 0.09 }])).toBe(50);
        expect(rainChance([{ prev: 0, mid: 0, next: 0 }, { mid: 0 }])).toBe(0);
        expect(rainChance([{ mid: 3 }, { mid: 3 }, { mid: 3 }])).toBe(100);
    });
    it('missing neighbour steps are left out of the weights', () => {
        // A: mid wet (2/2), B: prev dry, mid wet, no next (2/3) → 4/5 = 80 %
        expect(rainChance([{ mid: 1 }, { prev: 0, mid: 1 }])).toBe(80);
    });
    it('fewer than two models with a value at the time → no figure', () => {
        expect(rainChance([{ prev: 1, mid: 1, next: 1 }])).toBeUndefined();
        expect(rainChance([{ prev: 1, mid: 1, next: 1 }, null, { prev: 1, next: 1 }])).toBeUndefined();
        expect(rainChance([])).toBeUndefined();
    });
    it('samples come from the nearest step and its neighbours, as mm/h', () => {
        const t0 = Date.UTC(2027, 0, 1, 0);
        const s = { ts: [t0, t0 + 3 * H, t0 + 6 * H, t0 + 12 * H], precipAmount: [0, 3, 1.5, 12] };
        expect(rainSamples(s, t0 + 3.4 * H)).toEqual({ prev: 0, mid: 1, next: 0.5 });
        expect(rainSamples(s, t0 + 10 * H)).toEqual({ prev: 0.5, mid: 2, next: undefined }); // 6-h step: 12 mm / 6 h
        expect(rainSamples(s, t0 + 13 * H)).toBeNull();
    });
    it('snow and thunderstorm marks from the step at the time', () => {
        const t0 = Date.UTC(2027, 0, 1, 0);
        const s = { ts: [t0, t0 + 3 * H], precipAmount: [2, 2], precipSnowAmount: [1.5, 0], icon: [10, 21] };
        expect(precipMarks(s, t0)).toEqual({ snow: true, thunder: false });
        expect(precipMarks(s, t0 + 3 * H)).toEqual({ snow: false, thunder: true });
        expect(precipMarks(undefined, t0)).toEqual({ snow: false, thunder: false });
    });
});

describe('rain in the weather tables (same rating as the bubble)', () => {
    it('No rain, light, moderate, heavy, violent; "—" without data', async () => {
        const { rainCell, rainText, rainRow, NO_RAIN } = await import('../src/core/shipInfo');
        expect(rainCell(undefined)).toEqual({ text: '—' });
        expect(rainCell(-1)).toEqual({ text: '—' });
        expect(rainCell(0)).toEqual({ text: NO_RAIN, drops: 0, title: '0.0 mm/h' });
        expect(rainCell(0.05).text).toBe('No rain');
        for (const mm of [0.1, 1, 2.5, 9.9, 10, 49, 50, 80]) {
            const row = rainRow('Rain', mm);
            const cell = rainCell(mm);
            expect(cell.drops).toBe(row.drops);
            expect(cell.text).toBe(row.word);
            expect(cell.title).toBe(row.title);
        }
        expect(rainCell(12, true, true)).toEqual({ text: 'heavy', drops: 3, title: '12.0 mm/h', snow: true, thunder: true });
        expect(rainText(rainCell(undefined))).toBe('');
        expect(rainText(rainCell(0))).toBe('No rain');
        expect(rainText(rainCell(1, true))).toBe('light snow');
        expect(rainText(rainCell(20, false, true))).toBe('heavy, thunder');
    });
});
