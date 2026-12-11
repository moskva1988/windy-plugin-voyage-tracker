/**
 * Weather deviation: geometry and timing against hand-checkable numbers (legs along the equator,
 * a parallel and a meridian), common-timestamp sampling, heaving-to, rejoin choice, Apply/Undo,
 * a later position report, exchange / link round trips, export scopes, the antimeridian.
 *
 * Reference values (independent of src/core/geo.ts rhumb code):
 * - 1° of longitude on the equator = 2πa/360 = 60.10771 NM (a = 6378137 m).
 * - 1° of longitude on the parallel φ = N(φ)·cosφ·π/180, N = a/√(1−e²sin²φ).
 * - Meridian arc 0°→1° from GeographicLib's geodesic (a geodesic along a meridian is the meridian).
 */
import { describe, expect, it } from 'vitest';
import {
    applyDeviation,
    autoRejoinIndex,
    bothTimes,
    buildDeviationVoyage,
    compareDeviation,
    deviationExportVoyage,
    discardDeviation,
    reanchorDeviation,
    resolveDeviation,
    sampleBoth,
    startDeviation,
} from '../src/core/deviation';
import { decodeVoyageToken, encodeVoyageTokenPlain } from '../src/core/deeplink';
import { fromExchange, toExchange } from '../src/core/exchange';
import { gcInverse } from '../src/core/geo';
import { importText } from '../src/core/import/detect';
import { toRtz } from '../src/core/import/export';
import { buildTrack, positionAt } from '../src/core/track';
import type { Voyage } from '../src/core/voyage';

const H = 3600_000;
const ETD = Date.UTC(2026, 11, 12, 0, 0, 0);
const A = 6378137;
const F = 1 / 298.257223563;
const E2 = F * (2 - F);
const DEG_EQ_NM = (2 * Math.PI * A) / 360 / 1852;
const parallelDegNm = (latDeg: number) => {
    const phi = (latDeg * Math.PI) / 180;
    return ((A / Math.sqrt(1 - E2 * Math.sin(phi) ** 2)) * Math.cos(phi) * Math.PI) / 180 / 1852;
};
const MERIDIAN_1DEG_NM = gcInverse({ lat: 0, lon: 1 }, { lat: 1, lon: 1 }).distanceNm;

/** A(0,0) → B(0,4) → C(0,8) at 10 kn. */
function plan(extra: Partial<Voyage> = {}): Voyage {
    return {
        name: 'Test',
        etd: ETD,
        defaultSpeedKn: 10,
        waypoints: [
            { lat: 0, lon: 0, name: 'A' },
            { lat: 0, lon: 4, name: 'B' },
            { lat: 0, lon: 8, name: 'C' },
        ],
        reports: [],
        ...extra,
    };
}

/** Departure at lon 1 on the equator (t = ETD + 6.010771 h), north 1°, east 3°, south 1° to B. */
const T_DEP = ETD + (DEG_EQ_NM / 10) * H;
function withDeviation(extra: Partial<Voyage> = {}): Voyage {
    return plan({
        deviation: {
            departure: { kind: 'time', time: T_DEP },
            firstLegSpeedKn: 12,
            points: [
                { lat: 1, lon: 1, speedKn: 15, stayHours: 5 },
                { lat: 1, lon: 4, speedKn: 10, name: 'NORTH' },
            ],
            rejoin: 1,
        },
        ...extra,
    });
}

describe('deviation geometry and timing', () => {
    it('distances, ETAs, extra NM and delay against hand values', () => {
        const v = withDeviation();
        const c = compareDeviation(v)!;
        expect(c.departure.lat).toBeCloseTo(0, 9);
        expect(c.departure.lon).toBeCloseTo(1, 7);
        expect(c.departure.atWaypoint).toBeNull();
        expect(c.departure.next).toBe(1);
        expect(c.rejoin).toBe(1);

        const devNm = 2 * MERIDIAN_1DEG_NM + 3 * parallelDegNm(1);
        expect(c.dev.toRejoinNm).toBeCloseTo(devNm, 4);
        expect(c.plan.toRejoinNm).toBeCloseTo(3 * DEG_EQ_NM, 4);
        expect(c.extraNmRejoin).toBeCloseTo(devNm - 3 * DEG_EQ_NM, 4);
        expect(c.extraNmDestination).toBeCloseTo(devNm - 3 * DEG_EQ_NM, 4);

        const devHours = MERIDIAN_1DEG_NM / 12 + 5 + (3 * parallelDegNm(1)) / 15 + MERIDIAN_1DEG_NM / 10;
        expect(c.dev.etaRejoin).toBeCloseTo(T_DEP + devHours * H, -2);
        expect(c.plan.etaRejoin).toBeCloseTo(ETD + ((4 * DEG_EQ_NM) / 10) * H, -2);
        expect(c.delayRejoinHours).toBeCloseTo(devHours - (3 * DEG_EQ_NM) / 10, 5);
        // after the rejoin the plan continues unchanged: same delay at the destination
        expect(c.delayDestinationHours).toBeCloseTo(c.delayRejoinHours, 5);

        // leg table: courses 000 / 090 / 180, speeds 12 / 15 / 10, stay 5 h at the first point
        expect(c.legs.map(l => Math.round(l.course))).toEqual([0, 90, 180]);
        expect(c.legs.map(l => l.speedKn)).toEqual([12, 15, 10]);
        expect(c.legs.map(l => l.stayHours)).toEqual([5, 0, 0]);
        expect(c.legs.map(l => [l.from, l.to])).toEqual([
            ['DEV START', 'DEV1'],
            ['DEV1', 'NORTH'],
            ['NORTH', 'B'],
        ]);
        expect(c.legs[1].etd! - c.legs[0].eta!).toBeCloseTo(5 * H, -1);
        expect(c.planLegs).toHaveLength(1);
        expect(c.planLegs[0].distanceNm).toBeCloseTo(3 * DEG_EQ_NM, 4);
    });

    it('defaults: deviation speed = plan speed at departure; first leg speed = deviation default', () => {
        const v = plan({ deviation: { departure: { kind: 'time', time: T_DEP }, points: [{ lat: 1, lon: 2 }], rejoin: null } });
        v.waypoints[0].speedKn = 8;
        const r = resolveDeviation(v);
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        // plan leg A→B at 8 kn: the departure is reached later, the plan speed there is 8 kn
        expect(r.value.defaultSpeedKn).toBe(8);
        expect(r.value.voyage.waypoints[0].speedKn).toBe(8);
        expect(r.value.voyage.waypoints[1].speedKn).toBe(8);
        // after the rejoin: plan speeds (B → C at the voyage default 10 kn)
        expect(r.value.voyage.waypoints[2].name).toBe('B');
        expect(r.value.voyage.waypoints[2].speedKn).toBe(10);
    });

    it('departure at a plan waypoint uses its ETD (after its stay)', () => {
        const v = plan();
        v.waypoints[1].stayHours = 6;
        v.deviation = { departure: { kind: 'waypoint', index: 1 }, points: [{ lat: 1, lon: 6 }], rejoin: 2 };
        const c = compareDeviation(v)!;
        expect(c.departure.atWaypoint).toBe(1);
        expect(c.departure.time).toBeCloseTo(ETD + ((4 * DEG_EQ_NM) / 10 + 6) * H, -2);
        expect(c.legs[0].from).toBe('B');
    });

    it('buildDeviationVoyage gives an ordinary voyage for buildTrack / positionAt', () => {
        const dv = buildDeviationVoyage(withDeviation());
        expect(dv.etd).toBe(T_DEP);
        expect(dv.waypoints.map(w => w.name)).toEqual(['DEV START', 'DEV1', 'NORTH', 'B', 'C']);
        const t = buildTrack(dv);
        // heaving-to at DEV1: stationary for 5 h
        const arr = T_DEP + (MERIDIAN_1DEG_NM / 12) * H;
        const p1 = positionAt(t, arr + 1 * H);
        const p2 = positionAt(t, arr + 4 * H);
        expect(p1.status).toBe('in port');
        expect([p1.lat, p1.lon]).toEqual([p2.lat, p2.lon]);
        expect(p1.lat).toBeCloseTo(1, 9);
    });
});

describe('sampleBoth', () => {
    it('same timestamps for both ships, departure → later arrival at the rejoin', () => {
        const v = withDeviation();
        const rows = sampleBoth(v, 6);
        const c = compareDeviation(v)!;
        expect(rows[0].time).toBe(T_DEP);
        expect(rows[0].separationNm).toBeCloseTo(0, 6);
        expect(rows[rows.length - 1].time).toBe(Math.max(c.dev.etaRejoin, c.plan.etaRejoin));
        // inner rows on the 6-hour UTC grid
        for (const r of rows.slice(1, -1)) {
            expect(r.time % (6 * H)).toBe(0);
        }
        rows.forEach((r, i) => expect(r.n).toBe(i + 1));
        // independent: plan ship position at each time from the plan track alone
        const planTrack = buildTrack(plan());
        for (const r of rows) {
            const p = positionAt(planTrack, r.time);
            expect(r.plan.lon).toBeCloseTo(p.lon, 9);
            expect(r.separationNm).toBeCloseTo(gcInverse(r.plan, r.dev).distanceNm, 9);
        }
        const toDest = sampleBoth(v, 6, { toDestination: true });
        expect(toDest[toDest.length - 1].time).toBe(Math.max(c.dev.etaDestination, c.plan.etaDestination));
    });
    it('bothTimes: start, grid, end; no duplicates', () => {
        const t0 = Date.UTC(2027, 0, 1, 1, 0);
        expect(bothTimes(t0, t0 + 13 * H, 6)).toEqual([t0, t0 + 5 * H, t0 + 11 * H, t0 + 13 * H]);
        const g = Date.UTC(2027, 0, 1, 6, 0);
        expect(bothTimes(g, g + 12 * H, 6)).toEqual([g, g + 6 * H, g + 12 * H]);
    });
});

describe('rejoin selection', () => {
    it('automatic: end of the closest plan leg ahead of the last point', () => {
        const v = plan();
        expect(autoRejoinIndex(v, { lat: 1, lon: 2 }, 1)).toBe(1);
        expect(autoRejoinIndex(v, { lat: 1, lon: 5 }, 1)).toBe(2);
        // never behind the departure
        expect(autoRejoinIndex(v, { lat: 1, lon: 2 }, 2)).toBe(2);
    });
    it('automatic: skips a waypoint that would mean turning back (> 90°)', () => {
        // plan turns north at B: A(0,0) → B(0,4) → C(4,4)
        const v = plan();
        v.waypoints[2] = { lat: 4, lon: 4, name: 'C' };
        // closest leg A→B (t = 0.625) → B, but the course to B (≈108°) is > 90° off B→C (000°) → C
        expect(autoRejoinIndex(v, { lat: 0.5, lon: 2.5 }, 1)).toBe(2);
        // the same point with the plan going on east: B is fine
        expect(autoRejoinIndex(plan(), { lat: 0.5, lon: 2.5 }, 1)).toBe(1);
    });
    it('manual override, and a manual rejoin behind the departure falls back to automatic', () => {
        const v = withDeviation();
        v.deviation!.rejoin = 2;
        expect(compareDeviation(v)!.rejoin).toBe(2);
        v.deviation!.rejoin = 0;
        const c = compareDeviation(v)!;
        expect(c.rejoin).toBe(c.autoRejoin);
        expect(c.warnings.join(' ')).toMatch(/not ahead/);
    });
});

describe('apply / undo / discard', () => {
    it('after Apply the plan ETA equals the deviation ETA; Undo restores', () => {
        const v = withDeviation();
        const devEnd = buildTrack(buildDeviationVoyage(v)).end;
        const r = applyDeviation(v);
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        expect(r.voyage.deviation).toBeUndefined();
        expect(r.voyage.waypoints.map(w => w.name)).toEqual(['A', 'DEV START', 'DEV1', 'NORTH', 'B', 'C']);
        expect(Math.abs(buildTrack(r.voyage).end - devEnd)).toBeLessThan(1000);
        expect(r.previous).toBe(v);
        expect(buildTrack(r.previous).end).toBe(buildTrack(plan()).end);
    });
    it('with a position report and a report speed', () => {
        const rep = { time: ETD + 3 * H, lat: 0.05, lon: 0.5, speedKn: 11 };
        const v = withDeviation({ reports: [rep] });
        v.deviation!.departure = { kind: 'time', time: ETD + 8 * H };
        const devEnd = buildTrack(buildDeviationVoyage(v)).end;
        const planEnd = buildTrack(v).end;
        const r = applyDeviation(v);
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        expect(Math.abs(buildTrack(r.voyage).end - devEnd)).toBeLessThan(1000);
        // the report speed was written into the plan legs; the report keeps time and position
        expect(r.voyage.reports).toEqual([{ time: rep.time, lat: rep.lat, lon: rep.lon }]);
        expect(r.voyage.waypoints[r.voyage.waypoints.length - 2].speedKn).toBe(11);
        expect(planEnd).not.toBe(devEnd);
    });
    it('leaving in the middle of a stay shortens the stay', () => {
        const v = plan();
        v.waypoints[1].stayHours = 10;
        const arrB = ETD + ((4 * DEG_EQ_NM) / 10) * H;
        v.deviation = { departure: { kind: 'time', time: arrB + 4 * H }, points: [{ lat: 1, lon: 6 }], rejoin: 2 };
        const c = compareDeviation(v)!;
        expect(c.departure.atWaypoint).toBe(1);
        const devEnd = buildTrack(buildDeviationVoyage(v)).end;
        const r = applyDeviation(v);
        if (!r.ok) throw new Error(r.error);
        expect(r.voyage.waypoints[1].stayHours).toBeCloseTo(4, 6);
        expect(Math.abs(buildTrack(r.voyage).end - devEnd)).toBeLessThan(1000);
    });
    it('discard removes the deviation', () => {
        expect(discardDeviation(withDeviation()).deviation).toBeUndefined();
    });
});

describe('a position report later than the departure', () => {
    it('keeps the deviation, flags it, refuses Apply, and re-anchors', () => {
        const v = withDeviation();
        // ship followed the deviation: report 1 h after arriving at DEV1 (heaving-to)
        const arr = T_DEP + (MERIDIAN_1DEG_NM / 12) * H;
        v.reports = [{ time: arr + 1 * H, lat: 1, lon: 1 }];
        const r = resolveDeviation(v);
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        expect(r.value.departure.stale).toBe(true);
        expect(r.value.warnings.join(' ')).toMatch(/Re-anchor/);
        expect(applyDeviation(v).ok).toBe(false);
        const re = reanchorDeviation(v);
        expect(re.deviation!.departure).toEqual({ kind: 'time', time: arr + 1 * H });
        // DEV1 is where the ship is: it is passed, NORTH stays
        expect(re.deviation!.points.map(p => p.name)).toEqual(['NORTH']);
        const r2 = resolveDeviation(re);
        expect(r2.ok && r2.value.departure.stale).toBe(false);
    });
    it('startDeviation never departs before the latest report', () => {
        const v = plan({ reports: [{ time: ETD + 10 * H, lat: 0, lon: 1 }] });
        expect(startDeviation(v, ETD + 2 * H).departure).toEqual({ kind: 'time', time: ETD + 10 * H });
    });
});

describe('exchange, link and export', () => {
    it('exchange JSON round trip keeps the deviation; old readers ignore it', () => {
        const v = withDeviation();
        const ex = toExchange(v);
        expect(ex.deviation?.points).toHaveLength(2);
        const back = fromExchange(JSON.parse(JSON.stringify(ex)));
        expect(back.ok).toBe(true);
        if (!back.ok) return;
        expect(back.voyage.deviation).toEqual({ ...v.deviation, departure: { kind: 'time', time: Math.floor(T_DEP) } });
        // invalid deviation → warning, voyage still loads
        const bad = fromExchange({ ...ex, deviation: { departure: {}, points: [] } });
        expect(bad.ok && bad.voyage.deviation === undefined && bad.warnings[0]).toMatch(/deviation/);
    });
    it('voyage link round trip keeps the deviation', async () => {
        const v = withDeviation();
        const r = await decodeVoyageToken(encodeVoyageTokenPlain(v));
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        // link times are whole seconds
        expect(r.voyage.deviation).toEqual({ ...v.deviation, departure: { kind: 'time', time: Math.round(T_DEP / 1000) * 1000 } });
    });
    it('export: the whole route, departure on a leg → DEV START inserted; RTZ round trip', () => {
        const v = withDeviation();
        const ex = deviationExportVoyage(v)!;
        expect(ex.name).toBe('Test DEV 2026-12-12');
        expect(ex.etd).toBe(ETD);
        expect(ex.reports).toEqual([]);
        expect(ex.deviation).toBeUndefined();
        expect(ex.waypoints.map(w => w.name)).toEqual(['A', 'DEV START', 'DEV1', 'NORTH', 'B', 'C']);
        // the schedule from the voyage ETD gives the deviation ETA at the destination
        expect(buildTrack(ex).end).toBeCloseTo(compareDeviation(v)!.dev.etaDestination, -1);
        const rt = importText(toRtz(ex));
        expect(rt.format).toBe('RTZ 1.1');
        expect(rt.routes[0].name).toBe('Test DEV 2026-12-12');
        expect(rt.routes[0].etd).toBe(ETD);
        const w = rt.routes[0].waypoints;
        expect(w.map(x => x.name)).toEqual(['A', 'DEV START', 'DEV1', 'NORTH', 'B', 'C']);
        expect(w.map(x => x.speedKn)).toEqual([10, 12, 15, 10, 10, undefined]);
        expect(w[2].stayHours).toBe(5);
        expect(w[1].lon).toBeCloseTo(1, 6);
    });
    it('export: departure at a plan waypoint is not duplicated', () => {
        const v = plan();
        v.deviation = { departure: { kind: 'waypoint', index: 1 }, firstLeg: 'GC', points: [{ lat: 1, lon: 6, name: 'N1' }], rejoin: 2 };
        const ex = deviationExportVoyage(v)!;
        expect(ex.waypoints.map(w => w.name)).toEqual(['A', 'B', 'N1', 'C']);
        expect(ex.waypoints[1].leg).toBe('GC');
        const w = importText(toRtz(ex)).routes[0].waypoints;
        expect(w.map(x => x.name)).toEqual(['A', 'B', 'N1', 'C']);
        expect(w[1].leg).toBe('GC');
        expect(buildTrack(ex).end).toBeCloseTo(compareDeviation(v)!.dev.etaDestination, -1);
    });
});

describe('antimeridian', () => {
    it('deviation across 180°: exact parallel / meridian distances', () => {
        const v: Voyage = {
            name: 'Dateline',
            etd: ETD,
            defaultSpeedKn: 10,
            waypoints: [
                { lat: 0, lon: 178 },
                { lat: 0, lon: -178 },
            ],
            reports: [],
            deviation: {
                departure: { kind: 'waypoint', index: 0 },
                points: [
                    { lat: 1, lon: 178 },
                    { lat: 1, lon: -178 },
                ],
                rejoin: 1,
            },
        };
        const c = compareDeviation(v)!;
        expect(c.plan.toRejoinNm).toBeCloseTo(4 * DEG_EQ_NM, 4);
        expect(c.dev.toRejoinNm).toBeCloseTo(2 * MERIDIAN_1DEG_NM + 4 * parallelDegNm(1), 4);
        expect(c.legs.map(l => Math.round(l.course))).toEqual([0, 90, 180]);
        const mid = sampleBoth(v, 1).find(r => r.dev.lat > 0.99 && r.dev.status === 'under way' && Math.abs(r.dev.lon) > 179.5)!;
        expect(mid).toBeTruthy();
    });
});
