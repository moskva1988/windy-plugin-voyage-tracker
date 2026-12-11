import { describe, expect, it } from 'vitest';
import { fromExchange, looksLikeExchange, parseExchangeText, toExchange } from '../src/core/exchange';
import {
    base64UrlDecode,
    base64UrlEncode,
    decodePolyline,
    decodeVoyageToken,
    encodePolyline,
    encodeVoyageToken,
    encodeVoyageTokenPlain,
} from '../src/core/deeplink';
import { buildSchedule } from '../src/core/track';
import type { Voyage } from '../src/core/voyage';

const sample = {
    format: 'voyage-tracker',
    version: 1,
    name: 'Rotterdam – Singapore',
    vessel: 'MV Example',
    etd: '2026-12-12T06:00:00Z',
    defaultSpeedKn: 12.5,
    waypoints: [
        { lat: 51.98, lon: 4.05, name: 'Rotterdam', kind: 'port', leg: 'RL', speedKn: 12.5, stayHours: 0 },
        { lat: 49.9, lon: -5.5, name: 'Lizard' },
        { lat: 36.0, lon: -5.6, name: 'Gibraltar', kind: 'port', stayHours: 12, leg: 'GC', speedKn: 14 },
        { lat: 31.2, lon: 32.3, kind: 'wp' },
        { lat: 1.26, lon: 103.84, name: 'Singapore', kind: 'port' },
    ],
    reports: [{ time: '2026-12-13T12:00:00Z', lat: 49.1, lon: -4.2, speedKn: 12.0 }],
    someFutureField: { ignored: true },
};

describe('exchange format', () => {
    it('reads the documented example', () => {
        const r = fromExchange(sample);
        expect(r.ok).toBe(true);
        if (!r.ok) {
            return;
        }
        expect(r.voyage.etd).toBe(Date.UTC(2026, 11, 12, 6));
        expect(r.voyage.waypoints[2]).toEqual({ lat: 36, lon: -5.6, name: 'Gibraltar', kind: 'port', stayHours: 12, leg: 'GC', speedKn: 14 });
        expect(r.voyage.reports[0].time).toBe(Date.UTC(2026, 11, 13, 12));
        expect(r.voyage.vessel).toBe('MV Example');
        // Stay is used by the schedule
        const s = buildSchedule({ ...r.voyage, reports: [] });
        expect(s.waypoints[2].etd! - s.waypoints[2].eta!).toBe(12 * 3600_000);
    });
    it('rejects wrong format and version with clear errors', () => {
        const a = fromExchange({ ...sample, format: 'gpx' });
        expect(!a.ok && a.errors[0]).toMatch(/Unknown format/);
        const b = fromExchange({ ...sample, version: 2 });
        expect(!b.ok && b.errors[0]).toMatch(/Unsupported version 2/);
        const c = parseExchangeText('{ not json');
        expect(!c.ok && c.errors[0]).toMatch(/Not valid JSON/);
    });
    it('reports field errors', () => {
        const r = fromExchange({ ...sample, etd: '2026-12-12 06:00', waypoints: [{ lat: 95, lon: 0 }, { lat: 0, lon: 0, leg: 'XX' }] });
        expect(r.ok).toBe(false);
        if (!r.ok) {
            expect(r.errors.join(' ')).toMatch(/etd/);
            expect(r.errors.join(' ')).toMatch(/waypoints\[0\]/);
            expect(r.errors.join(' ')).toMatch(/waypoints\[1\].*leg/);
        }
    });
    it('round-trips through toExchange', () => {
        const r = fromExchange(sample);
        if (!r.ok) {
            throw new Error('sample invalid');
        }
        const again = fromExchange(JSON.parse(JSON.stringify(toExchange(r.voyage))));
        expect(again.ok && again.voyage).toEqual(r.voyage);
        expect(looksLikeExchange(JSON.stringify(sample, null, 2))).toBe(true);
        expect(looksLikeExchange('35 12 N 139 45 E')).toBe(false);
    });
});

describe('deep link encoding', () => {
    it('Google polyline reference example', () => {
        // https://developers.google.com/maps/documentation/utilities/polylinealgorithm
        const pts = [
            { lat: 38.5, lon: -120.2 },
            { lat: 40.7, lon: -120.95 },
            { lat: 43.252, lon: -126.453 },
        ];
        expect(encodePolyline(pts)).toBe('_p~iF~ps|U_ulLnnqC_mqNvxq`@');
        expect(decodePolyline('_p~iF~ps|U_ulLnnqC_mqNvxq`@')).toEqual(pts);
    });
    it('base64url round trip', () => {
        const bytes = new Uint8Array(Array.from({ length: 257 }, (_, i) => (i * 37) % 256));
        for (const n of [0, 1, 2, 3, 4, 100, 257]) {
            const b = bytes.slice(0, n);
            const s = base64UrlEncode(b);
            expect(s).not.toMatch(/[+/=]/);
            expect(Array.from(base64UrlDecode(s))).toEqual(Array.from(b));
        }
    });
    it('voyage round trip, plain and compressed, 800 points', async () => {
        const r = fromExchange(sample);
        if (!r.ok) {
            throw new Error('sample invalid');
        }
        const pts = Array.from({ length: 800 }, (_, i) => ({ lat: 51.98 - i * 0.06, lon: 4.05 + Math.sin(i / 30) * 3 }));
        const v: Voyage = { ...r.voyage, waypoints: [...r.voyage.waypoints.slice(0, 2), ...pts.map(p => ({ lat: +p.lat.toFixed(5), lon: +p.lon.toFixed(5) })), ...r.voyage.waypoints.slice(2)] };
        for (const token of [encodeVoyageTokenPlain(v), await encodeVoyageToken(v, true)]) {
            expect(token).toMatch(/^[12][A-Za-z0-9_-]+$/);
            const back = await decodeVoyageToken(token);
            expect(back.ok).toBe(true);
            if (back.ok) {
                expect(back.voyage.waypoints.length).toBe(v.waypoints.length);
                back.voyage.waypoints.forEach((w, i) => {
                    expect(w.lat).toBeCloseTo(v.waypoints[i].lat, 5);
                    expect(w.lon).toBeCloseTo(v.waypoints[i].lon, 5);
                    expect(w.name).toBe(v.waypoints[i].name);
                    expect(w.kind ?? 'wp').toBe(v.waypoints[i].kind ?? 'wp');
                    expect(w.stayHours ?? 0).toBe(v.waypoints[i].stayHours ?? 0);
                    expect(w.leg ?? 'RL').toBe(v.waypoints[i].leg ?? 'RL');
                    expect(w.speedKn).toBe(v.waypoints[i].speedKn);
                });
                expect(back.voyage.etd).toBe(v.etd);
                expect(back.voyage.name).toBe(v.name);
                expect(back.voyage.reports).toEqual(v.reports);
            }
        }
        const plain = encodeVoyageTokenPlain(v);
        const zipped = await encodeVoyageToken(v, true);
        expect(zipped.length).toBeLessThan(plain.length);
        // Size guide used in the README
        console.log(`800-point voyage: plain token ${plain.length} chars, compressed ${zipped.length} chars`);
    });
    it('bad tokens give errors, not exceptions', async () => {
        for (const t of ['', 'x123', '1!!!', '2AAAA', '1' + base64UrlEncode(new TextEncoder().encode('{"v":9}'))]) {
            const r = await decodeVoyageToken(t);
            expect(r.ok).toBe(false);
        }
    });
});
