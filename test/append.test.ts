import { describe, expect, it } from 'vitest';
import { appendRoute } from '../src/core/append';
import { emptyVoyage } from '../src/core/voyage';
import type { Voyage } from '../src/core/voyage';

const base = (): Voyage => ({
    ...emptyVoyage(Date.UTC(2027, 0, 1)),
    name: 'Leg 1',
    etd: Date.UTC(2027, 0, 2, 6),
    waypoints: [
        { lat: 1.2, lon: 103.85, name: 'Singapore', kind: 'port' },
        { lat: 10, lon: 110 },
    ],
    reports: [{ time: Date.UTC(2027, 0, 3), lat: 5, lon: 106 }],
    nextWaypoint: 1,
});

describe('append a route', () => {
    it('adds after the last waypoint and keeps name, ETD and reports', () => {
        const v = base();
        const r = appendRoute(v, [{ lat: 15, lon: 112, speedKn: 11 }, { lat: 22.2, lon: 114.15, name: 'Hong Kong' }]);
        expect(r.added).toBe(2);
        expect(r.joined).toBe(false);
        expect(r.voyage.waypoints.map(w => w.lat)).toEqual([1.2, 10, 15, 22.2]);
        expect(r.voyage.name).toBe('Leg 1');
        expect(r.voyage.etd).toBe(v.etd);
        expect(r.voyage.reports).toEqual(v.reports);
        expect(r.voyage.nextWaypoint).toBeNull();
        expect(v.waypoints).toHaveLength(2);
    });

    it('does not repeat the junction point; its leg settings go to the last waypoint', () => {
        const r = appendRoute(base(), [{ lat: 10.0004, lon: 110.0004, leg: 'GC', speedKn: 9, name: 'Same' }, { lat: 20, lon: 114 }]);
        expect(r.joined).toBe(true);
        expect(r.added).toBe(1);
        expect(r.voyage.waypoints).toHaveLength(3);
        expect(r.voyage.waypoints[1]).toEqual({ lat: 10, lon: 110, leg: 'GC', speedKn: 9 });
    });

    it('into an empty voyage it is the whole route', () => {
        const r = appendRoute(emptyVoyage(0), [{ lat: 1, lon: 2 }, { lat: 3, lon: 4 }]);
        expect(r.added).toBe(2);
        expect(r.voyage.waypoints).toHaveLength(2);
    });
});
