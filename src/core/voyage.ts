/** Voyage data model shared by the core, the plugin UI and the exchange format. */
import type { LegType } from './geo';

export type WaypointKind = 'port' | 'wp';

export interface Waypoint {
    lat: number;
    lon: number;
    name?: string;
    /** 'port' or plain route point ('wp', default) */
    kind?: WaypointKind;
    /** Sailing of the leg FROM this waypoint to the next (default RL) */
    leg?: LegType;
    /** Speed of the leg FROM this waypoint to the next, knots (default: voyage default) */
    speedKn?: number;
    /** Hours spent at this waypoint before sailing on (default 0). Ignored for the first and last. */
    stayHours?: number;
}

export interface PositionReport {
    /** UTC, ms since epoch */
    time: number;
    lat: number;
    lon: number;
    /** New speed from this report on, knots (overrides plan speeds for the rest of the voyage) */
    speedKn?: number;
}

/** A point of a weather deviation (see deviation.ts). */
export interface DeviationPoint {
    lat: number;
    lon: number;
    name?: string;
    /** Sailing of the leg FROM this point (default RL) */
    leg?: LegType;
    /** Speed of the leg FROM this point, knots (default: the deviation default speed) */
    speedKn?: number;
    /** Hours waiting here (heaving-to) before sailing on */
    stayHours?: number;
}

/** Where the deviation leaves the plan: the planned position at a time, or a plan waypoint. */
export type DeviationDeparture = { kind: 'time'; time: number } | { kind: 'waypoint'; index: number };

export interface Deviation {
    departure: DeviationDeparture;
    /** Sailing of the first leg (departure → first point), default RL */
    firstLeg?: LegType;
    /** Speed of the first leg, knots (default: the deviation default speed) */
    firstLegSpeedKn?: number;
    /** Default speed on the deviation, knots (default: the plan speed at the departure) */
    defaultSpeedKn?: number;
    points: DeviationPoint[];
    /** Plan waypoint where the deviation rejoins the plan; null/undefined = automatic */
    rejoin?: number | null;
}

export interface Voyage {
    name?: string;
    vessel?: string;
    /** Departure from the first waypoint, UTC ms */
    etd: number;
    defaultSpeedKn: number;
    waypoints: Waypoint[];
    reports: PositionReport[];
    /**
     * Manual override of the next waypoint after the latest report (index into waypoints),
     * null/undefined = automatic.
     */
    nextWaypoint?: number | null;
    /**
     * Ship's clock chosen for display and entry, minutes east of UTC (−720…840); undefined = UTC.
     * Never used in calculations — all times stay UTC ms.
     */
    utcOffsetMinutes?: number;
    /** Optional weather deviation from the plan (see deviation.ts) */
    deviation?: Deviation;
}

export function emptyVoyage(now = Date.now()): Voyage {
    const hour = 3600_000;
    return {
        name: '',
        etd: Math.ceil(now / hour) * hour,
        defaultSpeedKn: 12,
        waypoints: [],
        reports: [],
        nextWaypoint: null,
    };
}

export function sortReports(reports: PositionReport[]): PositionReport[] {
    return [...reports].sort((a, b) => a.time - b.time);
}

export function isValidSpeed(v: unknown): v is number {
    return typeof v === 'number' && Number.isFinite(v) && v > 0 && v < 100;
}

/** Problems that prevent a schedule from being built. */
export function voyageProblems(v: Voyage): string[] {
    const p: string[] = [];
    if (v.waypoints.length < 2) {
        p.push('At least two waypoints are needed.');
    }
    if (!Number.isFinite(v.etd)) {
        p.push('ETD is not set.');
    }
    if (!isValidSpeed(v.defaultSpeedKn)) {
        p.push('Default speed must be between 0 and 100 kn.');
    }
    v.waypoints.forEach((w, i) => {
        if (!Number.isFinite(w.lat) || Math.abs(w.lat) > 90 || !Number.isFinite(w.lon) || Math.abs(w.lon) > 180) {
            p.push(`Waypoint ${i + 1}: invalid position.`);
        }
        if (w.speedKn !== undefined && !isValidSpeed(w.speedKn)) {
            p.push(`Waypoint ${i + 1}: invalid leg speed.`);
        }
        if (w.stayHours !== undefined && !(Number.isFinite(w.stayHours) && w.stayHours >= 0)) {
            p.push(`Waypoint ${i + 1}: invalid stay.`);
        }
    });
    return p;
}
