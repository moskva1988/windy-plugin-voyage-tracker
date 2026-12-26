/**
 * A voyage in several QR codes, and route sections — the pure part (no Windy, no DOM).
 *
 * Sender: what is sent is a `QrSource` — the whole voyage, the voyage "from ship" (the rest of the
 * voyage from the last waypoint passed, as a voyage of its own) or a section WP a…b. core/qrlink.ts
 * fits it into one code or splits it into parts. Part 1 of a whole voyage / From ship carries the
 * voyage header (name, vessel, ETD, speed, ship's clock) and the reports; later parts and every
 * section carry route points only. A part that does not start at the first waypoint of what is sent
 * begins with the JUNCTION: the waypoint before its first own waypoint, with its attributes.
 *
 * Receiver: a token without a junction is a whole voyage (the usual New / Amend / Append card); a
 * token with one continues the route on this device only when the junction is this route's last
 * waypoint (`junctionMatches`); `appendPart` then replaces that waypoint by the junction (the
 * sender's attributes) and adds the part's own waypoints.
 */
import type { PartMarker } from './deeplink';
import { buildTrack } from './track';
import type { Voyage, Waypoint } from './voyage';

export type SendMode = 'whole' | 'ship' | 'section';

export interface QrSource {
    /** Voyage whose waypoints are sent (From ship: the cut voyage); its header goes in part 1 when `header` */
    voyage: Voyage;
    /** Sender's waypoint number before voyage.waypoints[0] (From ship: the cut waypoint index) */
    offset: number;
    /** Own range, 0-based indices into voyage.waypoints */
    from: number;
    to: number;
    /** Part 1 carries the voyage header and the reports (whole voyage, From ship) */
    header: boolean;
    /** The whole voyage: as one code exactly today's token (deviation included when it fits) */
    whole: boolean;
}

export function wholeSource(v: Voyage): QrSource {
    return { voyage: v, offset: 0, from: 0, to: v.waypoints.length - 1, header: true, whole: true };
}

/** Section WP `fromWp`…`toWp` (1-based, clamped to the route; from < to). */
export function sectionSource(v: Voyage, fromWp: number, toWp: number): QrSource {
    const r = clampSection(v.waypoints.length, fromWp, toWp);
    return { voyage: v, offset: 0, from: r.from - 1, to: r.to - 1, header: false, whole: false };
}

/** 1-based section numbers clamped to a route of `n` waypoints, from < to. */
export function clampSection(n: number, fromWp: number, toWp: number): { from: number; to: number } {
    const int = (x: number, d: number) => (Number.isFinite(x) ? Math.round(x) : d);
    const to = Math.max(2, Math.min(n, int(toWp, n)));
    const from = Math.max(1, Math.min(to - 1, int(fromWp, 1)));
    return { from, to };
}

export type FromShip = { ok: true; voyage: Voyage; cut: number } | { ok: false; why: string };

/**
 * The rest of the voyage as a voyage of its own: the route from waypoint `cut` (0-based) to the end,
 * ETD = the calculated time the ship left that waypoint, the reports later than that. Its calculated
 * positions after the cut are those of the voyage (tests in test/qrparts.test.ts).
 *
 * Cut: with reports, at the last waypoint passed before the LAST report (an earlier one if needed, so
 * that report is strictly after the new ETD and travels with it); without reports, at the last
 * waypoint reached at `now`. A report speed that is in force but given before the cut is put on the
 * first carried report (the same speed then applies after the last report). Not offered before
 * departure, after arrival, with a weather deviation (positions then follow the deviation), with the
 * next waypoint set by hand (a link does not carry it), or when the route is incomplete.
 */
export function fromShipVoyage(v: Voyage, now: number): FromShip {
    if (v.deviation) {
        return { ok: false, why: 'Not with a weather deviation' };
    }
    let track;
    try {
        track = buildTrack(v);
    } catch {
        return { ok: false, why: 'Route incomplete' };
    }
    if (now < track.start) {
        return { ok: false, why: 'Voyage not started' };
    }
    if (now >= track.end) {
        return { ok: false, why: 'Voyage ended' };
    }
    const last = track.lastReport;
    if (last && track.nextWaypoint !== track.autoNextWaypoint) {
        return { ok: false, why: 'Next waypoint set by hand' };
    }
    /** Time the ship left waypoint c: start of the first sail heading beyond it. */
    const leftAt = (c: number): number => {
        if (c === 0) {
            return track.start;
        }
        const s = track.segments.find(g => g.kind === 'sail' && g.toWaypoint > c);
        return s ? s.t0 : track.end;
    };
    let cut: number;
    if (last) {
        cut = track.nextWaypoint - 1;
        while (cut > 0 && !(last.time > leftAt(cut))) {
            cut--;
        }
    } else {
        cut = 0;
        track.waypoints.forEach((w, i) => {
            if (i > 0 && w.eta !== null && w.eta <= now) {
                cut = i;
            }
        });
    }
    const etd = leftAt(cut);
    const reports = v.reports.filter(r => r.time > etd).map(r => ({ ...r }));
    if (last && reports.length && !reports.some(r => r.speedKn !== undefined && r.speedKn > 0)) {
        // the speed in force (most recent report speed) was given before the cut
        let speed: number | undefined;
        let prev: number | undefined;
        for (const r of [...v.reports].sort((a, b) => a.time - b.time)) {
            if (r.time > v.etd && r.time !== prev && r.speedKn !== undefined && r.speedKn > 0) {
                speed = r.speedKn;
            }
            if (r.time > v.etd) {
                prev = r.time;
            }
        }
        if (speed !== undefined) {
            reports.sort((a, b) => a.time - b.time)[0].speedKn = speed;
        }
    }
    const out: Voyage = { ...v, etd, waypoints: v.waypoints.slice(cut).map(w => ({ ...w })), reports, nextWaypoint: null };
    delete out.deviation;
    return { ok: true, voyage: out, cut };
}

export function shipSource(v: Voyage, now: number): QrSource | null {
    const r = fromShipVoyage(v, now);
    return r.ok ? { voyage: r.voyage, offset: r.cut, from: 0, to: r.voyage.waypoints.length - 1, header: true, whole: false } : null;
}

/**
 * The voyage of one part: own waypoints `s`…`e` (0-based in src.voyage), preceded by the junction
 * when s > 0. With `header`: the voyage's name, vessel, ETD, speed, clock and reports; otherwise route
 * points only (ETD and default speed of the voyage, as the token needs them).
 */
export function partVoyage(src: QrSource, s: number, e: number, header: boolean): Voyage {
    const v = src.voyage;
    const waypoints: Waypoint[] = v.waypoints.slice(s > 0 ? s - 1 : 0, e + 1).map(w => ({ ...w }));
    if (header) {
        const out: Voyage = { ...v, waypoints, reports: v.reports.map(r => ({ ...r })), nextWaypoint: null };
        delete out.deviation;
        return out;
    }
    return { name: '', etd: v.etd, defaultSpeedKn: v.defaultSpeedKn, waypoints, reports: [], nextWaypoint: null };
}

export function partMarker(src: QrSource, s: number, e: number, part: number, total: number): PartMarker {
    return { part, total, first: src.offset + s + 1, last: src.offset + e + 1, junction: s > 0, offset: src.offset };
}

// ---------- receiving ----------

const E5 = (x: number) => Math.round(x * 1e5) / 1e5;
/** Allowed difference of the junction and this route's last waypoint, degrees (after 1e-5 rounding) */
export const JUNCTION_TOL_DEG = 2e-5;

/** The incoming part's junction is this route's last waypoint. */
export function junctionMatches(device: Voyage, incoming: Voyage): boolean {
    const a = device.waypoints[device.waypoints.length - 1];
    const b = incoming.waypoints[0];
    if (!a || !b) {
        return false;
    }
    let dLon = Math.abs(E5(a.lon) - E5(b.lon));
    dLon = Math.min(dLon, 360 - dLon);
    return Math.abs(E5(a.lat) - E5(b.lat)) <= JUNCTION_TOL_DEG + 1e-9 && dLon <= JUNCTION_TOL_DEG + 1e-9;
}

/**
 * Appends a part: this route's last waypoint is replaced by the junction (with the sender's
 * attributes), then the part's own waypoints follow. Everything else of the voyage stays.
 */
export function appendPart(device: Voyage, incoming: Voyage): Voyage {
    return {
        ...device,
        waypoints: [...device.waypoints.slice(0, -1).map(w => ({ ...w })), ...incoming.waypoints.map(w => ({ ...w }))],
    };
}

/** Card title: "Route part 2 of 3", or "Route section" for a single-code section. */
export function partTitle(p: PartMarker): string {
    return p.total > 1 ? `Route part ${p.part} of ${p.total}` : 'Route section';
}

/** "WP 71–140 · 70 points" */
export function partRange(p: PartMarker): string {
    return `WP ${p.first}–${p.last} · ${p.last - p.first + 1} points`;
}

/** Red line of a part that does not continue this route. */
export function partMismatch(p: PartMarker, device: Voyage): string {
    const n = device.waypoints.length;
    return n ? `Starts at WP ${p.first}. Route here ends at WP ${n + p.offset}.` : `Starts at WP ${p.first}. No route here yet.`;
}

/** Flash after a part was appended; `routeLen` = waypoints in the route now. */
export function partAppendedText(p: PartMarker, routeLen: number): string {
    if (p.total === 1) {
        return `Section appended: WP ${p.first}–${p.last}`;
    }
    if (p.part < p.total) {
        return `Part ${p.part} of ${p.total} appended: ${p.last - p.first + 1} points — scan part ${p.part + 1}`;
    }
    return `Part ${p.part} of ${p.total} appended: ${routeLen} points in the route`;
}

/** Tail of the flash after part 1 of several was loaded as a whole voyage. */
export function nextPartTail(p: PartMarker | undefined): string {
    return p && p.total > 1 && p.part < p.total ? ` — scan part ${p.part + 1} of ${p.total}` : '';
}
