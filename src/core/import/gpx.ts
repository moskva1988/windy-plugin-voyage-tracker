/**
 * GPX 1.0 / 1.1 (https://www.topografix.com/GPX/1/1/ , https://www.topografix.com/gpx_manual.asp).
 * Every <rte> is a route (rtept@lat/@lon, <name>); every <trk> is a route (all <trkseg>/<trkpt>
 * joined); loose <wpt> elements together form one more route, in file order. Extensions are
 * ignored. GPX has no standard leg type or planned speed.
 */
import type { Waypoint } from '../voyage';
import type { ImportedRoute, ImportOutcome, SkippedLine } from './types';
import { attr, childText, children, descendants } from './xml';
import type { XmlElement } from './xml';

function points(els: XmlElement[], tag: string, skipped: SkippedLine[], withNames: boolean): Waypoint[] {
    const out: Waypoint[] = [];
    els.forEach((e, i) => {
        const lat = Number(attr(e, 'lat'));
        const lon = Number(attr(e, 'lon'));
        if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180 || attr(e, 'lat') === undefined) {
            skipped.push({ line: i + 1, text: `<${tag}>`, error: 'invalid lat/lon' });
            return;
        }
        const name = withNames ? childText(e, 'name') : undefined;
        out.push({ lat, lon, ...(name ? { name } : {}) });
    });
    return out;
}

export function parseGpxTree(root: XmlElement): ImportOutcome {
    const version = attr(root, 'version') ?? '';
    const format = `GPX${version ? ` ${version}` : ''}`;
    const skipped: SkippedLine[] = [];
    const routes: ImportedRoute[] = [];
    descendants(root, 'rte').forEach((r, i) => {
        const w = points(children(r, 'rtept'), 'rtept', skipped, true);
        if (w.length) {
            routes.push({ name: childText(r, 'name') ?? `Route ${i + 1}`, waypoints: w });
        }
    });
    descendants(root, 'trk').forEach((t, i) => {
        // Track points are positions, not named waypoints: keep names only for short tracks
        const pts = descendants(t, 'trkpt');
        const w = points(pts, 'trkpt', skipped, pts.length <= 200);
        if (w.length) {
            routes.push({ name: `${childText(t, 'name') ?? `Track ${i + 1}`} (track)`, waypoints: w });
        }
    });
    const wpts = children(root, 'wpt');
    if (wpts.length) {
        const w = points(wpts, 'wpt', skipped, true);
        if (w.length) {
            routes.push({ name: 'Waypoints (wpt)', waypoints: w });
        }
    }
    if (!routes.length) {
        return {
            ok: false,
            format,
            basis: 'spec',
            routes,
            notes: [],
            skipped,
            error: 'This GPX file contains no route (rte), track (trk) or waypoints (wpt) with valid positions.',
        };
    }
    return { ok: true, format, basis: 'spec', routes, notes: [], skipped };
}
