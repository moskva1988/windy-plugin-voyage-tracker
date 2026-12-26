/**
 * Compact voyage token for deep links:  https://www.windy.com/plugin/voyage-tracker/<token>
 *
 * token = "1" + base64url( UTF-8( JSON(compact) ) )                 (plain)
 *       | "2" + base64url( deflate-raw( UTF-8( JSON(compact) ) ) )   (compressed, RFC 1951)
 * base64url = RFC 4648 §5 alphabet, no padding.
 *
 * compact = {
 *   "v": 1,                       // compact version
 *   "n": "name",                  // optional
 *   "s": "vessel",                // optional
 *   "e": 1797055200,              // ETD, Unix seconds UTC
 *   "k": 12.5,                    // default speed, kn
 *   "p": "<polyline>",            // all waypoints, Google encoded polyline, precision 5
 *   "w": [[i, "name", "p", "G", speedKn, stayHours], ...],   // optional, only non-default waypoints
 *        //   i = waypoint index; "name" or ""; "p" = port or ""; "G" = GC leg from here or "";
 *        //   speedKn or 0 = default; stayHours or 0
 *   "r": [[timeSec, lat, lon, speedKn], ...]                    // optional reports; speedKn 0 = none
 *   "d": { "t"|"i", "g", "f", "k", "j", "p", "w" }               // optional deviation (CompactDeviation)
 *   "q": [part, total, first, last, junction, offset]            // optional: one part of a voyage sent
 *        // in several QR codes, or a route section (core/qrparts.ts). part / total: 1-based number of
 *        // this code and how many codes there are; first / last: 1-based numbers, in the sender's
 *        // route, of the first waypoint that belongs to this part and of its last waypoint; junction:
 *        // 1 = the first polyline point is the waypoint BEFORE `first` (the joint with the previous
 *        // part, with its attributes), 0 = none; offset (optional, default 0): sender's waypoint number
 *        // of the point before this voyage's own WP 1 (From ship: the voyage starts at a later
 *        // waypoint). Without "q" a token is one whole voyage, as before.
 * }
 * Polyline values are rounded half away from zero to 1e-5 degrees; longitudes in [-180, 180].
 *
 * Length limit: www.windy.com answered HTTP 414 for request paths longer than about 8,150
 * characters (measured 2026-12-11), so keep the whole URL under ~7,500 characters. An
 * 800-point route with names is ~3,000 characters compressed ("2…"), ~6,800 plain ("1…").
 */
export const MAX_LINK_LENGTH = 7500;
import type { LatLon } from './geo';
import { fromExchange, toExchange } from './exchange';
import type { ExchangeDeviation, ExchangeV1 } from './exchange';
import type { Voyage } from './voyage';

export const DEEP_LINK_BASE = 'https://www.windy.com/plugin/voyage-tracker/';

const roundE5 = (v: number) => Math.sign(v) * Math.round(Math.abs(v) * 1e5);

/** Google encoded polyline (lat, lon order), precision 5. */
export function encodePolyline(points: LatLon[]): string {
    let out = '';
    let pLat = 0;
    let pLon = 0;
    const enc = (v: number) => {
        let x = v < 0 ? ~(v << 1) : v << 1;
        while (x >= 0x20) {
            out += String.fromCharCode((0x20 | (x & 0x1f)) + 63);
            x >>>= 5;
        }
        out += String.fromCharCode(x + 63);
    };
    for (const p of points) {
        const lat = roundE5(p.lat);
        const lon = roundE5(p.lon);
        enc(lat - pLat);
        enc(lon - pLon);
        pLat = lat;
        pLon = lon;
    }
    return out;
}

/** Decodes a Google encoded polyline; `factor` 1e5 = precision 5 (other precisions for generated data). */
export function decodePolyline(s: string, factor = 1e5): LatLon[] {
    const out: LatLon[] = [];
    let i = 0;
    let lat = 0;
    let lon = 0;
    const dec = (): number => {
        let result = 0;
        let shift = 0;
        let b: number;
        do {
            if (i >= s.length) {
                throw new Error('truncated polyline');
            }
            b = s.charCodeAt(i++) - 63;
            if (b < 0 || b > 63) {
                throw new Error('invalid polyline character');
            }
            result |= (b & 0x1f) << shift;
            shift += 5;
        } while (b >= 0x20);
        return result & 1 ? ~(result >> 1) : result >> 1;
    };
    while (i < s.length) {
        lat += dec();
        lon += dec();
        out.push({ lat: lat / factor, lon: lon / factor });
    }
    return out;
}

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

export function base64UrlEncode(bytes: Uint8Array): string {
    let out = '';
    for (let i = 0; i < bytes.length; i += 3) {
        const a = bytes[i];
        const b = bytes[i + 1];
        const c = bytes[i + 2];
        out += B64[a >> 2];
        out += B64[((a & 3) << 4) | ((b ?? 0) >> 4)];
        if (b !== undefined) {
            out += B64[((b & 15) << 2) | ((c ?? 0) >> 6)];
        }
        if (c !== undefined) {
            out += B64[c & 63];
        }
    }
    return out;
}

export function base64UrlDecode(s: string): Uint8Array {
    const clean = s.replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
    const out = new Uint8Array(Math.floor((clean.length * 3) / 4));
    let o = 0;
    for (let i = 0; i < clean.length; i += 4) {
        const v = [0, 1, 2, 3].map(j => (i + j < clean.length ? B64.indexOf(clean[i + j]) : -2));
        if (v.some(x => x === -1)) {
            throw new Error('invalid base64url character');
        }
        out[o++] = (v[0] << 2) | (v[1] >> 4);
        if (v[2] >= 0) {
            out[o++] = ((v[1] & 15) << 4) | (v[2] >> 2);
        }
        if (v[3] >= 0) {
            out[o++] = ((v[2] & 3) << 6) | v[3];
        }
    }
    return out.slice(0, o);
}

type CompactWp = [number, string, string, string, number, number];
type CompactReport = [number, number, number, number];

export interface CompactV1 {
    v: 1;
    n?: string;
    s?: string;
    e: number;
    k: number;
    p: string;
    w?: CompactWp[];
    r?: CompactReport[];
    /** Optional: ship's clock, minutes east of UTC (absent = UTC) */
    z?: number;
    /** Optional: weather deviation */
    d?: CompactDeviation;
    /** Optional: part marker [part, total, first, last, junction 0|1, offset?] (see the header) */
    q?: CompactPart;
}

export type CompactPart = [number, number, number, number, 0 | 1] | [number, number, number, number, 0 | 1, number];

/** One part of a voyage sent in several codes, or a route section (the "q" field). */
export interface PartMarker {
    /** 1-based number of this code, and how many codes there are */
    part: number;
    total: number;
    /** 1-based waypoint numbers in the sender's route: first own waypoint, last waypoint */
    first: number;
    last: number;
    /** The first route point is the junction (the waypoint before `first`) */
    junction: boolean;
    /** Sender's waypoint number of the point before this voyage's WP 1 (0 unless From ship) */
    offset: number;
}

/** A decoded link: the voyage and, for a part / section, its marker. */
export type LinkResult = ({ ok: true; voyage: Voyage; warnings: string[] } & { part?: PartMarker }) | { ok: false; errors: string[] };

function toCompactPart(p: PartMarker): CompactPart {
    const j: 0 | 1 = p.junction ? 1 : 0;
    return p.offset ? [p.part, p.total, p.first, p.last, j, p.offset] : [p.part, p.total, p.first, p.last, j];
}

/** The marker of a token, checked against its route (`points` polyline points); a string = what is wrong. */
function fromCompactPart(q: unknown, points: number): PartMarker | string {
    const int = (x: unknown): x is number => typeof x === 'number' && Number.isInteger(x);
    if (!Array.isArray(q) || q.length < 5 || !q.slice(0, 4).every(int) || (q[4] !== 0 && q[4] !== 1) || (q.length > 5 && !(int(q[5]) && q[5] >= 0))) {
        return 'Bad part marker in link.';
    }
    const [part, total, first, last, j] = q as number[];
    const p: PartMarker = { part, total, first, last, junction: j === 1, offset: q.length > 5 ? (q[5] as number) : 0 };
    if (part < 1 || part > total || first < 1 || last < first || (p.junction && first < 2) || points !== last - first + 1 + (p.junction ? 1 : 0)) {
        return 'Part marker in link does not match its route.';
    }
    return p;
}

/**
 * Deviation in a link: t = departure time (Unix s) or i = departure waypoint index; g = 1 for a
 * GC first leg; f = first-leg speed; k = deviation default speed; j = rejoin index (absent =
 * automatic); p = points as polyline; w = [[point index, "name", "G"|"", speedKn|0, stayHours|0]].
 */
export interface CompactDeviation {
    t?: number;
    i?: number;
    g?: 1;
    f?: number;
    k?: number;
    j?: number;
    p: string;
    w?: CompactWp[];
}

function toCompactDeviation(v: Voyage): CompactDeviation | undefined {
    const d = toExchange(v).deviation;
    if (!d) {
        return undefined;
    }
    const c: CompactDeviation = { p: encodePolyline(d.points) };
    if ('time' in d.departure) {
        c.t = Math.round(Date.parse(d.departure.time) / 1000);
    } else {
        c.i = d.departure.waypoint;
    }
    if (d.firstLeg === 'GC') {
        c.g = 1;
    }
    if (d.firstLegSpeedKn !== undefined) {
        c.f = d.firstLegSpeedKn;
    }
    if (d.defaultSpeedKn !== undefined) {
        c.k = d.defaultSpeedKn;
    }
    if (d.rejoin != null) {
        c.j = d.rejoin;
    }
    const w: CompactWp[] = [];
    d.points.forEach((x, i) => {
        if (x.name || x.leg === 'GC' || x.speedKn !== undefined || x.stayHours) {
            w.push([i, x.name ?? '', '', x.leg === 'GC' ? 'G' : '', x.speedKn ?? 0, x.stayHours ?? 0]);
        }
    });
    if (w.length) {
        c.w = w;
    }
    return c;
}

function fromCompactDeviation(c: unknown): ExchangeDeviation | undefined {
    if (typeof c !== 'object' || c === null || typeof (c as CompactDeviation).p !== 'string') {
        return undefined;
    }
    const d = c as CompactDeviation;
    let pts: LatLon[];
    try {
        pts = decodePolyline(d.p);
    } catch {
        return undefined;
    }
    const out: ExchangeDeviation = {
        departure: typeof d.t === 'number' ? { time: new Date(d.t * 1000).toISOString() } : { waypoint: Number(d.i) },
        points: pts.map(p => ({ lat: p.lat, lon: p.lon })),
    };
    if (d.g === 1) {
        out.firstLeg = 'GC';
    }
    if (typeof d.f === 'number') {
        out.firstLegSpeedKn = d.f;
    }
    if (typeof d.k === 'number') {
        out.defaultSpeedKn = d.k;
    }
    if (typeof d.j === 'number') {
        out.rejoin = d.j;
    }
    for (const row of Array.isArray(d.w) ? d.w : []) {
        const q = Array.isArray(row) ? out.points[row[0]] : undefined;
        if (!q) {
            continue;
        }
        const [, name, , leg, speed, stay] = row;
        if (name) {
            q.name = String(name);
        }
        if (leg === 'G') {
            q.leg = 'GC';
        }
        if (typeof speed === 'number' && speed > 0) {
            q.speedKn = speed;
        }
        if (typeof stay === 'number' && stay > 0) {
            q.stayHours = stay;
        }
    }
    return out;
}

/** Voyage → compact object; `part`: the marker of one part / a section (absent = a whole voyage). */
export function toCompact(v: Voyage, part?: PartMarker): CompactV1 {
    const ex = toExchange(v);
    const c: CompactV1 = {
        v: 1,
        e: Math.round(v.etd / 1000),
        k: v.defaultSpeedKn,
        p: encodePolyline(ex.waypoints),
    };
    if (v.name) {
        c.n = v.name;
    }
    if (v.vessel) {
        c.s = v.vessel;
    }
    const w: CompactWp[] = [];
    ex.waypoints.forEach((x, i) => {
        if (x.name || x.kind === 'port' || x.leg === 'GC' || x.speedKn !== undefined || x.stayHours) {
            w.push([i, x.name ?? '', x.kind === 'port' ? 'p' : '', x.leg === 'GC' ? 'G' : '', x.speedKn ?? 0, x.stayHours ?? 0]);
        }
    });
    if (w.length) {
        c.w = w;
    }
    if (ex.utcOffsetMinutes !== undefined) {
        c.z = ex.utcOffsetMinutes;
    }
    const dev = toCompactDeviation(v);
    if (dev) {
        c.d = dev;
    }
    if (v.reports.length) {
        c.r = ex.reports!.map(r => [
            Math.round(Date.parse(r.time) / 1000),
            roundE5(r.lat) / 1e5,
            roundE5(r.lon) / 1e5,
            r.speedKn ?? 0,
        ]);
    }
    if (part) {
        c.q = toCompactPart(part);
    }
    return c;
}

/** Compact object → validated voyage (through the exchange validator), with the part marker if any. */
export function fromCompact(data: unknown): LinkResult {
    if (typeof data !== 'object' || data === null) {
        return { ok: false, errors: ['Link data is not an object.'] };
    }
    const c = data as Partial<CompactV1>;
    if (c.v !== 1) {
        return { ok: false, errors: [`Unsupported link version ${String(c.v)}.`] };
    }
    if (typeof c.p !== 'string' || typeof c.e !== 'number' || typeof c.k !== 'number') {
        return { ok: false, errors: ['Link data incomplete (p, e, k required).'] };
    }
    let pts: LatLon[];
    try {
        pts = decodePolyline(c.p);
    } catch (e) {
        return { ok: false, errors: [`Bad route geometry in link: ${(e as Error).message}`] };
    }
    const ex: ExchangeV1 = {
        format: 'voyage-tracker',
        version: 1,
        name: typeof c.n === 'string' ? c.n : '',
        etd: new Date(c.e * 1000).toISOString(),
        defaultSpeedKn: c.k,
        waypoints: pts.map(p => ({ lat: p.lat, lon: p.lon })),
        reports: [],
    };
    if (typeof c.s === 'string') {
        ex.vessel = c.s;
    }
    if (typeof c.z === 'number') {
        ex.utcOffsetMinutes = c.z;
    }
    for (const row of Array.isArray(c.w) ? c.w : []) {
        if (!Array.isArray(row)) {
            continue;
        }
        const [i, name, kind, leg, speed, stay] = row;
        const w = ex.waypoints[i];
        if (!w) {
            return { ok: false, errors: [`Link refers to waypoint ${String(i)} that does not exist.`] };
        }
        if (name) {
            w.name = String(name);
        }
        if (kind === 'p') {
            w.kind = 'port';
        }
        if (leg === 'G') {
            w.leg = 'GC';
        }
        if (typeof speed === 'number' && speed > 0) {
            w.speedKn = speed;
        }
        if (typeof stay === 'number' && stay > 0) {
            w.stayHours = stay;
        }
    }
    for (const row of Array.isArray(c.r) ? c.r : []) {
        if (!Array.isArray(row) || typeof row[0] !== 'number') {
            continue;
        }
        const [t, lat, lon, speed] = row;
        ex.reports!.push({
            time: new Date(t * 1000).toISOString(),
            lat,
            lon,
            ...(typeof speed === 'number' && speed > 0 ? { speedKn: speed } : {}),
        });
    }
    const dev = fromCompactDeviation(c.d);
    if (dev) {
        ex.deviation = dev;
    }
    let part: PartMarker | undefined;
    if (c.q !== undefined) {
        const p = fromCompactPart(c.q, pts.length);
        if (typeof p === 'string') {
            return { ok: false, errors: [p] };
        }
        part = p;
    }
    const r = fromExchange(ex);
    return r.ok && part ? { ...r, part } : r;
}

const te = new TextEncoder();
const td = new TextDecoder();

async function streamBytes(bytes: Uint8Array, stream: CompressionStream | DecompressionStream): Promise<Uint8Array> {
    const out = new Response(new Blob([bytes as BlobPart]).stream().pipeThrough(stream));
    return new Uint8Array(await out.arrayBuffer());
}

/** Plain token ("1…"), synchronous. */
export function encodeVoyageTokenPlain(v: Voyage): string {
    return '1' + base64UrlEncode(te.encode(JSON.stringify(toCompact(v))));
}

/** Compressed token ("2…") when CompressionStream is available, else the plain token; `part`: see toCompact. */
export async function encodeVoyageToken(v: Voyage, compress = true, part?: PartMarker): Promise<string> {
    const json = te.encode(JSON.stringify(toCompact(v, part)));
    if (compress && typeof CompressionStream !== 'undefined') {
        const z = await streamBytes(json, new CompressionStream('deflate-raw' as CompressionFormat));
        return '2' + base64UrlEncode(z);
    }
    return '1' + base64UrlEncode(json);
}

/** Decodes a token ("1…" or "2…"). */
export async function decodeVoyageToken(token: string): Promise<LinkResult> {
    const t = decodeURIComponent(token.trim());
    try {
        let bytes: Uint8Array;
        if (t.startsWith('1')) {
            bytes = base64UrlDecode(t.slice(1));
        } else if (t.startsWith('2')) {
            if (typeof DecompressionStream === 'undefined') {
                return { ok: false, errors: ['This browser cannot decompress the link (no DecompressionStream).'] };
            }
            bytes = await streamBytes(base64UrlDecode(t.slice(1)), new DecompressionStream('deflate-raw' as CompressionFormat));
        } else {
            return { ok: false, errors: ['Unknown link token type.'] };
        }
        return fromCompact(JSON.parse(td.decode(bytes)));
    } catch (e) {
        return { ok: false, errors: [`Could not read voyage link: ${(e as Error).message}`] };
    }
}

/** `base`: the link base of the build (dev and beta builds have their own router path). */
export async function buildVoyageLink(v: Voyage, compress = true, base = DEEP_LINK_BASE): Promise<string> {
    return base + (await encodeVoyageToken(v, compress));
}
