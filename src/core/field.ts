/**
 * Weather field for the deviation report: a regular lat/lon grid of point forecasts over the
 * deviation section, interpolated in time (nearest forecast step) and space (bilinear), and
 * drawn by the plugin itself — a colour raster (palette PNG generated here, no DOM) plus SVG
 * barbs / arrows / spot values. Pure: no Windy or DOM imports.
 *
 * Grid: nodes on multiples of 0.25° (the resolution the point-forecast fetcher rounds to), so
 * each node is exactly one request; one request returns the whole time series, so one grid
 * serves every time step.
 */
import { nearestCopy } from './geo';
import type { LatLon } from './geo';
import { nearestStep, valueAt } from './weather';

const DEG = Math.PI / 180;
const Q = 0.25;

export type FieldDetail = 'normal' | 'fine';
export const FIELD_TARGET: Record<FieldDetail, number> = { normal: 70, fine: 150 };
export const FIELD_CAP = 160;

export interface Extent {
    /** Longitudes may be unwrapped (west < east, e.g. 170 … 195) */
    west: number;
    east: number;
    south: number;
    north: number;
}

export interface GridSpec {
    lat0: number;
    lon0: number;
    /** Node spacing, degrees (multiple of 0.25) */
    dLat: number;
    dLon: number;
    nx: number;
    ny: number;
}

/**
 * Grid over the extent: about `FIELD_TARGET[detail]` nodes (never more than 160), nx : ny from
 * the extent's aspect in nautical miles, spacing a multiple of 0.25°, nodes on 0.25° multiples.
 */
export function makeGrid(e: Extent, detail: FieldDetail = 'normal'): GridSpec {
    const target = Math.min(FIELD_CAP, FIELD_TARGET[detail]);
    const midLat = (e.south + e.north) / 2;
    const wNm = Math.max(1, (e.east - e.west) * 60 * Math.cos(midLat * DEG));
    const hNm = Math.max(1, (e.north - e.south) * 60);
    let nx = Math.max(3, Math.round(Math.sqrt((target * wNm) / hNm)));
    let ny = Math.max(3, Math.round(target / nx));
    while (nx * ny > FIELD_CAP) {
        if (nx >= ny) {
            nx--;
        } else {
            ny--;
        }
    }
    const step = (span: number, n: number) => Math.max(Q, Math.ceil(span / (n - 1) / Q) * Q);
    const dLon = step(e.east - e.west, nx);
    const dLat = step(e.north - e.south, ny);
    // centre the (possibly slightly larger) grid on the extent, snapped to 0.25°
    const lon0 = Math.round(((e.west + e.east) / 2 - (dLon * (nx - 1)) / 2) / Q) * Q;
    const lat0 = Math.round(((e.south + e.north) / 2 - (dLat * (ny - 1)) / 2) / Q) * Q;
    return { lat0: Math.max(-85, lat0), lon0, dLat, dLon, nx, ny };
}

export function gridExtent(g: GridSpec): Extent {
    return { west: g.lon0, east: g.lon0 + g.dLon * (g.nx - 1), south: g.lat0, north: g.lat0 + g.dLat * (g.ny - 1) };
}

/** Node positions, row by row from the south-west (longitudes normalised to −180…180). */
export function gridNodes(g: GridSpec): LatLon[] {
    const out: LatLon[] = [];
    for (let j = 0; j < g.ny; j++) {
        for (let i = 0; i < g.nx; i++) {
            const lon = g.lon0 + i * g.dLon;
            out.push({ lat: g.lat0 + j * g.dLat, lon: ((((lon + 180) % 360) + 360) % 360) - 180 });
        }
    }
    return out;
}

/** Grid spacing in nautical miles (north–south, east–west at mid latitude). */
export function gridSpacingNm(g: GridSpec): { ns: number; ew: number } {
    const mid = g.lat0 + (g.dLat * (g.ny - 1)) / 2;
    return { ns: g.dLat * 60, ew: g.dLon * 60 * Math.cos(mid * DEG) };
}

/** Forecast time series of one node (fields as in the point forecast: m/s, °from, m, s). */
export interface NodeSeries {
    ts: ArrayLike<number>;
    wind?: ArrayLike<number | null>;
    windGust?: ArrayLike<number | null>;
    windDir?: ArrayLike<number | null>;
    waves?: ArrayLike<number | null>;
    wavesDir?: ArrayLike<number | null>;
    wavesPeriod?: ArrayLike<number | null>;
}

export interface WeatherField {
    grid: GridSpec;
    /** One per node (gridNodes order); undefined = request failed */
    nodes: Array<NodeSeries | undefined>;
    /** e.g. "ecmwfWaves (wind ECMWF)" */
    model: string;
    loadedAt: number;
    /** The square the weather pictures show (the grid covers it) */
    extent?: Extent;
}

export interface FieldSlice {
    grid: GridSpec;
    time: number;
    windMs: Array<number | undefined>;
    windDir: Array<number | undefined>;
    waveH: Array<number | undefined>;
    waveDir: Array<number | undefined>;
}

/** Values of every node at a time: nearest forecast step within the step spacing, else no data. Null if no node has data. */
export function sliceAt(f: WeatherField, time: number): FieldSlice | null {
    const s: FieldSlice = { grid: f.grid, time, windMs: [], windDir: [], waveH: [], waveDir: [] };
    let any = false;
    f.nodes.forEach((n, k) => {
        const i = n ? nearestStep(n.ts, time) : -1;
        s.windMs[k] = n ? valueAt(n.wind, i) : undefined;
        s.windDir[k] = n ? valueAt(n.windDir, i) : undefined;
        s.waveH[k] = n ? valueAt(n.waves, i) : undefined;
        s.waveDir[k] = n ? valueAt(n.wavesDir, i) : undefined;
        if (s.windMs[k] !== undefined || s.waveH[k] !== undefined) {
            any = true;
        }
    });
    return any ? s : null;
}

/** Position of a point in grid index space (fractional i, j), or null outside the grid. */
function gridPos(g: GridSpec, lat: number, lon: number): { i: number; j: number } | null {
    const l = nearestCopy(lon, g.lon0 + (g.dLon * (g.nx - 1)) / 2);
    const i = (l - g.lon0) / g.dLon;
    const j = (lat - g.lat0) / g.dLat;
    if (i < -1e-9 || j < -1e-9 || i > g.nx - 1 + 1e-9 || j > g.ny - 1 + 1e-9) {
        return null;
    }
    return { i: Math.min(Math.max(i, 0), g.nx - 1), j: Math.min(Math.max(j, 0), g.ny - 1) };
}

function corners(g: GridSpec, p: { i: number; j: number }) {
    const i0 = Math.min(Math.floor(p.i), g.nx - 2);
    const j0 = Math.min(Math.floor(p.j), g.ny - 2);
    const fx = p.i - i0;
    const fy = p.j - j0;
    const k = (i: number, j: number) => j * g.nx + i;
    return [
        { k: k(i0, j0), w: (1 - fx) * (1 - fy) },
        { k: k(i0 + 1, j0), w: fx * (1 - fy) },
        { k: k(i0, j0 + 1), w: (1 - fx) * fy },
        { k: k(i0 + 1, j0 + 1), w: fx * fy },
    ];
}

/**
 * Bilinear value at a position. Corners without data (land for waves, failed requests) are left
 * out and the weights of the others renormalised; no value if the remaining weight is < 0.25.
 */
export function interpolate(values: Array<number | undefined>, g: GridSpec, lat: number, lon: number): number | undefined {
    const p = gridPos(g, lat, lon);
    if (!p) {
        return undefined;
    }
    let sum = 0;
    let w = 0;
    for (const c of corners(g, p)) {
        const v = values[c.k];
        if (v !== undefined && c.w > 0) {
            sum += v * c.w;
            w += c.w;
        }
    }
    return w >= 0.25 ? sum / w : undefined;
}

/** Direction (degrees) interpolated as a vector average, weighted by speed/height when given. */
export function interpolateDir(dirs: Array<number | undefined>, mags: Array<number | undefined>, g: GridSpec, lat: number, lon: number): number | undefined {
    const p = gridPos(g, lat, lon);
    if (!p) {
        return undefined;
    }
    let x = 0;
    let y = 0;
    let w = 0;
    for (const c of corners(g, p)) {
        const d = dirs[c.k];
        if (d !== undefined && c.w > 0) {
            const m = mags[c.k] ?? 1;
            x += Math.sin(d * DEG) * m * c.w;
            y += Math.cos(d * DEG) * m * c.w;
            w += c.w;
        }
    }
    if (w < 0.25 || (x === 0 && y === 0)) {
        return undefined;
    }
    return ((Math.atan2(x, y) / DEG) + 360) % 360;
}

export interface FieldMax extends LatLon {
    value: number;
}

/** Largest node value and its position. */
export function fieldMax(values: Array<number | undefined>, g: GridSpec): FieldMax | undefined {
    let best: FieldMax | undefined;
    values.forEach((v, k) => {
        if (v !== undefined && (!best || v > best.value)) {
            best = { value: v, lat: g.lat0 + Math.floor(k / g.nx) * g.dLat, lon: g.lon0 + (k % g.nx) * g.dLon };
        }
    });
    return best;
}

// ------------------------------------------------------------------ colour scales (own)

/**
 * Our own colour scales (not Windy's): stops [value, '#rrggbb'], linear in between.
 * Wind in knots — light blue (calm) → green (BF 4–5) → yellow (BF 6) → orange (BF 8) → red (BF 9–10)
 * → purple (BF 11–12+). Waves in metres — pale blue → blue (2.5–4) → dark blue (6) → violet (8+).
 */
export const WIND_SCALE: Array<[number, string]> = [
    [0, '#eaf3fb'],
    [8, '#bfe0f2'],
    [15, '#9ad7b6'],
    [21, '#e8e46a'],
    [28, '#f6c344'],
    [34, '#f28a2e'],
    [41, '#e2462c'],
    [48, '#b4173a'],
    [56, '#7d1260'],
    [64, '#4b0b5e'],
    [80, '#2a0638'],
];
export const WAVE_SCALE: Array<[number, string]> = [
    [0, '#eef6fb'],
    [1, '#cbe4f3'],
    [2.5, '#8ec4e6'],
    [4, '#4f93d4'],
    [6, '#2c5db6'],
    [8, '#3b2f9a'],
    [10, '#6a1e8a'],
    [14, '#3a0a4a'],
];

const hex = (h: string) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];

/** RGB of a value on a scale (clamped). */
export function scaleColor(scale: Array<[number, string]>, v: number): number[] {
    if (v <= scale[0][0]) {
        return hex(scale[0][1]);
    }
    for (let i = 1; i < scale.length; i++) {
        if (v <= scale[i][0]) {
            const [a, ca] = scale[i - 1];
            const [b, cb] = scale[i];
            const t = (v - a) / (b - a);
            const x = hex(ca);
            const y = hex(cb);
            return x.map((c, k) => Math.round(c + (y[k] - c) * t));
        }
    }
    return hex(scale[scale.length - 1][1]);
}

// ------------------------------------------------------------------ palette PNG (pure)

const CRC_TABLE = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
        let c = n;
        for (let k = 0; k < 8; k++) {
            c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        }
        t[n] = c >>> 0;
    }
    return t;
})();

function crc32(bytes: Uint8Array): number {
    let c = 0xffffffff;
    for (const b of bytes) {
        c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
    }
    return (c ^ 0xffffffff) >>> 0;
}

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
export function base64(bytes: Uint8Array): string {
    let out = '';
    for (let i = 0; i < bytes.length; i += 3) {
        const a = bytes[i];
        const b = bytes[i + 1];
        const c = bytes[i + 2];
        out += B64[a >> 2] + B64[((a & 3) << 4) | ((b ?? 0) >> 4)];
        out += b === undefined ? '=' : B64[((b & 15) << 2) | ((c ?? 0) >> 6)];
        out += c === undefined ? '=' : B64[c & 63];
    }
    return out;
}

/**
 * Palette PNG (8-bit indices, `palette` RGB triples, index `transparent` fully transparent),
 * zlib with stored (uncompressed) deflate blocks — valid PNG, no compressor needed.
 */
export function palettePng(width: number, height: number, idx: Uint8Array, palette: number[][], transparent = -1): string {
    const chunks: Uint8Array[] = [];
    const u32 = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
    const chunk = (type: string, data: number[] | Uint8Array) => {
        const body = new Uint8Array(4 + data.length);
        for (let i = 0; i < 4; i++) {
            body[i] = type.charCodeAt(i);
        }
        body.set(data, 4);
        chunks.push(new Uint8Array([...u32(data.length)]), body, new Uint8Array(u32(crc32(body))));
    };
    chunks.push(new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]));
    chunk('IHDR', [...u32(width), ...u32(height), 8, 3, 0, 0, 0]);
    chunk('PLTE', palette.flat());
    if (transparent >= 0) {
        chunk('tRNS', palette.map((_, i) => (i === transparent ? 0 : 255)));
    }
    // raw scanlines: filter byte 0 + indices
    const raw = new Uint8Array(height * (width + 1));
    for (let y = 0; y < height; y++) {
        raw[y * (width + 1)] = 0;
        raw.set(idx.subarray(y * width, (y + 1) * width), y * (width + 1) + 1);
    }
    const blocks: number[] = [0x78, 0x01];
    for (let off = 0; off < raw.length || off === 0; off += 65535) {
        const len = Math.min(65535, raw.length - off);
        const last = off + len >= raw.length;
        blocks.push(last ? 1 : 0, len & 255, len >> 8, ~len & 255, (~len >> 8) & 255);
        for (let i = 0; i < len; i++) {
            blocks.push(raw[off + i]);
        }
        if (last) {
            break;
        }
    }
    let a = 1;
    let b = 0;
    for (const x of raw) {
        a = (a + x) % 65521;
        b = (b + a) % 65521;
    }
    blocks.push(...u32(((b << 16) | a) >>> 0));
    chunk('IDAT', new Uint8Array(blocks));
    chunk('IEND', []);
    const total = chunks.reduce((n, c) => n + c.length, 0);
    const out = new Uint8Array(total);
    let o = 0;
    for (const c of chunks) {
        out.set(c, o);
        o += c.length;
    }
    return `data:image/png;base64,${base64(out)}`;
}

/** A projection from raster pixel (x, y) to lat/lon for `rasterField`. */
export type PixelToLatLon = (x: number, y: number) => LatLon;

/**
 * Colour raster of one quantity: 63 colour steps over [0, max] of the scale, transparent where
 * there is no value. `tint` 0…1 mixes the colours with white (for a light background).
 */
export function rasterField(
    values: Array<number | undefined>,
    g: GridSpec,
    scale: Array<[number, string]>,
    width: number,
    height: number,
    toLatLon: PixelToLatLon,
    tint = 0,
): string {
    const max = scale[scale.length - 1][0];
    const N = 63;
    const palette: number[][] = [];
    for (let i = 0; i < N; i++) {
        const c = scaleColor(scale, (i / (N - 1)) * max);
        palette.push(c.map(v => Math.round(v + (255 - v) * tint)));
    }
    palette.push([255, 255, 255]); // index 63: no data (transparent)
    const idx = new Uint8Array(width * height);
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            const p = toLatLon(x + 0.5, y + 0.5);
            const v = interpolate(values, g, p.lat, p.lon);
            idx[y * width + x] = v === undefined ? N : Math.max(0, Math.min(N - 1, Math.round((v / max) * (N - 1))));
        }
    }
    return palettePng(width, height, idx, palette, N);
}

/** Last forecast time with any wind or wave value in the field (0 = none). */
export function fieldHorizon(f: WeatherField): number {
    let h = 0;
    for (const n of f.nodes) {
        if (!n) {
            continue;
        }
        for (let i = n.ts.length - 1; i >= 0; i--) {
            if (typeof n.wind?.[i] === 'number' || typeof n.waves?.[i] === 'number') {
                h = Math.max(h, n.ts[i]);
                break;
            }
        }
    }
    return h;
}

/** Spacing a grid gives, the larger of north–south and east–west, NM. */
export function gridSpacingMax(g: GridSpec): number {
    const s = gridSpacingNm(g);
    return Math.max(s.ns, s.ew);
}

export const AUTO_FINE_NM = 120;
export const COARSE_NM = 150;

export interface GridChoice {
    grid: GridSpec;
    detail: FieldDetail;
    spacingNm: number;
    /** Normal would have been coarser than 120 NM, so Fine was used */
    autoFine: boolean;
    /** Even the chosen grid is coarser than 150 NM */
    coarse: boolean;
}

/** Grid for an area: the requested detail, switched to Fine when Normal is coarser than 120 NM. */
export function chooseGrid(e: Extent, detail: FieldDetail = 'normal'): GridChoice {
    let d = detail;
    let g = makeGrid(e, d);
    let autoFine = false;
    if (d === 'normal' && gridSpacingMax(g) > AUTO_FINE_NM) {
        d = 'fine';
        g = makeGrid(e, d);
        autoFine = true;
    }
    const spacingNm = gridSpacingMax(g);
    return { grid: g, detail: d, spacingNm, autoFine, coarse: spacingNm > COARSE_NM };
}

// ------------------------------------------------------------------ square pictures

const mercY = (lat: number) => Math.log(Math.tan(Math.PI / 4 + (lat * DEG) / 2));
const latOfY = (y: number) => (2 * Math.atan(Math.exp(y)) - Math.PI / 2) / DEG;
const MAX_LAT = 80;

export type AreaMargin = 'normal' | 'wide';
/** Margin around the route: the square side is the larger dimension of the section × (1 + margin) */
export const AREA_MARGIN: Record<AreaMargin, number> = { normal: 0.6, wide: 1.2 };

/**
 * Square (in Mercator, i.e. on the picture) centred on `b`: side = the larger of its width and
 * height × (1 + margin), at least 2° of longitude. Longitudes stay continuous (may pass ±180);
 * near the poles the square is moved so it stays within ±80°.
 */
export function squareExtent(b: Extent, margin: number): Extent {
    const x0 = b.west * DEG;
    const x1 = b.east * DEG;
    const y0 = mercY(Math.max(-MAX_LAT, b.south));
    const y1 = mercY(Math.min(MAX_LAT, b.north));
    const side = Math.max(2 * DEG, Math.max(x1 - x0, y1 - y0) * (1 + margin));
    const cx = (x0 + x1) / 2;
    let cy = (y0 + y1) / 2;
    const top = mercY(MAX_LAT);
    const bottom = -top;
    const s = Math.min(side, top - bottom);
    if (cy + s / 2 > top) {
        cy = top - s / 2;
    }
    if (cy - s / 2 < bottom) {
        cy = bottom + s / 2;
    }
    return { west: (cx - s / 2) / DEG, east: (cx + s / 2) / DEG, south: latOfY(cy - s / 2), north: latOfY(cy + s / 2) };
}

export const SQUARE_N: Record<FieldDetail, number> = { normal: 9, fine: 12 };

/** n × n grid (Normal 9 × 9, Fine 12 × 12) on 0.25° nodes that covers the whole extent. */
export function makeSquareGrid(e: Extent, detail: FieldDetail = 'normal'): GridSpec {
    const n = SQUARE_N[detail];
    const lat0 = Math.floor(e.south / Q) * Q;
    const lon0 = Math.floor(e.west / Q) * Q;
    const dLat = Math.max(Q, Math.ceil((e.north - lat0) / (n - 1) / Q) * Q);
    const dLon = Math.max(Q, Math.ceil((e.east - lon0) / (n - 1) / Q) * Q);
    return { lat0, lon0, dLat, dLon, nx: n, ny: n };
}

/** Like chooseGrid, for the square pictures: Normal 9 × 9, Fine 12 × 12 when Normal is coarser than 120 NM. */
export function chooseSquareGrid(e: Extent, detail: FieldDetail = 'normal'): GridChoice {
    let d = detail;
    let g = makeSquareGrid(e, d);
    let autoFine = false;
    if (d === 'normal' && gridSpacingMax(g) > AUTO_FINE_NM) {
        d = 'fine';
        g = makeSquareGrid(e, d);
        autoFine = true;
    }
    const spacingNm = gridSpacingMax(g);
    return { grid: g, detail: d, spacingNm, autoFine, coarse: spacingNm > COARSE_NM };
}

// ------------------------------------------------------------------ pictures per page

export type PerPage = 1 | 2 | 4 | 6;

/** Columns × rows of a page with this many pictures (portrait A4). */
export function pageLayout(perPage: PerPage): { cols: number; rows: number } {
    return perPage === 1 ? { cols: 1, rows: 1 } : perPage === 2 ? { cols: 1, rows: 2 } : perPage === 4 ? { cols: 2, rows: 2 } : { cols: 2, rows: 3 };
}

/** Splits `count` pictures into pages of exactly `perPage` (the last page may hold fewer). */
export function paginate<T>(items: T[], perPage: PerPage): T[][] {
    const pages: T[][] = [];
    for (let i = 0; i < items.length; i += perPage) {
        pages.push(items.slice(i, i + perPage));
    }
    return pages;
}

/**
 * Side of a square picture in mm on an A4 page area `areaW × areaH` mm, leaving `captionMm` per
 * cell for the caption above and the values line below, and `gapMm` between cells.
 */
export function pictureSideMm(perPage: PerPage, areaW = 186, areaH = 238, captionMm = 11, gapMm = 4): number {
    const { cols, rows } = pageLayout(perPage);
    const w = (areaW - gapMm * (cols - 1)) / cols;
    const h = (areaH - gapMm * (rows - 1)) / rows - captionMm;
    return Math.floor(Math.min(w, h));
}
