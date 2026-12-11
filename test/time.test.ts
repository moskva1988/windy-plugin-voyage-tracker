/** Ship's-clock conversion helpers and the optional utcOffsetMinutes field. */
import { describe, expect, it } from 'vitest';
import {
    dateInputValue,
    formatDateTime,
    formatShort,
    isValidOffset,
    LT_OFFSETS,
    offsetLabel,
    offsetOptionLabel,
    parseLocalDateTime,
    timeInputValue,
} from '../src/core/time';
import { fromExchange, parseExchangeText, toExchange } from '../src/core/exchange';
import { decodeVoyageToken, encodeVoyageToken, encodeVoyageTokenPlain, fromCompact } from '../src/core/deeplink';
import { importText } from '../src/core/import/detect';
import { toCsv } from '../src/core/import/export';
import type { Voyage } from '../src/core/voyage';

const T = Date.parse('2026-12-31T22:30:00Z');

describe('labels and offsets', () => {
    it('labels', () => {
        expect(offsetLabel(null)).toBe('UTC');
        expect(offsetLabel(0)).toBe('UTC+0');
        expect(offsetLabel(240)).toBe('UTC+4');
        expect(offsetLabel(330)).toBe('UTC+5:30');
        expect(offsetLabel(345)).toBe('UTC+5:45');
        expect(offsetLabel(-210)).toBe('UTC−3:30');
        expect(offsetOptionLabel(-720)).toBe('UTC−12:00');
        expect(offsetOptionLabel(840)).toBe('UTC+14:00');
    });
    it('offset list: whole hours −12…+14 plus the real half/quarter-hour zones', () => {
        expect(LT_OFFSETS[0]).toBe(-720);
        expect(LT_OFFSETS[LT_OFFSETS.length - 1]).toBe(840);
        for (const m of [210, 270, 330, 345, 390, 525, 570, 630, 765, -210, -570]) {
            expect(LT_OFFSETS).toContain(m);
        }
        expect(LT_OFFSETS.length).toBe(27 + 11);
        expect(isValidOffset(841)).toBe(false);
        expect(isValidOffset(30.5)).toBe(false);
        expect(isValidOffset(-720)).toBe(true);
    });
});

describe('formatting with an offset', () => {
    it('positive offset rolls the day and the year forward', () => {
        expect(formatDateTime(T, null)).toBe('2026-12-31 22:30');
        expect(formatDateTime(T, 240)).toBe('2027-01-01 02:30');
        expect(formatShort(T, 330)).toBe('01 Jan 04:00');
        expect(dateInputValue(T, 240)).toBe('2027-01-01');
        expect(timeInputValue(T, 240)).toBe('02:30');
    });
    it('negative and half-hour offsets roll back', () => {
        const t = Date.parse('2027-01-01T01:00:00Z');
        expect(formatDateTime(t, -210)).toBe('2026-12-31 21:30');
        expect(formatDateTime(t, -570)).toBe('2026-12-31 15:30');
        expect(formatShort(Date.parse('2027-03-01T00:10:00Z'), -60)).toBe('28 Feb 23:10');
    });
});

describe('parsing local input', () => {
    it('08:00 at UTC+4 is 04:00Z; rollover across midnight and the year', () => {
        expect(parseLocalDateTime('2027-01-05', '08:00', 240)).toBe(Date.parse('2027-01-05T04:00:00Z'));
        expect(parseLocalDateTime('2027-01-01', '02:30', 240)).toBe(T);
        expect(parseLocalDateTime('2026-12-31', '21:30', -210)).toBe(Date.parse('2027-01-01T01:00:00Z'));
        expect(parseLocalDateTime('2027-01-05', '0800', null)).toBe(Date.parse('2027-01-05T08:00:00Z'));
        expect(parseLocalDateTime('2027-02-30', '08:00', 0)).toBeNaN();
        expect(parseLocalDateTime('2027-01-05', '24:00', 0)).toBeNaN();
    });
    it('round trip: display → parse gives the same UTC instant for every offset', () => {
        for (const off of [null, ...LT_OFFSETS]) {
            const t = Date.parse('2027-06-30T23:45:00Z');
            expect(parseLocalDateTime(dateInputValue(t, off), timeInputValue(t, off), off)).toBe(t);
        }
    });
});

const voyage: Voyage = {
    name: 'TZ',
    etd: Date.parse('2027-01-05T04:00:00Z'),
    defaultSpeedKn: 12,
    waypoints: [
        { lat: 25, lon: 55 },
        { lat: 26, lon: 56.5 },
    ],
    reports: [{ time: Date.parse('2027-01-05T10:00:00Z'), lat: 25.5, lon: 55.7 }],
    nextWaypoint: null,
};

describe('utcOffsetMinutes in exchange and links', () => {
    it('selecting a clock never changes the stored UTC values', () => {
        const utc = toExchange(voyage);
        const lt = toExchange({ ...voyage, utcOffsetMinutes: 240 });
        expect(utc.utcOffsetMinutes).toBeUndefined();
        expect(lt.utcOffsetMinutes).toBe(240);
        expect(lt.etd).toBe(utc.etd);
        expect(lt.etd).toBe('2027-01-05T04:00:00Z');
        expect(lt.reports).toEqual(utc.reports);
    });
    it('restored on import; absent or invalid → UTC with a warning', () => {
        const back = fromExchange(JSON.parse(JSON.stringify(toExchange({ ...voyage, utcOffsetMinutes: -210 }))));
        expect(back.ok && back.voyage.utcOffsetMinutes).toBe(-210);
        const bad = parseExchangeText(JSON.stringify({ ...toExchange(voyage), utcOffsetMinutes: 1000 }));
        expect(bad.ok).toBe(true);
        if (bad.ok) {
            expect(bad.voyage.utcOffsetMinutes).toBeUndefined();
            expect(bad.warnings[0]).toMatch(/utcOffsetMinutes/);
        }
        const none = fromExchange(toExchange(voyage));
        expect(none.ok && none.voyage.utcOffsetMinutes).toBeUndefined();
    });
    it('deep link carries the optional "z" key; old links without it still decode', async () => {
        const token = await encodeVoyageToken({ ...voyage, utcOffsetMinutes: 330 }, true);
        const r = await decodeVoyageToken(token);
        expect(r.ok && r.voyage.utcOffsetMinutes).toBe(330);
        const plain = encodeVoyageTokenPlain(voyage);
        const r2 = await decodeVoyageToken(plain);
        expect(r2.ok && r2.voyage.utcOffsetMinutes).toBeUndefined();
        const old = fromCompact({ v: 1, e: 1799123200, k: 12, p: '_p~iF~ps|U_ulLnnqC' });
        expect(old.ok).toBe(true);
    });
    it('CSV export labels the time column with the clock and still imports', () => {
        const csv = toCsv(voyage, [voyage.etd, Date.parse('2027-01-05T12:00:00Z')], 240);
        const lines = csv.trim().split('\n');
        expect(lines[0].endsWith(',ETD/ETA (UTC+4)')).toBe(true);
        expect(lines[1].endsWith(',2027-01-05 08:00')).toBe(true);
        expect(lines[2].endsWith(',2027-01-05 16:00')).toBe(true);
        expect(importText(csv).routes[0].waypoints.map(w => [w.lat, w.lon])).toEqual([[25, 55], [26, 56.5]]);
    });
});
