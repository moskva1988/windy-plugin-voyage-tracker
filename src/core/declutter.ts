/**
 * Which numbered labels to show so they never crowd: greedy by priority, a label is accepted only
 * if no accepted label lies closer than `minDist` (pixels or any unit). Pure and fast (grid hash),
 * used for the waypoint numbers on the Windy map and in the report charts.
 */
import { rhumbInverse } from './geo';
import type { Waypoint } from './voyage';

export interface Candidate {
    x: number;
    y: number;
    /** Higher = shown first */
    priority: number;
    /** Returned when the candidate is shown */
    index: number;
}

/** Indices (ascending) of the candidates to show: by priority (then index), at least `minDist` apart, at most `max`. */
export function declutter(cands: Candidate[], minDist: number, max = Infinity): number[] {
    const order = [...cands].sort((a, b) => b.priority - a.priority || a.index - b.index);
    const cell = Math.max(1e-9, minDist);
    const grid = new Map<string, Candidate[]>();
    const out: number[] = [];
    const d2 = minDist * minDist;
    for (const c of order) {
        if (out.length >= max) {
            break;
        }
        const gx = Math.floor(c.x / cell);
        const gy = Math.floor(c.y / cell);
        let free = true;
        for (let i = gx - 1; i <= gx + 1 && free; i++) {
            for (let j = gy - 1; j <= gy + 1 && free; j++) {
                for (const o of grid.get(`${i}:${j}`) ?? []) {
                    if ((o.x - c.x) ** 2 + (o.y - c.y) ** 2 < d2) {
                        free = false;
                        break;
                    }
                }
            }
        }
        if (!free) {
            continue;
        }
        const k = `${gx}:${gy}`;
        const list = grid.get(k);
        if (list) {
            list.push(c);
        } else {
            grid.set(k, [c]);
        }
        out.push(c.index);
    }
    return out.sort((a, b) => a - b);
}

/**
 * Priority of each plan waypoint for its number: first / last 100, ports 80, named 60, then by the
 * course change there (20 … 50), the rest 10.
 */
export function waypointPriorities(wps: Waypoint[]): number[] {
    const n = wps.length;
    return wps.map((w, i) => {
        if (i === 0 || i === n - 1) {
            return 100;
        }
        if (w.kind === 'port') {
            return 80;
        }
        if (w.name) {
            return 60;
        }
        const a = rhumbInverse(wps[i - 1], w);
        const b = rhumbInverse(w, wps[i + 1]);
        if (a.distanceNm < 1e-6 || b.distanceNm < 1e-6) {
            return 10;
        }
        let d = Math.abs(a.course - b.course) % 360;
        if (d > 180) {
            d = 360 - d;
        }
        return d >= 10 ? 20 + Math.min(30, d / 6) : 10;
    });
}
