/**
 * GeoJSON (RFC 7946, https://www.rfc-editor.org/rfc/rfc7946). Positions are [lon, lat(, alt)].
 * Each LineString, and each part of a MultiLineString, is a route (name from
 * properties.name/title); Point features together form one route in feature order.
 */
import type { Waypoint } from '../voyage';
import type { ImportedRoute, ImportOutcome, SkippedLine } from './types';

type Json = Record<string, unknown>;
const isObj = (x: unknown): x is Json => typeof x === 'object' && x !== null && !Array.isArray(x);

export function isGeoJson(data: unknown): boolean {
    return (
        isObj(data) &&
        typeof data.type === 'string' &&
        /^(FeatureCollection|Feature|LineString|MultiLineString|Point|MultiPoint|GeometryCollection)$/.test(data.type)
    );
}

function pos(p: unknown, skipped: SkippedLine[], where: string): Waypoint | null {
    if (Array.isArray(p) && typeof p[0] === 'number' && typeof p[1] === 'number') {
        const [lon, lat] = p as number[];
        if (Math.abs(lat) <= 90 && Math.abs(lon) <= 180) {
            return { lat, lon };
        }
    }
    skipped.push({ line: 0, text: `${where}: ${JSON.stringify(p)?.slice(0, 60)}`, error: 'invalid position' });
    return null;
}

const line = (coords: unknown, skipped: SkippedLine[], where: string): Waypoint[] =>
    Array.isArray(coords) ? coords.map(c => pos(c, skipped, where)).filter((w): w is Waypoint => !!w) : [];

function featureName(props: unknown): string | undefined {
    if (!isObj(props)) {
        return undefined;
    }
    for (const k of ['name', 'Name', 'NAME', 'title', 'id']) {
        const v = props[k];
        if (typeof v === 'string' && v.trim()) {
            return v.trim();
        }
        if (typeof v === 'number') {
            return String(v);
        }
    }
    return undefined;
}

export function parseGeoJson(data: unknown): ImportOutcome {
    const skipped: SkippedLine[] = [];
    const routes: ImportedRoute[] = [];
    const points: Waypoint[] = [];
    const geom = (g: unknown, name: string | undefined) => {
        if (!isObj(g)) {
            return;
        }
        if (g.type === 'LineString') {
            const w = line(g.coordinates, skipped, 'LineString');
            if (w.length) {
                routes.push({ name: name ?? `Line ${routes.length + 1}`, waypoints: w });
            }
        } else if (g.type === 'MultiLineString' && Array.isArray(g.coordinates)) {
            g.coordinates.forEach((part, i) => {
                const w = line(part, skipped, 'MultiLineString');
                if (w.length) {
                    routes.push({ name: `${name ?? 'Line'} part ${i + 1}`, waypoints: w });
                }
            });
        } else if (g.type === 'Point') {
            const w = pos(g.coordinates, skipped, 'Point');
            if (w) {
                points.push({ ...w, ...(name ? { name } : {}) });
            }
        } else if (g.type === 'MultiPoint') {
            line(g.coordinates, skipped, 'MultiPoint').forEach(w => points.push(w));
        } else if (g.type === 'GeometryCollection' && Array.isArray(g.geometries)) {
            g.geometries.forEach(x => geom(x, name));
        }
    };
    const feature = (f: unknown) => {
        if (isObj(f) && f.type === 'Feature') {
            geom(f.geometry, featureName(f.properties));
        }
    };
    if (isObj(data)) {
        if (data.type === 'FeatureCollection' && Array.isArray(data.features)) {
            data.features.forEach(feature);
        } else if (data.type === 'Feature') {
            feature(data);
        } else {
            geom(data, undefined);
        }
    }
    if (points.length) {
        routes.push({ name: 'Point features', waypoints: points });
    }
    if (!routes.length) {
        return {
            ok: false,
            format: 'GeoJSON',
            basis: 'spec',
            routes,
            notes: [],
            skipped,
            error: 'This GeoJSON contains no LineString, MultiLineString or Point geometry.',
        };
    }
    return { ok: true, format: 'GeoJSON', basis: 'spec', routes, notes: [], skipped };
}
