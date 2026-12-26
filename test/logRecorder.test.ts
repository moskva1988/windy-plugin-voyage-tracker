import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Windy's runtime modules are not available under vitest: the fetch module is never called (the
// recorder gets its loader injected) and the bubble module is only needed for its grid constant.
vi.mock('@windy/fetch', () => ({ getPointForecastData: async () => ({}) }));
vi.mock('../src/windy/shipInfo', () => ({ BUBBLE_GRID: 0.1 }));

import { buildTrack, positionAt } from '../src/core/track';
import type { Voyage } from '../src/core/voyage';
import { DAY_MS, sanitizeCards, sanitizeRecords, sanitizeReportEntries } from '../src/core/voyageLog';
import type { LogKeepDays, LogRecord, ReportEntry, VoyageCard } from '../src/core/voyageLog';
import type { LogStore } from '../src/lib/logStore';
import { CHANGE_DEBOUNCE_MS, CHECK_EVERY_MS, LogRecorder, MAX_SLOTS_PER_CHECK } from '../src/windy/logRecorder';
import type { LogInput, RecorderDeps } from '../src/windy/logRecorder';
import { amendVoyage, logIdAfter } from '../src/core/importChoice';

const H = 3600_000;
const T0 = Date.UTC(2027, 7, 13, 0, 0);
const NOW = T0 + 14 * H;
const ID = 'v-test-1';

const copy = <T>(x: T): T => JSON.parse(JSON.stringify(x));

/** In-memory LogStore (same contract as the IndexedDB one: first write wins for add, never rejects). */
function memoryStore(init: LogRecord[] = [], keep?: number) {
    const s = {
        rows: [...init],
        reps: [] as ReportEntry[],
        cardList: [] as VoyageCard[],
        meta: new Map<string, number>(),
        keep,
        fail: false,
        async all() {
            return s.fail ? [] : sanitizeRecords(copy(s.rows));
        },
        async add(records: LogRecord[]) {
            if (s.fail) {
                return false;
            }
            for (const r of records) {
                if (!s.rows.some(x => x.v === r.v && x.t === r.t)) {
                    s.rows.push(copy(r));
                }
            }
            return true;
        },
        async put(records: LogRecord[]) {
            if (s.fail) {
                return false;
            }
            for (const r of records) {
                s.rows = [...s.rows.filter(x => !(x.v === r.v && x.t === r.t)), copy(r)];
            }
            return true;
        },
        async reports() {
            return s.fail ? [] : sanitizeReportEntries(copy(s.reps));
        },
        async putReports(put: ReportEntry[], del: Array<{ v: string; t: number }>) {
            if (s.fail) {
                return false;
            }
            s.reps = s.reps.filter(x => !del.some(k => k.v === x.v && k.t === x.t) && !put.some(k => k.v === x.v && k.t === x.t));
            s.reps.push(...copy(put));
            return true;
        },
        async cards() {
            return s.fail ? [] : sanitizeCards(copy(s.cardList));
        },
        async putCards(cards: VoyageCard[]) {
            if (s.fail) {
                return false;
            }
            for (const c of cards) {
                s.cardList = [...s.cardList.filter(x => x.id !== c.id), copy(c)];
            }
            return true;
        },
        async deleteCards(ids: string[]) {
            s.cardList = s.cardList.filter(c => !ids.includes(c.id));
            return true;
        },
        async rekey(from: string, to: string) {
            for (const key of ['rows', 'reps'] as const) {
                const list = s[key] as Array<{ v: string; t: number }>;
                const taken = new Set(list.filter(x => x.v === to).map(x => x.t));
                (s[key] as Array<{ v: string; t: number }>) = list.filter(x => !(x.v === from && taken.has(x.t))).map(x => (x.v === from ? { ...x, v: to } : x));
            }
            return true;
        },
        async pruneBefore(t: number) {
            s.rows = s.rows.filter(r => r.t >= t);
            s.reps = s.reps.filter(r => r.t >= t);
            return true;
        },
        async clear() {
            s.rows = [];
            s.reps = [];
            s.cardList = [];
            return true;
        },
        async removeVoyage(v: string) {
            s.rows = s.rows.filter(r => r.v !== v);
            s.reps = s.reps.filter(r => r.v !== v);
            s.cardList = s.cardList.filter(c => c.id !== v);
            return true;
        },
        async getKeep() {
            return s.keep;
        },
        async setKeep(d: number) {
            s.keep = d;
            return true;
        },
        async getCleared(v: string) {
            return s.meta.get(v);
        },
        async setCleared(v: string, t: number) {
            s.meta.set(v, t);
            return true;
        },
    };
    return s satisfies LogStore;
}

function voyage(etd = T0 - DAY_MS): Voyage {
    return {
        name: 'Test voyage',
        etd,
        defaultSpeedKn: 10,
        waypoints: [
            { lat: 0, lon: 100, name: 'A' },
            { lat: 0, lon: 120, name: 'B' },
        ],
        reports: [],
    };
}

/** Point forecast like Windy's: 3-hourly from 12 h before NOW (the start of the local day). */
function series(model: string) {
    const ts: number[] = [];
    for (let i = 0; i < 40; i++) {
        ts.push(NOW - 12 * H + i * 3 * H);
    }
    return model.endsWith('Waves')
        ? { ts, waves: ts.map(() => 2), wavesDir: ts.map(() => 60), wavesPeriod: ts.map(() => 8), swell1: ts.map(() => 1.5), swell1Dir: ts.map(() => 200), swell1Period: ts.map(() => 11) }
        : { ts, wind: ts.map(() => 10), windGust: ts.map(() => 14), windDir: ts.map(() => 45), temperature: ts.map(() => 300) };
}

function deps(over: Partial<RecorderDeps> = {}) {
    const calls: string[] = [];
    const cached = new Set<string>();
    const d: RecorderDeps = {
        load: async (model, lat, lon) => {
            const k = `${model}@${lat.toFixed(1)},${lon.toFixed(1)}`;
            calls.push(k);
            const hit = cached.has(k);
            cached.add(k);
            return { series: series(model), cached: hit };
        },
        sst: () => 302,
        isCached: (model, lat, lon) => cached.has(`${model}@${lat.toFixed(1)},${lon.toFixed(1)}`),
        now: () => NOW,
        sleep: async () => {},
        ...over,
    };
    return { d, calls };
}

const input = (v: Voyage, keepDays: LogKeepDays = 31, extra: Partial<LogInput> = {}): LogInput => ({
    track: buildTrack(v),
    voyageId: ID,
    voyage: v,
    windModel: 'ecmwf',
    waveModel: 'ecmwfWaves',
    keepDays,
    ...extra,
});

let rec: LogRecorder | undefined;
beforeEach(() => {
    vi.useFakeTimers();
});
afterEach(() => {
    rec?.destroy();
    rec = undefined;
    vi.useRealTimers();
});

describe('LogRecorder', () => {
    it('writes the due slots the forecast spans, with position, weather and temperatures', async () => {
        const store = memoryStore();
        const { d, calls } = deps();
        rec = new LogRecorder(store, d);
        const changes = vi.fn();
        rec.onChange(changes);
        rec.update(input(voyage()));
        const n = await rec.check();
        // due: 21, 00, 03, 06, 09, 12 UTC; the series starts at 02 UTC → 03 … 12 written
        expect(n).toBe(4);
        expect(store.rows.map(r => r.t)).toEqual([3, 6, 9, 12].map(h => T0 + h * H));
        expect(changes).toHaveBeenCalledTimes(4);
        const r = store.rows[3];
        expect(r.v).toBe(ID);
        expect(r.lat).toBeCloseTo(0, 6);
        expect(r.lon).toBeGreaterThan(100);
        expect(r.st).toBe('under way');
        expect(r.kn).toBe(10);
        expect(r.w).toEqual({ ms: 10, gustMs: 14, dir: 45 });
        expect(r.wv).toEqual({ h: 2, dir: 60, period: 8, swellH: 1.5, swellDir: 200, swellPeriod: 11 });
        expect(r.airK).toBe(300);
        expect(r.seaK).toBe(302); // 2 h before now
        expect(r.wm).toBe('ecmwf');
        expect(r.vm).toBe('ecmwfWaves');
        expect(r.at).toBe(NOW);
        expect(r.late).toBe(true);
        // two requests per slot at most (wind model, wave model)
        expect(calls.length).toBeLessThanOrEqual(12);
        expect(await rec.records(ID)).toHaveLength(4);
        expect(await rec.records('other')).toHaveLength(0);
        // the voyage card
        expect(store.cardList).toEqual([{ id: ID, name: 'Test voyage', etd: T0 - DAY_MS, from: 'A', to: 'B', first: NOW, last: NOW }]);
    });

    it('the next check writes nothing new; a later slot is added once', async () => {
        const store = memoryStore();
        let now = NOW;
        const { d } = deps({ now: () => now });
        rec = new LogRecorder(store, d);
        rec.update(input(voyage()));
        await rec.check();
        expect(await rec.check()).toBe(0);
        now = NOW + 1.5 * H; // 15:30 → slot 15:00
        expect(await rec.check()).toBe(1);
        const last = store.rows[store.rows.length - 1];
        expect(last.t).toBe(T0 + 15 * H);
        expect(last.late).toBeUndefined();
    });

    it('first write wins in the store', async () => {
        const old = { t: T0 + 12 * H, v: ID, lat: 5, lon: 5, wm: 'gfs', vm: 'gfsWaves', at: 1 };
        const store = memoryStore();
        const { d } = deps();
        rec = new LogRecorder(store, d);
        rec.update(input(voyage()));
        store.rows.push(old); // written by another tab after this one read the store
        await rec.check();
        expect(store.rows.filter(r => r.t === T0 + 12 * H)).toEqual([old]);
    });

    it('nothing before departure, after arrival or without a track / voyage id', async () => {
        for (const inp of [
            input(voyage(NOW + H)),
            input(voyage(NOW - 30 * DAY_MS)),
            { ...input(voyage()), track: null },
            { ...input(voyage()), voyageId: '' },
        ]) {
            const store = memoryStore();
            const { d, calls } = deps();
            rec = new LogRecorder(store, d);
            rec.update(inp);
            expect(await rec.check()).toBe(0);
            expect(store.rows).toHaveLength(0);
            expect(calls).toHaveLength(0);
            rec.destroy();
        }
    });

    it('log off (0): nothing written, old records age out by the last non-zero setting', async () => {
        const store = memoryStore([], 31);
        store.rows.push({ t: T0 - 40 * DAY_MS, v: 'x', lat: 0, lon: 0, wm: 'a', vm: 'b', at: 0 }, { t: T0 - 20 * DAY_MS, v: 'x', lat: 0, lon: 0, wm: 'a', vm: 'b', at: 0 });
        const { d, calls } = deps();
        rec = new LogRecorder(store, d);
        rec.update(input(voyage(), 0));
        expect(await rec.check()).toBe(0);
        expect(calls).toHaveLength(0);
        expect(store.rows.map(r => r.t)).toEqual([T0 - 20 * DAY_MS]);
        expect(store.keep).toBe(31);
    });

    it('prunes by the setting and remembers it', async () => {
        const store = memoryStore();
        store.rows.push({ t: T0 - 40 * DAY_MS, v: 'x', lat: 0, lon: 0, wm: 'a', vm: 'b', at: 0 });
        const { d } = deps();
        rec = new LogRecorder(store, d);
        rec.update(input(voyage(), 62));
        await rec.check();
        expect(store.rows.some(r => r.t === T0 - 40 * DAY_MS)).toBe(true);
        expect(store.keep).toBe(62);
        rec.update(input(voyage(), 31));
        await rec.check();
        expect(store.rows.some(r => r.t === T0 - 40 * DAY_MS)).toBe(false);
        expect(store.keep).toBe(31);
    });

    it('a failed request stops the check; the slot is tried again next time', async () => {
        const store = memoryStore();
        const v = voyage();
        const tr = buildTrack(v);
        let failLon = positionAt(tr, T0 + 9 * H).lon; // the 09:00 slot's position
        const ok = deps().d;
        const { d } = deps({
            load: async (model, lat, lon, days, grid) => (lon === failLon ? { error: 'HTTP 500', cached: false } : ok.load(model, lat, lon, days, grid)),
        });
        rec = new LogRecorder(store, d);
        rec.update(input(v));
        expect(await rec.check()).toBe(2); // 03, 06
        failLon = NaN;
        expect(await rec.check()).toBe(2); // 09, 12
        expect(store.rows.map(r => r.t)).toEqual([3, 6, 9, 12].map(h => T0 + h * H));
    });

    it('"no data" from one model still writes what the other gives', async () => {
        const store = memoryStore();
        const ok = deps().d;
        const { d } = deps({ load: async (model, ...rest) => (model === 'ecmwfWaves' ? { error: 'no data', cached: true } : ok.load(model, ...rest)) });
        rec = new LogRecorder(store, d);
        rec.update(input(voyage()));
        expect(await rec.check()).toBe(4);
        expect(store.rows[0].wv).toBeUndefined();
        expect(store.rows[0].w?.ms).toBe(10);
    });

    it('at most 6 slots that need requests per check', async () => {
        const store = memoryStore();
        const { d, calls } = deps({
            // a series that spans every due slot: 7 slots in the last 18 h
            load: async model => {
                calls.push(model);
                const s = series(model);
                return { series: { ...s, ts: s.ts.map(t => t - 12 * H) }, cached: false };
            },
            now: () => T0 + 18 * H,
        });
        rec = new LogRecorder(store, d);
        rec.update(input(voyage()));
        expect(await rec.check()).toBe(MAX_SLOTS_PER_CHECK);
        expect(calls).toHaveLength(2 * MAX_SLOTS_PER_CHECK);
        expect(await rec.check()).toBe(1);
        // sea temperature only within 12 h of now (18:00): not for 00:00 / 03:00, yes from 06:00
        expect(store.rows.map(r => r.seaK)).toEqual([undefined, undefined, 302, 302, 302, 302, 302]);
    });

    it('storage unavailable: does nothing, never throws', async () => {
        const store = memoryStore();
        store.fail = true;
        const { d } = deps();
        rec = new LogRecorder(store, d);
        rec.update(input(voyage()));
        expect(await rec.check()).toBe(0);
        expect(await rec.records()).toEqual([]);
    });

    it('clear empties the log and notifies', async () => {
        const store = memoryStore();
        const { d } = deps();
        rec = new LogRecorder(store, d);
        rec.update(input(voyage()));
        await rec.check();
        const cb = vi.fn();
        const off = rec.onChange(cb);
        expect(await rec.clear()).toBe(true);
        expect(cb).toHaveBeenCalledTimes(1);
        expect(await rec.records()).toEqual([]);
        off();
        await rec.clear();
        expect(cb).toHaveBeenCalledTimes(1);
    });

    it('clears one voyage only', async () => {
        const other = { t: T0, v: 'Other', lat: 0, lon: 0, wm: 'a', vm: 'b', at: 0 };
        const store = memoryStore([other]);
        const { d } = deps();
        rec = new LogRecorder(store, d);
        rec.update(input(voyage()));
        await rec.check();
        expect(await rec.records(ID)).toHaveLength(4);
        expect(await rec.clearVoyage(ID)).toBe(true);
        expect(await rec.records()).toEqual([other]);
        expect(store.rows).toEqual([other]);
        expect(store.cardList.map(c => c.id)).toEqual(['Other']); // the old label's own card
    });

    it('checks after changes (debounced) and every 5 minutes; nothing after destroy', async () => {
        const store = memoryStore();
        let now = NOW;
        const { d } = deps({ now: () => now });
        rec = new LogRecorder(store, d);
        const inp = input(voyage());
        rec.update(inp);
        rec.update({ ...inp }); // same values: no new timer
        expect(store.rows).toHaveLength(0);
        await vi.advanceTimersByTimeAsync(CHANGE_DEBOUNCE_MS);
        expect(store.rows).toHaveLength(4);
        now = NOW + 1.5 * H;
        await vi.advanceTimersByTimeAsync(CHECK_EVERY_MS);
        expect(store.rows).toHaveLength(5);
        rec.destroy();
        now = NOW + 4.5 * H;
        await vi.advanceTimersByTimeAsync(2 * CHECK_EVERY_MS);
        expect(store.rows).toHaveLength(5);
        expect(vi.getTimerCount()).toBe(0);
    });
});

describe('LogRecorder: position reports, recalculation, voyages', () => {
    const withReports = (v: Voyage, reports: Voyage['reports']): Voyage => ({ ...v, reports });
    /** A position off the planned track at `t` (the plan runs along the equator) */
    const offTrack = (v: Voyage, t: number, dLat = 0.5) => ({ time: t, lat: dLat, lon: positionAt(buildTrack(v), t).lon + 0.2 });

    it('a report is stored with its position, new speed and the weather there', async () => {
        const store = memoryStore();
        const { d } = deps();
        rec = new LogRecorder(store, d);
        const v = voyage();
        rec.update(input(withReports(v, [{ ...offTrack(v, T0 + 10 * H), speedKn: 12 }])));
        await rec.check();
        expect(store.reps).toHaveLength(1);
        // the first check's budget went to the six due slots: the report's weather (not cached) waits for the next check
        expect(store.reps[0].wxAt).toBeUndefined();
        await rec.check();
        const e = store.reps[0];
        expect(e).toMatchObject({ v: ID, t: T0 + 10 * H, lat: 0.5, kn: 12, wm: 'ecmwf', vm: 'ecmwfWaves', wxAt: NOW });
        expect(e.w).toEqual({ ms: 10, gustMs: 14, dir: 45 });
        expect(e.wv?.h).toBe(2);
        expect(e.airK).toBe(300);
        expect(e.seaK).toBe(302); // 4 h before now
        expect(await rec.reports(ID)).toHaveLength(1);
    });

    it('no weather for a report the forecast does not span; a report in the future waits', async () => {
        const store = memoryStore();
        const { d } = deps();
        rec = new LogRecorder(store, d);
        const v = voyage();
        // the series starts at 02:00; 01:00 is before it; 16:00 is after now
        rec.update(input(withReports(v, [offTrack(v, T0 + 1 * H), offTrack(v, NOW + 2 * H)])));
        await rec.check();
        await rec.check();
        const [early, future] = [...store.reps].sort((a, b) => a.t - b.t);
        expect(early.wxAt).toBe(NOW);
        expect(early.w).toBeUndefined();
        expect(early.wm).toBeUndefined();
        expect(future.wxAt).toBeUndefined();
        expect(future.w).toBeUndefined();
    });

    it('edited and deleted reports follow the voyage', async () => {
        const store = memoryStore();
        const { d } = deps();
        rec = new LogRecorder(store, d);
        const v = voyage();
        const a = offTrack(v, T0 + 5 * H);
        const b = offTrack(v, T0 + 8 * H);
        rec.update(input(withReports(v, [a, b])));
        await rec.check();
        expect(store.reps.map(e => e.t).sort()).toEqual([a.time, b.time]);
        // b moved and got a new speed
        rec.update(input(withReports(v, [a, { ...b, lat: 0.8, speedKn: 9 }])));
        await rec.check();
        const eb = store.reps.find(e => e.t === b.time)!;
        expect(eb).toMatchObject({ lat: 0.8, kn: 9 });
        expect(eb.w?.ms).toBe(10); // weather read again for the new position
        // a deleted
        rec.update(input(withReports(v, [{ ...b, lat: 0.8, speedKn: 9 }])));
        await rec.check();
        expect(store.reps.map(e => e.t)).toEqual([b.time]);
    });

    it('on opening, reports missing in the log are added — not after that voyage’s log was cleared', async () => {
        const v = voyage();
        const r = offTrack(v, T0 + 5 * H);
        const store = memoryStore();
        const { d } = deps();
        rec = new LogRecorder(store, d);
        rec.update(input(withReports(v, [r])));
        await rec.check();
        expect(store.reps).toHaveLength(1);
        // cleared while current: the reports do not come back, neither now nor after reopening
        await rec.clearVoyage(ID);
        rec.update(input(withReports(v, [r]), 31, { track: buildTrack(withReports(v, [r])) }));
        await rec.check();
        expect(store.reps).toHaveLength(0);
        rec.destroy();
        rec = new LogRecorder(store, d);
        rec.update(input(withReports(v, [r])));
        await rec.check();
        expect(store.reps).toHaveLength(0);
        // a report added after that is logged
        const r2 = offTrack(v, T0 + 9 * H);
        rec.update(input(withReports(v, [r, r2])));
        await rec.check();
        expect(store.reps.map(e => e.t)).toEqual([r2.time]);
    });

    it('records at or before the report time stay; later ones are recalculated, marked, weather re-read; deleting the report recalculates again', async () => {
        const store = memoryStore();
        let now = NOW;
        const { d } = deps({ now: () => now });
        rec = new LogRecorder(store, d);
        const v = voyage();
        rec.update(input(v));
        await rec.check();
        const before = copy(store.rows).sort((a, b) => a.t - b.t); // 03, 06, 09, 12 on the equator
        expect(before.map(r => r.t)).toEqual([3, 6, 9, 12].map(h => T0 + h * H));
        expect(before.every(r => r.lat === 0)).toBe(true);

        now = NOW + 10 * 60_000;
        const rep = offTrack(v, T0 + 6 * H); // exactly at the 06:00 slot
        const v2 = withReports(v, [rep]);
        rec.update(input(v2));
        await rec.check();
        const after = copy(store.rows).sort((a, b) => a.t - b.t);
        // 03 and 06 (at the report time) untouched
        expect(after[0]).toEqual(before[0]);
        expect(after[1]).toEqual(before[1]);
        // 09 and 12: on the track from the report, marked, weather read again, first write time kept
        const tr2 = buildTrack(v2);
        for (const i of [2, 3]) {
            const p = positionAt(tr2, after[i].t);
            expect(after[i].lat).toBeCloseTo(p.lat, 4);
            expect(after[i].lon).toBeCloseTo(p.lon, 4);
            expect(after[i].lat).toBeGreaterThan(0);
            expect(after[i].rc).toBe(now);
            expect(after[i].at).toBe(before[i].at);
            expect(after[i].late).toBe(true);
            expect(after[i].w?.ms).toBe(10);
        }
        expect(store.cardList[0].rcFrom).toBeUndefined(); // done

        // the report deleted: back on the plan
        now = NOW + 20 * 60_000;
        rec.update(input(v));
        await rec.check();
        const back = copy(store.rows).sort((a, b) => a.t - b.t);
        expect(back[0]).toEqual(before[0]);
        expect(back[1]).toEqual(before[1]);
        expect(back[2].lat).toBe(0);
        expect(back[3].lat).toBe(0);
        expect(back[3].rc).toBe(now);
        expect(store.reps).toHaveLength(0);
    });

    it('a recalculated record the forecast no longer spans loses its weather (none kept from another position)', async () => {
        const store = memoryStore();
        const ok = deps().d;
        let late = false;
        const { d } = deps({
            // after the report: the series for the new positions starts at 10:00 (the 09:00 slot not spanned)
            load: async (model, lat, lon, days, grid) => {
                const r = await ok.load(model, lat, lon, days, grid);
                return late && lat > 0.01 && r.series ? { ...r, series: { ...r.series, ts: (r.series.ts as number[]).map(t => t + 8 * H) } } : r;
            },
        });
        rec = new LogRecorder(store, d);
        const v = voyage();
        rec.update(input(v));
        await rec.check();
        late = true;
        rec.update(input(withReports(v, [offTrack(v, T0 + 7 * H)])));
        await rec.check();
        const r9 = store.rows.find(r => r.t === T0 + 9 * H)!;
        const r12 = store.rows.find(r => r.t === T0 + 12 * H)!;
        expect(r9.lat).toBeGreaterThan(0);
        expect(r9.rc).toBe(NOW);
        expect(r9.w).toBeUndefined();
        expect(r9.wv).toBeUndefined();
        expect(r9.airK).toBeUndefined();
        expect(r12.w?.ms).toBe(10); // 12:00 is spanned
        // the report itself (07:00) is not spanned either: no weather, settled
        expect(store.reps[0].w).toBeUndefined();
        expect(store.reps[0].wxAt).toBe(NOW);
    });

    it('replacing the voyage keeps the old voyage’s records, reports and card; two voyages with the same name do not mix', async () => {
        const store = memoryStore();
        const { d } = deps();
        rec = new LogRecorder(store, d);
        const v = { ...voyage(), vessel: 'MV One' };
        rec.update(input(withReports(v, [offTrack(v, T0 + 5 * H)])));
        await rec.check();
        await rec.check(); // 21:00 and 00:00 cost requests too (not spanned): the 6-item budget needs two checks
        expect(store.rows).toHaveLength(4);
        // another voyage, same name, other route and vessel
        const w: Voyage = { ...voyage(T0 + 4 * H), vessel: 'MV Two', waypoints: [{ lat: 10, lon: 100, name: 'C' }, { lat: 10, lon: 110, name: 'D' }] };
        rec.update(input(w, 31, { voyageId: 'v-test-2' }));
        await rec.check();
        const old = store.rows.filter(r => r.v === ID);
        const neu = store.rows.filter(r => r.v === 'v-test-2');
        expect(old).toHaveLength(4);
        expect(neu.map(r => r.t)).toEqual([6, 9, 12].map(h => T0 + h * H));
        expect(neu.every(r => r.lat === 10)).toBe(true);
        expect(store.reps.map(e => e.v)).toEqual([ID]); // the old voyage's report stays with it
        const cards = Object.fromEntries(store.cardList.map(c => [c.id, c]));
        expect(cards[ID]).toMatchObject({ name: 'Test voyage', vessel: 'MV One', from: 'A', to: 'B' });
        expect(cards['v-test-2']).toMatchObject({ name: 'Test voyage', vessel: 'MV Two', from: 'C', to: 'D' });
    });

    it('a rename, new ETD or speed keeps the voyage: no split, no second set of records', async () => {
        const store = memoryStore();
        let now = NOW;
        const { d } = deps({ now: () => now });
        rec = new LogRecorder(store, d);
        const v = voyage();
        rec.update(input(v));
        await rec.check();
        now = NOW + 1.5 * H;
        const renamed = { ...v, name: 'Renamed', defaultSpeedKn: 11 };
        rec.update(input(renamed));
        expect(await rec.check()).toBe(1); // only the new 15:00 slot
        expect(new Set(store.rows.map(r => r.v))).toEqual(new Set([ID]));
        expect(store.cardList).toHaveLength(1);
        expect(store.cardList[0]).toMatchObject({ id: ID, name: 'Renamed', first: NOW });
    });

    it('migration: label-only records of the current voyage are adopted, other labels become voyages of their own, nothing dropped', async () => {
        const legacy = (h: number, v: string): LogRecord => ({ t: T0 + h * H, v, lat: 0, lon: 101, wm: 'ecmwf', vm: 'ecmwfWaves', at: T0 + h * H });
        const store = memoryStore([legacy(3, 'Test voyage'), legacy(6, 'Test voyage'), legacy(3, 'Old trip'), legacy(-24, 'Old trip')]);
        const { d } = deps();
        rec = new LogRecorder(store, d);
        rec.update(input(voyage()));
        await rec.check();
        // adopted: 03, 06 stay as they were, 09 and 12 are added after them
        const mine = store.rows.filter(r => r.v === ID).sort((a, b) => a.t - b.t);
        expect(mine.map(r => r.t)).toEqual([3, 6, 9, 12].map(h => T0 + h * H));
        expect(mine[0].lon).toBe(101);
        expect(store.rows.filter(r => r.v === 'Test voyage')).toHaveLength(0);
        expect(store.rows.filter(r => r.v === 'Old trip')).toHaveLength(2);
        const cards = Object.fromEntries(store.cardList.map(c => [c.id, c]));
        expect(cards['Old trip']).toMatchObject({ name: 'Old trip', legacy: true, first: T0 - 24 * H, last: T0 + 3 * H });
        expect(cards[ID]).toMatchObject({ name: 'Test voyage' });
        expect(cards['Test voyage']).toBeUndefined();
    });

    it('pruning removes old report entries and cards with nothing left', async () => {
        const store = memoryStore();
        store.reps.push({ t: T0 - 40 * DAY_MS, v: 'gone', lat: 0, lon: 0, at: 0 }, { t: T0 - 20 * DAY_MS, v: 'kept', lat: 0, lon: 0, at: 0 });
        store.cardList.push({ id: 'gone', name: 'Gone', first: 0, last: 0 }, { id: 'kept', name: 'Kept', first: 0, last: 0 }, { id: 'empty', name: 'Empty', first: 0, last: 0 });
        const { d } = deps();
        rec = new LogRecorder(store, d);
        rec.update(input(voyage()));
        await rec.check();
        expect(store.reps.map(e => e.v)).toEqual(['kept']);
        expect(store.cardList.map(c => c.id).sort()).toEqual([ID, 'kept'].sort());
    });

    it('a report whose weather is already in the cache gets it even when the check’s budget is used up', async () => {
        const store = memoryStore();
        const { d, calls } = deps();
        rec = new LogRecorder(store, d);
        const v = voyage();
        const p12 = positionAt(buildTrack(v), T0 + 12 * H);
        rec.update(input(withReports(v, [{ time: T0 + 12 * H, lat: p12.lat, lon: p12.lon }])));
        await rec.check();
        expect(store.rows).toHaveLength(4); // the six slot items used the budget
        expect(store.reps[0].w?.ms).toBe(10); // the 12:00 answer was cached by the 12:00 slot
        expect(calls.length).toBe(14); // 12 for the slots, 2 cache hits for the report
    });

    it('report weather and recalculation share the request budget: at most 12 requests per check', async () => {
        const store = memoryStore();
        let now = NOW;
        const perCheck: number[] = [];
        let calls = 0;
        const { d } = deps({
            now: () => now,
            load: async model => {
                calls++;
                return { series: series(model), cached: false };
            },
        });
        rec = new LogRecorder(store, d);
        const v = voyage();
        rec.update(input(v));
        await rec.check();
        expect(calls).toBe(12); // 21:00 and 00:00 (not spanned) cost requests too
        await rec.check();
        expect(store.rows).toHaveLength(4);
        // three reports before the written slots: 3 report entries + 3 records to recalculate = 6 items
        now = NOW + 60_000;
        const reps = [offTrack(v, T0 + 4 * H, 0.3), offTrack(v, T0 + 5 * H, 0.4), offTrack(v, T0 + 7 * H, 0.6), offTrack(v, T0 + 8 * H, 0.7)];
        rec.update(input(withReports(v, reps)));
        for (let i = 0; i < 4; i++) {
            calls = 0;
            await rec.check();
            perCheck.push(calls);
        }
        expect(Math.max(...perCheck)).toBeLessThanOrEqual(2 * MAX_SLOTS_PER_CHECK);
        expect(perCheck[0]).toBe(12);
        // in the end everything is done
        expect(store.reps.every(e => e.wxAt !== undefined)).toBe(true);
        const tr = buildTrack(withReports(v, reps));
        for (const r of store.rows.filter(x => x.t > T0 + 4 * H)) {
            expect(r.lat).toBeCloseTo(positionAt(tr, r.t).lat, 4);
        }
        expect(store.cardList[0].rcFrom).toBeUndefined();
    });
});

describe('LogRecorder: New voyage / Amend this voyage', () => {
    const off = (v: Voyage, t: number, dLat: number) => ({ time: t, lat: dLat, lon: positionAt(buildTrack(v), t).lon + 0.2 });

    it('Amend this voyage (whole voyage): same id, old records and reports kept, incoming reports added', async () => {
        const store = memoryStore();
        const { d } = deps();
        rec = new LogRecorder(store, d);
        const v: Voyage = { ...voyage(), reports: [] };
        v.reports = [off(v, T0 + 10 * H, 0.3)];
        rec.update(input(v));
        await rec.check();
        await rec.check();
        expect(store.rows).toHaveLength(4);
        // the same voyage from another device: renamed, one more report, the old one missing there
        const incoming: Voyage = { ...voyage(), name: 'From the phone', reports: [off(v, T0 + 11 * H, 0.4)] };
        const amended = amendVoyage(v, incoming);
        const id = logIdAfter('amend', ID, () => 'other');
        rec.update(input(amended, 31, { voyageId: id }));
        await rec.check();
        await rec.check();
        expect(new Set(store.rows.map(r => r.v))).toEqual(new Set([ID]));
        expect(store.rows).toHaveLength(4);
        expect(store.reps.map(e => e.t).sort()).toEqual([T0 + 10 * H, T0 + 11 * H]);
        expect(store.reps.every(e => e.v === ID)).toBe(true);
        expect(store.cardList).toHaveLength(1);
        expect(store.cardList[0].name).toBe('From the phone');
    });

    it('New voyage: a new id; the old voyage stays as a past voyage', async () => {
        const store = memoryStore();
        const { d } = deps();
        rec = new LogRecorder(store, d);
        const v: Voyage = { ...voyage() };
        v.reports = [off(v, T0 + 10 * H, 0.3)];
        rec.update(input(v));
        await rec.check();
        await rec.check();
        const id = logIdAfter('new', ID, () => 'v-test-new');
        rec.update(input({ ...voyage(), name: 'Next' }, 31, { voyageId: id }));
        await rec.check();
        expect(store.rows.filter(r => r.v === ID)).toHaveLength(4);
        expect(store.reps.map(e => e.v)).toEqual([ID]);
        expect(store.rows.filter(r => r.v === 'v-test-new').length).toBeGreaterThan(0);
        expect(store.cardList.map(c => c.id).sort()).toEqual([ID, 'v-test-new'].sort());
    });
});
