/**
 * Voyage exchange format "voyage-tracker" v1 — the JSON the plugin exports and imports, and
 * that other programs (e.g. a desktop route planner) can write. See README "Exchange format".
 *
 * {
 *   "format": "voyage-tracker", "version": 1,
 *   "name": "Rotterdam – Singapore", "vessel": "optional",
 *   "etd": "2026-12-12T06:00:00Z", "defaultSpeedKn": 12.5,
 *   "waypoints": [ { "lat": 51.98, "lon": 4.05, "name": "Rotterdam", "kind": "port",
 *                    "leg": "RL", "speedKn": 12.5, "stayHours": 0 } ],
 *   "reports": [ { "time": "2026-12-13T12:00:00Z", "lat": 49.1, "lon": -4.2, "speedKn": 12.0 } ]
 * }
 *
 * `leg`/`speedKn` describe the leg FROM that waypoint to the next. Unknown fields are ignored.
 */
import type { Deviation, DeviationPoint, PositionReport, Voyage, Waypoint } from './voyage';
import { isValidOffset } from './time';
import { sortReports } from './voyage';

export const EXCHANGE_FORMAT = 'voyage-tracker';
export const EXCHANGE_VERSION = 1;

export interface ExchangeWaypoint {
    lat: number;
    lon: number;
    name?: string;
    kind?: 'port' | 'wp';
    leg?: 'RL' | 'GC';
    speedKn?: number;
    stayHours?: number;
}

export interface ExchangeReport {
    time: string;
    lat: number;
    lon: number;
    speedKn?: number;
}

export interface ExchangeV1 {
    format: typeof EXCHANGE_FORMAT;
    version: 1;
    name?: string;
    vessel?: string;
    etd: string;
    defaultSpeedKn: number;
    waypoints: ExchangeWaypoint[];
    reports?: ExchangeReport[];
    /** Plugin extension: manual next-waypoint override (index), optional */
    nextWaypoint?: number | null;
    /** Optional: ship's clock for display, minutes east of UTC, integer −720…840 (absent = UTC) */
    utcOffsetMinutes?: number;
    /** Optional weather deviation (plugin extension; readers that do not know it ignore it) */
    deviation?: ExchangeDeviation;
}

export interface ExchangeDeviationPoint {
    lat: number;
    lon: number;
    name?: string;
    leg?: 'RL' | 'GC';
    speedKn?: number;
    stayHours?: number;
}

export interface ExchangeDeviation {
    /** Planned position at a time (ISO 8601 with zone) or a plan waypoint index */
    departure: { time: string } | { waypoint: number };
    firstLeg?: 'RL' | 'GC';
    firstLegSpeedKn?: number;
    defaultSpeedKn?: number;
    /** Plan waypoint index where the deviation rejoins; absent/null = automatic */
    rejoin?: number | null;
    points: ExchangeDeviationPoint[];
}

export type ValidationResult = { ok: true; voyage: Voyage; warnings: string[] } | { ok: false; errors: string[] };

function isObj(x: unknown): x is Record<string, unknown> {
    return typeof x === 'object' && x !== null && !Array.isArray(x);
}

function parseTime(s: unknown): number {
    if (typeof s !== 'string') {
        return NaN;
    }
    // Require an explicit zone so times are never read as local time
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/.test(s.trim())) {
        return NaN;
    }
    return Date.parse(s.trim());
}

const isNum = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);

/** Validates parsed JSON and converts it into a Voyage. */
export function fromExchange(data: unknown): ValidationResult {
    const errors: string[] = [];
    const warnings: string[] = [];
    if (!isObj(data)) {
        return { ok: false, errors: ['Not a JSON object.'] };
    }
    if (data.format !== EXCHANGE_FORMAT) {
        return { ok: false, errors: [`Unknown format "${String(data.format)}" (expected "${EXCHANGE_FORMAT}").`] };
    }
    if (data.version !== EXCHANGE_VERSION) {
        return {
            ok: false,
            errors: [`Unsupported version ${String(data.version)} (this plugin reads version ${EXCHANGE_VERSION}).`],
        };
    }
    const etd = parseTime(data.etd);
    if (!Number.isFinite(etd)) {
        errors.push('"etd" must be an ISO 8601 UTC time such as "2026-12-12T06:00:00Z".');
    }
    if (!isNum(data.defaultSpeedKn) || data.defaultSpeedKn <= 0 || data.defaultSpeedKn >= 100) {
        errors.push('"defaultSpeedKn" must be a number between 0 and 100.');
    }
    const waypoints: Waypoint[] = [];
    if (!Array.isArray(data.waypoints)) {
        errors.push('"waypoints" must be an array.');
    } else {
        data.waypoints.forEach((w: unknown, i: number) => {
            const where = `waypoints[${i}]`;
            if (!isObj(w)) {
                errors.push(`${where}: not an object.`);
                return;
            }
            if (!isNum(w.lat) || Math.abs(w.lat) > 90 || !isNum(w.lon) || Math.abs(w.lon) > 180) {
                errors.push(`${where}: "lat"/"lon" missing or out of range.`);
                return;
            }
            const out: Waypoint = { lat: w.lat, lon: w.lon };
            if (w.name !== undefined && w.name !== null) {
                if (typeof w.name === 'string') {
                    if (w.name.trim()) {
                        out.name = w.name.trim();
                    }
                } else {
                    warnings.push(`${where}: "name" is not a string, ignored.`);
                }
            }
            if (w.kind !== undefined) {
                if (w.kind === 'port' || w.kind === 'wp') {
                    if (w.kind === 'port') {
                        out.kind = 'port';
                    }
                } else {
                    errors.push(`${where}: "kind" must be "port" or "wp".`);
                }
            }
            if (w.leg !== undefined) {
                if (w.leg === 'RL' || w.leg === 'GC') {
                    if (w.leg === 'GC') {
                        out.leg = 'GC';
                    }
                } else {
                    errors.push(`${where}: "leg" must be "RL" or "GC".`);
                }
            }
            if (w.speedKn !== undefined && w.speedKn !== null) {
                if (isNum(w.speedKn) && w.speedKn > 0 && w.speedKn < 100) {
                    out.speedKn = w.speedKn;
                } else {
                    errors.push(`${where}: "speedKn" must be a number between 0 and 100.`);
                }
            }
            if (w.stayHours !== undefined && w.stayHours !== null) {
                if (isNum(w.stayHours) && w.stayHours >= 0) {
                    if (w.stayHours > 0) {
                        out.stayHours = w.stayHours;
                    }
                } else {
                    errors.push(`${where}: "stayHours" must be a number >= 0.`);
                }
            }
            waypoints.push(out);
        });
        if (data.waypoints.length < 2) {
            errors.push('At least two waypoints are needed.');
        }
    }
    const reports: PositionReport[] = [];
    if (data.reports !== undefined && data.reports !== null) {
        if (!Array.isArray(data.reports)) {
            errors.push('"reports" must be an array.');
        } else {
            data.reports.forEach((r: unknown, i: number) => {
                const where = `reports[${i}]`;
                if (!isObj(r)) {
                    errors.push(`${where}: not an object.`);
                    return;
                }
                const time = parseTime(r.time);
                if (!Number.isFinite(time)) {
                    errors.push(`${where}: "time" must be an ISO 8601 UTC time.`);
                    return;
                }
                if (!isNum(r.lat) || Math.abs(r.lat) > 90 || !isNum(r.lon) || Math.abs(r.lon) > 180) {
                    errors.push(`${where}: "lat"/"lon" missing or out of range.`);
                    return;
                }
                const out: PositionReport = { time, lat: r.lat, lon: r.lon };
                if (r.speedKn !== undefined && r.speedKn !== null) {
                    if (isNum(r.speedKn) && r.speedKn > 0 && r.speedKn < 100) {
                        out.speedKn = r.speedKn;
                    } else {
                        errors.push(`${where}: "speedKn" must be a number between 0 and 100.`);
                    }
                }
                reports.push(out);
            });
        }
    }
    if (errors.length) {
        return { ok: false, errors };
    }
    const voyage: Voyage = {
        name: typeof data.name === 'string' ? data.name : '',
        etd,
        defaultSpeedKn: data.defaultSpeedKn as number,
        waypoints,
        reports: sortReports(reports),
        nextWaypoint:
            isNum(data.nextWaypoint) && data.nextWaypoint >= 1 && data.nextWaypoint < waypoints.length
                ? Math.floor(data.nextWaypoint)
                : null,
    };
    if (typeof data.vessel === 'string' && data.vessel.trim()) {
        voyage.vessel = data.vessel.trim();
    }
    if (data.utcOffsetMinutes !== undefined && data.utcOffsetMinutes !== null) {
        if (isValidOffset(data.utcOffsetMinutes)) {
            voyage.utcOffsetMinutes = data.utcOffsetMinutes;
        } else {
            warnings.push('"utcOffsetMinutes" must be an integer between -720 and 840; times are shown in UTC.');
        }
    }
    if (data.deviation !== undefined && data.deviation !== null) {
        const d = parseDeviation(data.deviation, waypoints.length);
        if (typeof d === 'string') {
            warnings.push(`"deviation" ignored: ${d}`);
        } else {
            voyage.deviation = d;
        }
    }
    return { ok: true, voyage, warnings };
}

const okSpeed = (x: unknown): x is number => isNum(x) && x > 0 && x < 100;

/** Validates the optional deviation; a string is the reason it is ignored. */
function parseDeviation(x: unknown, nWaypoints: number): Deviation | string {
    if (!isObj(x)) {
        return 'not an object.';
    }
    let departure: Deviation['departure'];
    const dep = x.departure;
    if (isObj(dep) && dep.time !== undefined) {
        const t = parseTime(dep.time);
        if (!Number.isFinite(t)) {
            return '"departure.time" must be an ISO 8601 time with zone.';
        }
        departure = { kind: 'time', time: t };
    } else if (isObj(dep) && isNum(dep.waypoint) && Number.isInteger(dep.waypoint) && dep.waypoint >= 0 && dep.waypoint < nWaypoints - 1) {
        departure = { kind: 'waypoint', index: dep.waypoint };
    } else {
        return '"departure" must be {"time": …} or {"waypoint": index}.';
    }
    if (!Array.isArray(x.points)) {
        return '"points" must be an array.';
    }
    const points: DeviationPoint[] = [];
    for (const [i, p] of x.points.entries()) {
        if (!isObj(p) || !isNum(p.lat) || Math.abs(p.lat) > 90 || !isNum(p.lon) || Math.abs(p.lon) > 180) {
            return `points[${i}]: "lat"/"lon" missing or out of range.`;
        }
        const q: DeviationPoint = { lat: p.lat, lon: p.lon };
        if (typeof p.name === 'string' && p.name.trim()) {
            q.name = p.name.trim();
        }
        if (p.leg === 'GC') {
            q.leg = 'GC';
        } else if (p.leg !== undefined && p.leg !== 'RL') {
            return `points[${i}]: "leg" must be "RL" or "GC".`;
        }
        if (p.speedKn !== undefined && p.speedKn !== null) {
            if (!okSpeed(p.speedKn)) {
                return `points[${i}]: "speedKn" must be a number between 0 and 100.`;
            }
            q.speedKn = p.speedKn;
        }
        if (p.stayHours !== undefined && p.stayHours !== null) {
            if (!(isNum(p.stayHours) && p.stayHours >= 0)) {
                return `points[${i}]: "stayHours" must be a number >= 0.`;
            }
            if (p.stayHours > 0) {
                q.stayHours = p.stayHours;
            }
        }
        points.push(q);
    }
    const d: Deviation = { departure, points, rejoin: null };
    if (x.firstLeg === 'GC') {
        d.firstLeg = 'GC';
    }
    for (const k of ['firstLegSpeedKn', 'defaultSpeedKn'] as const) {
        if (x[k] !== undefined && x[k] !== null) {
            if (!okSpeed(x[k])) {
                return `"${k}" must be a number between 0 and 100.`;
            }
            d[k] = x[k] as number;
        }
    }
    if (isNum(x.rejoin) && Number.isInteger(x.rejoin) && x.rejoin >= 1 && x.rejoin < nWaypoints) {
        d.rejoin = x.rejoin;
    }
    return d;
}

function toExchangeDeviation(d: Deviation): ExchangeDeviation {
    return {
        departure: d.departure.kind === 'time' ? { time: iso(d.departure.time) } : { waypoint: d.departure.index },
        ...(d.firstLeg === 'GC' ? { firstLeg: 'GC' as const } : {}),
        ...(d.firstLegSpeedKn !== undefined ? { firstLegSpeedKn: d.firstLegSpeedKn } : {}),
        ...(d.defaultSpeedKn !== undefined ? { defaultSpeedKn: d.defaultSpeedKn } : {}),
        ...(d.rejoin != null ? { rejoin: d.rejoin } : {}),
        points: d.points.map(p => ({
            lat: p.lat,
            lon: p.lon,
            ...(p.name ? { name: p.name } : {}),
            ...(p.leg === 'GC' ? { leg: 'GC' as const } : {}),
            ...(p.speedKn !== undefined ? { speedKn: p.speedKn } : {}),
            ...(p.stayHours ? { stayHours: p.stayHours } : {}),
        })),
    };
}

/** Parses a JSON text in the exchange format. */
export function parseExchangeText(text: string): ValidationResult {
    let data: unknown;
    try {
        data = JSON.parse(text);
    } catch (e) {
        return { ok: false, errors: [`Not valid JSON: ${(e as Error).message}`] };
    }
    return fromExchange(data);
}

/** Quick check whether a text looks like exchange JSON (to route pasted text). */
export function looksLikeExchange(text: string): boolean {
    const t = text.trim();
    return t.startsWith('{') && /"format"\s*:\s*"voyage-tracker"/.test(t);
}

const iso = (ms: number) => new Date(ms).toISOString().replace(/\.000Z$/, 'Z');

/** Voyage → exchange object (what the plugin exports). */
export function toExchange(v: Voyage): ExchangeV1 {
    const out: ExchangeV1 = {
        format: EXCHANGE_FORMAT,
        version: 1,
        name: v.name ?? '',
        ...(v.vessel ? { vessel: v.vessel } : {}),
        etd: iso(v.etd),
        defaultSpeedKn: v.defaultSpeedKn,
        waypoints: v.waypoints.map(w => {
            const e: ExchangeWaypoint = { lat: w.lat, lon: w.lon };
            if (w.name) {
                e.name = w.name;
            }
            if (w.kind === 'port') {
                e.kind = 'port';
            }
            if (w.leg === 'GC') {
                e.leg = 'GC';
            }
            if (w.speedKn !== undefined) {
                e.speedKn = w.speedKn;
            }
            if (w.stayHours) {
                e.stayHours = w.stayHours;
            }
            return e;
        }),
        reports: sortReports(v.reports).map(r => ({
            time: iso(r.time),
            lat: r.lat,
            lon: r.lon,
            ...(r.speedKn !== undefined ? { speedKn: r.speedKn } : {}),
        })),
    };
    if (v.nextWaypoint != null) {
        out.nextWaypoint = v.nextWaypoint;
    }
    if (isValidOffset(v.utcOffsetMinutes)) {
        out.utcOffsetMinutes = v.utcOffsetMinutes;
    }
    if (v.deviation) {
        out.deviation = toExchangeDeviation(v.deviation);
    }
    return out;
}
