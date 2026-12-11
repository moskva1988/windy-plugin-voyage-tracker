/**
 * Reference values: GeographicLib online calculators (C++ GeodSolve / RhumbSolve utilities,
 * WGS84 a = 6378137 m, f = 1/298.257223563), retrieved 2026-12-11 from
 *   https://geographiclib.sourceforge.io/cgi-bin/GeodSolve   (geodesic, inverse and direct)
 *   https://geographiclib.sourceforge.io/cgi-bin/RhumbSolve  (rhumb line, inverse and direct)
 * Output was given in degrees-minutes-seconds and metres; it is copied verbatim below.
 * Tolerance per the project brief: 0.05 NM and 0.05°.
 */
import { describe, expect, it } from 'vitest';
import { gcDirect, gcInverse, makeLeg, rhumbDirect, rhumbInverse, splitAntimeridian, NM } from '../src/core/geo';

const dms = (d: number, m: number, s: number) => d + m / 60 + s / 3600;
const TOL_NM = 0.05;
const TOL_DEG = 0.05;

function angDiff(a: number, b: number): number {
    const d = Math.abs((((a - b) % 360) + 540) % 360 - 180);
    return d;
}

interface InvCase {
    label: string;
    p1: [number, number];
    p2: [number, number];
    azi1: number;
    azi2?: number;
    s12m: number;
}

const geodesicCases: InvCase[] = [
    { label: 'JFK - Singapore (long, over the pole region)', p1: [40.64, -73.78], p2: [1.36, 103.99], azi1: dms(3, 18, 20.7845209), azi2: dms(177, 29, 16.2247494), s12m: 15347512.940513 },
    { label: 'Rotterdam - New York', p1: [51.98, 4.05], p2: [40.47, -73.83], azi1: dms(290, 15, 32.1044391), azi2: dms(229, 28, 13.336714), s12m: 5845894.824538 },
    { label: 'Tokyo Bay - San Francisco (antimeridian)', p1: [35.2, 139.8], p2: [37.8, -122.6], azi1: dms(54, 22, 12.8213767), azi2: dms(122, 48, 48.5170551), s12m: 8298333.593889 },
    { label: 'High latitude 70N 20W - 72N 60E', p1: [70, -20], p2: [72, 60], azi1: dms(47, 54, 53.1713335), azi2: dms(124, 46, 47.0479975), s12m: 2703048.337295 },
    { label: 'N-S along meridian 30W', p1: [10, -30], p2: [-20, -30], azi1: 180, azi2: 180, s12m: 3318221.087406 },
    { label: 'E-W along the equator', p1: [0, 10], p2: [0, 40], azi1: 90, azi2: 90, s12m: 3339584.723798 },
    { label: 'Cape Town - Fremantle (southern)', p1: [-33.9, 18.4], p2: [-32.05, 115.7], azi1: dms(120, 47, 48.7607008), azi2: dms(57, 16, 24.8639848), s12m: 8699819.975479 },
    { label: 'Singapore Strait short leg', p1: [1.2, 103.8], p2: [1.3, 104.3], azi1: dms(78, 45, 20.9670416), azi2: dms(78, 46, 0.2341004), s12m: 56734.556462 },
];

const rhumbCases: InvCase[] = [
    { label: 'Rotterdam - New York', p1: [51.98, 4.05], p2: [40.47, -73.83], azi1: dms(257, 54, 57.0077375), s12m: 6111349.791528 },
    { label: 'Tokyo Bay - San Francisco (antimeridian)', p1: [35.2, 139.8], p2: [37.8, -122.6], azi1: dms(88, 6, 35.382631), s12m: 8747273.220858 },
    { label: '20N 170E - 25N 160W (antimeridian)', p1: [20, 170], p2: [25, -160], azi1: dms(79, 49, 36.7582994), s12m: 3134856.719802 },
    { label: 'High latitude 75N 10E - 78N 25E', p1: [75, 10], p2: [78, 25], azi1: dms(49, 18, 23.5745113), s12m: 513636.038 },
    { label: 'N-S along meridian 30W', p1: [10, -30], p2: [-20, -30], azi1: 180, s12m: 3318221.087406 },
    { label: 'E-W along parallel 45N', p1: [45, -10], p2: [45, 20], azi1: 90, s12m: 2365405.052819 },
    { label: 'Cape Town - Fremantle (southern)', p1: [-33.9, 18.4], p2: [-32.05, 115.7], azi1: dms(88, 42, 27.6116267), s12m: 9097145.499312 },
    { label: 'Singapore Strait short leg', p1: [1.2, 103.8], p2: [1.3, 104.3], azi1: dms(78, 45, 40.3387098), s12m: 56734.556548 },
];

const ll = (p: [number, number]) => ({ lat: p[0], lon: p[1] });

describe('great circle (WGS84 geodesic) vs GeodSolve', () => {
    for (const c of geodesicCases) {
        it(c.label, () => {
            const r = gcInverse(ll(c.p1), ll(c.p2));
            expect(Math.abs(r.distanceNm - c.s12m / NM)).toBeLessThan(TOL_NM);
            expect(angDiff(r.course, c.azi1)).toBeLessThan(TOL_DEG);
            expect(angDiff(r.finalCourse, c.azi2!)).toBeLessThan(TOL_DEG);
        });
    }
    it('direct: 51.98N 4.05E, 285°, 5000 km', () => {
        const p = gcDirect({ lat: 51.98, lon: 4.05 }, 285, 5_000_000 / NM);
        expect(Math.abs(p.lat - dms(42, 7, 21.3894011))).toBeLessThan(TOL_DEG);
        expect(Math.abs(p.lon - -dms(62, 39, 22.9971789))).toBeLessThan(TOL_DEG);
        expect(angDiff(p.course, dms(233, 22, 41.4747785))).toBeLessThan(TOL_DEG);
    });
});

describe('rhumb line (WGS84) vs RhumbSolve', () => {
    for (const c of rhumbCases) {
        it(c.label, () => {
            const r = rhumbInverse(ll(c.p1), ll(c.p2));
            expect(Math.abs(r.distanceNm - c.s12m / NM)).toBeLessThan(TOL_NM);
            expect(angDiff(r.course, c.azi1)).toBeLessThan(TOL_DEG);
            // Our own implementation should in fact agree to a few metres
            expect(Math.abs(r.distanceNm - c.s12m / NM)).toBeLessThan(0.005);
            // Direct problem returns to the end point
            const back = rhumbDirect(ll(c.p1), r.course, r.distanceNm);
            expect(Math.abs(back.lat - c.p2[0])).toBeLessThan(1e-5);
            expect(angDiff(back.lon, c.p2[1])).toBeLessThan(1e-5);
        });
    }
    it('direct: 51.98N 4.05E, 250°, 3000 km', () => {
        const p = rhumbDirect({ lat: 51.98, lon: 4.05 }, 250, 3_000_000 / NM);
        expect(Math.abs(p.lat - dms(42, 45, 3.579914))).toBeLessThan(TOL_DEG);
        expect(Math.abs(p.lon - -dms(33, 24, 29.4804281))).toBeLessThan(TOL_DEG);
        expect(Math.abs(p.lat - dms(42, 45, 3.579914))).toBeLessThan(1e-5);
    });
    it('direct across the antimeridian keeps longitude in range', () => {
        const p = rhumbDirect({ lat: 20, lon: 179.5 }, 90, 60);
        expect(p.lon).toBeLessThan(-179);
        expect(p.lon).toBeGreaterThanOrEqual(-180);
    });
});

describe('legs and rendering helpers', () => {
    it('GC leg sampling: midpoint lies on the geodesic, end point matches', () => {
        const leg = makeLeg({ lat: 35.2, lon: 139.8 }, { lat: 37.8, lon: -122.6 }, 'GC');
        const end = leg.at(leg.distanceNm);
        expect(Math.abs(end.lat - 37.8)).toBeLessThan(1e-6);
        expect(angDiff(end.lon, -122.6)).toBeLessThan(1e-6);
        const mid = leg.at(leg.distanceNm / 2);
        const a = gcInverse({ lat: 35.2, lon: 139.8 }, mid).distanceNm;
        const b = gcInverse(mid, { lat: 37.8, lon: -122.6 }).distanceNm;
        expect(Math.abs(a + b - leg.distanceNm)).toBeLessThan(1e-6);
    });
    it('splits polylines at the antimeridian', () => {
        const parts = splitAntimeridian([
            { lat: 10, lon: 170 },
            { lat: 10, lon: 179 },
            { lat: 12, lon: -179 },
            { lat: 12, lon: -170 },
        ]);
        expect(parts.length).toBe(2);
        expect(parts[0][parts[0].length - 1].lon).toBe(180);
        expect(parts[1][0].lon).toBe(-180);
        expect(parts[0][parts[0].length - 1].lat).toBeCloseTo(parts[1][0].lat, 10);
        expect(parts[0][parts[0].length - 1].lat).toBeGreaterThan(10);
        expect(parts[0][parts[0].length - 1].lat).toBeLessThan(12);
    });
});
