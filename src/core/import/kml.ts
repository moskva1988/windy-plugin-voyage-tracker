/**
 * KML 2.2 (OGC 07-147r2, https://www.ogc.org/standard/kml/) and Google's gx:Track extension
 * (https://developers.google.com/kml/documentation/kmlreference#gxtrack).
 * Each LineString (also inside MultiGeometry) and each gx:Track is a route; Point placemarks
 * together form one route in document order, named after the placemarks.
 * KML coordinates are "lon,lat[,alt]" tuples separated by whitespace.
 */
import type { Waypoint } from '../voyage';
import type { ImportedRoute, ImportOutcome, SkippedLine } from './types';
import { allText, childText, descendants } from './xml';
import type { XmlElement } from './xml';

function parseTuples(s: string, skipped: SkippedLine[], where: string): Waypoint[] {
    const out: Waypoint[] = [];
    s.trim()
        .split(/\s+/)
        .filter(Boolean)
        .forEach((t, i) => {
            const [lon, lat] = t.split(',').map(Number);
            if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) {
                skipped.push({ line: i + 1, text: `${where}: ${t}`, error: 'invalid coordinate tuple' });
                return;
            }
            out.push({ lat, lon });
        });
    return out;
}

function placemarkOf(el: XmlElement): XmlElement | undefined {
    for (let e = el.parent; e; e = e.parent) {
        if (e.name === 'Placemark') {
            return e;
        }
    }
    return undefined;
}

export function parseKmlTree(root: XmlElement): ImportOutcome {
    const skipped: SkippedLine[] = [];
    const routes: ImportedRoute[] = [];
    descendants(root, 'LineString').forEach((ls, i) => {
        const coords = descendants(ls, 'coordinates')[0];
        const w = coords ? parseTuples(allText(coords), skipped, 'LineString') : [];
        if (w.length) {
            const pm = placemarkOf(ls);
            routes.push({ name: (pm && childText(pm, 'name')) || `Line ${i + 1}`, waypoints: w });
        }
    });
    descendants(root, 'Track').forEach((tr, i) => {
        const w: Waypoint[] = [];
        tr.children
            .filter(c => c.name === 'coord')
            .forEach((c, j) => {
                const [lon, lat] = allText(c).trim().split(/\s+/).map(Number);
                if (Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180) {
                    w.push({ lat, lon });
                } else {
                    skipped.push({ line: j + 1, text: `gx:coord ${allText(c).trim()}`, error: 'invalid coordinate' });
                }
            });
        if (w.length) {
            const pm = placemarkOf(tr);
            routes.push({ name: `${(pm && childText(pm, 'name')) || `Track ${i + 1}`} (track)`, waypoints: w });
        }
    });
    const pts: Waypoint[] = [];
    descendants(root, 'Point').forEach(p => {
        const coords = descendants(p, 'coordinates')[0];
        const w = coords ? parseTuples(allText(coords), skipped, 'Point') : [];
        if (w.length) {
            const pm = placemarkOf(p);
            const name = pm ? childText(pm, 'name') : undefined;
            pts.push({ ...w[0], ...(name ? { name } : {}) });
        }
    });
    if (pts.length) {
        routes.push({ name: 'Placemark points', waypoints: pts });
    }
    if (!routes.length) {
        return {
            ok: false,
            format: 'KML',
            basis: 'spec',
            routes,
            notes: [],
            skipped,
            error: 'This KML file contains no LineString, gx:Track or Point placemarks.',
        };
    }
    return { ok: true, format: 'KML', basis: 'spec', routes, notes: [], skipped };
}
