/** Declutter of numbered labels: priority, spacing, cap, priorities of waypoints. */
import { describe, expect, it } from 'vitest';
import { declutter, waypointPriorities } from '../src/core/declutter';

describe('declutter', () => {
    it('keeps the higher priority when two are too close, and the spacing', () => {
        const c = [
            { x: 0, y: 0, priority: 10, index: 0 },
            { x: 5, y: 0, priority: 50, index: 1 },
            { x: 30, y: 0, priority: 10, index: 2 },
            { x: 45, y: 0, priority: 10, index: 3 },
        ];
        expect(declutter(c, 20)).toEqual([1, 2]);
        expect(declutter(c, 4)).toEqual([0, 1, 2, 3]);
    });
    it('equal priority: earlier index first; cap', () => {
        const row = Array.from({ length: 10 }, (_, i) => ({ x: i * 10, y: 0, priority: 1, index: i }));
        expect(declutter(row, 25)).toEqual([0, 3, 6, 9]);
        expect(declutter(row, 1, 3)).toEqual([0, 1, 2]);
    });
    it('no two shown closer than the minimum (random cloud, 2000 points)', () => {
        let seed = 7;
        const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
        const pts = Array.from({ length: 2000 }, (_, i) => ({ x: rnd() * 800, y: rnd() * 600, priority: Math.floor(rnd() * 5), index: i }));
        const show = declutter(pts, 30, 150);
        expect(show.length).toBeLessThanOrEqual(150);
        for (const a of show) for (const b of show) if (a < b) expect(Math.hypot(pts[a].x - pts[b].x, pts[a].y - pts[b].y)).toBeGreaterThanOrEqual(30);
    });
    it('waypoint priorities: ends, ports, names, turns, the rest', () => {
        const p = waypointPriorities([
            { lat: 0, lon: 0 },
            { lat: 0, lon: 1 },
            { lat: 0, lon: 2, kind: 'port' },
            { lat: 0, lon: 3, name: 'X' },
            { lat: 1, lon: 4 },
            { lat: 2, lon: 4 },
        ]);
        expect(p[0]).toBe(100);
        expect(p[5]).toBe(100);
        expect(p[2]).toBe(80);
        expect(p[3]).toBe(60);
        expect(p[1]).toBe(10); // straight on
        expect(p[4]).toBeGreaterThan(20); // 45° turn
    });
});
