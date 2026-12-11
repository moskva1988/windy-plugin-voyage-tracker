/**
 * Plausibility checks on an imported route (warnings, never failures) and the small route
 * transformations the import preview offers (swap lat/lon, reverse).
 */
import { makeLeg } from '../geo';
import type { Waypoint } from '../voyage';

export const LONG_LEG_NM = 5000;

export function legDistanceNm(a: Waypoint, b: Waypoint): number {
    return makeLeg(a, b, a.leg ?? 'RL').distanceNm;
}

export function routeDistanceNm(w: Waypoint[]): number {
    let d = 0;
    for (let i = 1; i < w.length; i++) {
        d += legDistanceNm(w[i - 1], w[i]);
    }
    return d;
}

const label = (w: Waypoint[], i: number) => `${i + 1}${w[i].name ? ` (${w[i].name})` : ''}`;

/** Warnings about a route that is probably mis-read. */
export function checkRoute(w: Waypoint[]): string[] {
    const out: string[] = [];
    if (w.length < 2) {
        out.push(
            w.length === 0
                ? 'No waypoints were found.'
                : 'Only one waypoint was found — a route needs at least two.',
        );
        return out;
    }
    const first = w[0];
    if (w.every(p => p.lat === first.lat && p.lon === first.lon)) {
        out.push('All waypoints have the same position — the coordinate columns were probably not recognised correctly.');
        return out;
    }
    let dup = 0;
    for (let i = 1; i < w.length; i++) {
        if (w[i].lat === w[i - 1].lat && w[i].lon === w[i - 1].lon) {
            dup++;
        }
    }
    if (dup) {
        out.push(`${dup} waypoint${dup > 1 ? 's repeat' : ' repeats'} the previous position.`);
    }
    const polar = w.filter(p => Math.abs(p.lat) > 85).length;
    if (polar && w.every(p => Math.abs(p.lon) <= 90)) {
        out.push(
            `${polar} waypoint${polar > 1 ? 's are' : ' is'} above 85° latitude — latitude and longitude may be swapped (use "Swap lat/lon").`,
        );
    }
    for (let i = 1; i < w.length; i++) {
        const d = legDistanceNm(w[i - 1], w[i]);
        if (d > LONG_LEG_NM) {
            out.push(
                `Leg ${label(w, i - 1)} → ${label(w, i)} is ${Math.round(d)} NM long — check the hemisphere letters or signs of these waypoints.`,
            );
        }
    }
    // Crossing the antimeridian back and forth: legs whose plain longitude jump exceeds 180°
    let crossings = 0;
    let lastDir = 0;
    let reversals = 0;
    for (let i = 1; i < w.length; i++) {
        const d = w[i].lon - w[i - 1].lon;
        if (Math.abs(d) > 180) {
            const dir = Math.sign(d);
            crossings++;
            if (lastDir && dir !== lastDir) {
                reversals++;
            }
            lastDir = dir;
        }
    }
    if (crossings >= 3 && reversals >= 2) {
        out.push(
            `The track crosses the 180° meridian ${crossings} times back and forth — some E/W letters or longitude signs are probably wrong.`,
        );
    }
    return out;
}

/** Swaps latitude and longitude of every waypoint (invalid results are kept out by the caller). */
export function swapLatLon(w: Waypoint[]): Waypoint[] | null {
    if (w.some(p => Math.abs(p.lon) > 90)) {
        return null;
    }
    return w.map(p => ({ ...p, lat: p.lon, lon: p.lat }));
}

/**
 * Reverses the route. Leg type and speed belong to the leg FROM a waypoint, so they move to the
 * other end of the same leg; stays stay with their waypoint.
 */
export function reverseWaypoints(w: Waypoint[]): Waypoint[] {
    const n = w.length;
    const out: Waypoint[] = [];
    for (let k = 0; k < n; k++) {
        const src = w[n - 1 - k];
        const legSrc = w[n - 2 - k]; // the leg (n-2-k) → (n-1-k) is now (k) → (k+1)
        const p: Waypoint = { lat: src.lat, lon: src.lon };
        if (src.name) {
            p.name = src.name;
        }
        if (src.kind) {
            p.kind = src.kind;
        }
        if (src.stayHours) {
            p.stayHours = src.stayHours;
        }
        if (legSrc?.leg) {
            p.leg = legSrc.leg;
        }
        if (legSrc?.speedKn !== undefined) {
            p.speedKn = legSrc.speedKn;
        }
        out.push(p);
    }
    return out;
}
