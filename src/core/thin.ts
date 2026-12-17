/**
 * Route thinning (Douglas–Peucker) for short voyage links / QR codes. Pure: no Windy, no DOM.
 *
 * Only plain route points can go. Always kept: first and last, ports, named points, points with a
 * stay, points where the leg type or the leg speed changes, and the waypoints a deviation or the
 * "next waypoint" override refer to (their indices are remapped). Between two kept points, the
 * point farthest from the leg (rhumb line or great circle, as sailed) is kept while it is farther
 * than the tolerance — the classic Douglas–Peucker recursion.
 */
import { makeLeg } from './geo';
import type { LatLon, LegType } from './geo';
import type { Voyage, Waypoint } from './voyage';

export interface ThinResult {
    voyage: Voyage;
    /** Original indices of the kept waypoints, ascending */
    kept: number[];
    /** Largest distance of a removed point from the thinned route, NM (0 when nothing was removed) */
    maxDevNm: number;
}

const legOf = (w: Waypoint): LegType => w.leg ?? 'RL';

/** Distance (NM) from p to the leg a → b sailed as `type` (sampled; exact enough below ~1 NM). */
export function distanceToLegNm(p: LatLon, a: LatLon, b: LatLon, type: LegType): number {
    const leg = makeLeg(a, b, type);
    const n = Math.max(1, Math.min(64, Math.ceil(leg.distanceNm / 15)));
    const pts: LatLon[] = [];
    for (let k = 0; k <= n; k++) {
        pts.push(k === 0 ? a : k === n ? b : leg.at((leg.distanceNm * k) / n));
    }
    // local plane around p, NM
    const cos = Math.cos((p.lat * Math.PI) / 180);
    const xy = (q: LatLon): [number, number] => {
        let dl = q.lon - p.lon;
        dl -= 360 * Math.round(dl / 360);
        return [dl * 60 * cos, (q.lat - p.lat) * 60];
    };
    let best = Infinity;
    for (let k = 0; k < pts.length - 1; k++) {
        const [x1, y1] = xy(pts[k]);
        const [x2, y2] = xy(pts[k + 1]);
        const dx = x2 - x1;
        const dy = y2 - y1;
        const len2 = dx * dx + dy * dy;
        const t = len2 > 0 ? Math.max(0, Math.min(1, -(x1 * dx + y1 * dy) / len2)) : 0;
        best = Math.min(best, Math.hypot(x1 + t * dx, y1 + t * dy));
    }
    return best;
}

/** Indices that must stay whatever the tolerance. */
export function anchorIndices(v: Voyage): Set<number> {
    const w = v.waypoints;
    const keep = new Set<number>();
    if (!w.length) {
        return keep;
    }
    keep.add(0);
    keep.add(w.length - 1);
    w.forEach((p, i) => {
        const prev = i > 0 ? w[i - 1] : null;
        if (
            p.kind === 'port' ||
            (p.name ?? '').trim() !== '' ||
            (p.stayHours ?? 0) > 0 ||
            (prev && (legOf(prev) !== legOf(p) || (prev.speedKn ?? 0) !== (p.speedKn ?? 0)))
        ) {
            keep.add(i);
        }
    });
    if (v.nextWaypoint != null) {
        keep.add(v.nextWaypoint);
    }
    const d = v.deviation;
    if (d?.departure.kind === 'waypoint') {
        keep.add(d.departure.index);
    }
    if (d?.rejoin != null) {
        keep.add(d.rejoin);
    }
    return keep;
}

/** Thins the route at `toleranceNm`; the rest of the voyage is kept (indices remapped). */
export function thinVoyage(v: Voyage, toleranceNm: number): ThinResult {
    const w = v.waypoints;
    const anchors = [...anchorIndices(v)].filter(i => i >= 0 && i < w.length).sort((a, b) => a - b);
    const keep = new Set(anchors);
    let maxDevNm = 0;
    const dp = (i: number, j: number) => {
        if (j - i < 2) {
            return;
        }
        let far = -1;
        let farD = -1;
        for (let k = i + 1; k < j; k++) {
            const d = distanceToLegNm(w[k], w[i], w[j], legOf(w[i]));
            if (d > farD) {
                farD = d;
                far = k;
            }
        }
        if (farD > toleranceNm) {
            keep.add(far);
            dp(i, far);
            dp(far, j);
        } else {
            maxDevNm = Math.max(maxDevNm, farD);
        }
    };
    for (let a = 0; a < anchors.length - 1; a++) {
        dp(anchors[a], anchors[a + 1]);
    }
    const kept = [...keep].sort((a, b) => a - b);
    const map = new Map(kept.map((old, i) => [old, i]));
    const out: Voyage = { ...v, waypoints: kept.map(i => w[i]) };
    if (v.nextWaypoint != null) {
        out.nextWaypoint = map.get(v.nextWaypoint) ?? null;
    }
    if (v.deviation) {
        const d = v.deviation;
        out.deviation = {
            ...d,
            departure: d.departure.kind === 'waypoint' ? { kind: 'waypoint', index: map.get(d.departure.index) ?? 0 } : d.departure,
            ...(d.rejoin != null ? { rejoin: map.get(d.rejoin) ?? null } : {}),
        };
    }
    return { voyage: out, kept, maxDevNm: kept.length === w.length ? 0 : maxDevNm };
}
