import { describe, expect, it } from 'vitest';

import { amendRoute, amendVoyage, hasContent, logIdAfter, mergeReports, newVoyageFromRoute } from '../src/core/importChoice';
import type { Voyage } from '../src/core/voyage';

const H = 3600_000;
const T0 = Date.UTC(2027, 7, 13);

const cur: Voyage = {
    name: 'Current',
    vessel: 'MV One',
    etd: T0,
    defaultSpeedKn: 11,
    utcOffsetMinutes: 480,
    waypoints: [
        { lat: 0, lon: 100, name: 'A' },
        { lat: 0, lon: 110, name: 'B' },
    ],
    reports: [
        { time: T0 + 6 * H, lat: 0, lon: 101 },
        { time: T0 + 12 * H, lat: 0, lon: 102, speedKn: 10 },
    ],
    nextWaypoint: 1,
    deviation: { departure: { kind: 'time', time: T0 + 20 * H }, points: [{ lat: 1, lon: 105 }] },
};

describe('report merge (Amend this voyage)', () => {
    it('union by time, the incoming one wins at an equal time, ordered by time', () => {
        const m = mergeReports(cur.reports, [
            { time: T0 + 12 * H, lat: 0.5, lon: 102.5 },
            { time: T0 + 3 * H, lat: 0, lon: 100.5 },
        ]);
        expect(m.map(r => (r.time - T0) / H)).toEqual([3, 6, 12]);
        expect(m[2]).toEqual({ time: T0 + 12 * H, lat: 0.5, lon: 102.5 });
        expect(mergeReports([], [])).toEqual([]);
    });

    it('a whole voyage amended: its content, the reports of both', () => {
        const inc: Voyage = { name: 'Incoming', vessel: 'MV Two', etd: T0 + H, defaultSpeedKn: 13, waypoints: [{ lat: 1, lon: 1 }, { lat: 2, lon: 2 }], reports: [{ time: T0 + 9 * H, lat: 0, lon: 103 }], nextWaypoint: null };
        const a = amendVoyage(cur, inc);
        expect(a).toMatchObject({ name: 'Incoming', vessel: 'MV Two', etd: T0 + H, defaultSpeedKn: 13, waypoints: inc.waypoints, nextWaypoint: null });
        expect(a.deviation).toBeUndefined();
        expect(a.reports.map(r => (r.time - T0) / H)).toEqual([6, 9, 12]);
    });
});

describe('route file', () => {
    const wps = [
        { lat: 5, lon: 5, name: 'X' },
        { lat: 6, lon: 6, name: 'Y' },
    ];

    it('Amend this voyage: waypoints replaced, reports and the rest kept', () => {
        const a = amendRoute(cur, { waypoints: wps, name: 'File route' });
        expect(a).toMatchObject({ name: 'File route', vessel: 'MV One', etd: T0, defaultSpeedKn: 11, waypoints: wps, nextWaypoint: null, reports: cur.reports });
        expect(a.deviation).toEqual(cur.deviation);
        expect(amendRoute(cur, { waypoints: wps }).name).toBe('Current');
    });

    it('New voyage: the route, no reports, no deviation; vessel, speed and ship clock kept', () => {
        const n = newVoyageFromRoute(cur, { waypoints: wps }, T0 + 30 * 60_000);
        expect(n).toEqual({ name: '', vessel: 'MV One', etd: T0 + H, defaultSpeedKn: 11, utcOffsetMinutes: 480, waypoints: wps, reports: [], nextWaypoint: null });
        const m = newVoyageFromRoute(cur, { waypoints: wps, etd: T0 + 5 * H, name: 'File route' });
        expect(m).toMatchObject({ name: 'File route', etd: T0 + 5 * H, reports: [] });
        expect(m.deviation).toBeUndefined();
    });
});

describe('voyage log id', () => {
    it('kept on Amend, new on New voyage; the operator is asked only over content', () => {
        let n = 0;
        const make = () => `new-${++n}`;
        expect(logIdAfter('amend', 'cur', make)).toBe('cur');
        expect(logIdAfter('new', 'cur', make)).toBe('new-1');
        expect(n).toBe(1);
        expect(hasContent(cur)).toBe(true);
        expect(hasContent({ waypoints: [], reports: [cur.reports[0]] })).toBe(true);
        expect(hasContent({ waypoints: [], reports: [] })).toBe(false);
    });
});
