/**
 * XML route files without a published specification:
 *
 * - Transas / Wärtsilä Navi-Sailor 4000 ".rt3" (XML variant). Layout as read by the Danish
 *   Maritime Authority's open-source parser (dma-enav/e-Navigation, Rt3RouteParser.java,
 *   Apache-2.0): root@RtName, WayPoints/WayPoint@WPName/@Lat/@Lon with Lat/Lon in MINUTES of arc,
 *   @LegType ("0" = rhumb line, otherwise great circle; taken as the leg FROM the waypoint, as in
 *   that parser), Calculations/Calculation/WayPointEx@Speed. Not verified against a manual or a
 *   real export. Some .rt3 files are binary; those cannot be read.
 * - Any other XML: a generic scan for the most frequent element that carries a latitude and a
 *   longitude (as attributes or child elements), in document order, with an optional name.
 */
import { parseLatLon } from '../coords';
import type { Waypoint } from '../voyage';
import type { ImportOutcome, SkippedLine } from './types';
import { attr, child, children, descendants, walk } from './xml';
import type { XmlElement } from './xml';

export function isRt3(root: XmlElement): boolean {
    const wps = descendants(root, 'WayPoints')[0];
    return !!wps && children(wps, 'WayPoint').some(w => attr(w, 'Lat') !== undefined && attr(w, 'Lon') !== undefined);
}

export function parseRt3Tree(root: XmlElement): ImportOutcome {
    const skipped: SkippedLine[] = [];
    const wpsEl = descendants(root, 'WayPoints')[0];
    const calc = descendants(root, 'Calculation')[0];
    const ex = calc ? descendants(calc, 'WayPointEx') : [];
    const waypoints: Waypoint[] = [];
    children(wpsEl, 'WayPoint').forEach((e, i) => {
        const lat = Number(attr(e, 'Lat')) / 60;
        const lon = Number(attr(e, 'Lon')) / 60;
        if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) {
            skipped.push({ line: i + 1, text: `WayPoint ${attr(e, 'WPName') ?? ''}`, error: 'invalid Lat/Lon' });
            return;
        }
        const w: Waypoint = { lat, lon };
        const name = attr(e, 'WPName')?.trim();
        if (name) {
            w.name = name;
        }
        const lt = attr(e, 'LegType');
        if (lt !== undefined && lt.trim() !== '' && lt.trim() !== '0') {
            w.leg = 'GC';
        }
        const sp = Number(ex[i] ? attr(ex[i], 'Speed') : NaN);
        if (sp > 0 && sp < 100) {
            w.speedKn = sp;
        }
        waypoints.push(w);
    });
    const name = attr(root, 'RtName')?.trim();
    if (!waypoints.length) {
        return {
            ok: false,
            format: 'Transas RT3 (XML)',
            basis: 'open-source',
            routes: [],
            notes: [],
            skipped,
            error: 'No WayPoint with a valid position in this RT3 file. Export the route as RTZ from Navi-Sailor instead.',
        };
    }
    return {
        ok: true,
        format: 'Transas RT3 (XML)',
        basis: 'open-source',
        routes: [{ ...(name ? { name } : {}), waypoints }],
        notes: ['RT3 layout is not publicly documented; it was read like the DMA open-source parser (positions in minutes). Compare a few positions with the ECDIS.'],
        skipped,
    };
}

const LAT_KEYS = ['lat', 'latitude', 'y', 'breite'];
const LON_KEYS = ['lon', 'long', 'lng', 'longitude', 'x', 'laenge'];
const NAME_KEYS = ['name', 'wpname', 'wptname', 'waypointname', 'label', 'title', 'id', 'ident'];

function valueOf(el: XmlElement, keys: string[]): string | undefined {
    for (const k of keys) {
        const a = attr(el, k);
        if (a !== undefined && a.trim()) {
            return a.trim();
        }
    }
    for (const k of keys) {
        const c = child(el, k);
        if (c && !c.children.length && c.text.trim()) {
            return c.text.trim();
        }
    }
    return undefined;
}

function angle(s: string, isLat: boolean): number {
    const t = s.replace(',', '.');
    if (/^[+-]?\d+(\.\d+)?$/.test(t)) {
        const v = Number(t);
        return Math.abs(v) <= (isLat ? 90 : 180) ? v : NaN;
    }
    const r = isLat ? parseLatLon(`${s} 0 0 E`) : parseLatLon(`0 0 N ${s}`);
    return r.ok ? (isLat ? r.value.lat : r.value.lon) : NaN;
}

/** Generic scan: groups elements by name, takes the largest group with valid positions. */
export function scanXml(root: XmlElement, label: string): ImportOutcome {
    const groups = new Map<string, Array<{ el: XmlElement; lat: number; lon: number }>>();
    walk(root, el => {
        const la = valueOf(el, LAT_KEYS);
        const lo = valueOf(el, LON_KEYS);
        if (la === undefined || lo === undefined) {
            return;
        }
        const lat = angle(la, true);
        const lon = angle(lo, false);
        if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
            return;
        }
        const key = el.name.toLowerCase();
        if (!groups.has(key)) {
            groups.set(key, []);
        }
        groups.get(key)!.push({ el, lat, lon });
    });
    let best: Array<{ el: XmlElement; lat: number; lon: number }> = [];
    let bestKey = '';
    for (const [k, g] of groups) {
        if (g.length > best.length) {
            best = g;
            bestKey = k;
        }
    }
    if (best.length < 2) {
        return {
            ok: false,
            format: label,
            basis: 'heuristic',
            routes: [],
            notes: [],
            skipped: [],
            error: `This XML file (root element <${root.qname}>) is not a known route format and no repeated elements with latitude/longitude were found. Export the route as RTZ or GPX instead.`,
        };
    }
    const waypoints = best.map(({ el, lat, lon }) => {
        const name = valueOf(el, NAME_KEYS);
        return { lat, lon, ...(name && !/^\d+$/.test(name) ? { name } : {}) } as Waypoint;
    });
    return {
        ok: true,
        format: `${label} — <${bestKey}> elements`,
        basis: 'heuristic',
        routes: [{ waypoints }],
        notes: [`Unknown XML layout: ${best.length} <${bestKey}> elements with latitude/longitude were used in file order. Check the result.`],
        skipped: [],
    };
}
