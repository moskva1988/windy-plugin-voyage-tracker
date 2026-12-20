/**
 * Append a route to the voyage: the new waypoints go after the last one; the voyage keeps its name,
 * ETD, default speed, reports, ship's clock and deviation. When the first new waypoint is the voyage's
 * last one (closer than JOIN_NM), it is not repeated: its leg type and speed go to the last waypoint.
 */
import { rhumbInverse } from './geo';
import type { Voyage, Waypoint } from './voyage';

/** Points closer than this are the same place at the junction, NM. */
export const JOIN_NM = 0.05;

export function appendRoute(v: Voyage, add: Waypoint[]): { voyage: Voyage; added: number; joined: boolean } {
    const wps = v.waypoints.map(w => ({ ...w }));
    let list = add;
    let joined = false;
    const last = wps[wps.length - 1];
    if (last && add.length && rhumbInverse(last, add[0]).distanceNm < JOIN_NM) {
        const first = add[0];
        wps[wps.length - 1] = {
            ...last,
            ...(first.leg !== undefined ? { leg: first.leg } : {}),
            ...(first.speedKn !== undefined ? { speedKn: first.speedKn } : {}),
        };
        list = add.slice(1);
        joined = true;
    }
    return { voyage: { ...v, waypoints: [...wps, ...list.map(w => ({ ...w }))], nextWaypoint: null }, added: list.length, joined };
}
