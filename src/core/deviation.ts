/**
 * Weather deviation: a temporary alternative to the plan between a departure (the planned ship
 * position at a time, or a plan waypoint) and a rejoin waypoint of the plan, with its own points,
 * leg types, speeds and heaving-to stays.
 *
 * Model
 * - "Plan" is the current track of the voyage: the plan, or after position reports the reported
 *   track plus the prediction from the latest report (`buildTrack`). Before the departure the two
 *   ships coincide.
 * - The deviation ship sails: departure point D → deviation points → rejoin waypoint R → the rest
 *   of the plan, unchanged, at the plan speeds in effect (a report speed override included).
 *   `buildDeviationVoyage` expresses this as an ordinary Voyage that starts at D at the departure
 *   time, so `buildTrack` / `positionAt` / `sampleVoyage` work on it.
 * - Departure by time: not earlier than ETD; the default (`startDeviation`) is not earlier than
 *   the latest position report. A report that is later than the departure makes the deviation
 *   "stale": everything is still computed (D is then on the reported track), and
 *   `reanchorDeviation` moves the departure to the latest report and drops the deviation points
 *   the ship has already passed.
 * - Automatic rejoin: the end of the plan leg closest to the last deviation point (the first plan
 *   waypoint ahead of it, as for position reports), moved on while going there would mean turning
 *   back by more than 90° against the next plan leg.
 * - `applyDeviation` makes the deviation the plan (D inserted as a waypoint unless it is a plan
 *   waypoint) so the plan ETA equals the deviation ETA. A report speed override is written into
 *   the plan legs it applied to (and removed from the reports), because a report speed would
 *   otherwise override the deviation speeds too.
 */
import { makeLeg, gcInverse, rhumbInverse } from './geo';
import type { LatLon, LegType } from './geo';
import { autoNextWaypoint, buildTrack, positionAt, reportSpeedOverride } from './track';
import type { ShipPosition, Track } from './track';
import { isValidSpeed } from './voyage';
import type { Deviation, Voyage, Waypoint } from './voyage';

const HOUR = 3600_000;
/** Closer than this to a plan waypoint, the departure is taken as that waypoint. */
const SAME_POINT_NM = 0.01;

export const DEFAULT_START_NAME = 'DEV START';

export interface DepartureInfo extends LatLon {
    time: number;
    /** First plan waypoint not yet reached at the departure */
    next: number;
    /** The departure is at this plan waypoint (null: on a leg) */
    atWaypoint: number | null;
    /** Plan speed in use at the departure, knots */
    planSpeedKn: number;
    /** Plan cumulative distance at the departure (as in the plan track), NM */
    distRunNm: number;
    /** A position report is later than the departure */
    stale: boolean;
}

export interface ResolvedDeviation {
    deviation: Deviation;
    departure: DepartureInfo;
    /** Rejoin plan waypoint in use */
    rejoin: number;
    /** What the automatic rejoin would be */
    autoRejoin: number;
    /** Deviation default speed in use */
    defaultSpeedKn: number;
    /** The deviation as an ordinary voyage: D → points → rejoin → rest of the plan */
    voyage: Voyage;
    /** Index of the rejoin waypoint in `voyage.waypoints` */
    rejoinIndex: number;
    planTrack: Track;
    devTrack: Track;
    warnings: string[];
}

export type ResolveResult = { ok: true; value: ResolvedDeviation } | { ok: false; error: string };

/** Problems with the deviation's own data (positions, speeds, stays). */
export function deviationProblems(d: Deviation): string[] {
    const p: string[] = [];
    const posOk = (q: LatLon) => Number.isFinite(q.lat) && Math.abs(q.lat) <= 90 && Number.isFinite(q.lon) && Math.abs(q.lon) <= 180;
    d.points.forEach((q, i) => {
        if (!posOk(q)) {
            p.push(`Deviation point ${i + 1}: invalid position.`);
        }
        if (q.speedKn !== undefined && !isValidSpeed(q.speedKn)) {
            p.push(`Deviation point ${i + 1}: invalid speed.`);
        }
        if (q.stayHours !== undefined && !(Number.isFinite(q.stayHours) && q.stayHours >= 0)) {
            p.push(`Deviation point ${i + 1}: invalid stay.`);
        }
    });
    if (d.defaultSpeedKn !== undefined && !isValidSpeed(d.defaultSpeedKn)) {
        p.push('Deviation default speed must be between 0 and 100 kn.');
    }
    if (d.firstLegSpeedKn !== undefined && !isValidSpeed(d.firstLegSpeedKn)) {
        p.push('First deviation leg: invalid speed.');
    }
    if (d.departure.kind === 'time' && !Number.isFinite(d.departure.time)) {
        p.push('Deviation departure time is not set.');
    }
    return p;
}

/** Effective plan speed of leg i (waypoint i → i+1) after the latest report. */
function planLegSpeed(v: Voyage, i: number, override: number | undefined): number {
    return override ?? v.waypoints[i]?.speedKn ?? v.defaultSpeedKn;
}

export function departureInfo(v: Voyage, d: Deviation, track: Track): DepartureInfo | string {
    const wps = v.waypoints;
    const n = wps.length;
    const override = track.lastReport ? reportSpeedOverride(v) : undefined;
    const lastReportTime = track.lastReport?.time;
    if (d.departure.kind === 'waypoint') {
        const i = Math.floor(d.departure.index);
        if (!(i >= 0 && i <= n - 2)) {
            return 'The deviation departure waypoint does not exist (or is the destination).';
        }
        const w = track.waypoints[i];
        const time = i === 0 ? track.start : w.etd;
        if (time === null || !Number.isFinite(time)) {
            return 'No departure time at that waypoint.';
        }
        const stale = !!track.lastReport && (w.passed || time < (lastReportTime ?? -Infinity));
        return {
            lat: wps[i].lat,
            lon: wps[i].lon,
            time,
            next: i + 1,
            atWaypoint: i,
            planSpeedKn: stale ? (wps[i].speedKn ?? v.defaultSpeedKn) : planLegSpeed(v, i, i >= track.nextWaypoint - 1 ? override : undefined),
            distRunNm: w.cumNm,
            stale,
        };
    }
    const time = Math.max(d.departure.time, track.start);
    if (time >= track.end) {
        return 'The deviation departure is at or after the arrival.';
    }
    const pos = positionAt(track, time);
    const stale = lastReportTime !== undefined && time < lastReportTime;
    let next: number;
    let atWaypoint: number | null = null;
    let at: LatLon = pos;
    if (pos.status === 'in port') {
        atWaypoint = pos.nextWaypoint;
        next = atWaypoint + 1;
        at = wps[atWaypoint];
    } else {
        next = Math.max(1, pos.nextWaypoint);
        const prev = wps[next - 1];
        if (!pos.actual && rhumbInverse(prev, pos).distanceNm < SAME_POINT_NM) {
            atWaypoint = next - 1;
            at = prev;
        }
    }
    const speed = pos.status === 'under way' && !pos.actual ? pos.speedKn : planLegSpeed(v, next - 1, override);
    return {
        lat: at.lat,
        lon: at.lon,
        time,
        next,
        atWaypoint,
        planSpeedKn: speed > 0 ? speed : v.defaultSpeedKn,
        distRunNm: pos.distRunNm,
        stale,
    };
}

/** Angle between two courses, 0…180°. */
function courseDiff(a: number, b: number): number {
    const d = Math.abs((((a - b) % 360) + 360) % 360);
    return d > 180 ? 360 - d : d;
}

/** Automatic rejoin waypoint for a deviation ending at `last`, not before plan waypoint `next`. */
export function autoRejoinIndex(v: Voyage, last: LatLon, next: number): number {
    const n = v.waypoints.length;
    let r = Math.max(next, autoNextWaypoint(v, last, Math.max(0, next - 1)));
    while (r < n - 1) {
        const toR = rhumbInverse(last, v.waypoints[r]);
        if (toR.distanceNm < 0.1) {
            break;
        }
        const after = rhumbInverse(v.waypoints[r], v.waypoints[r + 1]);
        if (courseDiff(toR.course, after.course) <= 90) {
            break;
        }
        r++;
    }
    return Math.min(r, n - 1);
}

/** Resolves departure, rejoin and both tracks. Never throws. */
export function resolveDeviation(v: Voyage, d: Deviation | undefined = v.deviation): ResolveResult {
    if (!d) {
        return { ok: false, error: 'No deviation.' };
    }
    const problems = deviationProblems(d);
    if (problems.length) {
        return { ok: false, error: problems.join(' ') };
    }
    let planTrack: Track;
    try {
        planTrack = buildTrack(v);
    } catch (e) {
        return { ok: false, error: (e as Error).message };
    }
    const dep = departureInfo(v, d, planTrack);
    if (typeof dep === 'string') {
        return { ok: false, error: dep };
    }
    const n = v.waypoints.length;
    const warnings: string[] = [];
    if (dep.stale) {
        warnings.push('A position report is later than the deviation departure — consider "Re-anchor to the latest report".');
    }
    const last: LatLon = d.points.length ? d.points[d.points.length - 1] : dep;
    const autoRejoin = autoRejoinIndex(v, last, dep.next);
    let rejoin = autoRejoin;
    if (d.rejoin != null) {
        if (Number.isInteger(d.rejoin) && d.rejoin >= dep.next && d.rejoin <= n - 1) {
            rejoin = d.rejoin;
        } else {
            warnings.push('The chosen rejoin waypoint is not ahead of the departure; the automatic one is used.');
        }
    }
    const defaultSpeedKn = d.defaultSpeedKn ?? dep.planSpeedKn;
    const override = planTrack.lastReport ? reportSpeedOverride(v) : undefined;
    const depWp = dep.atWaypoint !== null ? v.waypoints[dep.atWaypoint] : undefined;
    const start: Waypoint = {
        lat: dep.lat,
        lon: dep.lon,
        name: depWp?.name || DEFAULT_START_NAME,
        ...(depWp?.kind === 'port' ? { kind: 'port' as const } : {}),
        ...(d.firstLeg === 'GC' ? { leg: 'GC' as const } : {}),
        speedKn: d.firstLegSpeedKn ?? defaultSpeedKn,
    };
    const points: Waypoint[] = d.points.map((p, i) => ({
        lat: p.lat,
        lon: p.lon,
        name: p.name?.trim() || `DEV${i + 1}`,
        ...(p.leg === 'GC' ? { leg: 'GC' as const } : {}),
        speedKn: p.speedKn ?? defaultSpeedKn,
        ...(p.stayHours ? { stayHours: p.stayHours } : {}),
    }));
    const rest: Waypoint[] = v.waypoints.slice(rejoin).map((w, j) => {
        const i = rejoin + j;
        const out: Waypoint = { ...w };
        if (i < n - 1) {
            out.speedKn = planLegSpeed(v, i, override);
        }
        return out;
    });
    const voyage: Voyage = {
        name: v.name,
        ...(v.vessel ? { vessel: v.vessel } : {}),
        etd: dep.time,
        defaultSpeedKn,
        waypoints: [start, ...points, ...rest],
        reports: [],
        nextWaypoint: null,
        ...(v.utcOffsetMinutes !== undefined ? { utcOffsetMinutes: v.utcOffsetMinutes } : {}),
    };
    let devTrack: Track;
    try {
        devTrack = buildTrack(voyage);
    } catch (e) {
        return { ok: false, error: (e as Error).message };
    }
    return {
        ok: true,
        value: {
            deviation: d,
            departure: dep,
            rejoin,
            autoRejoin,
            defaultSpeedKn,
            voyage,
            rejoinIndex: 1 + points.length,
            planTrack,
            devTrack,
            warnings,
        },
    };
}

/** The deviation as an ordinary voyage (departure → points → rejoin → destination). Throws if invalid. */
export function buildDeviationVoyage(v: Voyage): Voyage {
    const r = resolveDeviation(v);
    if (!r.ok) {
        throw new Error(r.error);
    }
    return r.value.voyage;
}

export interface LegRow {
    from: string;
    to: string;
    fromPos: LatLon;
    toPos: LatLon;
    leg: LegType;
    /** Initial course, degrees true */
    course: number;
    distanceNm: number;
    speedKn: number;
    /** Sailing time of the leg */
    hours: number;
    /** Departure from `from` */
    etd: number | null;
    /** Arrival at `to` */
    eta: number | null;
    /** Stay at `to` before sailing on, hours */
    stayHours: number;
}

export interface TrackSummary {
    toRejoinNm: number;
    toDestinationNm: number;
    etaRejoin: number;
    etaDestination: number;
}

export interface DeviationComparison {
    departure: DepartureInfo;
    rejoin: number;
    autoRejoin: number;
    defaultSpeedKn: number;
    plan: TrackSummary;
    dev: TrackSummary;
    extraNmRejoin: number;
    extraNmDestination: number;
    delayRejoinHours: number;
    delayDestinationHours: number;
    /** Deviation legs, departure → rejoin */
    legs: LegRow[];
    /** The bypassed plan legs, departure → rejoin */
    planLegs: LegRow[];
    warnings: string[];
}

function label(w: { name?: string }, i: number): string {
    return w.name || `WP${i + 1}`;
}

export function compareDeviation(v: Voyage): DeviationComparison | null {
    const r = resolveDeviation(v);
    return r.ok ? compareResolved(v, r.value) : null;
}

export function compareResolved(v: Voyage, r: ResolvedDeviation): DeviationComparison {
    const { departure: dep, planTrack, devTrack, rejoin, rejoinIndex } = r;
    const planEtaRejoin = planTrack.waypoints[rejoin].eta ?? planTrack.end;
    const devEtaRejoin = devTrack.waypoints[rejoinIndex].eta ?? devTrack.end;
    const plan: TrackSummary = {
        toRejoinNm: planTrack.waypoints[rejoin].cumNm - dep.distRunNm,
        toDestinationNm: planTrack.totalNm - dep.distRunNm,
        etaRejoin: planEtaRejoin,
        etaDestination: planTrack.end,
    };
    const dev: TrackSummary = {
        toRejoinNm: devTrack.waypoints[rejoinIndex].cumNm,
        toDestinationNm: devTrack.totalNm,
        etaRejoin: devEtaRejoin,
        etaDestination: devTrack.end,
    };
    const dv = r.voyage;
    const legs: LegRow[] = [];
    for (let j = 0; j < rejoinIndex; j++) {
        const a = dv.waypoints[j];
        const b = dv.waypoints[j + 1];
        const g = makeLeg(a, b, a.leg ?? 'RL');
        const speed = a.speedKn ?? dv.defaultSpeedKn;
        legs.push({
            from: label(a, j),
            to: label(b, j + 1),
            fromPos: { lat: a.lat, lon: a.lon },
            toPos: { lat: b.lat, lon: b.lon },
            leg: a.leg ?? 'RL',
            course: g.course,
            distanceNm: g.distanceNm,
            speedKn: speed,
            hours: g.distanceNm / speed,
            etd: devTrack.waypoints[j].etd,
            eta: devTrack.waypoints[j + 1].eta,
            stayHours: j + 1 < rejoinIndex ? devTrack.waypoints[j + 1].stayHours : 0,
        });
    }
    const planLegs: LegRow[] = [];
    const override = planTrack.lastReport ? reportSpeedOverride(v) : undefined;
    const wps = v.waypoints;
    let from: LatLon = dep;
    let fromName = dep.atWaypoint !== null ? label(wps[dep.atWaypoint], dep.atWaypoint) : DEFAULT_START_NAME;
    let etd: number | null = dep.time;
    for (let i = dep.next; i <= rejoin; i++) {
        const legType = wps[i - 1].leg ?? 'RL';
        const g = makeLeg(from, wps[i], legType);
        const speed = i === dep.next ? dep.planSpeedKn : planLegSpeed(v, i - 1, override);
        const wt = planTrack.waypoints[i];
        planLegs.push({
            from: fromName,
            to: label(wps[i], i),
            fromPos: { lat: from.lat, lon: from.lon },
            toPos: { lat: wps[i].lat, lon: wps[i].lon },
            leg: legType,
            course: g.course,
            distanceNm: g.distanceNm,
            speedKn: speed,
            hours: g.distanceNm / speed,
            etd,
            eta: wt.eta,
            stayHours: i < rejoin ? wt.stayHours : 0,
        });
        from = wps[i];
        fromName = label(wps[i], i);
        etd = wt.etd;
    }
    return {
        departure: dep,
        rejoin,
        autoRejoin: r.autoRejoin,
        defaultSpeedKn: r.defaultSpeedKn,
        plan,
        dev,
        extraNmRejoin: dev.toRejoinNm - plan.toRejoinNm,
        extraNmDestination: dev.toDestinationNm - plan.toDestinationNm,
        delayRejoinHours: (dev.etaRejoin - plan.etaRejoin) / HOUR,
        delayDestinationHours: (dev.etaDestination - plan.etaDestination) / HOUR,
        legs,
        planLegs,
        warnings: r.warnings,
    };
}

export interface BothRow {
    /** Row number, 1-based */
    n: number;
    time: number;
    plan: ShipPosition;
    dev: ShipPosition;
    /** Distance between the two ships (geodesic), NM */
    separationNm: number;
}

export interface SampleBothOptions {
    /** Sample until the later arrival at the destination instead of at the rejoin waypoint */
    toDestination?: boolean;
    /** Cap on rows (default 1000) */
    maxRows?: number;
}

/** Times of the common rows: the departure, every `stepHours` on the UTC grid, the end. */
export function bothTimes(start: number, end: number, stepHours: number, maxRows = 1000): number[] {
    const step = stepHours * HOUR;
    const out = [start];
    if (step > 0) {
        for (let t = Math.ceil(start / step) * step; t < end && out.length < maxRows; t += step) {
            if (t > start) {
                out.push(t);
            }
        }
    }
    if (end > start && out.length < maxRows) {
        out.push(end);
    }
    return out;
}

/**
 * Rows with the SAME timestamps for both ships, from the departure until the later of the two
 * arrivals at the rejoin waypoint (or at the destination).
 */
export function sampleBoth(v: Voyage, stepHours: number, opts: SampleBothOptions = {}): BothRow[] {
    const r = resolveDeviation(v);
    return r.ok ? sampleResolved(r.value, stepHours, opts) : [];
}

export function sampleResolved(r: ResolvedDeviation, stepHours: number, opts: SampleBothOptions = {}): BothRow[] {
    const { planTrack, devTrack, departure } = r;
    const end = opts.toDestination
        ? Math.max(planTrack.end, devTrack.end)
        : Math.max(planTrack.waypoints[r.rejoin].eta ?? planTrack.end, devTrack.waypoints[r.rejoinIndex].eta ?? devTrack.end);
    return bothTimes(departure.time, end, stepHours, opts.maxRows ?? 1000).map((time, i) => {
        const plan = positionAt(planTrack, time);
        const dev = positionAt(devTrack, time);
        return { n: i + 1, time, plan, dev, separationNm: gcInverse(plan, dev).distanceNm };
    });
}

/**
 * A new deviation departing at `time` rounded up to the whole minute (not before ETD or the latest
 * report), no points yet.
 */
export function startDeviation(v: Voyage, time: number): Deviation {
    const lastReport = v.reports.length ? Math.max(...v.reports.map(r => r.time)) : -Infinity;
    const t = Math.ceil(time / 60000) * 60000;
    return { departure: { kind: 'time', time: Math.max(t, v.etd, lastReport) }, points: [], rejoin: null };
}

/**
 * Moves the departure to the latest position report and drops the deviation points already
 * passed (those before the deviation leg closest to the reported position).
 */
export function reanchorDeviation(v: Voyage): Voyage {
    const d = v.deviation;
    const r = resolveDeviation(v);
    if (!d || !r.ok || !r.value.departure.stale || !r.value.planTrack.lastReport) {
        return v;
    }
    const rep = r.value.planTrack.lastReport;
    const chain: Voyage = {
        ...r.value.voyage,
        waypoints: r.value.voyage.waypoints.slice(0, r.value.rejoinIndex + 1),
    };
    const k = autoNextWaypoint(chain, rep, 0); // index in [D, p1..pn, R]
    const points = d.points.slice(Math.max(0, k - 1));
    return { ...v, deviation: { ...d, departure: { kind: 'time', time: rep.time }, points } };
}

export function discardDeviation(v: Voyage): Voyage {
    const out = { ...v };
    delete out.deviation;
    return out;
}

export type ApplyResult = { ok: true; voyage: Voyage; previous: Voyage } | { ok: false; error: string };

/**
 * Makes the deviation the plan. The plan waypoints between the departure and the rejoin are
 * replaced by the deviation points; the departure point is inserted as a waypoint unless it is a
 * plan waypoint. `previous` is the voyage before, for "Undo apply".
 */
export function applyDeviation(v: Voyage): ApplyResult {
    const res = resolveDeviation(v);
    if (!res.ok) {
        return { ok: false, error: res.error };
    }
    if (res.value.departure.stale) {
        return { ok: false, error: 'A position report is later than the deviation departure — re-anchor the deviation first.' };
    }
    return { ok: true, voyage: mergeDeviation(v, res.value), previous: v };
}

/** The voyage with the deviation merged into the plan (see applyDeviation). */
function mergeDeviation(v: Voyage, r: ResolvedDeviation): Voyage {
    const dep = r.departure;
    const track = r.planTrack;
    const override = track.lastReport ? reportSpeedOverride(v) : undefined;
    const k = track.lastReport ? track.nextWaypoint : 1;
    const bake = (w: Waypoint, i: number): Waypoint => (override !== undefined && i >= k - 1 ? { ...w, speedKn: override } : { ...w });
    const cut = dep.atWaypoint !== null ? dep.atWaypoint + 1 : dep.next;
    const before: Waypoint[] = v.waypoints.slice(0, cut).map(bake);
    const start = r.voyage.waypoints[0];
    if (dep.atWaypoint !== null) {
        const w = before[before.length - 1];
        const merged: Waypoint = { ...w, speedKn: start.speedKn };
        if (start.leg === 'GC') {
            merged.leg = 'GC';
        } else {
            delete merged.leg;
        }
        // Leaving in the middle of a stay: the stay ends at the departure
        const eta = track.waypoints[dep.atWaypoint].eta;
        if (r.deviation.departure.kind === 'time' && dep.atWaypoint > 0 && eta !== null && (w.stayHours ?? 0) > 0) {
            const stay = Math.max(0, (dep.time - eta) / HOUR);
            if (stay > 0) {
                merged.stayHours = stay;
            } else {
                delete merged.stayHours;
            }
        }
        before[before.length - 1] = merged;
    } else {
        before.push({ ...start });
    }
    const points = r.voyage.waypoints.slice(1, r.rejoinIndex);
    const after = v.waypoints.slice(r.rejoin).map((w, j) => bake(w, r.rejoin + j));
    const waypoints = [...before, ...points, ...after];
    const out: Voyage = { ...v, waypoints, nextWaypoint: null };
    delete out.deviation;
    if (override !== undefined) {
        out.reports = v.reports.map(rep => {
            const c = { ...rep };
            delete c.speedKn;
            return c;
        });
    }
    if (track.lastReport) {
        // Waypoints before the cut keep their index; at the cut sits D (inserted) or the first deviation point
        out.nextWaypoint = Math.min(k, cut);
    }
    return out;
}

/**
 * Route to export for the ECDIS: always the WHOLE route as one — first plan waypoint → … →
 * departure point ("DEV START", inserted only when the departure is on a leg) → deviation
 * points → rejoin waypoint → … → destination, with names, leg types, speeds and stays. ETD = the
 * voyage ETD (departure from the first waypoint). Named "<voyage name> DEV <departure date, UTC>".
 * Position reports are not part of a route; a report speed is written into the legs it applies to.
 */
export function deviationExportVoyage(v: Voyage): Voyage | null {
    const res = resolveDeviation(v);
    if (!res.ok) {
        return null;
    }
    const r = res.value;
    const merged = mergeDeviation(v, r);
    const date = new Date(r.departure.time).toISOString().slice(0, 10);
    const out: Voyage = { ...merged, name: `${(v.name || 'Voyage').trim()} DEV ${date}`, reports: [], nextWaypoint: null };
    const wps = out.waypoints.map(w => ({ ...w }));
    delete wps[wps.length - 1].stayHours;
    out.waypoints = wps;
    return out;
}
