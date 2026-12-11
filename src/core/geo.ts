/**
 * Ellipsoidal navigation on WGS84: rhumb line (loxodrome) and great circle (geodesic).
 *
 * Pure TypeScript, no Windy or DOM imports. Distances are in nautical miles (1852 m),
 * angles in degrees, courses in degrees true (0–360).
 *
 * Rhumb line: isometric latitude + meridian arc length (Krüger series in the third
 * flattening n, accurate to well below a metre). Great circle: the WGS84 geodesic from
 * GeographicLib (geographiclib-geodesic, MIT, C. F. F. Karney).
 */
import { Geodesic } from 'geographiclib-geodesic';

export interface LatLon {
    lat: number;
    lon: number;
}

export const NM = 1852;
export const WGS84_A = 6378137;
export const WGS84_F = 1 / 298.257223563;

const DEG = Math.PI / 180;
const E2 = WGS84_F * (2 - WGS84_F);
const E = Math.sqrt(E2);
const N3 = WGS84_F / (2 - WGS84_F);
/** Rectifying radius: meridian arc = A_RECT * rectifying latitude (radians). */
const A_RECT = (WGS84_A / (1 + N3)) * (1 + (N3 * N3) / 4 + (N3 ** 4) / 64);

const geod = Geodesic.WGS84;

/** Longitude to [-180, 180). */
export function normLon(lon: number): number {
    const r = ((((lon + 180) % 360) + 360) % 360) - 180;
    return r === -180 && lon > 0 ? 180 : r;
}

/** Angle to [0, 360). */
export function norm360(deg: number): number {
    const r = ((deg % 360) + 360) % 360;
    return r >= 360 ? 0 : r;
}

/** Longitude difference lon2 - lon1 reduced to [-180, 180]. */
export function deltaLon(lon1: number, lon2: number): number {
    let d = (lon2 - lon1) % 360;
    if (d > 180) {
        d -= 360;
    } else if (d < -180) {
        d += 360;
    }
    return d;
}

/** Isometric latitude ψ (radians) on the ellipsoid. */
export function isometricLat(latDeg: number): number {
    const phi = Math.max(-89.9999999, Math.min(89.9999999, latDeg)) * DEG;
    const s = Math.sin(phi);
    return Math.atanh(s) - E * Math.atanh(E * s);
}

/** Meridian arc length from the equator to latitude (metres). */
export function meridianArc(latDeg: number): number {
    const phi = latDeg * DEG;
    const n = N3;
    const mu =
        phi -
        ((3 * n) / 2 - (9 * n ** 3) / 16) * Math.sin(2 * phi) +
        ((15 * n * n) / 16 - (15 * n ** 4) / 32) * Math.sin(4 * phi) -
        ((35 * n ** 3) / 48) * Math.sin(6 * phi) +
        ((315 * n ** 4) / 512) * Math.sin(8 * phi);
    return A_RECT * mu;
}

/** Latitude (degrees) for a meridian arc length (metres). */
export function latFromMeridianArc(m: number): number {
    const mu = m / A_RECT;
    const n = N3;
    const phi =
        mu +
        ((3 * n) / 2 - (27 * n ** 3) / 32) * Math.sin(2 * mu) +
        ((21 * n * n) / 16 - (55 * n ** 4) / 32) * Math.sin(4 * mu) +
        ((151 * n ** 3) / 96) * Math.sin(6 * mu) +
        ((1097 * n ** 4) / 512) * Math.sin(8 * mu);
    return phi / DEG;
}

/** Radius of the parallel N·cosφ (metres). */
function parallelRadius(latDeg: number): number {
    const phi = latDeg * DEG;
    const s = Math.sin(phi);
    return (WGS84_A * Math.cos(phi)) / Math.sqrt(1 - E2 * s * s);
}

export interface DistanceCourse {
    /** Distance in nautical miles */
    distanceNm: number;
    /** Initial course, degrees true */
    course: number;
}

/** Rhumb line distance and course on WGS84. */
export function rhumbInverse(a: LatLon, b: LatLon): DistanceCourse {
    const dLon = deltaLon(a.lon, b.lon) * DEG;
    const dPsi = isometricLat(b.lat) - isometricLat(a.lat);
    const dM = meridianArc(b.lat) - meridianArc(a.lat);
    // ΔM/Δψ, with its limit N·cosφ for (nearly) E–W legs
    const k = Math.abs(dPsi) > 1e-9 ? dM / dPsi : parallelRadius((a.lat + b.lat) / 2);
    const distanceM = Math.hypot(dM, k * dLon);
    const course = distanceM < 1e-6 ? 0 : norm360(Math.atan2(k * dLon, dM) / DEG);
    return { distanceNm: distanceM / NM, course };
}

/** Point reached by sailing a rhumb line from `a` on `course` for `distanceNm`. */
export function rhumbDirect(a: LatLon, course: number, distanceNm: number): LatLon {
    const s = distanceNm * NM;
    const alpha = course * DEG;
    const dM = s * Math.cos(alpha);
    let lat2 = latFromMeridianArc(meridianArc(a.lat) + dM);
    lat2 = Math.max(-90, Math.min(90, lat2));
    const dPsi = isometricLat(lat2) - isometricLat(a.lat);
    let dLonRad: number;
    if (Math.abs(dPsi) > 1e-9) {
        dLonRad = Math.tan(alpha) * dPsi;
        // tan blows up for exactly E–W courses; then fall back to the parallel formula
        if (!Number.isFinite(dLonRad) || Math.abs(Math.cos(alpha)) < 1e-12) {
            dLonRad = (s * Math.sin(alpha)) / parallelRadius(a.lat);
        }
    } else {
        dLonRad = (s * Math.sin(alpha)) / parallelRadius((a.lat + lat2) / 2);
    }
    return { lat: lat2, lon: normLon(a.lon + dLonRad / DEG) };
}

/** Great circle (WGS84 geodesic) distance, initial and final course. */
export function gcInverse(a: LatLon, b: LatLon): DistanceCourse & { finalCourse: number } {
    const r = geod.Inverse(a.lat, a.lon, b.lat, b.lon);
    const s12 = r.s12 ?? 0;
    return {
        distanceNm: s12 / NM,
        course: norm360(r.azi1 ?? 0),
        finalCourse: norm360(r.azi2 ?? 0),
    };
}

/** Point reached on the geodesic from `a` with initial azimuth `course` after `distanceNm`. */
export function gcDirect(a: LatLon, course: number, distanceNm: number): LatLon & { course: number } {
    const r = geod.Direct(a.lat, a.lon, course, distanceNm * NM);
    return { lat: r.lat2 ?? a.lat, lon: normLon(r.lon2 ?? a.lon), course: norm360(r.azi2 ?? course) };
}

export type LegType = 'RL' | 'GC';

/** A precomputed leg between two points that can be sampled quickly. */
export interface LegGeometry {
    type: LegType;
    from: LatLon;
    to: LatLon;
    distanceNm: number;
    /** Initial course */
    course: number;
    /** Point and course at a distance along the leg */
    at(distanceNm: number): LatLon & { course: number };
}

export function makeLeg(from: LatLon, to: LatLon, type: LegType): LegGeometry {
    if (type === 'GC') {
        const line = geod.InverseLine(from.lat, from.lon, to.lat, to.lon);
        const distanceNm = line.s13 / NM;
        const course = norm360(line.azi1);
        return {
            type,
            from,
            to,
            distanceNm,
            course,
            at(d: number) {
                if (d <= 0) {
                    return { ...from, course };
                }
                const p = line.Position(Math.min(d, distanceNm) * NM);
                return {
                    lat: p.lat2 ?? from.lat,
                    lon: normLon(p.lon2 ?? from.lon),
                    course: norm360(p.azi2 ?? course),
                };
            },
        };
    }
    const { distanceNm, course } = rhumbInverse(from, to);
    return {
        type,
        from,
        to,
        distanceNm,
        course,
        at(d: number) {
            if (d <= 0) {
                return { ...from, course };
            }
            if (d >= distanceNm) {
                return { ...to, course };
            }
            return { ...rhumbDirect(from, course, d), course };
        },
    };
}

/**
 * Makes longitudes continuous along a polyline (each step < 180°), so a line crossing the
 * antimeridian goes past ±180 instead of jumping. Leaflet GL on Windy draws such lines
 * correctly and does NOT repeat geometry in neighbouring world copies (verified at runtime).
 */
export function unwrapLongitudes(points: LatLon[]): LatLon[] {
    const out: LatLon[] = [];
    let prev: number | undefined;
    for (const p of points) {
        const lon = prev === undefined ? normLon(p.lon) : prev + deltaLon(prev, p.lon);
        out.push({ lat: p.lat, lon });
        prev = lon;
    }
    return out;
}

/** The copy of `lon` (± k·360) nearest to `centerLon`. */
export function nearestCopy(lon: number, centerLon: number): number {
    return lon + 360 * Math.round((centerLon - lon) / 360);
}

/** Spherical (Web Mercator) y for rendering splits. */
function mercY(lat: number): number {
    const phi = Math.max(-85.05, Math.min(85.05, lat)) * DEG;
    return Math.log(Math.tan(Math.PI / 4 + phi / 2));
}

function latFromMercY(y: number): number {
    return (2 * Math.atan(Math.exp(y)) - Math.PI / 2) / DEG;
}

/**
 * Splits a polyline (longitudes in [-180, 180]) where it crosses the antimeridian, so
 * every part can be drawn with plain longitudes. The crossing latitude is interpolated
 * linearly in Web Mercator, i.e. along the straight line the map would draw.
 */
export function splitAntimeridian(points: LatLon[]): LatLon[][] {
    const parts: LatLon[][] = [];
    let current: LatLon[] = [];
    for (let i = 0; i < points.length; i++) {
        const p = { lat: points[i].lat, lon: normLon(points[i].lon) };
        if (current.length === 0) {
            current.push(p);
            continue;
        }
        const prev = current[current.length - 1];
        const d = p.lon - prev.lon;
        if (Math.abs(d) > 180) {
            const edge = d < 0 ? 180 : -180; // side of prev
            const unwrapped = p.lon + (d < 0 ? 360 : -360);
            const f = (edge - prev.lon) / (unwrapped - prev.lon);
            const y = mercY(prev.lat) + f * (mercY(p.lat) - mercY(prev.lat));
            const latC = latFromMercY(y);
            current.push({ lat: latC, lon: edge });
            parts.push(current);
            current = [{ lat: latC, lon: -edge }, p];
        } else {
            current.push(p);
        }
    }
    if (current.length > 1) {
        parts.push(current);
    }
    return parts;
}
