/**
 * State → result of the import preview, so the Svelte component only renders: chosen route of a
 * multi-route file, edited table mapping, swap lat/lon, reverse, plus warnings and totals.
 */
import type { Waypoint } from '../voyage';
import { checkRoute, reverseWaypoints, routeDistanceNm, swapLatLon } from './sanity';
import { applyMapping } from './table';
import type { ColumnMapping, ImportOutcome, SkippedLine, TableModel } from './types';

export interface PreviewState {
    routeIndex: number;
    /** Edited mapping for tables (defaults to the inferred one) */
    mapping?: ColumnMapping;
    swap: boolean;
    reverse: boolean;
}

export interface PreviewResult {
    waypoints: Waypoint[];
    skipped: SkippedLine[];
    warnings: string[];
    distanceNm: number;
    /** Swapping is impossible (some longitude beyond ±90°) */
    swapInvalid: boolean;
    hasSpeeds: boolean;
    hasLegTypes: boolean;
    etd?: number;
    name?: string;
    timingSource?: string;
}

export function buildPreview(o: ImportOutcome, s: PreviewState): PreviewResult {
    const route = o.routes[Math.min(s.routeIndex, Math.max(0, o.routes.length - 1))];
    let waypoints: Waypoint[] = route?.waypoints ?? [];
    let skipped = o.skipped;
    if (o.table) {
        const res = applyMapping(o.table.data, s.mapping ?? o.table.mapping);
        waypoints = res.waypoints;
        skipped = res.skipped;
    }
    let swapInvalid = false;
    if (s.swap) {
        const sw = swapLatLon(waypoints);
        if (sw) {
            waypoints = sw;
        } else {
            swapInvalid = true;
        }
    }
    if (s.reverse) {
        waypoints = reverseWaypoints(waypoints);
    }
    const warnings = checkRoute(waypoints);
    if (swapInvalid) {
        warnings.unshift('Latitude and longitude cannot be swapped: some longitudes are beyond ±90°.');
    }
    return {
        waypoints,
        skipped,
        warnings,
        distanceNm: waypoints.length >= 2 ? routeDistanceNm(waypoints) : 0,
        swapInvalid,
        hasSpeeds: waypoints.some(w => w.speedKn !== undefined),
        hasLegTypes: waypoints.some(w => w.leg !== undefined),
        etd: s.reverse ? undefined : route?.etd,
        name: route?.name,
        timingSource: route?.timingSource,
    };
}

/** The header row (if any) and the first `n` data rows of a table, for the mapping editor. */
export function sampleRows(t: TableModel, n = 8): { header: string[] | null; rows: Array<{ line: number; cells: string[] }> } {
    const { data } = t;
    const rows: Array<{ line: number; cells: string[] }> = [];
    for (let i = data.headerRow + 1; i < data.rows.length && rows.length < n; i++) {
        const r = data.rows[i];
        if (r.some(c => /\d/.test(c)) && !/^\s*\/\//.test(r[0] ?? '')) {
            rows.push({ line: i + 1, cells: Array.from({ length: data.columnCount }, (_, k) => r[k] ?? '') });
        }
    }
    const header =
        data.headerRow >= 0
            ? Array.from({ length: data.columnCount }, (_, k) => (data.rows[data.headerRow][k] ?? '').replace(/^\/\/\s*/, ''))
            : null;
    return { header, rows };
}
