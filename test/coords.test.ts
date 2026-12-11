import { describe, expect, it } from 'vitest';
import { formatLat, formatLon, parseLatLon, parseWaypointLine } from '../src/core/coords';

const ok = (s: string, lat: number, lon: number) => {
    const r = parseLatLon(s);
    expect(r.ok, `${s}: ${!r.ok ? r.error : ''}`).toBe(true);
    if (r.ok) {
        expect(r.value.lat).toBeCloseTo(lat, 6);
        expect(r.value.lon).toBeCloseTo(lon, 6);
    }
};

describe('parseLatLon', () => {
    it('decimal degrees', () => {
        ok('35.2083 139.7533', 35.2083, 139.7533);
        ok('-33.86, 151.21', -33.86, 151.21);
        ok('  51.98\t4.05 ', 51.98, 4.05);
        ok('35.2083N 139.7533E', 35.2083, 139.7533);
    });
    it('degrees and decimal minutes', () => {
        ok('35 12.5 N 139 45.2 E', 35 + 12.5 / 60, 139 + 45.2 / 60);
        ok("35°12.5'N 139°45.2'E", 35 + 12.5 / 60, 139 + 45.2 / 60);
        ok("33°51.6'S 151°12.6'E", -(33 + 51.6 / 60), 151 + 12.6 / 60);
        ok('N35 12.5 W139 45.2', 35 + 12.5 / 60, -(139 + 45.2 / 60));
        ok('-33 51.6 151 12.6', -(33 + 51.6 / 60), 151 + 12.6 / 60);
    });
    it('packed DDMM.m', () => {
        ok('3512.5N 13945.2E', 35 + 12.5 / 60, 139 + 45.2 / 60);
        ok('0030.0S 00015.0W', -0.5, -0.25);
    });
    it('degrees minutes seconds', () => {
        ok('35 12 30 N 139 45 12 E', 35 + 12 / 60 + 30 / 3600, 139 + 45 / 60 + 12 / 3600);
        ok('35°12\'30"N 139°45\'12"W', 35 + 12 / 60 + 30 / 3600, -(139 + 45 / 60 + 12 / 3600));
    });
    it('rejects bad input with a reason', () => {
        for (const s of ['', '91 0', '0 181', '35 61 N 10 0 E', '35 N 10 N', '12 34 56', 'abc def', '-35 12 S 10 0 E']) {
            const r = parseLatLon(s);
            expect(r.ok, s).toBe(false);
            if (!r.ok) {
                expect(r.error.length).toBeGreaterThan(0);
            }
        }
    });
});

describe('parseWaypointLine', () => {
    it('name after or before the coordinates', () => {
        const a = parseWaypointLine("35°12.5'N 139°45.2'E Uraga Suido");
        expect(a.ok && a.value.name).toBe('Uraga Suido');
        const b = parseWaypointLine('Rotterdam 51.98 4.05');
        expect(b.ok && b.value.name).toBe('Rotterdam');
        expect(b.ok && b.value.lat).toBeCloseTo(51.98, 6);
        const c = parseWaypointLine('Singapore, 1.26, 103.84');
        expect(c.ok && c.value.name).toBe('Singapore');
        const d = parseWaypointLine('-33.86 151.21');
        expect(d.ok && d.value.name).toBeUndefined();
    });
    it('names containing hemisphere-like letters', () => {
        const r = parseWaypointLine('35 12.5 N 139 45.2 E North Entrance');
        expect(r.ok && r.value.name).toBe('North Entrance');
        expect(r.ok && r.value.lon).toBeCloseTo(139 + 45.2 / 60, 6);
    });
    it('reports an error for garbage', () => {
        expect(parseWaypointLine('hello world').ok).toBe(false);
    });
});

describe('format', () => {
    it('deg-min with carry', () => {
        expect(formatLat(35.208333)).toBe("35°12.50'N");
        expect(formatLon(-139.7533)).toBe("139°45.20'W");
        expect(formatLat(-0.9999999)).toBe("01°00.00'S");
        expect(formatLon(5.5)).toBe("005°30.00'E");
    });
});
