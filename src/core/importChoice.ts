/**
 * What loading something over a voyage does, as the operator chose it: a NEW voyage (a new id in
 * the voyage log) or AMEND this voyage (the same id, the log goes on). Pure logic.
 */
import { emptyVoyage, sortReports } from './voyage';
import type { PositionReport, Voyage, Waypoint } from './voyage';

export type ImportChoice = 'new' | 'amend';

/** The voyage has something to keep (waypoints or position reports): the operator is asked. */
export function hasContent(v: Pick<Voyage, 'waypoints' | 'reports'>): boolean {
    return v.waypoints.length > 0 || v.reports.length > 0;
}

/**
 * Position reports of both, by report time; at an equal time the incoming one wins. Reports are
 * facts: an amendment from another device never erases them.
 */
export function mergeReports(current: PositionReport[], incoming: PositionReport[]): PositionReport[] {
    const byT = new Map<number, PositionReport>();
    for (const r of current) {
        byT.set(r.time, r);
    }
    for (const r of incoming) {
        byT.set(r.time, r);
    }
    return sortReports([...byT.values()]);
}

/** Amend this voyage with a whole incoming voyage: its content, the reports of both. */
export function amendVoyage(current: Voyage, incoming: Voyage): Voyage {
    return { ...incoming, reports: mergeReports(current.reports, incoming.reports) };
}

/** A route from a file: the waypoints, and the ETD / name when the operator took them from the file. */
export interface RouteImport {
    waypoints: Waypoint[];
    etd?: number;
    name?: string;
}

/** Amend this voyage with a route: waypoints replaced, reports and everything else kept. */
export function amendRoute(current: Voyage, d: RouteImport): Voyage {
    return {
        ...current,
        waypoints: d.waypoints,
        nextWaypoint: null,
        ...(d.etd !== undefined ? { etd: d.etd } : {}),
        ...(d.name ? { name: d.name } : {}),
    };
}

/**
 * A new voyage from a route: its waypoints, its name / ETD when given (else an empty name and a new
 * voyage's ETD); vessel, default speed and ship's clock kept (same ship); no reports, no deviation.
 */
export function newVoyageFromRoute(current: Voyage, d: RouteImport, now = Date.now()): Voyage {
    const v = emptyVoyage(now);
    return {
        ...v,
        name: d.name ?? '',
        ...(current.vessel ? { vessel: current.vessel } : {}),
        defaultSpeedKn: current.defaultSpeedKn,
        ...(current.utcOffsetMinutes !== undefined ? { utcOffsetMinutes: current.utcOffsetMinutes } : {}),
        waypoints: d.waypoints,
        ...(d.etd !== undefined ? { etd: d.etd } : {}),
    };
}

/** The voyage log id after the choice: kept on Amend, new on New voyage. */
export function logIdAfter(choice: ImportChoice, currentId: string, makeId: () => string): string {
    return choice === 'amend' ? currentId : makeId();
}
