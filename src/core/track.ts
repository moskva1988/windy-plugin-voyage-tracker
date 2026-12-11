/**
 * Schedule engine: turns a voyage (plan + position reports) into a timed track made of
 * segments with precomputed cumulative times and distances, so `positionAt` is a binary
 * search plus one point evaluation, independent of the number of waypoints.
 *
 * Rules
 * - ETD is the departure from the first waypoint. Each leg i (waypoint i → i+1) is sailed with
 *   `waypoints[i].leg` (RL default) at `waypoints[i].speedKn` (else the default speed).
 * - After arriving at an intermediate waypoint the ship stays `stayHours` (status "in port").
 * - Position reports (after ETD) form the actual track, which follows the PLAN: from each anchor
 *   (departure, then each report) along the plan waypoints passed since it, to the reported
 *   position — no straight shortcut (see `pushPast`). "Passed" = index below the report's next
 *   waypoint: the automatic choice, never earlier than the previous report's (a report that lies
 *   behind gets a warning); the manual override applies to the latest report only. Between two
 *   anchors the speed is uniform (path length / time); planned stays at passed waypoints are kept
 *   only if the time allows them at ≤ 1.5 × the highest plan speed of those legs. Distance run is
 *   measured along this path.
 * - After the latest report the ship sails from the reported position to the next waypoint not
 *   yet passed (automatic, or the manual override `voyage.nextWaypoint`), then along the rest of
 *   the plan. A speed given in a report applies to every leg after that report (the most recent
 *   report with a speed wins); without one, plan speeds apply.
 */
import { makeLeg, normLon, deltaLon, unwrapLongitudes } from './geo';
import type { LatLon, LegGeometry, LegType } from './geo';
import { sortReports, voyageProblems } from './voyage';
import type { PositionReport, Voyage, WaypointKind } from './voyage';

const HOUR = 3600_000;

export type VoyageStatus = 'before departure' | 'under way' | 'in port' | 'arrived';

export interface Segment {
    kind: 'sail' | 'stay';
    /** Part of the reported (actual) track */
    actual: boolean;
    geom?: LegGeometry;
    /** Position during a stay */
    at?: LatLon;
    /** Course shown during a stay (arrival course) */
    course?: number;
    t0: number;
    t1: number;
    /** Cumulative distance at start/end, NM */
    d0: number;
    d1: number;
    speedKn: number;
    /** Waypoint the ship is heading for (sail) or staying at (stay) */
    toWaypoint: number;
}

export interface WaypointTime {
    index: number;
    name?: string;
    kind: WaypointKind;
    lat: number;
    lon: number;
    leg: LegType;
    /** Plan distance of the leg arriving here, NM (0 for the first) */
    legNm: number;
    /** Cumulative distance at this waypoint, NM (along the past track for passed waypoints, past+predicted otherwise) */
    cumNm: number;
    /** Arrival, UTC ms (null for the first waypoint) */
    eta: number | null;
    /** Departure, UTC ms (null for the last waypoint) */
    etd: number | null;
    stayHours: number;
    /** Already passed according to the latest position report */
    passed: boolean;
}

export interface Track {
    segments: Segment[];
    /** Departure time */
    start: number;
    /** Arrival at the last waypoint */
    end: number;
    totalNm: number;
    /** Plan distance first → last waypoint */
    planNm: number;
    waypoints: WaypointTime[];
    /** The latest report used, if any */
    lastReport?: PositionReport;
    /** Next waypoint after the latest report (in use) */
    nextWaypoint: number;
    /** What the automatic choice would be */
    autoNextWaypoint: number;
    /** Reports that were ignored, with the reason */
    warnings: string[];
}

export interface Schedule {
    waypoints: WaypointTime[];
    totalNm: number;
    eta: number;
    etd: number;
}

export interface ShipPosition extends LatLon {
    course: number;
    speedKn: number;
    status: VoyageStatus;
    /** Plan leg index (leg i runs waypoint i → i+1) */
    legIndex: number;
    /** Waypoint the ship heads for (or stays at) */
    nextWaypoint: number;
    distRunNm: number;
    distToGoNm: number;
    /** On the reported (actual) part of the track */
    actual: boolean;
}

export interface SampleRow extends ShipPosition {
    time: number;
    /** Set when the row is a waypoint arrival */
    waypointIndex?: number;
}

function legSpeed(v: Voyage, i: number, override?: number): number {
    return override ?? v.waypoints[i]?.speedKn ?? v.defaultSpeedKn;
}

/**
 * Index of the next waypoint for a ship at `p`: the remaining leg (from `minLeg` on) closest to
 * the point, projected forward — its end waypoint, or the one after if the ship is already at or
 * beyond the end of that leg.
 */
export function autoNextWaypoint(v: Voyage, p: LatLon, minLeg = 0): number {
    return nearestLeg(v, p, minLeg).next;
}

/** `autoNextWaypoint` plus the distance (NM, local plane) from the point to the chosen leg. */
function nearestLeg(v: Voyage, p: LatLon, minLeg: number): { next: number; d: number } {
    const wps = v.waypoints;
    const n = wps.length;
    if (n < 2) {
        return { next: Math.max(0, n - 1), d: 0 };
    }
    const kx = Math.cos((p.lat * Math.PI) / 180) * 60;
    const toXY = (q: LatLon) => ({ x: deltaLon(p.lon, q.lon) * kx, y: (q.lat - p.lat) * 60 });
    let best = { d: Infinity, leg: Math.max(0, minLeg), t: 0 };
    for (let j = Math.max(0, minLeg); j < n - 1; j++) {
        const a = toXY(wps[j]);
        const b = toXY(wps[j + 1]);
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const len2 = dx * dx + dy * dy;
        let t = len2 > 0 ? -(a.x * dx + a.y * dy) / len2 : 0;
        t = Math.max(0, Math.min(1, t));
        const d = Math.hypot(a.x + t * dx, a.y + t * dy);
        if (d < best.d - 1e-9) {
            best = { d, leg: j, t };
        }
    }
    let next = best.leg + 1;
    if (best.t >= 0.999 && next < n - 1) {
        next += 1;
    }
    return { next: Math.min(next, n - 1), d: best.d };
}

interface Builder {
    segments: Segment[];
    t: number;
    d: number;
}

function pushSail(b: Builder, geom: LegGeometry, speedKn: number, toWaypoint: number, actual: boolean, t1?: number): void {
    const dur = t1 !== undefined ? t1 - b.t : (geom.distanceNm / speedKn) * HOUR;
    const seg: Segment = {
        kind: 'sail',
        actual,
        geom,
        t0: b.t,
        t1: b.t + dur,
        d0: b.d,
        d1: b.d + geom.distanceNm,
        speedKn,
        toWaypoint,
    };
    b.segments.push(seg);
    b.t = seg.t1;
    b.d = seg.d1;
}

function pushStay(b: Builder, at: LatLon, hours: number, waypoint: number, actual = false): void {
    if (!(hours > 0)) {
        return;
    }
    const lastGeom = b.segments.length ? b.segments[b.segments.length - 1].geom : undefined;
    const course = lastGeom ? lastGeom.at(lastGeom.distanceNm).course : 0;
    const seg: Segment = { kind: 'stay', actual, at, course, t0: b.t, t1: b.t + hours * HOUR, d0: b.d, d1: b.d, speedKn: 0, toWaypoint: waypoint };
    b.segments.push(seg);
    b.t = seg.t1;
}

/** Sails from `start` to waypoint k and on to the end; returns arrival/departure times per waypoint. */
function predict(v: Voyage, b: Builder, start: LatLon, k: number, speedOverride?: number) {
    const wps = v.waypoints;
    const eta = new Map<number, number>();
    const etd = new Map<number, number>();
    const cum = new Map<number, number>();
    let from = start;
    for (let i = k; i < wps.length; i++) {
        const legType = wps[i - 1].leg ?? 'RL';
        const geom = makeLeg(from, wps[i], legType);
        pushSail(b, geom, legSpeed(v, i - 1, speedOverride), i, false);
        eta.set(i, b.t);
        cum.set(i, b.d);
        if (i < wps.length - 1) {
            pushStay(b, { lat: wps[i].lat, lon: wps[i].lon }, wps[i].stayHours ?? 0, i);
            etd.set(i, b.t);
        }
        from = wps[i];
    }
    return { eta, etd, cum };
}

/** Shorter than this, a piece of the past track has no length (e.g. a report exactly at a waypoint). */
const ZERO_NM = 1e-6;
/** Planned stays on the past track are kept only while the implied speed is at most this × the highest plan speed. */
const MAX_PLAN_SPEED_FACTOR = 1.5;
/** A report must be this much closer (NM) to an earlier leg than to the remaining ones to count as "behind". */
const BEHIND_NM = 0.1;

/**
 * Past (reported) track from an anchor (departure or a report) to a report, along the plan:
 * anchor → waypoints kFrom … kTo−1 (passed since the anchor) → reported position. Each piece
 * keeps the leg type of the plan leg it lies on (anchor → wp kFrom: leg kFrom−1; last passed
 * waypoint → report, or anchor → report when none was passed: leg kTo−1; RL if kTo < kFrom).
 *
 * Timing: the ship leaves the anchor at `b.t` and is at the report at `time`; in between it sails
 * at one uniform speed (path length ÷ sailing time). Planned stays at the passed waypoints are
 * kept only if the time allows them at a plausible speed: (elapsed − stays) > 0 and path length ÷
 * (elapsed − stays) ≤ 1.5 × the highest plan speed of those legs; otherwise all stays of this
 * piece are dropped and the whole elapsed time is sailing. Records the cumulative distance at
 * each passed waypoint in `cum`.
 */
function pushPast(v: Voyage, b: Builder, from: LatLon, kFrom: number, to: LatLon, kTo: number, time: number, cum: Map<number, number>): void {
    const wps = v.waypoints;
    const pieces: { geom: LegGeometry; to: number }[] = [];
    let p = from;
    let stays = 0;
    let maxPlanKn = 0;
    for (let i = kFrom; i < kTo; i++) {
        pieces.push({ geom: makeLeg(p, wps[i], wps[i - 1].leg ?? 'RL'), to: i });
        stays += wps[i].stayHours ?? 0;
        maxPlanKn = Math.max(maxPlanKn, legSpeed(v, i - 1));
        p = wps[i];
    }
    const lastType: LegType = kTo >= kFrom ? (wps[kTo - 1].leg ?? 'RL') : 'RL';
    pieces.push({ geom: makeLeg(p, to, lastType), to: kTo });
    if (kTo >= kFrom) {
        maxPlanKn = Math.max(maxPlanKn, legSpeed(v, kTo - 1));
    }
    const lengthNm = pieces.reduce((s, pc) => s + pc.geom.distanceNm, 0);
    const elapsed = (time - b.t) / HOUR;
    const keepStays = stays > 0 && elapsed - stays > 0 && lengthNm / (elapsed - stays) <= MAX_PLAN_SPEED_FACTOR * maxPlanKn;
    const sailHours = keepStays ? elapsed - stays : elapsed;
    const speed = sailHours > 0 ? lengthNm / sailHours : 0;
    pieces.forEach((pc, j) => {
        const last = j === pieces.length - 1;
        const d = pc.geom.distanceNm;
        if (d >= ZERO_NM || (last && lengthNm < ZERO_NM)) {
            const dur = lengthNm >= ZERO_NM ? (sailHours * d) / lengthNm : sailHours;
            pushSail(b, pc.geom, speed, pc.to, true, b.t + dur * HOUR);
        }
        if (!last) {
            cum.set(pc.to, b.d);
            if (keepStays) {
                pushStay(b, { lat: wps[pc.to].lat, lon: wps[pc.to].lon }, wps[pc.to].stayHours ?? 0, pc.to, true);
            }
        }
    });
    // End exactly at the report time (no rounding drift)
    b.segments[b.segments.length - 1].t1 = time;
    b.t = time;
}

function planOnly(v: Voyage): { b: Builder; eta: Map<number, number>; etd: Map<number, number>; cum: Map<number, number> } {
    const b: Builder = { segments: [], t: v.etd, d: 0 };
    const r = predict(v, b, v.waypoints[0], 1);
    return { b, ...r };
}

/** Builds the timed track. Throws if the voyage is incomplete (see voyageProblems). */
export function buildTrack(v: Voyage): Track {
    const problems = voyageProblems(v);
    if (problems.length) {
        throw new Error(problems.join(' '));
    }
    const wps = v.waypoints;
    const n = wps.length;
    const plan = planOnly(v);
    const planNm = plan.b.d;
    const warnings: string[] = [];

    const reports = sortReports(v.reports).filter(r => {
        if (!(r.time > v.etd)) {
            warnings.push(`Report ${new Date(r.time).toISOString()} is not after ETD and was ignored.`);
            return false;
        }
        return true;
    });

    // Next waypoint per report: automatic, never earlier than the previous report's
    let k = 1;
    let speedOverride: number | undefined;
    let lastReport: PositionReport | undefined;
    const used: { r: PositionReport; k: number }[] = [];
    for (const r of reports) {
        if (lastReport && r.time === lastReport.time) {
            warnings.push(`Duplicate report time ${new Date(r.time).toISOString()} ignored.`);
            continue;
        }
        const p = { lat: r.lat, lon: r.lon };
        const near = nearestLeg(v, p, k - 1);
        if (k > 1) {
            const free = nearestLeg(v, p, 0);
            if (free.next < k && free.d < near.d - BEHIND_NM) {
                warnings.push(
                    `Report ${new Date(r.time).toISOString()} lies behind an earlier report along the route; waypoints already passed stay passed (next waypoint WP ${near.next + 1}).`,
                );
            }
        }
        k = near.next;
        used.push({ r, k });
        if (r.speedKn !== undefined && r.speedKn > 0) {
            speedOverride = r.speedKn;
        }
        lastReport = r;
    }
    const autoK = k;
    if (lastReport && v.nextWaypoint != null && v.nextWaypoint >= 1 && v.nextWaypoint < n) {
        k = Math.floor(v.nextWaypoint);
        used[used.length - 1].k = k;
    }

    // Past track: anchor → passed plan waypoints → report, for each report in turn
    const b: Builder = { segments: [], t: v.etd, d: 0 };
    const pastCum = new Map<number, number>();
    let prev: LatLon = wps[0];
    let prevK = 1;
    for (const u of used) {
        const p = { lat: u.r.lat, lon: u.r.lon };
        pushPast(v, b, prev, prevK, p, u.k, u.r.time, pastCum);
        prev = p;
        prevK = u.k;
    }
    let pred = plan;
    if (lastReport) {
        const r = predict(v, b, prev, k, speedOverride);
        pred = { b, ...r };
    } else {
        b.segments = plan.b.segments;
        b.t = plan.b.t;
        b.d = plan.b.d;
    }

    // Plan cumulative distances for passed waypoints
    const planCum: number[] = [0];
    for (let i = 1; i < n; i++) {
        planCum[i] = plan.cum.get(i) ?? planCum[i - 1];
    }

    const waypoints: WaypointTime[] = wps.map((w, i) => {
        const passed = !!lastReport && i < k;
        const src = passed ? plan : pred;
        return {
            index: i,
            name: w.name,
            kind: w.kind ?? 'wp',
            lat: w.lat,
            lon: w.lon,
            leg: w.leg ?? 'RL',
            legNm: i === 0 ? 0 : planCum[i] - planCum[i - 1],
            cumNm: i === 0 ? 0 : passed ? (pastCum.get(i) ?? planCum[i]) : (src.cum.get(i) ?? 0),
            eta: i === 0 ? null : (src.eta.get(i) ?? null),
            etd: i === 0 ? v.etd : i === n - 1 ? null : (src.etd.get(i) ?? null),
            stayHours: i === 0 || i === n - 1 ? 0 : (w.stayHours ?? 0),
            passed,
        };
    });

    const track: Track = {
        segments: b.segments,
        start: v.etd,
        end: b.t,
        totalNm: b.d,
        planNm,
        waypoints,
        lastReport,
        nextWaypoint: lastReport ? k : 1,
        autoNextWaypoint: lastReport ? autoK : 1,
        warnings,
    };
    return track;
}

/** Plan-only track (reports ignored). */
export function buildPlanTrack(v: Voyage): Track {
    return buildTrack({ ...v, reports: [], nextWaypoint: null });
}

/** Per-waypoint distances and times, total distance and final ETA (reports taken into account). */
export function buildSchedule(v: Voyage): Schedule {
    const t = buildTrack(v);
    return { waypoints: t.waypoints, totalNm: t.totalNm, eta: t.end, etd: t.start };
}

function asTrack(x: Voyage | Track): Track {
    return 'segments' in x ? x : buildTrack(x);
}

/** Ship position at a time. Before ETD: at the first waypoint; after ETA: at the last. */
export function positionAt(voyageOrTrack: Voyage | Track, timeMs: number): ShipPosition {
    const track = asTrack(voyageOrTrack);
    const segs = track.segments;
    const last = track.waypoints[track.waypoints.length - 1];
    const first = track.waypoints[0];
    const firstSail = segs.find(s => s.kind === 'sail');
    if (segs.length === 0 || timeMs < track.start) {
        return {
            lat: first.lat,
            lon: first.lon,
            course: firstSail?.geom?.course ?? 0,
            speedKn: 0,
            status: 'before departure',
            legIndex: 0,
            nextWaypoint: 1,
            distRunNm: 0,
            distToGoNm: track.totalNm,
            actual: false,
        };
    }
    if (timeMs >= track.end) {
        let course = 0;
        for (let i = segs.length - 1; i >= 0; i--) {
            const g = segs[i].geom;
            if (g) {
                course = g.at(g.distanceNm).course;
                break;
            }
        }
        return {
            lat: last.lat,
            lon: last.lon,
            course,
            speedKn: 0,
            status: 'arrived',
            legIndex: track.waypoints.length - 2,
            nextWaypoint: track.waypoints.length - 1,
            distRunNm: track.totalNm,
            distToGoNm: 0,
            actual: false,
        };
    }
    // First segment with t1 > time
    let lo = 0;
    let hi = segs.length - 1;
    while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (segs[mid].t1 > timeMs) {
            hi = mid;
        } else {
            lo = mid + 1;
        }
    }
    const s = segs[lo];
    if (s.kind === 'stay' && s.at) {
        return {
            lat: s.at.lat,
            lon: s.at.lon,
            course: s.course ?? 0,
            speedKn: 0,
            status: 'in port',
            legIndex: s.toWaypoint,
            nextWaypoint: s.toWaypoint,
            distRunNm: s.d0,
            distToGoNm: track.totalNm - s.d0,
            actual: s.actual,
        };
    }
    const g = s.geom!;
    const f = s.t1 > s.t0 ? (timeMs - s.t0) / (s.t1 - s.t0) : 1;
    const dist = f * g.distanceNm;
    const p = g.at(dist);
    const run = s.d0 + dist;
    return {
        lat: p.lat,
        lon: normLon(p.lon),
        course: p.course,
        speedKn: s.speedKn,
        status: 'under way',
        legIndex: Math.max(0, s.toWaypoint - 1),
        nextWaypoint: s.toWaypoint,
        distRunNm: run,
        distToGoNm: Math.max(0, track.totalNm - run),
        actual: s.actual,
    };
}

export interface SampleOptions {
    /** Start time (default track start) */
    from?: number;
    /** End time (default track end) */
    to?: number;
    /** Add a row at each waypoint ETA in the range */
    includeWaypoints?: boolean;
    /** Add a final row at `to` if it is not on the step grid */
    includeEnd?: boolean;
    /** Cap on the number of rows (default 2000) */
    maxRows?: number;
}

/**
 * Rows every `stepHours` on a UTC grid (multiples of the step since 00:00 UTC), from the first
 * grid time at or after `from`, through `to`.
 */
export function sampleVoyage(voyageOrTrack: Voyage | Track, stepHours: number, opts: SampleOptions = {}): SampleRow[] {
    const track = asTrack(voyageOrTrack);
    const from = opts.from ?? track.start;
    const to = opts.to ?? track.end;
    const step = stepHours * HOUR;
    const maxRows = opts.maxRows ?? 2000;
    const times = new Map<number, number | undefined>();
    if (step > 0 && to >= from) {
        for (let t = Math.ceil(from / step) * step; t <= to && times.size < maxRows; t += step) {
            times.set(t, undefined);
        }
    }
    if (opts.includeWaypoints) {
        for (const w of track.waypoints) {
            if (w.eta !== null && w.eta >= from && w.eta <= to && !w.passed) {
                times.set(w.eta, w.index);
            }
        }
    }
    if (opts.includeEnd && to >= from && !times.has(to)) {
        times.set(to, undefined);
    }
    return [...times.entries()]
        .sort((a, b) => a[0] - b[0])
        .slice(0, maxRows)
        .map(([time, wp]) => ({ time, ...positionAt(track, time), ...(wp !== undefined ? { waypointIndex: wp } : {}) }));
}

/** Points along a leg for drawing: GC legs every `stepNm` (max 256 per leg), RL legs as end points. */
function legPoints(g: LegGeometry, stepNm: number, out: LatLon[], includeStart: boolean): void {
    if (includeStart) {
        out.push({ lat: g.from.lat, lon: g.from.lon });
    }
    if (g.type === 'GC' && g.distanceNm > stepNm) {
        const n = Math.min(256, Math.ceil(g.distanceNm / stepNm));
        for (let i = 1; i < n; i++) {
            const p = g.at((g.distanceNm * i) / n);
            out.push({ lat: p.lat, lon: p.lon });
        }
    }
    out.push({ lat: g.to.lat, lon: g.to.lon });
}

export interface TrackLines {
    /** Whole plan, waypoint to waypoint */
    plan: LatLon[];
    /** Departure → reports (empty without reports) */
    actual: LatLon[];
    /** Latest report → remaining plan (empty without reports) */
    predicted: LatLon[];
}

/**
 * Polylines for the map, GC legs densified, longitudes unwrapped (continuous across the
 * antimeridian, may exceed ±180). Use `nearestCopy` to shift a line next to the map centre, or
 * `splitAntimeridian` for renderers that need plain longitudes.
 */
export function trackLines(v: Voyage, stepNm = 30): TrackLines {
    const track = buildTrack(v);
    const plan = buildPlanTrack(v);
    const collect = (segs: Segment[]) => {
        const pts: LatLon[] = [];
        for (const s of segs) {
            if (s.geom) {
                legPoints(s.geom, stepNm, pts, pts.length === 0);
            }
        }
        return unwrapLongitudes(pts);
    };
    const actualSegs = track.segments.filter(s => s.actual);
    return {
        plan: collect(plan.segments),
        actual: collect(actualSegs),
        predicted: track.lastReport ? collect(track.segments.filter(s => !s.actual)) : [],
    };
}

/**
 * Speed from position reports that overrides the plan speeds after the latest report (the most
 * recent report with a speed wins), exactly as `buildTrack` applies it; undefined if none.
 */
export function reportSpeedOverride(v: Voyage): number | undefined {
    let override: number | undefined;
    let last: number | undefined;
    for (const r of sortReports(v.reports)) {
        if (!(r.time > v.etd) || r.time === last) {
            continue;
        }
        last = r.time;
        if (r.speedKn !== undefined && r.speedKn > 0) {
            override = r.speedKn;
        }
    }
    return override;
}

/**
 * Polyline of the planned / predicted (not the reported) part of a track between two cumulative
 * distances, GC legs densified every `stepNm`, longitudes unwrapped.
 */
export function lineBetween(track: Track, fromNm: number, toNm: number, stepNm = 30): LatLon[] {
    const pts: LatLon[] = [];
    if (!(toNm > fromNm)) {
        return pts;
    }
    for (const s of track.segments) {
        const g = s.geom;
        if (!g || s.actual || s.d1 <= fromNm || s.d0 >= toNm) {
            continue;
        }
        const a = Math.max(fromNm, s.d0) - s.d0;
        const b = Math.min(toNm, s.d1) - s.d0;
        if (!pts.length) {
            pts.push(g.at(a));
        }
        if (g.type === 'GC' && b - a > stepNm) {
            const n = Math.min(256, Math.ceil((b - a) / stepNm));
            for (let i = 1; i < n; i++) {
                pts.push(g.at(a + ((b - a) * i) / n));
            }
        }
        pts.push(g.at(b));
    }
    return unwrapLongitudes(pts.map(p => ({ lat: p.lat, lon: p.lon })));
}
