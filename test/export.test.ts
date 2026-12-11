/**
 * Route export (RTZ 1.1 / GPX 1.1 / CSV) round-trips through our own importer, and the
 * plausibility checks / route transformations offered by the import preview.
 */
import { describe, expect, it } from 'vitest';
import { importText } from '../src/core/import/detect';
import { toCsv, toGpx, toRtz } from '../src/core/import/export';
import { checkRoute, reverseWaypoints, swapLatLon } from '../src/core/import/sanity';
import { parseXml, children, child, attr } from '../src/core/import/xml';
import type { Voyage } from '../src/core/voyage';

const voyage: Voyage = {
    name: 'Rotterdam – Lisbon & back',
    vessel: 'MV "Test"',
    etd: Date.parse('2027-02-01T06:00:00Z'),
    defaultSpeedKn: 12,
    waypoints: [
        { lat: 51.98, lon: 4.05, name: 'Rotterdam', kind: 'port', leg: 'RL', speedKn: 11 },
        { lat: 49.9, lon: -5.5, name: 'Lizard <WP>', leg: 'GC' },
        { lat: 43.0, lon: -9.5, stayHours: 6, speedKn: 14 },
        { lat: 38.7, lon: -9.3, name: 'Lisbon' },
    ],
    reports: [],
    nextWaypoint: null,
};

describe('RTZ export', () => {
    const rtz = toRtz(voyage);
    it('has the RTZ 1.1 structure (routeInfo, waypoints with id/name/position/leg, schedule)', () => {
        const root = parseXml(rtz);
        expect(root.name).toBe('route');
        expect(root.attrs.xmlns).toBe('http://www.cirm.org/RTZ/1/1');
        expect(root.attrs.version).toBe('1.1');
        expect(attr(child(root, 'routeInfo')!, 'routeName')).toBe('Rotterdam – Lisbon & back');
        const wps = children(child(root, 'waypoints')!, 'waypoint');
        expect(wps.map(w => attr(w, 'id'))).toEqual(['1', '2', '3', '4']);
        expect(child(wps[0], 'leg')).toBeUndefined();
        // leg of waypoint 2 = leg FROM waypoint 1 (RL), of waypoint 3 = FROM waypoint 2 (GC)
        expect(attr(child(wps[1], 'leg')!, 'geometryType')).toBe('Loxodrome');
        expect(attr(child(wps[2], 'leg')!, 'geometryType')).toBe('Orthodrome');
        expect(attr(wps[2], 'name')).toBe('WP3');
    });
    it('round-trips through the importer', () => {
        const r = importText(rtz);
        expect(r.format).toBe('RTZ 1.1');
        const rt = r.routes[0];
        expect(rt.etd).toBe(voyage.etd);
        expect(rt.waypoints).toEqual([
            { lat: 51.98, lon: 4.05, name: 'Rotterdam', leg: 'RL', speedKn: 11 },
            { lat: 49.9, lon: -5.5, name: 'Lizard <WP>', leg: 'GC', speedKn: 12 },
            { lat: 43, lon: -9.5, name: 'WP3', leg: 'RL', speedKn: 14, stayHours: 6 },
            { lat: 38.7, lon: -9.3, name: 'Lisbon' },
        ]);
    });
});

describe('GPX and CSV export', () => {
    it('GPX round trip', () => {
        const r = importText(toGpx(voyage));
        expect(r.format).toBe('GPX 1.1');
        expect(r.routes[0].name).toBe('Rotterdam – Lisbon & back');
        expect(r.routes[0].waypoints.map(w => [w.lat, w.lon, w.name])).toEqual([
            [51.98, 4.05, 'Rotterdam'],
            [49.9, -5.5, 'Lizard <WP>'],
            [43, -9.5, 'WP3'],
            [38.7, -9.3, 'Lisbon'],
        ]);
    });
    it('CSV round trip keeps leg, speed and stay', () => {
        const csv = toCsv(voyage);
        expect(csv.split('\n')[0]).toBe('No,Name,Latitude,Longitude,Lat DM,Lon DM,Leg,Speed kn,Stay h');
        const r = importText(csv);
        expect(r.table?.mapping.legOf).toBe('from');
        expect(r.routes[0].waypoints).toEqual([
            { lat: 51.98, lon: 4.05, name: 'Rotterdam', leg: 'RL', speedKn: 11 },
            { lat: 49.9, lon: -5.5, name: 'Lizard <WP>', leg: 'GC', speedKn: 12 },
            { lat: 43, lon: -9.5, leg: 'RL', speedKn: 14, stayHours: 6 },
            { lat: 38.7, lon: -9.3, name: 'Lisbon' },
        ]);
    });
});

describe('sanity checks and transformations', () => {
    it('warnings', () => {
        expect(checkRoute([{ lat: 1, lon: 1 }])[0]).toMatch(/at least two/);
        expect(checkRoute([{ lat: 1, lon: 1 }, { lat: 1, lon: 1 }])[0]).toMatch(/same position/);
        expect(checkRoute([{ lat: 0, lon: 0 }, { lat: 0, lon: 120 }]).join(' ')).toMatch(/Leg 1 → 2 is \d+ NM/);
        expect(checkRoute([{ lat: 88, lon: 10 }, { lat: 87, lon: 11 }]).join(' ')).toMatch(/swapped/);
        const zig = [170, -170, 170, -170, 170].map((lon, i) => ({ lat: i * 0.1, lon }));
        expect(checkRoute(zig).join(' ')).toMatch(/180° meridian 4 times/);
        expect(checkRoute([{ lat: 0, lon: 179 }, { lat: 0, lon: -179 }, { lat: 0, lon: -178 }])).toEqual([]);
    });
    it('swap and reverse', () => {
        expect(swapLatLon([{ lat: 1, lon: 2 }])).toEqual([{ lat: 2, lon: 1 }]);
        expect(swapLatLon([{ lat: 1, lon: 120 }])).toBeNull();
        const rev = reverseWaypoints(voyage.waypoints);
        expect(rev.map(w => w.name)).toEqual(['Lisbon', undefined, 'Lizard <WP>', 'Rotterdam']);
        // leg Lizard→WP3 was GC/default speed; reversed it is WP3→Lizard
        expect(rev[1]).toEqual({ lat: 43, lon: -9.5, stayHours: 6, leg: 'GC' });
        expect(rev[0]).toEqual({ lat: 38.7, lon: -9.3, name: 'Lisbon', speedKn: 14 });
        expect(rev[2]).toEqual({ lat: 49.9, lon: -5.5, name: 'Lizard <WP>', leg: 'RL', speedKn: 11 });
        expect(reverseWaypoints(rev)).toEqual(voyage.waypoints.map(w => {
            const { kind: _k, ...rest } = w;
            return { ...rest, ...(w.kind ? { kind: w.kind } : {}) };
        }));
    });
});
