/**
 * What the waypoint list shows — pure logic for components/WaypointList.svelte.
 *
 * Long routes (hundreds of unnamed route points) are folded: named points, ports, the first and
 * last point and points with leg settings are always listed; runs of plain route points become a
 * "… N route points" group. An OPEN group lists its points as ordinary rows (`sub` only indents
 * them): a point in a group is a full waypoint — port, RL/GC, speed and stay can be set on it like
 * on any other. (Before 0.3.3 an open group showed name and position only, so points appended to a
 * long route looked like a different kind of point.)
 */
import type { Waypoint } from './voyage';

/** Routes up to this many waypoints are listed in full, without groups. */
export const FOLD_OVER = 40;
/** At most this many points of one open group are listed. */
export const GROUP_PAGE = 200;

export type WaypointItem =
    | { type: 'row'; index: number; key: string; sub?: boolean }
    | { type: 'group'; start: number; end: number; key: string }
    | { type: 'more'; count: number; key: string };

/** Always listed: ends, named points, ports and points that carry leg settings. */
export function isImportant(w: Waypoint, i: number, n: number): boolean {
    return i === 0 || i === n - 1 || !!w.name || w.kind === 'port' || w.leg === 'GC' || w.speedKn !== undefined || !!w.stayHours;
}

/** The list items for `wps`; `open` holds the start index of every opened group. */
export function waypointItems(wps: Waypoint[], open: ReadonlySet<number>): WaypointItem[] {
    const n = wps.length;
    if (n <= FOLD_OVER) {
        return wps.map((_, i) => ({ type: 'row', index: i, key: `r${i}` }));
    }
    const out: WaypointItem[] = [];
    const pushGroup = (start: number, end: number) => {
        out.push({ type: 'group', start, end, key: `g${start}` });
        if (!open.has(start)) {
            return;
        }
        const shownEnd = Math.min(end, start + GROUP_PAGE - 1);
        for (let k = start; k <= shownEnd; k++) {
            out.push({ type: 'row', index: k, key: `r${k}`, sub: true });
        }
        if (end > shownEnd) {
            out.push({ type: 'more', count: end - shownEnd, key: `m${start}` });
        }
    };
    let runStart = -1;
    for (let i = 0; i < n; i++) {
        if (isImportant(wps[i], i, n)) {
            if (runStart >= 0) {
                pushGroup(runStart, i - 1);
                runStart = -1;
            }
            out.push({ type: 'row', index: i, key: `r${i}` });
        } else if (runStart < 0) {
            runStart = i;
        }
    }
    if (runStart >= 0) {
        pushGroup(runStart, n - 1);
    }
    return out;
}
