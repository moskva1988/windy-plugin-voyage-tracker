import { describe, expect, it } from 'vitest';
import { meridianArc, rhumbInverse } from '../src/core/geo';
import { autoNextWaypoint, buildSchedule, buildTrack, positionAt, sampleVoyage, trackLines } from '../src/core/track';
import type { Voyage } from '../src/core/voyage';

const H = 3600_000;
const ETD = Date.UTC(2026, 11, 12, 6, 0, 0);
// One degree of longitude on the equator (WGS84): 2πa/360 = 111319.49 m = 60.10771 NM
const DEG_EQ_NM = (2 * Math.PI * 6378137) / 360 / 1852;

function equatorVoyage(extra: Partial<Voyage> = {}): Voyage {
    return {
        name: 'test',
        etd: ETD,
        defaultSpeedKn: 10,
        waypoints: [
            { lat: 0, lon: 0, name: 'A', kind: 'port' },
            { lat: 0, lon: 1, name: 'B' },
            { lat: 0, lon: 2, name: 'C', kind: 'port' },
        ],
        reports: [],
        ...extra,
    };
}

describe('buildSchedule', () => {
    it('distances and ETAs along the equator', () => {
        const s = buildSchedule(equatorVoyage());
        expect(s.waypoints[1].legNm).toBeCloseTo(DEG_EQ_NM, 6);
        expect(s.totalNm).toBeCloseTo(2 * DEG_EQ_NM, 6);
        expect(s.waypoints[1].eta).toBeCloseTo(ETD + (DEG_EQ_NM / 10) * H, -1);
        expect(s.eta).toBeCloseTo(ETD + ((2 * DEG_EQ_NM) / 10) * H, -1);
        expect(s.waypoints[0].eta).toBeNull();
        expect(s.waypoints[2].etd).toBeNull();
    });
    it('per-leg speed and stay at an intermediate waypoint', () => {
        const v = equatorVoyage();
        v.waypoints[1] = { ...v.waypoints[1], speedKn: 20, stayHours: 5 };
        const s = buildSchedule(v);
        const eta1 = ETD + (DEG_EQ_NM / 10) * H;
        expect(s.waypoints[1].eta).toBeCloseTo(eta1, -1);
        expect(s.waypoints[1].etd).toBeCloseTo(eta1 + 5 * H, -1);
        expect(s.eta).toBeCloseTo(eta1 + 5 * H + (DEG_EQ_NM / 20) * H, -1);
        const p = positionAt(v, eta1 + 2 * H);
        expect(p.status).toBe('in port');
        expect(p.lon).toBeCloseTo(1, 9);
        expect(p.speedKn).toBe(0);
        expect(p.nextWaypoint).toBe(1);
    });
    it('GC leg differs from RL on a long east-west leg', () => {
        const v: Voyage = {
            etd: ETD,
            defaultSpeedKn: 12,
            waypoints: [
                { lat: 40, lon: -70, leg: 'GC' },
                { lat: 50, lon: -5 },
            ],
            reports: [],
        };
        const gc = buildSchedule(v).totalNm;
        const rl = buildSchedule({ ...v, waypoints: [{ ...v.waypoints[0], leg: 'RL' }, v.waypoints[1]] }).totalNm;
        expect(gc).toBeLessThan(rl);
    });
});

describe('positionAt', () => {
    const v = equatorVoyage();
    const t = buildTrack(v);
    it('before departure: at the first waypoint', () => {
        const p = positionAt(t, ETD - H);
        expect(p.status).toBe('before departure');
        expect(p.lat).toBe(0);
        expect(p.lon).toBe(0);
    });
    it('under way: halfway along the first leg', () => {
        const p = positionAt(t, ETD + (DEG_EQ_NM / 20) * H);
        expect(p.status).toBe('under way');
        expect(p.lon).toBeCloseTo(0.5, 6);
        expect(p.course).toBeCloseTo(90, 6);
        expect(p.speedKn).toBe(10);
        expect(p.distRunNm).toBeCloseTo(DEG_EQ_NM / 2, 6);
        expect(p.distToGoNm).toBeCloseTo(1.5 * DEG_EQ_NM, 6);
        expect(p.legIndex).toBe(0);
        expect(p.nextWaypoint).toBe(1);
    });
    it('after ETA: at the last waypoint', () => {
        const p = positionAt(t, t.end + H);
        expect(p.status).toBe('arrived');
        expect(p.lon).toBe(2);
        expect(p.distToGoNm).toBe(0);
    });
    it('across the antimeridian', () => {
        const av: Voyage = { etd: ETD, defaultSpeedKn: 10, waypoints: [{ lat: 10, lon: 179 }, { lat: 10, lon: -179 }], reports: [] };
        const at = buildTrack(av);
        expect(at.totalNm).toBeCloseTo(rhumbInverse({ lat: 10, lon: 179 }, { lat: 10, lon: -179 }).distanceNm, 9);
        expect(at.totalNm).toBeLessThan(130);
        const p = positionAt(at, (at.start + at.end) / 2);
        expect(Math.abs(p.lon)).toBeGreaterThan(179.99);
        expect(p.course).toBeCloseTo(90, 6);
        const lines = trackLines(av);
        expect(lines.plan.length).toBe(2);
        expect(lines.plan[1].lon).toBeCloseTo(181, 9); // unwrapped: continuous across 180
    });
    it('is fast with 1000 waypoints', () => {
        const wps = Array.from({ length: 1000 }, (_, i) => ({ lat: 10 + Math.sin(i / 50), lon: -60 + i * 0.1 }));
        const big: Voyage = { etd: ETD, defaultSpeedKn: 14, waypoints: wps, reports: [] };
        const t0 = performance.now();
        const bt = buildTrack(big);
        for (let i = 0; i < 10000; i++) {
            positionAt(bt, bt.start + ((bt.end - bt.start) * i) / 10000);
        }
        expect(performance.now() - t0).toBeLessThan(1500);
        expect(bt.segments.length).toBe(999);
    });
});

describe('position reports', () => {
    it('actual track before the latest report, prediction after it', () => {
        const report = { time: ETD + 3 * H, lat: 0.1, lon: 0.4, speedKn: 15 };
        const v = equatorVoyage({ reports: [report] });
        const t = buildTrack(v);
        expect(t.lastReport).toEqual(report);
        expect(t.nextWaypoint).toBe(1);
        // At the report time the ship is at the reported position
        const atReport = positionAt(t, report.time);
        expect(atReport.lat).toBeCloseTo(0.1, 6);
        expect(atReport.lon).toBeCloseTo(0.4, 6);
        // Before the report: on the actual track, speed made good
        const actualNm = rhumbInverse({ lat: 0, lon: 0 }, { lat: 0.1, lon: 0.4 }).distanceNm;
        const mid = positionAt(t, ETD + 1.5 * H);
        expect(mid.actual).toBe(true);
        expect(mid.speedKn).toBeCloseTo(actualNm / 3, 6);
        // After: report speed applies to all remaining legs
        const toB = rhumbInverse({ lat: 0.1, lon: 0.4 }, { lat: 0, lon: 1 }).distanceNm;
        expect(t.waypoints[1].eta).toBeCloseTo(report.time + (toB / 15) * H, -1);
        expect(t.end).toBeCloseTo(report.time + ((toB + DEG_EQ_NM) / 15) * H, -1);
        expect(t.totalNm).toBeCloseTo(actualNm + toB + DEG_EQ_NM, 6);
        const lines = trackLines(v);
        expect(lines.actual.length).toBe(2);
        expect(lines.predicted.length).toBe(3);
        expect(lines.plan.length).toBe(3);
    });
    it('automatic next waypoint after passing B, and the manual override', () => {
        const report = { time: ETD + 8 * H, lat: 0.02, lon: 1.3 };
        const v = equatorVoyage({ reports: [report] });
        expect(buildTrack(v).nextWaypoint).toBe(2);
        expect(buildTrack(v).waypoints[1].passed).toBe(true);
        const manual = buildTrack({ ...v, nextWaypoint: 1 });
        expect(manual.nextWaypoint).toBe(1);
        expect(manual.autoNextWaypoint).toBe(2);
        expect(manual.waypoints[1].passed).toBe(false);
    });
    it('multiple reports sorted by time; reports before ETD ignored', () => {
        const v = equatorVoyage({
            reports: [
                { time: ETD + 6 * H, lat: 0, lon: 0.8 },
                { time: ETD - H, lat: 0, lon: 0 },
                { time: ETD + 3 * H, lat: 0, lon: 0.4 },
            ],
        });
        const t = buildTrack(v);
        expect(t.warnings.length).toBe(1);
        expect(t.lastReport!.lon).toBe(0.8);
        expect(t.segments.filter(s => s.actual).length).toBe(2);
        expect(autoNextWaypoint(v, { lat: 0, lon: 0.8 })).toBe(1);
    });
});

describe('sampleVoyage', () => {
    it('rows on a UTC grid, optional waypoint rows', () => {
        const v = equatorVoyage();
        const rows = sampleVoyage(v, 6);
        expect(rows[0].time).toBe(ETD); // 06:00 UTC is on the 6 h grid
        expect(rows.every(r => new Date(r.time).getUTCHours() % 6 === 0)).toBe(true);
        const withWp = sampleVoyage(v, 6, { includeWaypoints: true });
        expect(withWp.some(r => r.waypointIndex === 1)).toBe(true);
        expect(withWp.length).toBe(rows.length + 2);
    });
});

describe('past track follows the plan', () => {
    // L-shaped plan: A(0,0) → B(0,2E) along the equator → C(2N,2E) along a meridian → D(2N,4E) along a parallel
    const A2B = 2 * DEG_EQ_NM;
    const B2C = meridianArc(2) / 1852;
    // One degree of longitude on the parallel 2°N (WGS84): (π/180)·a·cosφ / √(1 − e²·sin²φ)
    const E2 = 0.00669437999014;
    const phi = (2 * Math.PI) / 180;
    const DEG_2N_NM = ((Math.PI / 180) * 6378137 * Math.cos(phi)) / Math.sqrt(1 - E2 * Math.sin(phi) ** 2) / 1852;
    function lVoyage(extra: Partial<Voyage> = {}, stayC = 0): Voyage {
        return {
            etd: ETD,
            defaultSpeedKn: 10,
            waypoints: [
                { lat: 0, lon: 0, name: 'A' },
                { lat: 0, lon: 2, name: 'B' },
                { lat: 2, lon: 2, name: 'C', ...(stayC ? { stayHours: stayC } : {}) },
                { lat: 2, lon: 4, name: 'D' },
            ],
            reports: [],
            ...extra,
        };
    }

    it('report on leg C→D: A → B → C → report, distance run along that path', () => {
        const rep = { time: ETD + 30 * H, lat: 2, lon: 3 };
        const v = lVoyage({ reports: [rep] });
        const t = buildTrack(v);
        expect(t.nextWaypoint).toBe(3);
        const actual = t.segments.filter(s => s.actual);
        expect(actual.map(s => [s.geom!.to.lat, s.geom!.to.lon])).toEqual([
            [0, 2],
            [2, 2],
            [2, 3],
        ]);
        const pathNm = A2B + B2C + DEG_2N_NM;
        const atRep = positionAt(t, rep.time);
        expect(atRep.distRunNm).toBeCloseTo(pathNm, 6);
        expect(atRep.lat).toBeCloseTo(2, 9);
        expect(atRep.lon).toBeCloseTo(3, 9);
        // Half the elapsed time: half the path length, on B→C (not on the straight A→report line)
        const mid = positionAt(t, ETD + 15 * H);
        expect(mid.actual).toBe(true);
        expect(mid.distRunNm).toBeCloseTo(pathNm / 2, 6);
        expect(mid.lon).toBeCloseTo(2, 9);
        expect(mid.lat).toBeCloseTo(((pathNm / 2 - A2B) / B2C) * 2, 2);
        expect(mid.speedKn).toBeCloseTo(pathNm / 30, 9);
        expect(mid.nextWaypoint).toBe(2);
        // Passed waypoints: cumulative distance along the past track
        expect(t.waypoints[2].cumNm).toBeCloseTo(A2B + B2C, 6);
        // Distance to go unchanged: from the report to D
        expect(t.totalNm - atRep.distRunNm).toBeCloseTo(DEG_2N_NM, 6);
        // Map line: the actual line has the vertices A, B, C, report
        const lines = trackLines(v);
        expect(lines.actual.length).toBe(4);
        expect(lines.actual[2]).toEqual({ lat: 2, lon: 2 });
    });

    it('leg types of the pieces follow the plan legs they lie on', () => {
        const v = lVoyage({ reports: [{ time: ETD + 30 * H, lat: 2, lon: 3 }] });
        v.waypoints[1] = { ...v.waypoints[1], leg: 'GC' };
        v.waypoints[2] = { ...v.waypoints[2], leg: 'GC' };
        const types = buildTrack(v)
            .segments.filter(s => s.kind === 'sail')
            .map(s => [s.actual, s.geom!.type]);
        expect(types).toEqual([
            [true, 'RL'], // A → B (leg A–B)
            [true, 'GC'], // B → C (leg B–C)
            [true, 'GC'], // C → report (on leg C–D)
            [false, 'GC'], // report → D (replaces leg C–D)
        ]);
    });

    it('planned stay at a passed waypoint is kept when the time allows it', () => {
        const pathNm = A2B + B2C + DEG_2N_NM;
        const v = lVoyage({ reports: [{ time: ETD + 35 * H, lat: 2, lon: 3 }] }, 5);
        const t = buildTrack(v);
        const stay = t.segments.find(s => s.kind === 'stay')!;
        expect(stay.actual).toBe(true);
        expect(stay.t1 - stay.t0).toBe(5 * H);
        const speed = pathNm / 30; // 35 h − 5 h stay
        expect(t.segments[0].speedKn).toBeCloseTo(speed, 9);
        const inPort = positionAt(t, ETD + ((A2B + B2C) / speed) * H + 2 * H);
        expect(inPort.status).toBe('in port');
        expect(inPort.actual).toBe(true);
        expect(inPort.distRunNm).toBeCloseTo(A2B + B2C, 6);
    });

    it('planned stay is dropped when keeping it needs an implausible speed', () => {
        const pathNm = A2B + B2C + DEG_2N_NM;
        // 22 h − 5 h = 17 h → 17.6 kn > 1.5 × 10 kn: stay dropped, uniform speed over 22 h
        const t = buildTrack(lVoyage({ reports: [{ time: ETD + 22 * H, lat: 2, lon: 3 }] }, 5));
        expect(t.segments.filter(s => s.actual && s.kind === 'stay').length).toBe(0);
        expect(t.segments[0].speedKn).toBeCloseTo(pathNm / 22, 9);
        // elapsed shorter than the stays: dropped as well
        const t2 = buildTrack(lVoyage({ reports: [{ time: ETD + 4 * H, lat: 2, lon: 3 }] }, 5));
        expect(t2.segments.filter(s => s.actual && s.kind === 'stay').length).toBe(0);
        expect(positionAt(t2, ETD + 4 * H).distRunNm).toBeCloseTo(pathNm, 6);
    });

    it('two reports: the second piece starts at the first report and continues from its next waypoint', () => {
        const r1 = { time: ETD + 18 * H, lat: 1, lon: 2 };
        const r2 = { time: ETD + 30 * H, lat: 2, lon: 3 };
        const t = buildTrack(lVoyage({ reports: [r2, r1] }));
        const actual = t.segments.filter(s => s.actual);
        expect(actual.map(s => [s.geom!.to.lat, s.geom!.to.lon])).toEqual([
            [0, 2],
            [1, 2],
            [2, 2],
            [2, 3],
        ]);
        expect(positionAt(t, r1.time).distRunNm).toBeCloseTo(A2B + meridianArc(1) / 1852, 6);
        expect(positionAt(t, r2.time).distRunNm).toBeCloseTo(A2B + B2C + DEG_2N_NM, 6);
        expect(t.warnings).toEqual([]);
    });

    it('two reports on the same leg: report → report directly', () => {
        const t = buildTrack(
            lVoyage({
                reports: [
                    { time: ETD + 26 * H, lat: 2, lon: 2.5 },
                    { time: ETD + 30 * H, lat: 2, lon: 3 },
                ],
            }),
        );
        const actual = t.segments.filter(s => s.actual);
        expect(actual.length).toBe(4); // A→B, B→C, C→R1, R1→R2
        expect(actual[3].geom!.distanceNm).toBeCloseTo(DEG_2N_NM / 2, 4);
        expect(actual[3].speedKn).toBeCloseTo(DEG_2N_NM / 2 / 4, 4);
    });

    it('report exactly at a waypoint', () => {
        const t = buildTrack(lVoyage({ reports: [{ time: ETD + 24 * H, lat: 2, lon: 2 }] }));
        expect(t.nextWaypoint).toBe(3);
        expect(t.waypoints[2].passed).toBe(true);
        expect(t.segments.filter(s => s.actual).length).toBe(2); // A→B, B→C (no zero-length piece)
        const p = positionAt(t, ETD + 24 * H);
        expect(p.lat).toBeCloseTo(2, 9);
        expect(p.lon).toBeCloseTo(2, 9);
        expect(p.distRunNm).toBeCloseTo(A2B + B2C, 6);
    });

    it('report far off the route still follows the passed waypoints (no snapping)', () => {
        const t = buildTrack(lVoyage({ reports: [{ time: ETD + 40 * H, lat: 5, lon: 3 }] }));
        const actual = t.segments.filter(s => s.actual);
        expect(actual.map(s => [s.geom!.to.lat, s.geom!.to.lon])).toEqual([
            [0, 2],
            [2, 2],
            [5, 3],
        ]);
    });

    it('a report behind the previous one: next waypoint clamped, with a warning', () => {
        const t = buildTrack(
            lVoyage({
                reports: [
                    { time: ETD + 30 * H, lat: 2, lon: 3 },
                    { time: ETD + 36 * H, lat: 0, lon: 1 },
                ],
            }),
        );
        expect(t.nextWaypoint).toBe(3);
        expect(t.waypoints[2].passed).toBe(true);
        expect(t.warnings.length).toBe(1);
        expect(t.warnings[0]).toContain('behind');
        const actual = t.segments.filter(s => s.actual);
        expect(actual.length).toBe(4); // A→B, B→C, C→R1, R1→R2 directly
        expect(actual[3].geom!.to).toEqual({ lat: 0, lon: 1 });
        // the manual override for the latest report still wins
        const manual = buildTrack({ ...lVoyage({ reports: [{ time: ETD + 30 * H, lat: 2, lon: 3 }] }), nextWaypoint: 2 });
        expect(manual.nextWaypoint).toBe(2);
        expect(manual.segments.filter(s => s.actual).map(s => s.geom!.to.lon)).toEqual([2, 3]);
    });

    it('across the antimeridian', () => {
        const v: Voyage = {
            etd: ETD,
            defaultSpeedKn: 10,
            waypoints: [
                { lat: 0, lon: 178 },
                { lat: 0, lon: -179 },
                { lat: 2, lon: -179 },
                { lat: 2, lon: -177 },
            ],
            reports: [{ time: ETD + 40 * H, lat: 2, lon: -178 }],
        };
        const t = buildTrack(v);
        expect(t.nextWaypoint).toBe(3);
        expect(positionAt(t, ETD + 40 * H).distRunNm).toBeCloseTo(3 * DEG_EQ_NM + B2C + DEG_2N_NM, 6);
        const lines = trackLines(v);
        expect(lines.actual.map(p => p.lon)).toEqual([178, 181, 181, 182].map(x => expect.closeTo(x, 9)));
    });

    it('is fast with 1000 waypoints and several reports', () => {
        const wps = Array.from({ length: 1000 }, (_, i) => ({ lat: 10 + Math.sin(i / 50), lon: -60 + i * 0.1, ...(i % 97 === 5 ? { stayHours: 2 } : {}) }));
        const plan = buildTrack({ etd: ETD, defaultSpeedKn: 14, waypoints: wps, reports: [] });
        const reports = [150, 300, 450, 600, 750].map(i => {
            const w = plan.waypoints[i];
            return { time: (w.eta as number) + 1800_000, lat: w.lat + 0.01, lon: w.lon + 0.03 };
        });
        const big: Voyage = { etd: ETD, defaultSpeedKn: 14, waypoints: wps, reports };
        const t0 = performance.now();
        const bt = buildTrack(big);
        for (let i = 0; i < 10000; i++) {
            positionAt(bt, bt.start + ((bt.end - bt.start) * i) / 10000);
        }
        trackLines(big);
        expect(performance.now() - t0).toBeLessThan(1500);
        expect(bt.nextWaypoint).toBe(751);
        expect(bt.warnings).toEqual([]);
        // the past track passes every waypoint up to the latest report
        expect(bt.segments.filter(s => s.actual && s.kind === 'sail').length).toBe(750 + 5);
        // distance run is monotonic in time
        let last = -1;
        for (let i = 0; i <= 1000; i++) {
            const d = positionAt(bt, bt.start + ((bt.end - bt.start) * i) / 1000).distRunNm;
            expect(d).toBeGreaterThanOrEqual(last - 1e-9);
            last = d;
        }
    });
});
