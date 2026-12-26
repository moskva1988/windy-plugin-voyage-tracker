import { describe, expect, it } from 'vitest';
import { loadState, STORAGE_KEY } from '../src/lib/storage';
import {
    airTempAt,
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
    shipTemps,
    TAIL,
    kToDeg,
    seaTodayNote,
    tempRow,
    wxFromRows,
    wxFromSeries,
} from '../src/core/shipInfo';
import type { BubbleSide, LoadedWxRow, Placement, Pt, Size } from '../src/core/shipInfo';
import { BUBBLE_SIDES, DEFAULT_SIDE, pickerCells, placeNote, placePicker, sanitizeSides, SIDE_TITLES, sideFor } from '../src/core/bubbleSide';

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

describe('temperature row (air + sea)', () => {
    it('kelvin to whole degrees, °C and °F', () => {
        expect(kToDeg(273.15)).toBe(0);
        expect(kToDeg(302.5)).toBe(29); // 29.35 °C
        expect(kToDeg(302.5, 'F')).toBe(85); // 84.83 °F
        expect(kToDeg(273.15, 'F')).toBe(32);
        expect(kToDeg(373.15, 'F')).toBe(212);
        expect(kToDeg(233.15, 'F')).toBe(-40);
    });
    it('rounds to the nearest degree, half up, never "-0"', () => {
        expect(kToDeg(273.15 + 28.5)).toBe(29);
        expect(kToDeg(273.15 + 28.49)).toBe(28);
        expect(kToDeg(273.15 - 0.4)).toBe(0);
        expect(Object.is(kToDeg(273.15 - 0.4), -0)).toBe(false);
        expect(kToDeg(273.15 - 2.6)).toBe(-3);
    });
    it('no value or an implausible one → undefined', () => {
        expect(kToDeg(undefined)).toBeUndefined();
        expect(kToDeg(NaN)).toBeUndefined();
        expect(kToDeg(0)).toBeUndefined();
        expect(kToDeg(-1)).toBeUndefined();
        expect(kToDeg(500)).toBeUndefined();
    });
    it('both parts: "air 29°" and "sea 28°", unit and decimals in the hover title', () => {
        expect(tempRow(302.2, 301.4)).toEqual({ kind: 'temp', label: 'Temp', value: '', air: 'air 29°', sea: 'sea 28°', title: 'air 29.1 °C, sea 28.3 °C' });
        expect(tempRow(302.2, 301.4, 'F')).toMatchObject({ air: 'air 84°', sea: 'sea 83°', title: 'air 84.3 °F, sea 82.8 °F' });
    });
    it('no sea value → air only; no air value → sea only; neither → no row', () => {
        const a = tempRow(302.2, undefined)!;
        expect(a.air).toBe('air 29°');
        expect(a.sea).toBeUndefined();
        expect(a.title).toBe('air 29.1 °C');
        const s = tempRow(undefined, 301.4)!;
        expect(s.air).toBeUndefined();
        expect(s.sea).toBe('sea 28°');
        expect(tempRow(undefined, undefined)).toBeNull();
        expect(tempRow(NaN, 0)).toBeNull();
    });
    it('live ship: the sea value carries the "today" note; a logged record and a row without sea do not', () => {
        const now = Date.UTC(2026, 11, 25, 23, 30);
        expect(seaTodayNote(now)).toBe("Sea temperature today, 25 Dec.\nNo forecast for the selected date: Windy gives only today's value.");
        expect(seaTodayNote(Date.UTC(2027, 0, 3, 0, 10))).toContain('today, 3 Jan.');
        expect(tempRow(302.2, 301.4, 'C', true, now)!.seaNote).toBe(seaTodayNote(now));
        expect(tempRow(302.2, 301.4)!.seaNote).toBeUndefined();
        expect(tempRow(302.2, undefined, 'C', true, now)!.seaNote).toBeUndefined();
        expect(expandedRows({ windMs: 5, airK: 300.15, seaK: 301.15 }, 'C', true, now)[4].seaNote).toBe(seaTodayNote(now));
        expect(expandedRows({ windMs: 5, airK: 300.15, seaK: 301.15 })[4].seaNote).toBeUndefined();
    });
    it('expanded rows: Temp is the fifth row only when there is a temperature', () => {
        expect(expandedRows({ windMs: 5 }).length).toBe(4);
        const rows = expandedRows({ windMs: 5, airK: 300.15, seaK: 301.15 });
        expect(rows.length).toBe(5);
        expect(rows[4]).toMatchObject({ kind: 'temp', label: 'Temp', air: 'air 27°', sea: 'sea 28°' });
        expect(expandedRows({ seaK: 301.15 })[4]).toMatchObject({ sea: 'sea 28°' });
        expect(expandedRows({ airK: 300.15, seaK: 301.15 }, 'F')[4]).toMatchObject({ air: 'air 81°', sea: 'sea 82°' });
    });
    it('air temperature follows the timeline like wind; missing on one side stays missing', () => {
        const t0 = Date.UTC(2027, 0, 1, 0);
        const s = { ts: [t0, t0 + 3 * H, t0 + 6 * H], temperature: [300, 303, null] };
        expect(airTempAt(s, t0)).toBe(300);
        expect(airTempAt(s, t0 + H)).toBeCloseTo(301, 9);
        expect(airTempAt(s, t0 + 3 * H)).toBe(303);
        expect(airTempAt(s, t0 + 4 * H)).toBeUndefined();
        expect(airTempAt(s, t0 - 1)).toBeUndefined();
        expect(airTempAt(s, t0 + 7 * H)).toBeUndefined();
        expect(airTempAt({ ts: s.ts }, t0)).toBeUndefined();
        expect(airTempAt(undefined, t0)).toBeUndefined();
    });
    it('sources in order: first air value and first sea value win, each on its own', () => {
        const t0 = Date.UTC(2027, 0, 1, 0);
        const ts = [t0, t0 + 3 * H];
        const wave = { series: { ts, temperature: [null, null] }, sst: 302.5 };
        const wind = { series: { ts, temperature: [300, 301] }, sst: 290 };
        expect(shipTemps([wave, wind], t0 + 3 * H)).toEqual({ airK: 301, seaK: 302.5 });
        expect(shipTemps([{ series: { ts, temperature: [300, 301] } }], t0)).toEqual({ airK: 300 }); // land: no sst
        expect(shipTemps([{ series: { ts }, sst: 302.5 }], t0)).toEqual({ seaK: 302.5 });
        expect(shipTemps([undefined, null, { series: { ts } }], t0)).toEqual({});
        expect(shipTemps([{ series: { ts, temperature: [300, 301] }, sst: 0 }], t0 + 9 * H)).toEqual({}); // outside the series, bad sst
    });
    it('two ships: each block from its own answer', () => {
        const t0 = Date.UTC(2027, 0, 1, 0);
        const ts = [t0, t0 + 3 * H];
        const plan = shipTemps([{ series: { ts, temperature: [301, 301] }, sst: 302.5 }], t0);
        const dev = shipTemps([{ series: { ts, temperature: [295, 295] } }], t0);
        expect(expandedRows({ windMs: 5, ...plan })[4]).toMatchObject({ air: 'air 28°', sea: 'sea 29°' });
        const d = expandedRows({ windMs: 5, ...dev })[4];
        expect(d).toMatchObject({ air: 'air 22°' });
        expect(d.sea).toBeUndefined();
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
        expect(p).toEqual({ side: 'top', up: true, left: -75, top: -(SHIP_CLEAR + TAIL + 60), tailX: 75, tailY: 0 });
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

describe('bubble side (top / right / bottom / left)', () => {
    const view: Size = { w: 800, h: 600 };
    const box: Size = { w: 150, h: 60 };
    type R = { x: number; y: number; w: number; h: number };
    /** Box + tail on screen, computed here from the placement (independent of the code's rectOf). */
    const rectT = (s: Pt, b: Size, p: Placement): R =>
        p.side === 'left'
            ? { x: s.x + p.left, y: s.y + p.top, w: b.w + TAIL, h: b.h }
            : p.side === 'right'
              ? { x: s.x + p.left - TAIL, y: s.y + p.top, w: b.w + TAIL, h: b.h }
              : { x: s.x + p.left, y: s.y + p.top - (p.side === 'top' ? 0 : TAIL), w: b.w, h: b.h + TAIL };
    const overlap = (a: R, b: R) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
    /** The ship's clearance square does not reach into the rectangle. */
    const clearOfShip = (r: R, s: Pt) => !(s.x > r.x - SHIP_CLEAR && s.x < r.x + r.w + SHIP_CLEAR && s.y > r.y - SHIP_CLEAR && s.y < r.y + r.h + SHIP_CLEAR) || !overlap(r, { x: s.x - SHIP_CLEAR + 0.5, y: s.y - SHIP_CLEAR + 0.5, w: 2 * SHIP_CLEAR - 1, h: 2 * SHIP_CLEAR - 1 });
    const inView = (r: R) => r.x >= 6 && r.y >= 6 && r.x + r.w <= view.w - 6 && r.y + r.h <= view.h - 6;
    /** Tail tip on screen: just outside the box edge facing the ship, at the tail position. */
    const tip = (s: Pt, p: Placement): Pt => {
        switch (p.side) {
            case 'top':
                return { x: s.x + p.left + p.tailX, y: s.y + p.top + box.h + TAIL };
            case 'bottom':
                return { x: s.x + p.left + p.tailX, y: s.y + p.top - TAIL };
            case 'left':
                return { x: s.x + p.left + box.w + TAIL, y: s.y + p.top + p.tailY };
            default:
                return { x: s.x + p.left - TAIL, y: s.y + p.top + p.tailY };
        }
    };
    const SIDES: BubbleSide[] = ['top', 'right', 'bottom', 'left'];

    it('each side: on that side, ship clear, inside the view, tail tip pointing at the ship', () => {
        const s = { x: 400, y: 300 };
        for (const dir of SIDES) {
            const p = placeBubble(s, box, view, 'center', dir);
            expect(p.side).toBe(dir);
            const r = rectT(s, box, p);
            expect(clearOfShip(r, s)).toBe(true);
            expect(inView(r)).toBe(true);
            const t = tip(s, p);
            // the tip lies on the line from the box towards the ship, SHIP_CLEAR from it
            expect(Math.hypot(t.x - s.x, t.y - s.y)).toBeCloseTo(SHIP_CLEAR, 0);
        }
        // beside: vertically centred, the box wholly left / right of the ship
        const r = placeBubble(s, box, view, 'center', 'right');
        expect(r).toEqual({ side: 'right', up: false, left: SHIP_CLEAR + TAIL, top: -30, tailX: 0, tailY: 30 });
        const l = placeBubble(s, box, view, 'center', 'left');
        expect(l).toEqual({ side: 'left', up: false, left: -(SHIP_CLEAR + TAIL + 150), top: -30, tailX: 0, tailY: 30 });
    });
    it('no room on the chosen side: the opposite side, at every view edge', () => {
        expect(placeBubble({ x: 400, y: 40 }, box, view, 'center', 'top').side).toBe('bottom');
        expect(placeBubble({ x: 400, y: 560 }, box, view, 'center', 'bottom').side).toBe('top');
        expect(placeBubble({ x: 60, y: 300 }, box, view, 'center', 'left').side).toBe('right');
        expect(placeBubble({ x: 740, y: 300 }, box, view, 'center', 'right').side).toBe('left');
        // room on the chosen side: it stays
        expect(placeBubble({ x: 400, y: 560 }, box, view, 'center', 'top').side).toBe('top');
        expect(placeBubble({ x: 740, y: 300 }, box, view, 'center', 'left').side).toBe('left');
        // no room on either side: the chosen one is kept
        expect(placeBubble({ x: 100, y: 300 }, box, { w: 200, h: 600 }, 'center', 'right').side).toBe('right');
    });
    it('beside the ship near the top / bottom edge: kept inside the view, tail still at the ship', () => {
        for (const dir of ['left', 'right'] as BubbleSide[]) {
            for (const y of [20, 580]) {
                const s = { x: 400, y };
                const p = placeBubble(s, box, view, 'center', dir);
                const r = rectT(s, box, p);
                expect(inView(r)).toBe(true);
                expect(p.tailY).toBeGreaterThanOrEqual(10);
                expect(p.tailY).toBeLessThanOrEqual(box.h - 10);
                expect(tip(s, p).y).toBe(y);
                expect(clearOfShip(r, s)).toBe(true);
            }
            const s = { x: 400, y: 30 };
            const r = rectT(s, box, placeBubble(s, box, view, 'center', dir));
            expect(inView(r)).toBe(true);
            expect(r.y).toBe(6);
        }
    });
    it('a low (collapsed) box beside the ship: the tail stays on the box', () => {
        const low = { w: 120, h: 18 };
        const p = placeBubble({ x: 400, y: 300 }, low, view, 'left', 'right');
        expect(p.tailY).toBeGreaterThanOrEqual(0);
        expect(p.tailY).toBeLessThanOrEqual(low.h);
    });
    it('top / bottom with one ship: exactly as before the side choice', () => {
        const s = { x: 400, y: 300 };
        expect(layoutBubbles([s], [box], view)).toEqual([placeBubble(s, box, view)]);
        expect(layoutBubbles([s], [box], view, 'bottom')[0]).toEqual({ side: 'bottom', up: false, left: -75, top: SHIP_CLEAR + TAIL, tailX: 75, tailY: 0 });
    });
    it('two ships: no overlap and neither covers a ship, for each side and many arrangements', () => {
        const pairs: Pt[][] = [
            [{ x: 200, y: 300 }, { x: 600, y: 300 }],
            [{ x: 400, y: 300 }, { x: 440, y: 310 }],
            [{ x: 400, y: 300 }, { x: 405, y: 305 }],
            [{ x: 405, y: 300 }, { x: 400, y: 280 }],
            [{ x: 400, y: 300 }, { x: 410, y: 340 }],
            [{ x: 400, y: 300 }, { x: 400, y: 380 }],
            [{ x: 400, y: 300 }, { x: 300, y: 330 }],
            [{ x: 120, y: 300 }, { x: 140, y: 320 }],
            [{ x: 680, y: 300 }, { x: 700, y: 290 }],
            [{ x: 700, y: 300 }, { x: 760, y: 300 }],
        ];
        for (const dir of SIDES) {
            for (const ships of pairs) {
                const p = layoutBubbles(ships, [box, box], view, dir);
                const r0 = rectT(ships[0], box, p[0]);
                const r1 = rectT(ships[1], box, p[1]);
                expect(overlap(r0, r1), `${dir} ${JSON.stringify(ships)}`).toBe(false);
                for (const s of ships) {
                    expect(clearOfShip(r0, s) && clearOfShip(r1, s), `${dir} ${JSON.stringify(ships)}`).toBe(true);
                }
            }
        }
    });
    it('two ships far apart beside: both on the chosen side, centred', () => {
        const p = layoutBubbles([{ x: 200, y: 200 }, { x: 500, y: 400 }], [box, box], view, 'right');
        expect(p.map(x => x.side)).toEqual(['right', 'right']);
        expect(p.map(x => x.top)).toEqual([-30, -30]);
    });
    it('two ships one above the other beside: the upper block extends up, the lower down, same side', () => {
        const p = layoutBubbles([{ x: 400, y: 300 }, { x: 410, y: 340 }], [box, box], view, 'left');
        expect(p.map(x => x.side)).toEqual(['left', 'left']);
        expect(p[0].top).toBeLessThan(-30);
        expect(p[1].top).toBeGreaterThan(-30);
    });
    it('two ships almost on top of each other beside: one block left, one right', () => {
        const p = layoutBubbles([{ x: 400, y: 300 }, { x: 405, y: 305 }], [box, box], view, 'right');
        expect(p.map(x => x.side)).toEqual(['left', 'right']);
    });
});

describe('side choice per layout', () => {
    it('allowed sides: desktop all four, phone portrait top / bottom, phone landscape left / right', () => {
        expect(BUBBLE_SIDES.desktop).toEqual(['top', 'right', 'bottom', 'left']);
        expect(BUBBLE_SIDES.phonePortrait).toEqual(['top', 'bottom']);
        expect(BUBBLE_SIDES.phoneLandscape).toEqual(['left', 'right']);
        expect(DEFAULT_SIDE).toEqual({ desktop: 'top', phonePortrait: 'top', phoneLandscape: 'right' });
    });
    it('picker arrows: a cross on desktop, a column in portrait, a row in landscape', () => {
        const at = (l: 'desktop' | 'phonePortrait' | 'phoneLandscape') => Object.fromEntries(pickerCells(BUBBLE_SIDES[l]).map(c => [c.side, [c.row, c.col]]));
        expect(at('desktop')).toEqual({ top: [1, 2], left: [2, 1], right: [2, 3], bottom: [3, 2] });
        expect(at('phonePortrait')).toEqual({ top: [1, 1], bottom: [2, 1] });
        expect(at('phoneLandscape')).toEqual({ left: [1, 1], right: [1, 2] });
        expect(SIDE_TITLES).toEqual({ top: 'Top', right: 'Right', bottom: 'Bottom', left: 'Left' });
    });
    it('the note of the "today" mark goes under its anchor, centred; above when there is no room; inside the view', () => {
        const view = { left: 0, top: 0, right: 800, bottom: 600 };
        const size = { w: 200, h: 44 };
        const anchor = (x: number, y: number) => ({ left: x, top: y, right: x + 100, bottom: y + 18 });
        expect(placeNote(anchor(300, 300), size, view)).toEqual({ x: 250, y: 323 });
        // no room below → above the anchor
        expect(placeNote(anchor(300, 560), size, view)).toEqual({ x: 250, y: 560 - 5 - 44 });
        // kept inside the view at the left and right edges
        expect(placeNote(anchor(0, 300), size, view).x).toBe(6);
        expect(placeNote(anchor(760, 300), size, view).x).toBe(800 - 6 - 200);
    });
    it('picker place: right of the button, else left; centred on it; always inside the view', () => {
        const view = { left: 0, top: 0, right: 800, bottom: 600 };
        const btn = (x: number, y: number) => ({ left: x, top: y, right: x + 34, bottom: y + 30 });
        const size = { w: 82, h: 140 };
        expect(placePicker(btn(300, 300), size, view)).toEqual({ x: 338, y: 245 });
        // no room on the right: left of the button
        expect(placePicker(btn(720, 300), size, view)).toEqual({ x: 720 - 4 - 82, y: 245 });
        // near the top / bottom edge: shifted into the view
        expect(placePicker(btn(300, 10), size, view).y).toBe(6);
        expect(placePicker(btn(300, 580), size, view).y).toBe(600 - 6 - 140);
        // inside for any button position, also in a narrow view
        for (const v of [view, { left: 0, top: 0, right: 120, bottom: 300 }, { left: 50, top: 40, right: 500, bottom: 400 }]) {
            for (let x = v.left - 20; x < v.right + 20; x += 13) {
                for (let y = v.top - 20; y < v.bottom + 20; y += 17) {
                    const p = placePicker(btn(x, y), size, v);
                    if (v.right - v.left >= size.w + 12) {
                        expect(p.x).toBeGreaterThanOrEqual(v.left + 6);
                        expect(p.x + size.w).toBeLessThanOrEqual(v.right - 6);
                    }
                    if (v.bottom - v.top >= size.h + 12) {
                        expect(p.y).toBeGreaterThanOrEqual(v.top + 6);
                        expect(p.y + size.h).toBeLessThanOrEqual(v.bottom - 6);
                    }
                }
            }
        }
    });
    it('stored values: unknown or not allowed fall back to the default', () => {
        expect(sideFor('desktop', 'left')).toBe('left');
        expect(sideFor('desktop', 'middle')).toBe('top');
        expect(sideFor('phonePortrait', 'right')).toBe('top');
        expect(sideFor('phoneLandscape', 'bottom')).toBe('right');
        expect(sideFor('phoneLandscape', undefined)).toBe('right');
        expect(sanitizeSides({ desktop: 'left', phonePortrait: 'left', phoneLandscape: 'left', tablet: 'top' })).toEqual({ desktop: 'left', phoneLandscape: 'left' });
        expect(sanitizeSides({ desktop: 3, phonePortrait: 'bottom' })).toEqual({ phonePortrait: 'bottom' });
        for (const bad of [null, undefined, 'top', 5, ['top']]) {
            expect(sanitizeSides(bad)).toEqual({});
        }
    });
    it('loading settings: the stored sides are cleaned like the other settings', () => {
        const g = globalThis as { localStorage?: unknown };
        const had = g.localStorage;
        const mem = new Map<string, string>();
        g.localStorage = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v), removeItem: (k: string) => void mem.delete(k) };
        try {
            mem.set(STORAGE_KEY, JSON.stringify({ settings: { weatherStepHours: 6, followShip: false, shipInfoSide: { desktop: 'bottom', phonePortrait: 'right', phoneLandscape: 'up' } } }));
            expect(loadState().settings.shipInfoSide).toEqual({ desktop: 'bottom' });
            mem.set(STORAGE_KEY, JSON.stringify({ settings: { weatherStepHours: 6, followShip: false, shipInfoSide: 'left' } }));
            expect(loadState().settings.shipInfoSide).toEqual({});
            mem.set(STORAGE_KEY, JSON.stringify({ settings: { weatherStepHours: 6, followShip: false } }));
            expect(loadState().settings.shipInfoSide).toEqual({});
        } finally {
            g.localStorage = had;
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
