import { describe, expect, it } from 'vitest';
import {
    buildRecord,
    DAY_MS,
    keepDaysOf,
    lastSlotOf,
    mergeRecords,
    prune,
    pruneDays,
    sanitizeKeepDays,
    sanitizeRecords,
    seriesCovers,
    slotFloor,
    slotsToLog,
    SLOT_MS,
    voyageLabel,
    cardFields,
    entryFromReport,
    hasWx,
    legacyCard,
    movedFrom,
    newVoyageId,
    sanitizeCards,
    sanitizeReportEntries,
    sanitizeVoyageId,
    syncReports,
} from '../src/core/voyageLog';
import type { LogRecord } from '../src/core/voyageLog';

const H = 3600_000;
const T0 = Date.UTC(2027, 7, 13, 0, 0);

const rec = (t: number, v = 'A', extra: Partial<LogRecord> = {}): LogRecord => ({ t, v, lat: 1, lon: 2, wm: 'ecmwf', vm: 'ecmwfWaves', at: t, ...extra });

describe('slots', () => {
    it('aligns to 00/03/…/21 UTC', () => {
        expect(slotFloor(T0 + 14 * H + 5)).toBe(T0 + 12 * H);
        expect(slotFloor(T0)).toBe(T0);
        expect(SLOT_MS).toBe(3 * H);
    });

    it('due slots: back 18 h, not in the future, oldest first', () => {
        const now = T0 + 14 * H;
        const s = slotsToLog({ now, from: T0 - 5 * DAY_MS, to: T0 + 5 * DAY_MS });
        expect(s).toEqual([-1, 0, 1, 2, 3, 4].map(k => T0 + k * 3 * H));
        expect(s[0]).toBeGreaterThanOrEqual(now - 18 * H);
    });

    it('a slot exactly 18 h back and exactly now are both due', () => {
        const now = T0 + 18 * H;
        expect(slotsToLog({ now, from: 0, to: now + DAY_MS })).toEqual([0, 1, 2, 3, 4, 5, 6].map(k => T0 + k * 3 * H));
    });

    it('only after the last logged slot', () => {
        const now = T0 + 14 * H;
        expect(slotsToLog({ now, lastSlot: T0 + 6 * H, from: 0, to: now + DAY_MS })).toEqual([T0 + 9 * H, T0 + 12 * H]);
        expect(slotsToLog({ now, lastSlot: T0 + 12 * H, from: 0, to: now + DAY_MS })).toEqual([]);
        expect(slotsToLog({ now, lastSlot: -Infinity, from: 0, to: now + DAY_MS })).toHaveLength(6);
    });

    it('inside departure … arrival only', () => {
        const now = T0 + 14 * H;
        expect(slotsToLog({ now, from: T0 + 7 * H, to: T0 + 30 * H })).toEqual([T0 + 9 * H, T0 + 12 * H]);
        expect(slotsToLog({ now, from: T0 - DAY_MS, to: T0 + 4 * H })).toEqual([T0 - 3 * H, T0, T0 + 3 * H]);
        expect(slotsToLog({ now, from: T0 + 15 * H, to: T0 + 40 * H })).toEqual([]); // before departure
        expect(slotsToLog({ now, from: T0 - 3 * DAY_MS, to: T0 - 2 * DAY_MS })).toEqual([]); // arrived long ago
        expect(slotsToLog({ now, from: NaN, to: T0 })).toEqual([]);
        expect(slotsToLog({ now, from: T0, to: T0 - H })).toEqual([]);
    });

    it('custom back hours', () => {
        const now = T0 + 14 * H;
        expect(slotsToLog({ now, from: 0, to: now, backHours: 3 })).toEqual([T0 + 12 * H]);
    });

    it('series coverage, no extrapolation', () => {
        const ts = [T0 + 2 * H, T0 + 5 * H, T0 + 8 * H];
        expect(seriesCovers(ts, T0 + 2 * H)).toBe(true);
        expect(seriesCovers(ts, T0 + 8 * H)).toBe(true);
        expect(seriesCovers(ts, T0)).toBe(false);
        expect(seriesCovers(ts, T0 + 9 * H)).toBe(false);
        expect(seriesCovers([], T0)).toBe(false);
        expect(seriesCovers(undefined, T0)).toBe(false);
    });
});

describe('voyage label', () => {
    it('the voyage name when set', () => {
        expect(voyageLabel({ name: '  Singapore – Hong Kong ', waypoints: [] })).toBe('Singapore – Hong Kong');
    });

    it('else first – last waypoint, by name or position', () => {
        const w = [
            { lat: 1.2345, lon: 103.8, name: 'SGSIN' },
            { lat: 5, lon: 110 },
            { lat: 22.25, lon: 114.1666 },
        ];
        expect(voyageLabel({ name: '', waypoints: w })).toBe('SGSIN – 22.25,114.17');
        expect(voyageLabel({ waypoints: w })).toBe(voyageLabel({ name: ' ', waypoints: w }));
        expect(voyageLabel({ name: '', waypoints: [] })).toBe('');
    });
});

describe('records', () => {
    it('first write wins per (voyage, slot)', () => {
        const a = rec(T0, 'A', { at: 1 });
        const b = rec(T0, 'A', { at: 2 });
        const c = rec(T0, 'B');
        const r = mergeRecords([a], [b, c, rec(T0 + 3 * H)]);
        expect(r.added).toHaveLength(2);
        expect(r.records.find(x => x.v === 'A' && x.t === T0)!.at).toBe(1);
        // duplicates inside one batch: the first one
        expect(mergeRecords([], [b, a]).records).toEqual([b]);
        expect(mergeRecords([a], [b]).records).toEqual([a]);
    });

    it('last slot per voyage', () => {
        const all = [rec(T0), rec(T0 + 6 * H), rec(T0 + 9 * H, 'B')];
        expect(lastSlotOf(all, 'A')).toBe(T0 + 6 * H);
        expect(lastSlotOf(all, 'C')).toBe(-Infinity);
    });

    it('retention', () => {
        const now = T0 + 70 * DAY_MS;
        const all = [rec(now - 63 * DAY_MS), rec(now - 40 * DAY_MS), rec(now - 31 * DAY_MS), rec(now - DAY_MS)];
        expect(prune(all, now, 31).map(r => r.t)).toEqual([now - 31 * DAY_MS, now - DAY_MS]);
        expect(prune(all, now, 62)).toHaveLength(3);
        expect(prune(all, now, 0)).toBe(all);
        expect(keepDaysOf(undefined)).toBe(31);
        expect(keepDaysOf(0)).toBe(0);
        expect(keepDaysOf(62)).toBe(62);
        expect(keepDaysOf(7)).toBe(31);
        expect(sanitizeKeepDays('31')).toBeUndefined();
        expect(pruneDays(31, 62)).toBe(31);
        expect(pruneDays(0, 31)).toBe(31);
        expect(pruneDays(0, undefined)).toBe(62);
    });

    it('builds a compact record', () => {
        const r = buildRecord({
            t: T0,
            voyage: 'A',
            lat: 13.123456,
            lon: 113.987654,
            status: 'under way',
            speedKn: 13.96,
            wind: { ms: 12.3456, gustMs: 16.6666, dir: 45, rainMmH: 0, thunder: true },
            waves: { h: 2.345, dir: 60, period: undefined },
            airK: 301.256,
            seaK: 1000,
            windModel: 'ecmwf',
            waveModel: 'ecmwfWaves',
            loggedAt: T0 + 5 * 60_000,
        });
        expect(r).toEqual({
            t: T0,
            v: 'A',
            lat: 13.1235,
            lon: 113.9877,
            st: 'under way',
            kn: 14,
            w: { ms: 12.35, gustMs: 16.67, dir: 45, rainMmH: 0, thunder: true },
            wv: { h: 2.35, dir: 60 },
            airK: 301.26,
            wm: 'ecmwf',
            vm: 'ecmwfWaves',
            at: T0 + 5 * 60_000,
        });
        expect(JSON.stringify(r).length).toBeLessThan(300);
    });

    it('marks back-filled records late', () => {
        const base = { t: T0, voyage: 'A', lat: 0, lon: 0, windModel: 'gfs', waveModel: 'gfsWaves' };
        expect(buildRecord({ ...base, loggedAt: T0 + H }).late).toBeUndefined();
        expect(buildRecord({ ...base, loggedAt: T0 + H + 1 }).late).toBe(true);
        const empty = buildRecord({ ...base, wind: {}, waves: {}, loggedAt: T0 });
        expect('w' in empty || 'wv' in empty).toBe(false);
    });

    it('sanitizes what storage returns, never throws', () => {
        const good = rec(T0, 'A', { w: { ms: 5, bogus: 1 } as never, wv: { h: 1 }, late: true, airK: 300, st: 'in port', kn: 0 });
        const out = sanitizeRecords([
            good,
            null,
            42,
            'x',
            { ...good, t: T0 + 1 }, // not on a slot
            { ...good, v: '' },
            { ...good, lat: 'x' },
            { ...good, lat: 95 },
            { ...good, wm: 3 },
            { ...good, at: undefined },
            { ...good, t: T0 + 3 * H, st: 'sailing', airK: 5, extra: 'drop me' },
            Object.defineProperty({}, 't', {
                get() {
                    throw new Error('boom');
                },
            }),
        ]);
        expect(out).toHaveLength(2);
        expect(out[0]).toEqual({ ...rec(T0, 'A'), w: { ms: 5 }, wv: { h: 1 }, late: true, airK: 300, st: 'in port', kn: 0 });
        expect(out[1]).toEqual({ ...rec(T0 + 3 * H, 'A', { at: T0 }), w: { ms: 5 }, wv: { h: 1 }, late: true, kn: 0 });
        expect(sanitizeRecords(undefined)).toEqual([]);
        expect(sanitizeRecords({})).toEqual([]);
    });
});

describe('voyages, report entries, cards', () => {
    it('voyage ids: unique, stored ones checked', () => {
        const a = newVoyageId(T0);
        const b = newVoyageId(T0);
        expect(a).toMatch(/^v-[0-9a-z]+-[0-9a-z]+$/);
        expect(a).not.toBe(b);
        expect(sanitizeVoyageId(a)).toBe(a);
        expect(sanitizeVoyageId('')).toBeUndefined();
        expect(sanitizeVoyageId(5)).toBeUndefined();
        expect(sanitizeVoyageId('x'.repeat(65))).toBeUndefined();
    });

    it('card fields from the voyage; legacy card from a label', () => {
        expect(cardFields({ name: '', vessel: ' MV X ', etd: T0, waypoints: [{ lat: 1, lon: 2, name: 'P' }, { lat: 3.456, lon: 4 }] })).toEqual({ name: 'P – 3.46,4.00', vessel: 'MV X', etd: T0, from: 'P', to: '3.46,4.00' });
        expect(legacyCard('Old', [T0 + H, T0])).toEqual({ id: 'Old', name: 'Old', first: T0, last: T0 + H, legacy: true });
    });

    const p = (h: number, lat = 1, speedKn?: number) => ({ time: T0 + h * H, lat, lon: 2, ...(speedKn ? { speedKn } : {}) });

    it('report sync on opening: missing added (unless told not to), changed rewritten, extra deleted', () => {
        const entries = [entryFromReport('A', p(3), 1), entryFromReport('A', p(6), 1), entryFromReport('A', p(9), 1)];
        const r = syncReports({ voyage: 'A', entries, reports: [p(3), p(6, 2), p(12, 1, 11)], addMissing: true, now: 5 });
        expect(r.put.map(e => [e.t, e.lat, e.kn, e.at])).toEqual([
            [T0 + 6 * H, 2, undefined, 5],
            [T0 + 12 * H, 1, 11, 5],
        ]);
        expect(r.del).toEqual([T0 + 9 * H]);
        expect(r.changedFrom).toBe(T0 + 6 * H);
        const none = syncReports({ voyage: 'A', entries: [], reports: [p(3)], addMissing: false, now: 5 });
        expect(none.put).toEqual([]);
        expect(none.changedFrom).toBe(Infinity);
    });

    it('report sync while open: follows what changed since the last sync only', () => {
        const before = [p(3), p(6)];
        // a report removed from the log by "Clear log" stays away when the voyage did not change it
        const r = syncReports({ voyage: 'A', entries: [], reports: [p(3), p(6), p(8)], before, addMissing: true, now: 5 });
        expect(r.put.map(e => e.t)).toEqual([T0 + 8 * H]);
        expect(r.changedFrom).toBe(T0 + 8 * H);
        const d = syncReports({ voyage: 'A', entries: [entryFromReport('A', p(3), 1)], reports: [p(6)], before, addMissing: true, now: 5 });
        expect(d.del).toEqual([T0 + 3 * H]);
        expect(d.changedFrom).toBe(T0 + 3 * H);
    });

    it('moved: beyond the 4-decimal rounding of a record', () => {
        expect(movedFrom({ lat: 1.2345, lon: 2 }, { lat: 1.23451, lon: 2.00004 })).toBe(false);
        expect(movedFrom({ lat: 1.2345, lon: 2 }, { lat: 1.2349, lon: 2 })).toBe(true);
    });

    it('stored report entries and cards are checked; unknown fields dropped', () => {
        expect(
            sanitizeReportEntries([
                { t: T0, v: 'A', lat: 1, lon: 2, at: 3, kn: 12, w: { ms: 4, junk: 1 }, wm: 'ecmwf', vm: 'ecmwfWaves', wxAt: 9, x: 1 },
                { t: T0, v: '', lat: 1, lon: 2, at: 3 },
                { t: 'x', v: 'A', lat: 1, lon: 2, at: 3 },
                null,
            ]),
        ).toEqual([{ t: T0, v: 'A', lat: 1, lon: 2, at: 3, kn: 12, w: { ms: 4 }, wm: 'ecmwf', vm: 'ecmwfWaves', wxAt: 9 }]);
        expect(sanitizeCards([{ id: 'A', name: 'N', first: 1, last: 2, vessel: 'V', etd: 5, legacy: true, rcFrom: 7, x: 1 }, { id: 'B', first: 1, last: 2 }, 'junk'])).toEqual([
            { id: 'A', name: 'N', first: 1, last: 2, vessel: 'V', etd: 5, legacy: true, rcFrom: 7 },
        ]);
        expect(sanitizeRecords([{ ...rec(T0), rc: 99 }])[0].rc).toBe(99);
        expect(hasWx({})).toBe(false);
        expect(hasWx({ airK: 290 })).toBe(true);
    });
});
