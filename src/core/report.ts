/**
 * Deviation report for the voyage manager: one self-contained HTML document (inline CSS and SVG
 * only, A4, prints in black-and-white) that the plugin opens in a new window and prints, so the
 * user can "Save as PDF". Pure function of the voyage, the deviation, the loaded weather and
 * options — no Windy or DOM access.
 *
 * Content: header; reason; summary of calculations; one chart of the deviation section (Mercator,
 * north up, graticule, scale bar, Natural Earth land, both tracks, numbered ship symbols at the
 * time steps — the same number on both tracks is the same time and the same table row — and wind
 * barbs); the time-step table; wind and wave height vs time; the deviation route table; optional
 * Windy weather frames at the plotted steps; a footer on every page.
 */
import { formatLat, formatLon } from './coords';
import { decodePolyline } from './deeplink';
import { compareResolved, resolveDeviation, sampleResolved } from './deviation';
import type { BothRow, DeviationComparison, ResolvedDeviation } from './deviation';
import { nearestCopy, unwrapLongitudes } from './geo';
import type { LatLon } from './geo';
import { LAND_110M, LAND_110M_FACTOR } from './land110m.generated';
import { formatDateTime, formatShort, offsetLabel } from './time';
import type { UtcOffset } from './time';
import { lineBetween, positionAt } from './track';
import type { ShipPosition, Track } from './track';
import type { Voyage } from './voyage';
import { fieldHorizon, fieldMax, gridExtent, gridSpacingNm, interpolate, interpolateDir, pageLayout, paginate, pictureSideMm, rasterField, squareExtent, sliceAt, WAVE_SCALE, WIND_SCALE } from './field';
import type { Extent, FieldSlice, GridSpec, PerPage, WeatherField } from './field';
import { declutter, waypointPriorities } from './declutter';
import type { Candidate } from './declutter';
import { beaufort, compass16, msToKn, weatherMaxima } from './weather';
import type { WxMax, WxMaxima, WxPoint } from './weather';

const HOUR = 3600_000;
const DEG = Math.PI / 180;

export interface ReportWeather {
    windModel: string;
    waveModel: string;
    /** When the forecast was loaded, UTC ms */
    loadedAt: number;
    /** Weather along the plan and the deviation (any rows; matched to the report rows by time and position) */
    plan: WxPoint[];
    dev: WxPoint[];
}

export type FrameLayer = 'wind' | 'waves';

export interface ReportOptions {
    stepHours: number;
    reason: string;
    preparedBy?: string;
    /** Daily fuel consumption, t/day, for the extra-fuel estimate */
    fuelTPerDay?: number;
    tz: UtcOffset;
    generatedAt: number;
    weather?: ReportWeather;
    /** Weather field over the deviation section (grid of point forecasts), for the frames and the chart background */
    field?: WeatherField;
    /** Layers of the weather frames (default: none) */
    frameLayers?: FrameLayer[];
    /** Time steps to illustrate (default 8) */
    frameSteps?: number;
    /** Weather pictures per A4 page (default 4) */
    perPage?: PerPage;
    /** Minimum distance between consecutive numbered symbols on paper, mm (default 4.5) */
    minSymbolMm?: number;
    /** Last forecast time with values among the loaded point forecasts, UTC ms */
    forecastUntil?: number;
    /** Note about the loading (cancelled, failures, coarse grid …) shown in the report */
    loadNote?: string;
}

// ------------------------------------------------------------------ small helpers

export function escapeHtml(text: string): string {
    return text.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}
const esc = escapeHtml;
const f0 = (v: number | undefined) => (v === undefined || !Number.isFinite(v) ? '—' : String(Math.round(v)));
const f1 = (v: number | undefined) => (v === undefined || !Number.isFinite(v) ? '—' : v.toFixed(1));
const deg3 = (v: number | undefined) => (v === undefined || !Number.isFinite(v) ? '—' : `${String(Math.round(v) % 360).padStart(3, '0')}°`);
const kn = (ms: number | undefined) => (ms === undefined ? undefined : msToKn(ms));
const r1 = (v: number) => Math.round(v * 10) / 10;
const pos = (p: LatLon) => `${formatLat(p.lat, 1)} ${formatLon(p.lon, 1)}`;

function signed(v: number, digits = 1): string {
    const s = v.toFixed(digits);
    return v > 0 ? `+${s}` : s.replace('-', '−');
}

function hoursText(h: number): string {
    const sign = h < 0 ? '−' : '+';
    const m = Math.round(Math.abs(h) * 60);
    const d = Math.floor(m / 1440);
    const hh = Math.floor((m % 1440) / 60);
    const mm = m % 60;
    return `${sign}${d ? `${d} d ` : ''}${hh} h ${String(mm).padStart(2, '0')} min`;
}

// ------------------------------------------------------------------ weather bands

/** Wind bands by Beaufort force: < 6, 6–7, 8–9, ≥ 10. */
export const WIND_BANDS = [
    { label: '< BF 6', fill: '#cdebc5', text: '#000' },
    { label: 'BF 6–7', fill: '#ffe066', text: '#000' },
    { label: 'BF 8–9', fill: '#ff9a3c', text: '#000' },
    { label: 'BF 10+', fill: '#d7191c', text: '#fff' },
];
/** Significant wave height bands: < 2.5, 2.5–4, 4–6, ≥ 6 m. */
export const WAVE_BANDS = [
    { label: '< 2.5 m', fill: '#d4e8f7', text: '#000' },
    { label: '2.5–4 m', fill: '#8fc1ea', text: '#000' },
    { label: '4–6 m', fill: '#3f7fd0', text: '#fff' },
    { label: '6 m +', fill: '#1b2f8f', text: '#fff' },
];

/** Band 0…3 of a wind speed in knots (Beaufort from WMO limits). */
export function windBand(knots: number): number {
    const bft = beaufort(knots / msToKn(1));
    return bft >= 10 ? 3 : bft >= 8 ? 2 : bft >= 6 ? 1 : 0;
}

/** Band 0…3 of a significant wave height in metres. */
export function waveBand(m: number): number {
    return m >= 6 ? 3 : m >= 4 ? 2 : m >= 2.5 ? 1 : 0;
}

export interface Exposure {
    /** Hours with the value at or above the threshold */
    hours: number;
    /** Hours with a forecast value at all */
    known: number;
}

/**
 * Hours spent at or above a threshold, from sampled rows: each row stands for the time until the
 * next row (the last row for nothing), counted only up to `until`.
 */
export function hoursAbove(times: number[], values: Array<number | undefined>, threshold: number, until: number): Exposure {
    let hours = 0;
    let known = 0;
    for (let i = 0; i + 1 < times.length; i++) {
        const t0 = times[i];
        const t1 = Math.min(times[i + 1], until);
        if (t1 <= t0) {
            continue;
        }
        const v = values[i];
        if (v === undefined) {
            continue;
        }
        const h = (t1 - t0) / HOUR;
        known += h;
        if (v >= threshold) {
            hours += h;
        }
    }
    return { hours, known };
}

/** Wind of Beaufort 8 starts at 17.2 m/s (WMO), in knots. */
export const BF8_KN = msToKn(17.2);
export const WAVE_4M = 4;

/**
 * Rows to show as Windy weather frames: the candidates (plotted rows) plus the row of the plan's
 * strongest wind, at most `cap`, evenly spread, always keeping the first, the last and the
 * max-wind row. Returns row indices, ascending.
 */
export function selectFrames(candidates: number[], maxWindRow: number | undefined, cap = 12): number[] {
    const set = [...new Set([...candidates, ...(maxWindRow !== undefined ? [maxWindRow] : [])])].sort((a, b) => a - b);
    if (set.length <= cap) {
        return set;
    }
    const must = new Set([set[0], set[set.length - 1], ...(maxWindRow !== undefined ? [maxWindRow] : [])]);
    const rest = set.filter(x => !must.has(x));
    const take = Math.max(0, cap - must.size);
    const picked: number[] = [];
    for (let i = 0; i < take; i++) {
        picked.push(rest[Math.round(((i + 0.5) * rest.length) / take - 0.5)]);
    }
    return [...new Set([...must, ...picked])].sort((a, b) => a - b);
}

// ------------------------------------------------------------------ projection

const mercY = (lat: number) => Math.log(Math.tan(Math.PI / 4 + (Math.max(-85, Math.min(85, lat)) * DEG) / 2));

export interface Frame {
    /** Extent: longitudes (unwrapped, degrees) and Mercator y */
    lon0: number;
    lon1: number;
    y0: number;
    y1: number;
    /** Map area size in SVG units */
    width: number;
    height: number;
    /** SVG units per radian */
    k: number;
}

/**
 * Mercator frame around points (longitudes already continuous), with a margin, at a fixed
 * width; the height follows the aspect within [minH, maxH] (the extent is widened to fit).
 */
export function makeFrame(points: LatLon[], width = 1000, minH = 460, maxH = 900, margin = 0.12): Frame {
    let lonA = Infinity;
    let lonB = -Infinity;
    let latA = Infinity;
    let latB = -Infinity;
    for (const p of points) {
        lonA = Math.min(lonA, p.lon);
        lonB = Math.max(lonB, p.lon);
        latA = Math.min(latA, p.lat);
        latB = Math.max(latB, p.lat);
    }
    if (!Number.isFinite(lonA)) {
        lonA = -1;
        lonB = 1;
        latA = -1;
        latB = 1;
    }
    // at least 1° each way, then the margin
    const cx = (lonA + lonB) / 2;
    const cy = (latA + latB) / 2;
    const half = (a: number, b: number) => Math.max(0.5, (b - a) / 2) * (1 + 2 * margin);
    const hx = half(lonA, lonB);
    const hy = half(latA, latB);
    let lon0 = cx - hx;
    let lon1 = cx + hx;
    let y0 = mercY(Math.max(-84, cy - hy));
    let y1 = mercY(Math.min(84, cy + hy));
    const k = width / ((lon1 - lon0) * DEG);
    let height = (y1 - y0) * k;
    if (height < minH) {
        const extra = (minH / k - (y1 - y0)) / 2;
        y0 -= extra;
        y1 += extra;
        height = minH;
    } else if (height > maxH) {
        const kk = maxH / (y1 - y0);
        const dx = (width / kk / DEG - (lon1 - lon0)) / 2;
        lon0 -= dx;
        lon1 += dx;
        height = maxH;
        return { lon0, lon1, y0, y1, width, height, k: kk };
    }
    return { lon0, lon1, y0, y1, width, height, k };
}

export function project(f: Frame, lat: number, lon: number): { x: number; y: number } {
    return { x: (lon - f.lon0) * DEG * f.k, y: (f.y1 - mercY(lat)) * f.k };
}

const latFromY = (y: number) => (2 * Math.atan(Math.exp(y)) - Math.PI / 2) / DEG;

// ------------------------------------------------------------------ thinning of numbered symbols

export interface XY {
    x: number;
    y: number;
}

const STILL = 0.5;

/**
 * Smallest stride s (rows 0, s, 2s, …) at which consecutive plotted symbols of each track are at
 * least `minDist` apart (a ship that has not moved — heaving-to, in port — is allowed: those
 * symbols are merged). The table keeps every row.
 */
export function thinStride(tracks: XY[][], minDist: number): number {
    const n = Math.min(...tracks.map(t => t.length));
    if (!(n > 1)) {
        return 1;
    }
    for (let s = 1; s < n; s++) {
        let ok = true;
        for (const t of tracks) {
            for (let i = s; i < n && ok; i += s) {
                const d = Math.hypot(t[i].x - t[i - s].x, t[i].y - t[i - s].y);
                if (d >= STILL && d < minDist) {
                    ok = false;
                }
            }
            if (!ok) {
                break;
            }
        }
        if (ok) {
            return s;
        }
    }
    return n;
}

/** Plotted row indices for a stride. */
export function plottedRows(n: number, stride: number): number[] {
    const out: number[] = [];
    for (let i = 0; i < n; i += stride) {
        out.push(i);
    }
    return out;
}

// ------------------------------------------------------------------ data assembly

interface WxCell {
    /** Interpolated from the weather field (no point forecast for this position) */
    approx?: boolean;
    windDir?: number;
    windKn?: number;
    gustKn?: number;
    waveH?: number;
    waveDir?: number;
    wavePeriod?: number;
}

/** Weather of a list that belongs to this track at this time (same time, within 2 NM). */
function wxIndex(list: WxPoint[] | undefined): Map<number, WxPoint[]> {
    const m = new Map<number, WxPoint[]>();
    for (const p of list ?? []) {
        const a = m.get(p.time);
        if (a) {
            a.push(p);
        } else {
            m.set(p.time, [p]);
        }
    }
    return m;
}

function near(a: LatLon, b: LatLon, nm = 2): boolean {
    const dy = (a.lat - b.lat) * 60;
    const dLon = ((((b.lon - a.lon) % 360) + 540) % 360) - 180;
    const dx = dLon * 60 * Math.cos(((a.lat + b.lat) / 2) * DEG);
    return Math.hypot(dx, dy) <= nm;
}

function wxFor(index: Map<number, WxPoint[]>, time: number, p: LatLon): WxCell | undefined {
    const w = index.get(time)?.find(q => near(q, p));
    if (!w) {
        return undefined;
    }
    return {
        windDir: w.wind?.dir,
        windKn: kn(w.wind?.ms),
        gustKn: kn(w.wind?.gustMs),
        waveH: w.waves?.h,
        waveDir: w.waves?.dir,
        wavePeriod: w.waves?.period,
    };
}

/** Loaded weather points that still lie on the track (weather loaded before an edit is dropped). */
export function weatherOnTrack(list: WxPoint[] | undefined, track: Track, from: number, to: number): WxPoint[] {
    return (list ?? []).filter(p => p.time >= from && p.time <= to && near(p, positionAt(track, p.time)));
}

export interface ReportRow extends BothRow {
    planWx?: WxCell;
    devWx?: WxCell;
    plotted: boolean;
}

export interface ReportData {
    /** End of the forecast (last time with values in the loaded data), if any data */
    horizon?: number;
    voyage: Voyage;
    resolved: ResolvedDeviation;
    comparison: DeviationComparison;
    rows: ReportRow[];
    stride: number;
    frame: Frame;
    maxima: { plan: WxMaxima; dev: WxMaxima };
    weatherRows: number;
}

const CHART_W = 1000;
/** The chart is printed 180 mm wide: SVG units per mm */
const UNITS_PER_MM = CHART_W / 180;

/** Everything the report shows, computed (exported for tests). */
export function reportData(v: Voyage, o: ReportOptions): ReportData | string {
    const res = resolveDeviation(v);
    if (!res.ok) {
        return res.error;
    }
    const r = res.value;
    const comparison = compareResolved(v, r);
    const both = sampleResolved(r, o.stepHours, { maxRows: 400 });
    const pi = wxIndex(o.weather?.plan);
    const di = wxIndex(o.weather?.dev);
    const center = r.departure.lon;
    const frame = makeFrame(chartPoints(r, both, center), CHART_W, 700, 940);
    const xy = (p: LatLon) => project(frame, p.lat, nearestCopy(p.lon, center));
    const stride = thinStride([both.map(b => xy(b.plan)), both.map(b => xy(b.dev))], (o.minSymbolMm ?? 4.5) * UNITS_PER_MM);
    const plotted = new Set(plottedRows(both.length, stride));
    const horizon = Math.max(o.field ? fieldHorizon(o.field) : 0, o.forecastUntil ?? 0, ...[...(o.weather?.plan ?? []), ...(o.weather?.dev ?? [])].filter(p => p.wind?.ms !== undefined || p.waves?.h !== undefined).map(p => p.time)) || undefined;
    const fromField = (t: number, p: LatLon): WxCell | undefined => {
        if (!o.field || (horizon !== undefined && t > horizon)) {
            return undefined;
        }
        const sl = sliceAt(o.field, t);
        if (!sl) {
            return undefined;
        }
        const ms = interpolate(sl.windMs, sl.grid, p.lat, p.lon);
        const h = interpolate(sl.waveH, sl.grid, p.lat, p.lon);
        if (ms === undefined && h === undefined) {
            return undefined;
        }
        return {
            approx: true,
            windKn: ms === undefined ? undefined : msToKn(ms),
            windDir: interpolateDir(sl.windDir, sl.windMs, sl.grid, p.lat, p.lon),
            waveH: h,
            waveDir: interpolateDir(sl.waveDir, sl.waveH, sl.grid, p.lat, p.lon),
        };
    };
    let weatherRows = 0;
    const rows: ReportRow[] = both.map((b, i) => {
        const planWx = wxFor(pi, b.time, b.plan) ?? fromField(b.time, b.plan);
        const devWx = wxFor(di, b.time, b.dev) ?? fromField(b.time, b.dev);
        if (planWx || devWx) {
            weatherRows++;
        }
        return { ...b, planWx, devWx, plotted: plotted.has(i) };
    });
    const start = r.departure.time;
    const planEnd = comparison.plan.etaRejoin;
    const devEnd = comparison.dev.etaRejoin;
    const toPoints = (key: 'planWx' | 'devWx', pos: 'plan' | 'dev', end: number): WxPoint[] =>
        rows
            .filter(x => x.time >= start && x.time <= end && x[key])
            .map(x => {
                const c = x[key]!;
                const ms = (k: number | undefined) => (k === undefined ? undefined : k / msToKn(1));
                return { time: x.time, lat: x[pos].lat, lon: x[pos].lon, wind: { ms: ms(c.windKn), gustMs: ms(c.gustKn), dir: c.windDir }, waves: { h: c.waveH } };
            });
    const maxima = {
        plan: weatherMaxima(toPoints('planWx', 'plan', planEnd)),
        dev: weatherMaxima(toPoints('devWx', 'dev', devEnd)),
    };
    return { voyage: v, resolved: r, comparison, rows, stride, frame, maxima, weatherRows, horizon };
}

/**
 * Area of the weather field: departure → rejoin on both tracks (deviation points, bypassed plan
 * waypoints) with a 20 % margin (at least 1° each side); longitudes continuous around the departure.
 * With `until`, only the part both ships sail before that time (the part a forecast covers).
 */
export function deviationExtent(r: ResolvedDeviation, until?: number, margin = 0.2): Extent {
    const c = r.departure.lon;
    const planRej = r.planTrack.waypoints[r.rejoin].cumNm;
    const devRej = r.devTrack.waypoints[r.rejoinIndex].cumNm;
    const planEnd = until === undefined ? planRej : Math.min(planRej, positionAt(r.planTrack, until).distRunNm);
    const devEnd = until === undefined ? devRej : Math.min(devRej, positionAt(r.devTrack, until).distRunNm);
    const pts: LatLon[] = [r.departure];
    pts.push(...lineBetween(r.planTrack, r.departure.distRunNm, Math.max(r.departure.distRunNm, planEnd), 60));
    pts.push(...lineBetween(r.devTrack, 0, devEnd, 60));
    let w = Infinity;
    let e = -Infinity;
    let s = Infinity;
    let n = -Infinity;
    for (const p of pts) {
        const lon = nearestCopy(p.lon, c);
        w = Math.min(w, lon);
        e = Math.max(e, lon);
        s = Math.min(s, p.lat);
        n = Math.max(n, p.lat);
    }
    const mx = margin > 0 ? Math.max(1, (e - w) * margin) : 0;
    const my = margin > 0 ? Math.max(1, (n - s) * margin) : 0;
    return { west: w - mx, east: e + mx, south: Math.max(-80, s - my), north: Math.min(80, n + my) };
}

/** Points that define the chart extent: both sections, the bypassed plan, the sampled positions. */
function chartPoints(r: ResolvedDeviation, rows: BothRow[], center: number): LatLon[] {
    const pts: LatLon[] = [];
    const add = (p: LatLon) => pts.push({ lat: p.lat, lon: nearestCopy(p.lon, center) });
    add(r.departure);
    r.voyage.waypoints.slice(0, r.rejoinIndex + 1).forEach(add);
    const rejRun = r.planTrack.waypoints[r.rejoin].cumNm;
    for (const p of lineBetween(r.planTrack, r.departure.distRunNm, rejRun, 60)) {
        add(p);
    }
    for (const b of rows) {
        add(b.plan);
        add(b.dev);
    }
    return pts;
}

// ------------------------------------------------------------------ SVG pieces

const PAD = { l: 64, r: 14, t: 14, b: 34 };

function pathD(pts: XY[], close = false): string {
    if (!pts.length) {
        return '';
    }
    return pts.map((p, i) => `${i ? 'L' : 'M'}${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join('') + (close ? 'Z' : '');
}

function shiftLine(line: LatLon[], center: number): LatLon[] {
    if (!line.length) {
        return line;
    }
    const d = nearestCopy(line[0].lon, center) - line[0].lon;
    return line.map(p => ({ lat: p.lat, lon: p.lon + d }));
}

let landCache: LatLon[][] | undefined;
function landRings(): LatLon[][] {
    if (!landCache) {
        landCache = LAND_110M.map(s => {
            const ring = decodePolyline(s, LAND_110M_FACTOR);
            // continuous longitudes within the ring
            let prev = ring[0]?.lon ?? 0;
            return ring.map(p => {
                const lon = prev + ((((p.lon - prev) % 360) + 540) % 360) - 180;
                prev = lon;
                return { lat: p.lat, lon };
            });
        });
    }
    return landCache;
}

function landPaths(f: Frame): string {
    const latTop = latFromY(f.y1);
    const latBot = latFromY(f.y0);
    const out: string[] = [];
    for (const ring of landRings()) {
        let a = Infinity;
        let b = -Infinity;
        let la = Infinity;
        let lb = -Infinity;
        for (const p of ring) {
            a = Math.min(a, p.lon);
            b = Math.max(b, p.lon);
            la = Math.min(la, p.lat);
            lb = Math.max(lb, p.lat);
        }
        if (lb < latBot || la > latTop) {
            continue;
        }
        for (const s of [-360, 0, 360, 720, -720]) {
            if (b + s < f.lon0 || a + s > f.lon1) {
                continue;
            }
            out.push(pathD(ring.map(p => project(f, p.lat, p.lon + s)), true));
        }
    }
    return out.length ? `<path class="land" d="${out.join('')}"/>` : '';
}

function niceStep(spanDeg: number, maxLines: number): number {
    const steps = [1 / 12, 1 / 6, 0.25, 0.5, 1, 2, 5, 10, 15, 20, 30, 45];
    return steps.find(s => spanDeg / s <= maxLines) ?? 60;
}

function latLabel(lat: number, step: number): string {
    const a = Math.abs(lat);
    const d = Math.floor(a + 1e-9);
    const m = Math.round((a - d) * 60);
    const h = lat > 0 ? 'N' : lat < 0 ? 'S' : '';
    return step < 1 ? `${d}°${String(m).padStart(2, '0')}'${h}` : `${d}°${h}`;
}

function lonLabel(lon: number, step: number): string {
    let l = ((((lon + 180) % 360) + 360) % 360) - 180;
    if (Math.abs(l + 180) < 1e-9) {
        l = 180;
    }
    const a = Math.abs(l);
    const d = Math.floor(a + 1e-9);
    const m = Math.round((a - d) * 60);
    const h = l > 0 && l < 180 ? 'E' : l < 0 ? 'W' : '';
    return step < 1 ? `${d}°${String(m).padStart(2, '0')}'${h}` : `${d}°${h}`;
}

function graticule(f: Frame): string {
    const latTop = latFromY(f.y1);
    const latBot = latFromY(f.y0);
    const step = niceStep(Math.max(f.lon1 - f.lon0, latTop - latBot), 7);
    const parts: string[] = [];
    const labels: string[] = [];
    for (let lon = Math.ceil(f.lon0 / step) * step; lon <= f.lon1 + 1e-9; lon += step) {
        const x = project(f, 0, lon).x;
        parts.push(`M${x.toFixed(1)} 0V${f.height.toFixed(1)}`);
        labels.push(`<text x="${(x + PAD.l).toFixed(1)}" y="${(f.height + PAD.t + 20).toFixed(1)}" text-anchor="middle">${lonLabel(lon, step)}</text>`);
    }
    for (let lat = Math.ceil(latBot / step) * step; lat <= latTop + 1e-9; lat += step) {
        const y = project(f, lat, f.lon0).y;
        parts.push(`M0 ${y.toFixed(1)}H${f.width}`);
        labels.push(`<text x="${PAD.l - 6}" y="${(y + PAD.t + 4).toFixed(1)}" text-anchor="end">${latLabel(lat, step)}</text>`);
    }
    return `<path class="grat" d="${parts.join('')}"/>|${labels.join('')}`;
}

function scaleBar(f: Frame): string {
    const latC = latFromY((f.y0 + f.y1) / 2);
    const unitsPerNm = (f.k * DEG) / (60 * Math.cos(latC * DEG));
    const nice = [1, 2, 5, 10, 20, 25, 50, 100, 200, 250, 500, 1000, 2000];
    const nm = [...nice].reverse().find(n => n * unitsPerNm <= f.width * 0.25) ?? 1;
    const w = nm * unitsPerNm;
    const x = 14;
    const y = f.height - 18;
    return `<g class="scale"><rect x="${x - 6}" y="${y - 20}" width="${(w + 12).toFixed(1)}" height="30" fill="#fff" fill-opacity="0.85"/>
<path d="M${x} ${y - 6}V${y}H${(x + w).toFixed(1)}V${y - 6}M${(x + w / 2).toFixed(1)} ${y}V${y - 4}" fill="none" stroke="#000" stroke-width="1.5"/>
<text x="${x}" y="${y - 9}">0</text><text x="${(x + w).toFixed(1)}" y="${y - 9}" text-anchor="end">${nm} NM</text>
<text x="${(x + w / 2).toFixed(1)}" y="${y + 9}" text-anchor="middle" class="small">at ${latLabel(r1(latC), 1)}</text></g>`;
}

function northArrow(f: Frame): string {
    const x = f.width - 26;
    return `<g class="north"><path d="M${x} 12l9 26l-9 -7l-9 7z" fill="#000"/><text x="${x}" y="52" text-anchor="middle" font-weight="bold">N</text></g>`;
}

/**
 * A plain chart of logged tracks (voyage log report): the same frame, land, graticule, scale bar and
 * north arrow as the deviation chart; one solid line with small dots per track, squares at `marks`
 * (position reports). Empty string without points.
 */
export function trackChart(tracks: LatLon[][], marks: LatLon[] = []): string {
    const first = tracks.find(t => t.length)?.[0] ?? marks[0];
    if (!first) {
        return '';
    }
    const center = first.lon;
    const lines = tracks.filter(t => t.length).map(t => shiftLine(unwrapLongitudes(t), center));
    const pts = marks.map(p => ({ lat: p.lat, lon: nearestCopy(p.lon, center) }));
    const f = makeFrame([...lines.flat(), ...pts], CHART_W, 360, 760);
    const [gratPath, gratLabels] = graticule(f).split('|');
    const xy = (p: LatLon) => project(f, p.lat, p.lon);
    const svg: string[] = [];
    svg.push(`<svg class="chart" viewBox="0 0 ${f.width + PAD.l + PAD.r} ${(f.height + PAD.t + PAD.b).toFixed(0)}" xmlns="http://www.w3.org/2000/svg" font-family="Arial, Helvetica, sans-serif" font-size="13">`);
    svg.push(`<defs><clipPath id="logclip"><rect x="0" y="0" width="${f.width}" height="${f.height.toFixed(1)}"/></clipPath></defs>`);
    svg.push(gratLabels);
    svg.push(`<g transform="translate(${PAD.l} ${PAD.t})"><g clip-path="url(#logclip)">`);
    svg.push(`<rect x="0" y="0" width="${f.width}" height="${f.height.toFixed(1)}" class="sea"/>`);
    svg.push(landPaths(f));
    svg.push(gratPath);
    for (const line of lines) {
        const p = line.map(xy);
        svg.push(`<path class="trk-log" d="${pathD(p)}"/>`);
        svg.push(p.map(q => `<circle class="logpt" cx="${q.x.toFixed(1)}" cy="${q.y.toFixed(1)}" r="4.5"/>`).join(''));
    }
    svg.push(pts.map(xy).map(q => `<rect class="logrep" x="${(q.x - 5).toFixed(1)}" y="${(q.y - 5).toFixed(1)}" width="10" height="10"/>`).join(''));
    svg.push(northArrow(f));
    svg.push(scaleBar(f));
    svg.push(`</g><rect x="0" y="0" width="${f.width}" height="${f.height.toFixed(1)}" fill="none" stroke="#000" stroke-width="1"/></g></svg>`);
    return svg.join('');
}

/**
 * Wind barb at (x, y): staff toward where the wind comes from, starting `r0` from the point;
 * pennant 50 kn, full barb 10 kn, half barb 5 kn; barbs on the clockwise side in the northern
 * hemisphere, the other side in the southern.
 */
export function windBarb(x: number, y: number, dirFrom: number, knots: number, south: boolean, r0 = 11): string {
    const dx = Math.sin(dirFrom * DEG);
    const dy = -Math.cos(dirFrom * DEG);
    const len = 36;
    const px = south ? dy : -dy;
    const py = south ? -dx : dx;
    const sx = x + dx * r0;
    const sy = y + dy * r0;
    const tx = x + dx * (r0 + len);
    const ty = y + dy * (r0 + len);
    const k5 = Math.round(knots / 5) * 5;
    if (k5 < 5) {
        return `<circle class="barb" cx="${(x + dx * (r0 + 6)).toFixed(1)}" cy="${(y + dy * (r0 + 6)).toFixed(1)}" r="4" fill="none"/>`;
    }
    let rest = k5;
    const parts: string[] = [`M${sx.toFixed(1)} ${sy.toFixed(1)}L${tx.toFixed(1)} ${ty.toFixed(1)}`];
    let d = 0; // distance from the tip back along the staff
    const at = (dd: number) => ({ x: tx - dx * dd, y: ty - dy * dd });
    const pennants: string[] = [];
    while (rest >= 50) {
        const a = at(d);
        const b = at(d + 7);
        pennants.push(`M${a.x.toFixed(1)} ${a.y.toFixed(1)}L${(a.x + px * 14).toFixed(1)} ${(a.y + py * 14).toFixed(1)}L${b.x.toFixed(1)} ${b.y.toFixed(1)}Z`);
        d += 9;
        rest -= 50;
    }
    while (rest >= 10) {
        const a = at(d);
        parts.push(`M${a.x.toFixed(1)} ${a.y.toFixed(1)}l${(px * 14 + dx * 4).toFixed(1)} ${(py * 14 + dy * 4).toFixed(1)}`);
        d += 5;
        rest -= 10;
    }
    if (rest >= 5) {
        const a = at(d === 0 ? 5 : d);
        parts.push(`M${a.x.toFixed(1)} ${a.y.toFixed(1)}l${(px * 7 + dx * 2).toFixed(1)} ${(py * 7 + dy * 2).toFixed(1)}`);
    }
    return `<path class="barb" d="${parts.join('')}"/>${pennants.length ? `<path class="barb pen" d="${pennants.join('')}"/>` : ''}`;
}

function bandStyle(wx: WxCell | undefined): { fill: string; text: string; ring?: string } {
    const w = wx?.windKn !== undefined ? WIND_BANDS[windBand(wx.windKn)] : undefined;
    const v = wx?.waveH !== undefined ? WAVE_BANDS[waveBand(wx.waveH)] : undefined;
    return { fill: w?.fill ?? '#fff', text: w?.text ?? '#000', ring: v?.fill };
}

function ring(x: number, y: number, r: number, color: string | undefined): string {
    return color ? `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${r}" fill="none" stroke="${color}" stroke-width="4"/>` : '';
}

function planSymbol(x: number, y: number, label: string, wx?: WxCell): string {
    const st = bandStyle(wx);
    return `<g class="sym">${ring(x, y, 14, st.ring)}<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="10" fill="${st.fill}" class="sym-plan"/><text x="${x.toFixed(1)}" y="${(y + 3.8).toFixed(1)}" text-anchor="middle" class="sym-t" fill="${st.text}">${label}</text></g>`;
}

function devSymbol(x: number, y: number, label: string, wx?: WxCell): string {
    const st = bandStyle(wx);
    return `<g class="sym">${ring(x, y, 15, st.ring)}<rect x="${(x - 10).toFixed(1)}" y="${(y - 10).toFixed(1)}" width="20" height="20" rx="2" fill="${st.fill}" class="sym-dev"/><text x="${x.toFixed(1)}" y="${(y + 3.8).toFixed(1)}" text-anchor="middle" class="sym-t" fill="${st.text}">${label}</text></g>`;
}

function bothSymbol(x: number, y: number, label: string, wx?: WxCell): string {
    const st = bandStyle(wx);
    return `<g class="sym">${ring(x, y, 16, st.ring)}<rect x="${(x - 11).toFixed(1)}" y="${(y - 11).toFixed(1)}" width="22" height="22" rx="2" fill="${st.fill}" class="sym-dev"/><circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="8.5" fill="${st.fill}" class="sym-plan"/><text x="${x.toFixed(1)}" y="${(y + 3.8).toFixed(1)}" text-anchor="middle" class="sym-t" fill="${st.text}">${label}</text></g>`;
}

/** The main chart of the deviation section. */
export function deviationChart(d: ReportData, field?: WeatherField): string {
    const f = d.frame;
    const r = d.resolved;
    const center = r.departure.lon;
    const xy = (p: LatLon) => project(f, p.lat, nearestCopy(p.lon, center));
    const lineXY = (line: LatLon[]) => shiftLine(line, center).map(p => project(f, p.lat, p.lon));
    const depRun = r.departure.distRunNm;
    const rejRun = r.planTrack.waypoints[r.rejoin].cumNm;
    const lastPlan = d.rows.length ? d.rows[d.rows.length - 1].plan.distRunNm : rejRun;
    const planBefore = lineBetween(r.planTrack, Math.max(0, depRun - 1500), depRun, 40);
    const planLine = lineBetween(r.planTrack, depRun, Math.max(rejRun, lastPlan) + 1500, 40);
    const devLine = lineBetween(r.devTrack, 0, r.devTrack.waypoints[r.rejoinIndex].cumNm, 40);
    const [gratPath, gratLabels] = graticule(f).split('|');
    const svg: string[] = [];
    svg.push(`<svg class="chart" viewBox="0 0 ${f.width + PAD.l + PAD.r} ${(f.height + PAD.t + PAD.b).toFixed(0)}" xmlns="http://www.w3.org/2000/svg" font-family="Arial, Helvetica, sans-serif" font-size="13">`);
    svg.push(`<defs><clipPath id="mapclip"><rect x="0" y="0" width="${f.width}" height="${f.height.toFixed(1)}"/></clipPath></defs>`);
    svg.push(gratLabels);
    svg.push(`<g transform="translate(${PAD.l} ${PAD.t})"><g clip-path="url(#mapclip)">`);
    svg.push(`<rect x="0" y="0" width="${f.width}" height="${f.height.toFixed(1)}" class="sea"/>`);
    const bg = chartBackgroundRow(d, field);
    if (field && bg) {
        svg.push(chartBackground(f, field, bg.slice));
    }
    svg.push(landPaths(f));
    svg.push(gratPath);
    svg.push(`<path class="trk-plan" d="${pathD(lineXY(planBefore))}"/>`);
    svg.push(`<path class="trk-plan" d="${pathD(lineXY(planLine))}"/>`);
    svg.push(`<path class="trk-dev" d="${pathD(lineXY(devLine))}"/>`);
    // departure and deviation points (markers); numbers as pills, decluttered
    r.voyage.waypoints.slice(0, r.rejoinIndex).forEach((w, i) => {
        const p = xy(w);
        if (i === 0) {
            svg.push(`<path d="M${p.x.toFixed(1)} ${(p.y - 8).toFixed(1)}l7 12h-14z" class="dep"/><text x="${(p.x - 9).toFixed(1)}" y="${(p.y - 8).toFixed(1)}" text-anchor="end" class="lbl lbl-dev">DEP</text>`);
        } else {
            svg.push(`<path d="M${p.x.toFixed(1)} ${(p.y - 7).toFixed(1)}l7 7l-7 7l-7 -7z" class="devpt"/>`);
        }
    });
    svg.push(waypointPills(d, f, center, UNITS_PER_MM, 13 * UNITS_PER_MM));
    // wind barbs, then the numbered symbols on top
    const minD = 4.5 * UNITS_PER_MM;
    const barbs: string[] = [];
    const syms: string[] = [];
    const lastAt: Record<'plan' | 'dev', { p: XY; idx: number } | undefined> = { plan: undefined, dev: undefined };
    const plotted = d.rows.filter(row => row.plotted);
    plotted.forEach(row => {
        const pp = xy(row.plan);
        const dp = xy(row.dev);
        const together = Math.hypot(pp.x - dp.x, pp.y - dp.y) < minD * 0.6;
        const draw = (kind: 'plan' | 'dev', p: XY, wx: WxCell | undefined, lat: number) => {
            const prev = lastAt[kind];
            if (prev && Math.hypot(prev.p.x - p.x, prev.p.y - p.y) < STILL) {
                return; // not moved since the previous plotted symbol (merged; the table shows the time span)
            }
            lastAt[kind] = { p, idx: row.n };
            if (wx?.windDir !== undefined && wx.windKn !== undefined) {
                barbs.push(windBarb(p.x, p.y, wx.windDir, wx.windKn, lat < 0));
            }
        };
        if (together) {
            draw('plan', pp, row.planWx, row.plan.lat);
            lastAt.dev = { p: dp, idx: row.n };
            syms.push(bothSymbol(pp.x, pp.y, String(row.n), row.planWx));
        } else {
            const pPrev = lastAt.plan;
            const dPrev = lastAt.dev;
            draw('plan', pp, row.planWx, row.plan.lat);
            draw('dev', dp, row.devWx, row.dev.lat);
            if (lastAt.plan !== pPrev) {
                syms.push(planSymbol(pp.x, pp.y, String(row.n), row.planWx));
            }
            if (lastAt.dev !== dPrev) {
                syms.push(devSymbol(dp.x, dp.y, String(row.n), row.devWx));
            }
        }
    });
    svg.push(barbs.join(''));
    svg.push(syms.join(''));
    svg.push(northArrow(f));
    svg.push(scaleBar(f));
    svg.push('</g>');
    svg.push(`<rect x="0" y="0" width="${f.width}" height="${f.height.toFixed(1)}" fill="none" stroke="#000" stroke-width="1"/>`);
    svg.push('</g></svg>');
    return svg.join('\n');
}

/** Small line chart of one quantity vs time for both tracks. */
export function timeChart(rows: ReportRow[], value: (w: WxCell | undefined) => number | undefined, unit: string, title: string, tz: UtcOffset): string {
    const W = 1000;
    const H = 230;
    const pl = 56;
    const pr = 14;
    const pt = 26;
    const pb = 36;
    const w = W - pl - pr;
    const h = H - pt - pb;
    const pv = rows.map(r => value(r.planWx));
    const dv = rows.map(r => value(r.devWx));
    const all = [...pv, ...dv].filter((x): x is number => x !== undefined);
    const t0 = rows[0]?.time ?? 0;
    const t1 = rows[rows.length - 1]?.time ?? t0 + HOUR;
    const span = Math.max(HOUR, t1 - t0);
    const out: string[] = [`<svg class="tchart" viewBox="0 0 ${W} ${H}" xmlns="http://www.w3.org/2000/svg" font-family="Arial, Helvetica, sans-serif" font-size="13">`];
    out.push(`<text x="${pl}" y="16" font-weight="bold">${esc(title)}</text>`);
    if (!all.length) {
        out.push(`<text x="${W / 2}" y="${H / 2}" text-anchor="middle">No weather loaded</text></svg>`);
        return out.join('');
    }
    const top = Math.max(1, Math.max(...all) * 1.1);
    const ystep = [0.5, 1, 2, 5, 10, 20, 50].find(s => top / s <= 6) ?? 100;
    const ymax = Math.ceil(top / ystep) * ystep;
    const X = (t: number) => pl + ((t - t0) / span) * w;
    const Y = (v: number) => pt + h - (v / ymax) * h;
    out.push(`<g transform="translate(0 0)">`);
    for (let v = 0; v <= ymax + 1e-9; v += ystep) {
        out.push(`<path d="M${pl} ${Y(v).toFixed(1)}H${pl + w}" class="grid"/><text x="${pl - 6}" y="${(Y(v) + 4).toFixed(1)}" text-anchor="end">${Number(v.toFixed(1))}</text>`);
    }
    out.push(`<text x="12" y="${pt + h / 2}" transform="rotate(-90 12 ${pt + h / 2})" text-anchor="middle">${esc(unit)}</text>`);
    const nLabels = Math.min(rows.length, 8);
    const every = Math.max(1, Math.ceil(rows.length / nLabels));
    let lastX = -Infinity;
    rows.forEach((r, i) => {
        const x = X(r.time);
        const lastRow = i === rows.length - 1;
        if ((i % every === 0 || lastRow) && x - lastX >= 120) {
            lastX = x;
            out.push(`<path d="M${x.toFixed(1)} ${pt + h}v5" stroke="#000"/><text x="${x.toFixed(1)}" y="${pt + h + 18}" text-anchor="${lastRow ? 'end' : 'middle'}" class="small">${r.n} · ${esc(formatShort(r.time, tz))}</text>`);
        }
    });
    const series = (vals: Array<number | undefined>, cls: string, marker: (x: number, y: number) => string) => {
        const segs: string[] = [];
        let cur: XY[] = [];
        const marks: string[] = [];
        vals.forEach((v, i) => {
            if (v === undefined) {
                if (cur.length) segs.push(pathD(cur));
                cur = [];
                return;
            }
            const p = { x: X(rows[i].time), y: Y(v) };
            cur.push(p);
            marks.push(marker(p.x, p.y));
        });
        if (cur.length) segs.push(pathD(cur));
        return `<path class="${cls}" d="${segs.join('')}"/>${marks.join('')}`;
    };
    out.push(series(pv, 'ln-plan', (x, y) => `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="4" class="mk-plan"/>`));
    out.push(series(dv, 'ln-dev', (x, y) => `<rect x="${(x - 4).toFixed(1)}" y="${(y - 4).toFixed(1)}" width="8" height="8" class="mk-dev"/>`));
    out.push(`<path d="M${pl} ${pt}V${pt + h}H${pl + w}" fill="none" stroke="#000"/>`);
    out.push(`<g transform="translate(${pl + w - 290} 8)"><path d="M0 4h30" class="ln-plan"/><circle cx="15" cy="4" r="4" class="mk-plan"/><text x="36" y="8">Plan</text><path d="M120 4h30" class="ln-dev"/><rect x="131" y="0" width="8" height="8" class="mk-dev"/><text x="156" y="8">Deviation</text></g>`);
    out.push('</g></svg>');
    return out.join('');
}

// ------------------------------------------------------------------ own weather frames

const layerName = (l: FrameLayer) => (l === 'wind' ? 'Wind' : 'Waves (significant height)');

/** "P: 70 kn / 10.0 m — D: 27 kn / 3.8 m" from the point forecasts at the two ships. */
function frameValues(row: ReportRow | undefined): string {
    if (!row) {
        return '';
    }
    const v = (w: WxCell | undefined) => `${w?.windKn !== undefined ? `${f0(w.windKn)} kn` : '— kn'} / ${w?.waveH !== undefined ? `${f1(w.waveH)} m` : '— m'}`;
    return `P: ${v(row.planWx)} — D: ${v(row.devWx)}`;
}

/** Colour bar of one of our scales. */
export function scaleLegend(layer: FrameLayer): string {
    const scale = layer === 'wind' ? WIND_SCALE : WAVE_SCALE;
    const max = scale[scale.length - 1][0];
    const W = 1000;
    const grad = scale.map(([v, c]) => `<stop offset="${((v / max) * 100).toFixed(2)}%" stop-color="${c}"/>`).join('');
    const ticks: string[] = [];
    const marks = layer === 'wind' ? [0, 10, 21, 34, 48, 64, 80] : [0, 1, 2.5, 4, 6, 8, 10, 14];
    for (const t of marks) {
        const tx = (t / max) * W;
        ticks.push(`<path d="M${tx.toFixed(1)} 18v5" stroke="#000"/><text x="${tx.toFixed(1)}" y="36" text-anchor="middle">${t}</text>`);
    }
    const bft = layer === 'wind' ? [[21, 'BF 6'], [34, 'BF 8'], [48, 'BF 10'], [64, 'BF 12']].map(([v, l]) => `<text x="${(((v as number) / max) * W).toFixed(1)}" y="14" text-anchor="middle" font-size="10" fill="#fff" stroke="#000" stroke-width="2.5" paint-order="stroke">${l}</text>`).join('') : '';
    return `<svg class="legend-bar" viewBox="-20 0 1070 42" xmlns="http://www.w3.org/2000/svg" font-family="Arial, Helvetica, sans-serif" font-size="13">
<defs><linearGradient id="lg-${layer}" x1="0" x2="1" y1="0" y2="0">${grad}</linearGradient></defs>
<rect x="0" y="2" width="${W}" height="16" fill="url(#lg-${layer})" stroke="#000" stroke-width="0.6"/>${bft}${ticks.join('')}
<text x="${W + 8}" y="15">${layer === 'wind' ? 'kn' : 'm'}</text></svg>`;
}

/** Mercator frame showing exactly an extent (longitudes continuous around `center`), `width` units wide. */
function extentFrame(e: Extent, center: number, width: number): Frame {
    const shift = nearestCopy((e.west + e.east) / 2, center) - (e.west + e.east) / 2;
    const lon0 = e.west + shift;
    const lon1 = e.east + shift;
    const y0 = mercY(e.south);
    const y1 = mercY(e.north);
    const k = width / ((lon1 - lon0) * DEG);
    return { lon0, lon1, y0, y1, width, height: (y1 - y0) * k, k };
}

/** The square the weather pictures show: stored with the field, else a square around the grid. */
export function pictureExtent(field: WeatherField): Extent {
    return field.extent ?? squareExtent(gridExtent(field.grid), 0);
}

/** Raster of a slice for a frame (pixel → lat/lon through the frame's Mercator projection). */
function frameRaster(f: Frame, values: Array<number | undefined>, g: GridSpec, layer: FrameLayer, tint = 0, px = 200): { href: string; w: number; h: number } {
    const w = px;
    const h = Math.max(20, Math.round((px * f.height) / f.width));
    const toLatLon = (x: number, y: number) => ({
        lon: f.lon0 + (x / w) * (f.lon1 - f.lon0),
        lat: latFromY(f.y1 - (y / h) * (f.y1 - f.y0)),
    });
    return { href: rasterField(values, g, layer === 'wind' ? WIND_SCALE : WAVE_SCALE, w, h, toLatLon, tint), w, h };
}

const sliceKn = (s: FieldSlice) => s.windMs.map(v => (v === undefined ? undefined : msToKn(v)));

/** "WP 4 Off Sabang" / "D2 North" / "DEV START" for a waypoint of the deviation voyage (index j). */
export function devVoyageLabel(d: { voyage: Voyage; resolved: ResolvedDeviation }, j: number): string {
    const r = d.resolved;
    const named = (i: number) => `${wpTag(i)}${d.voyage.waypoints[i]?.name ? ` ${d.voyage.waypoints[i].name}` : ''}`;
    if (j === 0) {
        return r.departure.atWaypoint !== null ? named(r.departure.atWaypoint) : 'DEV START';
    }
    if (j < r.rejoinIndex) {
        const nm = r.deviation.points[j - 1]?.name;
        return `${devTag(j)}${nm ? ` ${nm}` : ''}`;
    }
    return named(r.rejoin + (j - r.rejoinIndex));
}

/** Label of a plan waypoint (1-based, as in the Route list) and of a deviation point. */
export const wpTag = (i: number) => `WP ${i + 1}`;
export const devTag = (k: number) => `D${k}`;

/**
 * White pills "WP 4" / "D1" for plan waypoints and deviation points inside a frame, decluttered:
 * first / last / ports / named / turning points first, at least `minDist` apart.
 */
function waypointPills(d: ReportData, f: Frame, center: number, u: number, minDist: number): string {
    const r = d.resolved;
    const xy = (p: LatLon) => project(f, p.lat, nearestCopy(p.lon, center));
    const inside = (p: { x: number; y: number }) => p.x >= 0 && p.x <= f.width && p.y >= 0 && p.y <= f.height;
    const wps = d.voyage.waypoints;
    const prio = waypointPriorities(wps);
    const cands: Array<Candidate & { label: string; dev: boolean }> = [];
    wps.forEach((w, i) => {
        const p = xy(w);
        if (inside(p)) {
            cands.push({ x: p.x, y: p.y, priority: prio[i] + (i >= r.departure.next - 1 && i <= r.rejoin ? 5 : 0), index: cands.length, label: wpTag(i), dev: false });
        }
    });
    r.deviation.points.forEach((q, k) => {
        const p = xy(q);
        if (inside(p)) {
            cands.push({ x: p.x, y: p.y, priority: 90, index: cands.length, label: devTag(k + 1), dev: true });
        }
    });
    const show = declutter(cands, minDist, 60);
    const fs = 2.3 * u;
    return show
        .map(i => {
            const c = cands[i];
            const wPill = (c.label.length * 0.62 + 0.9) * fs;
            const hPill = fs * 1.45;
            // the pill sits up-right of the point, joined by a short leader
            const px = Math.min(c.x + 1.2 * u, f.width - wPill - 1);
            const py = Math.max(c.y - 1.2 * u - hPill, 1);
            return `<g class="pill${c.dev ? ' pill--dev' : ''}"><path d="M${c.x.toFixed(1)} ${c.y.toFixed(1)}L${px.toFixed(1)} ${(py + hPill).toFixed(1)}" stroke-width="${(0.25 * u).toFixed(2)}"/><circle cx="${c.x.toFixed(1)}" cy="${c.y.toFixed(1)}" r="${(0.55 * u).toFixed(2)}"/><rect x="${px.toFixed(1)}" y="${py.toFixed(1)}" width="${wPill.toFixed(1)}" height="${hPill.toFixed(1)}" rx="${(hPill / 2).toFixed(1)}" stroke-width="${(0.25 * u).toFixed(2)}"/><text x="${(px + wPill / 2).toFixed(1)}" y="${(py + hPill * 0.74).toFixed(1)}" text-anchor="middle" font-size="${fs.toFixed(1)}">${esc(c.label)}</text></g>`;
        })
        .join('');
}

/** Graticule with the labels inside the picture (so the picture stays exactly square). */
function insideGraticule(f: Frame, u: number): string {
    const latTop = latFromY(f.y1);
    const latBot = latFromY(f.y0);
    const step = niceStep(Math.max(f.lon1 - f.lon0, latTop - latBot), 6);
    const lines: string[] = [];
    const labels: string[] = [];
    const fs = (2.1 * u).toFixed(1);
    for (let lon = Math.ceil(f.lon0 / step) * step; lon <= f.lon1 + 1e-9; lon += step) {
        const x = project(f, 0, lon).x;
        lines.push(`M${x.toFixed(1)} 0V${f.height.toFixed(1)}`);
        labels.push(`<text x="${(x + 0.6 * u).toFixed(1)}" y="${(f.height - 0.8 * u).toFixed(1)}" font-size="${fs}" class="glabel">${lonLabel(lon, step)}</text>`);
    }
    for (let lat = Math.ceil(latBot / step) * step; lat <= latTop + 1e-9; lat += step) {
        const y = project(f, lat, f.lon0).y;
        lines.push(`M0 ${y.toFixed(1)}H${f.width}`);
        labels.push(`<text x="${(0.8 * u).toFixed(1)}" y="${(y - 0.6 * u).toFixed(1)}" font-size="${fs}" class="glabel">${latLabel(lat, step)}</text>`);
    }
    return `<path class="grat grat--frame" d="${lines.join('')}" stroke-width="${(0.15 * u).toFixed(2)}"/>${labels.join('')}`;
}

/**
 * One square weather picture drawn from the field, `sideMm` wide on paper (sizes of labels,
 * lines, barbs and the barb spacing scale with it): colour field, barbs (or wave arrows + spot
 * heights) on a lattice ~13 mm apart, "× max …", land, graticule, both tracks, WP / D pills,
 * P and D at that time.
 */
export function weatherFrameSvg(d: ReportData, field: WeatherField, slice: FieldSlice, layer: FrameLayer, sideMm = 90): string {
    const g = field.grid;
    const r = d.resolved;
    const center = r.departure.lon;
    const W = 600;
    const f = extentFrame(pictureExtent(field), center, W);
    const u = W / sideMm; // SVG units per mm on paper
    const xy = (p: LatLon) => project(f, p.lat, nearestCopy(p.lon, center));
    const values = layer === 'wind' ? sliceKn(slice) : slice.waveH;
    const ras = frameRaster(f, values, g, layer, 0, Math.round(Math.min(380, Math.max(160, sideMm * 2.2))));
    const lineXY = (line: LatLon[]) => shiftLine(line, center).map(p => project(f, p.lat, p.lon));
    const depRun = r.departure.distRunNm;
    const plan = pathD(lineXY(lineBetween(r.planTrack, Math.max(0, depRun - 3000), r.planTrack.totalNm, 30)));
    const dev = pathD(lineXY(lineBetween(r.devTrack, 0, r.devTrack.waypoints[r.rejoinIndex].cumNm, 30)));
    const out: string[] = [];
    const clipId = `fc${layer}${slice.time}${Math.round(sideMm)}`;
    out.push(`<svg class="wxf" viewBox="0 0 ${W} ${f.height.toFixed(1)}" xmlns="http://www.w3.org/2000/svg" font-family="Arial, Helvetica, sans-serif" style="width:${sideMm}mm;height:${((sideMm * f.height) / W).toFixed(1)}mm">`);
    out.push(`<defs><clipPath id="${clipId}"><rect x="0" y="0" width="${W}" height="${f.height.toFixed(1)}"/></clipPath></defs><g clip-path="url(#${clipId})">`);
    out.push(`<rect x="0" y="0" width="${W}" height="${f.height.toFixed(1)}" fill="#f4f4f4"/>`);
    out.push(`<image href="${ras.href}" x="0" y="0" width="${W}" height="${f.height.toFixed(1)}" preserveAspectRatio="none"/>`);
    out.push(landPaths(f).replace('class="land"', `class="land land--frame" stroke-width="${(0.2 * u).toFixed(2)}"`));
    out.push(insideGraticule(f, u));
    // barbs (wind) or arrows + spot heights (waves) on a lattice about 13 mm apart, from the field
    const stepU = 13 * u;
    const marks: string[] = [];
    for (let y = stepU / 2; y < f.height; y += stepU) {
        for (let x = stepU / 2; x < W; x += stepU) {
            const lon = f.lon0 + (x / W) * (f.lon1 - f.lon0);
            const lat = latFromY(f.y1 - (y / f.height) * (f.y1 - f.y0));
            if (layer === 'wind') {
                const ms = interpolate(slice.windMs, g, lat, lon);
                const dir = interpolateDir(slice.windDir, slice.windMs, g, lat, lon);
                if (ms !== undefined && dir !== undefined) {
                    const sc = (6.5 * u) / 36;
                    marks.push(`<g transform="translate(${x.toFixed(1)} ${y.toFixed(1)}) scale(${sc.toFixed(3)})">${windBarb(0, 0, dir, msToKn(ms), lat < 0, 0).replace(/class="barb/g, 'class="barb barb--frame')}</g>`);
                }
            } else {
                const h = interpolate(slice.waveH, g, lat, lon);
                const dir = interpolateDir(slice.waveDir, slice.waveH, g, lat, lon);
                if (h !== undefined) {
                    if (dir !== undefined) {
                        const to = (dir + 180) * DEG;
                        const L = (3 + Math.min(h, 10) * 0.35) * u;
                        const x2 = x + Math.sin(to) * L;
                        const y2 = y - Math.cos(to) * L;
                        const ah = 1.3 * u;
                        const a1 = to + 2.6;
                        const a2 = to - 2.6;
                        marks.push(`<path class="warr" stroke-width="${(0.3 * u).toFixed(2)}" d="M${x.toFixed(1)} ${y.toFixed(1)}L${x2.toFixed(1)} ${y2.toFixed(1)}M${(x2 + Math.sin(a1) * ah).toFixed(1)} ${(y2 - Math.cos(a1) * ah).toFixed(1)}L${x2.toFixed(1)} ${y2.toFixed(1)}L${(x2 + Math.sin(a2) * ah).toFixed(1)} ${(y2 - Math.cos(a2) * ah).toFixed(1)}"/>`);
                    }
                    marks.push(`<text x="${(x - 0.8 * u).toFixed(1)}" y="${(y + 3 * u).toFixed(1)}" text-anchor="end" class="spot" font-size="${(2.1 * u).toFixed(1)}" stroke-width="${(0.5 * u).toFixed(2)}">${f1(h)}</text>`);
                }
            }
        }
    }
    out.push(marks.join(''));
    out.push(`<path class="trk-casing" d="${plan}" stroke-width="${(1.1 * u).toFixed(2)}"/><path class="trk-plan" d="${plan}" stroke-width="${(0.55 * u).toFixed(2)}" stroke-dasharray="${(2 * u).toFixed(1)} ${(1.3 * u).toFixed(1)}"/>`);
    out.push(`<path class="trk-casing" d="${dev}" stroke-width="${(1.3 * u).toFixed(2)}"/><path class="trk-dev" d="${dev}" stroke-width="${(0.7 * u).toFixed(2)}"/>`);
    out.push(waypointPills(d, f, center, u, 11 * u));
    const mx = fieldMax(values, g);
    if (mx) {
        const p = xy(mx);
        if (p.x >= 0 && p.x <= W && p.y >= 0 && p.y <= f.height) {
            const label = layer === 'wind' ? `max ${f0(mx.value)} kn` : `max ${f1(mx.value)} m`;
            const left = p.x + 2 * u + label.length * 0.62 * 2.6 * u > W;
            const c = 1.4 * u;
            out.push(`<g class="fmax"><path d="M${(p.x - c).toFixed(1)} ${(p.y - c).toFixed(1)}l${2 * c} ${2 * c}m0 ${-2 * c}l${-2 * c} ${2 * c}" stroke-width="${(0.5 * u).toFixed(2)}"/><text x="${(left ? p.x - 2 * u : p.x + 2 * u).toFixed(1)}" y="${(p.y - 1.6 * u).toFixed(1)}"${left ? ' text-anchor="end"' : ''} font-size="${(2.6 * u).toFixed(1)}" stroke-width="${(0.8 * u).toFixed(2)}">${label}</text></g>`);
        }
    }
    const R = 2.3 * u;
    const shipAt = (pos: ShipPosition, fill: string, label: string, square: boolean) => {
        const q = xy(pos);
        const shape = square
            ? `<rect x="${(q.x - R).toFixed(1)}" y="${(q.y - R).toFixed(1)}" width="${(2 * R).toFixed(1)}" height="${(2 * R).toFixed(1)}" rx="${(R / 5).toFixed(1)}" fill="${fill}" stroke="#fff" stroke-width="${(0.5 * u).toFixed(2)}"/>`
            : `<circle cx="${q.x.toFixed(1)}" cy="${q.y.toFixed(1)}" r="${(R * 1.05).toFixed(1)}" fill="${fill}" stroke="#fff" stroke-width="${(0.5 * u).toFixed(2)}"/>`;
        return `${shape}<text x="${q.x.toFixed(1)}" y="${(q.y + R * 0.45).toFixed(1)}" text-anchor="middle" font-size="${(R * 1.25).toFixed(1)}" font-weight="bold" fill="#fff">${label}</text>`;
    };
    if (slice.time >= r.departure.time) {
        out.push(shipAt(positionAt(r.planTrack, slice.time), '#1f5fbf', 'P', false));
        out.push(shipAt(positionAt(r.devTrack, slice.time), '#c62828', 'D', true));
    } else {
        out.push(shipAt(positionAt(r.planTrack, slice.time), '#1f5fbf', 'P', false));
    }
    out.push('</g>');
    out.push(`<rect x="0" y="0" width="${W}" height="${f.height.toFixed(1)}" fill="none" stroke="#000" stroke-width="${(0.25 * u).toFixed(2)}"/>`);
    out.push('</svg>');
    return out.join('\n');
}

/** Row of the plan's strongest wind (point forecast, else the field at the plan position). */
export function maxWindRow(d: ReportData, field: WeatherField | undefined): number | undefined {
    let maxRow: number | undefined;
    let best = -Infinity;
    d.rows.forEach((r, i) => {
        let v = r.planWx?.windKn;
        if (v === undefined && field) {
            const s = sliceAt(field, r.time);
            const ms = s ? interpolate(s.windMs, s.grid, r.plan.lat, r.plan.lon) : undefined;
            v = ms === undefined ? undefined : msToKn(ms);
        }
        if (v !== undefined && v > best) {
            best = v;
            maxRow = i;
        }
    });
    return maxRow;
}

/** Rows to draw frames for: plotted rows + the plan's strongest-wind row, capped (see selectFrames). */
export function frameRows(d: ReportData, field: WeatherField | undefined, cap = 12): number[] {
    // only steps the forecast covers (never "no forecast" boxes)
    const covered = d.rows
        .map((r, i) => i)
        .filter(i => (d.horizon === undefined || d.rows[i].time <= d.horizon) && (!field || sliceAt(field, d.rows[i].time)));
    if (covered.length <= cap) {
        return covered;
    }
    const mx = maxWindRow(d, field);
    return selectFrames(covered, mx !== undefined && covered.includes(mx) ? mx : undefined, cap);
}

/** Explanation of the weather pictures (printed with the chart, so the weather pages hold exactly N pictures). */
export function framesIntro(field: WeatherField, tz: UtcOffset): string {
    const sp = gridSpacingNm(field.grid);
    return `<p class="note"><b>Weather pictures</b> (pages after section 6): drawn by Voyage Tracker from the forecast on a ${field.grid.nx} × ${field.grid.ny} grid (${esc(field.model)}, loaded ${esc(formatDateTime(field.loadedAt, tz))} ${esc(offsetLabel(tz))}), every picture the same area around the route. Black number = table row of the same time. Blue dashed: plan; red: deviation; P / D: the two ships then; white pills: WP n = plan waypoint n, Dn = deviation point n; × max: the largest value on the grid. Below each picture: wind / wave height at the two ships. Grid spacing about ${f0(sp.ns)} NM × ${f0(sp.ew)} NM: smaller features (e.g. a tropical-cyclone core) may be under-represented; the table values come from point forecasts at the exact positions.</p>`;
}

/** Pictures of the frames section: the chosen steps × layers, wind and waves of a step adjacent. */
export function framePictures(d: ReportData, field: WeatherField, layers: FrameLayer[], steps = 8): Array<{ row: ReportRow; layer: FrameLayer }> {
    return frameRows(d, field, steps).flatMap(i => layers.map(layer => ({ row: d.rows[i], layer })));
}

/**
 * Section "Weather at each step": square pictures, exactly `perPage` per A4 page (1 large, 2
 * stacked, 2 × 2, 2 × 3), caption above, values at the two ships below, a compact colour legend at
 * the bottom of every page.
 */
export function framesSection(d: ReportData, field: WeatherField, layers: FrameLayer[], tz: UtcOffset, steps = 8, perPage: PerPage = 4): string {
    const pics = framePictures(d, field, layers, steps);
    // page: heading ~10 mm + pictures + legend (~12 mm per layer) within 267 mm
    const side = pictureSideMm(perPage, 186, 267 - 14 - 12 * layers.length - 6);
    const { cols } = pageLayout(perPage);
    const legend = `<div class="fr-legend">${layers.map(l => `<div><b>${esc(layerName(l))}</b>${scaleLegend(l)}</div>`).join('')}</div>`;
    const pages = paginate(pics, perPage).map((page, pi, all) => {
        const cells = page.map(({ row, layer }) => {
            const slice = sliceAt(field, row.time);
            const head = `<div class="fr-head"><span class="fr-num">${row.n}</span> ${esc(formatShort(row.time, tz))} ${esc(offsetLabel(tz))} · ${layer === 'wind' ? 'Wind' : 'Waves Hs'}</div>`;
            const body = slice ? weatherFrameSvg(d, field, slice, layer, side) : `<div class="fr-missing">No forecast for this time</div>`;
            return `<figure class="fr" style="width:${side}mm">${head}${body}<figcaption>${esc(frameValues(row))}</figcaption></figure>`;
        });
        return `<section class="wxpage">
<h2>Weather at each step${all.length > 1 ? ` (${pi + 1}/${all.length})` : ''}</h2>

<div class="fr-grid" style="grid-template-columns:repeat(${cols}, ${side}mm)">${cells.join('')}</div>
${legend}
</section>`;
    });
    return pages.join('\n');
}

/** The slice shown behind the general chart: the field at the time of the plan's strongest wind. */
export function chartBackgroundRow(d: ReportData, field: WeatherField | undefined): { row: ReportRow; slice: FieldSlice } | undefined {
    if (!field) {
        return undefined;
    }
    const i = maxWindRow(d, field) ?? 0;
    const row = d.rows[i];
    const slice = row ? sliceAt(field, row.time) : null;
    return row && slice ? { row, slice } : undefined;
}

/** Light background of the general chart: the field at one time. */
function chartBackground(f: Frame, field: WeatherField, slice: FieldSlice): string {
    const ras = frameRaster(f, sliceKn(slice), field.grid, 'wind', 0.62, 240);
    return `<image href="${ras.href}" x="0" y="0" width="${f.width}" height="${f.height.toFixed(1)}" preserveAspectRatio="none"/>`;
}


/** Plain-language assessment from the numbers (only what the loaded data supports). */
export function assessmentText(d: ReportData, tz: UtcOffset): string {
    const c = d.comparison;
    const tzl = offsetLabel(tz);
    const mp = d.maxima.plan;
    const md = d.maxima.dev;
    const parts: string[] = [];
    const bf = (ms: number) => `BF ${beaufort(ms)}`;
    if (mp.wind || mp.wave || md.wind || md.wave) {
        if (mp.wind || mp.wave) {
            const at = mp.wind ?? mp.wave!;
            const what = [mp.wind ? `wind up to ${f0(msToKn(mp.wind.value))} kn (${bf(mp.wind.value)})` : '', mp.wave ? `significant wave height up to ${f1(mp.wave.value)} m` : '']
                .filter(Boolean)
                .join(' and ');
            parts.push(`On the planned track the vessel would meet ${what}; strongest wind ${formatShort(at.time, tz)} (${tzl}) near ${pos(at)}.`);
        }
        if (md.wind || md.wave) {
            const what = [md.wind ? `${f0(msToKn(md.wind.value))} kn (${bf(md.wind.value)})` : '', md.wave ? `${f1(md.wave.value)} m` : ''].filter(Boolean).join(' and ');
            parts.push(`On the deviation the maximum is ${what}.`);
        }
    } else if (!d.horizon) {
        parts.push('The forecast was not loaded, so the weather on the two tracks is not assessed.');
    }
    if (d.horizon) {
        const end = Math.max(c.plan.etaRejoin, c.dev.etaRejoin);
        parts.push(`The forecast is available until ${formatShort(d.horizon, tz)} (${tzl}).`);
        if (end > d.horizon) {
            parts.push(`The deviation continues ${hoursText((end - d.horizon) / HOUR).replace('+', '')} beyond it (to the rejoin waypoint) — reassess when a newer forecast is available.`);
        }
    }
    const extra = c.extraNmDestination;
    parts.push(
        `The deviation ${extra >= 0 ? 'adds' : 'saves'} ${f0(Math.abs(extra))} NM and ${c.delayDestinationHours >= 0 ? 'delays the arrival by' : 'advances the arrival by'} ${hoursText(Math.abs(c.delayDestinationHours)).replace('+', '')}; ETA destination ${formatShort(c.dev.etaDestination, tz)} instead of ${formatShort(c.plan.etaDestination, tz)} (${tzl}).`,
    );
    return parts.join(' ');
}

/** Hours in wind ≥ BF 8 and in waves ≥ 4 m on each track, departure → its arrival at the rejoin. */
export function exposure(d: ReportData): { plan: { wind: Exposure; wave: Exposure }; dev: { wind: Exposure; wave: Exposure } } {
    const t = d.rows.map(r => r.time);
    const c = d.comparison;
    return {
        plan: {
            wind: hoursAbove(t, d.rows.map(r => r.planWx?.windKn), BF8_KN, c.plan.etaRejoin),
            wave: hoursAbove(t, d.rows.map(r => r.planWx?.waveH), WAVE_4M, c.plan.etaRejoin),
        },
        dev: {
            wind: hoursAbove(t, d.rows.map(r => r.devWx?.windKn), BF8_KN, c.dev.etaRejoin),
            wave: hoursAbove(t, d.rows.map(r => r.devWx?.waveH), WAVE_4M, c.dev.etaRejoin),
        },
    };
}

/** Report style, shared with the voyage log report (core/logReport.ts). */
export const CSS = `
@page { size: A4 portrait; margin: 14mm 12mm 16mm 12mm; }
@page wide { size: A4 landscape; margin: 12mm 10mm 16mm 10mm; }
* { box-sizing: border-box; }
html, body { margin: 0; padding: 0; }
body { font: 10pt/1.35 Arial, Helvetica, sans-serif; color: #000; background: #fff; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
.doc { max-width: 190mm; margin: 0 auto; padding: 6mm 0 0; }
h1 { font-size: 16pt; margin: 0 0 2mm; }
h2 { font-size: 12pt; margin: 4mm 0 1.5mm; border-bottom: 1px solid #000; padding-bottom: 1mm; break-after: avoid; }
table { border-collapse: collapse; width: 100%; }
th, td { border: 0.6pt solid #888; padding: 1.2mm 1.6mm; text-align: left; vertical-align: top; }
th { background: #eee; font-weight: bold; }
thead { display: table-header-group; }
tr { break-inside: avoid; }
.kv th { width: 34%; background: #f3f3f3; }
.summary th, .summary td { padding: 0.8mm 1.4mm; font-size: 9pt; }
.summary .muted { font-size: 8pt; }
tr.sep td { background: #eee; font-style: italic; text-align: center; }
td.blank { background: #fafafa; }
.toolbar button { font-size: 11pt; padding: 1mm 4mm; margin-right: 3mm; cursor: pointer; }
.num { text-align: right; white-space: nowrap; }
.nw { white-space: nowrap; }
.muted { color: #444; }
.note { font-size: 8.5pt; color: #333; margin: 1.5mm 0; }
.reason { border: 0.8pt solid #000; padding: 2mm 3mm; white-space: pre-wrap; min-height: 8mm; }
.kv th, .kv td { padding: 0.8mm 1.6mm; font-size: 9pt; }
.chartbox { break-inside: avoid; break-before: page; margin-top: 0; }
.assess { border-left: 4px solid #c62828; background: #fbf3f3; padding: 1.5mm 3mm; margin: 0 0 2mm; font-size: 9.5pt; }
.bands { font-size: 8.5pt; margin-top: 1.2mm; display: flex; flex-wrap: wrap; gap: 1.5mm; align-items: center; }
.chip { display: inline-flex; align-items: center; gap: 1mm; padding: 0.3mm 2mm; border: 0.5pt solid #999; border-radius: 2mm; }
.frames { break-before: page; }
.fr-grid { display: grid; gap: 3mm; }
.fr { margin: 0; break-inside: avoid; }
.fr-head { font-size: 8.5pt; font-weight: bold; margin-bottom: 0.8mm; }
.fr-num { display: inline-block; min-width: 5mm; text-align: center; background: #000; color: #fff; border-radius: 1mm; padding: 0 1mm; }
.wxf { width: 100%; height: auto; display: block; }
svg .land--frame { fill: #e9dcc0; fill-opacity: 0.92; stroke: #6f6248; }
svg .barb--frame { stroke: #111; stroke-width: 1.6; }
svg .barb--frame.pen { fill: #111; }
svg .warr { fill: none; stroke: #111; stroke-width: 1.8; }
svg .spot { font-weight: bold; fill: #111; paint-order: stroke; stroke: #fff; }
svg .trk-casing { fill: none; stroke: #fff; stroke-width: 5.5; }
svg .fmax path { stroke: #000; fill: none; }
svg .fmax text { font-weight: bold; fill: #000; paint-order: stroke; stroke: #fff; }
.fr figcaption { font-size: 8pt; margin-top: 0.6mm; }
.fr-missing { border: 0.8pt dashed #888; padding: 8mm 3mm; font-size: 8.5pt; color: #444; text-align: center; }
.fr-legend { margin-top: 2mm; font-size: 8pt; break-inside: avoid; display: grid; grid-template-columns: 1fr; gap: 1mm; }
.wxpage { break-before: page; break-inside: avoid; }
.wxpage .fr-grid { gap: 4mm; justify-content: center; }
.nextwp { font-size: 7pt; color: #333; }
svg .pill rect { fill: #fff; stroke: #1f5fbf; }
svg .pill path { stroke: #1f5fbf; }
svg .pill circle { fill: #1f5fbf; }
svg .pill text { fill: #0d2f66; font-weight: bold; }
svg .pill--dev rect, svg .pill--dev path { stroke: #c62828; }
svg .pill--dev circle { fill: #c62828; }
svg .pill--dev text { fill: #8e0000; }
svg .glabel { fill: #222; paint-order: stroke; stroke: #fff; stroke-width: 0.6mm; }
.legend-bar { width: 100%; height: auto; display: block; }
.chart, .tchart { width: 100%; height: auto; display: block; }
.legend { font-size: 8.5pt; margin-top: 1.5mm; display: flex; flex-wrap: wrap; gap: 1mm 5mm; align-items: center; }
.legend svg { vertical-align: middle; }
.steps { page: wide; break-before: page; }
.steps table { font-size: 7.4pt; }
.steps th, .steps td { padding: 0.45mm 1mm; line-height: 1.2; }
.steps .grp { text-align: center; }
.steps tr.plot td:first-child { font-weight: bold; }
.small-charts { break-inside: avoid; }
.route { break-inside: auto; }
.snapsec { break-before: page; }
.snap { position: relative; width: 100%; border: 0.8pt solid #000; }
.snap img { display: block; width: 100%; height: auto; }
.snap svg { position: absolute; inset: 0; width: 100%; height: 100%; }
.snap-attr { position: absolute; right: 2mm; bottom: 2mm; background: rgba(255,255,255,0.85); padding: 0.5mm 1.5mm; font-size: 8pt; font-weight: bold; }
.foot { font-size: 8pt; color: #333; border-top: 0.5pt solid #888; padding-top: 1mm; margin-top: 6mm; }
.toolbar { background: #ffe9b3; border-bottom: 1px solid #c90; padding: 2mm 4mm; font-size: 10pt; }
@media print { .toolbar { display: none; } .doc { padding-top: 0; max-width: none; } }
svg .sea { fill: #dcecf8; }
svg .land { fill: #efe2c2; stroke: #a8956a; stroke-width: 0.9; }
svg .grat { fill: none; stroke: #b5cde0; stroke-width: 0.7; }
svg .trk-plan { fill: none; stroke: #1f5fbf; stroke-width: 2.6; stroke-dasharray: 10 6; }
svg .trk-dev { fill: none; stroke: #c62828; stroke-width: 3.4; }
svg .wp { fill: #fff; stroke: #000; stroke-width: 1.4; }
svg .devpt { fill: #c62828; stroke: #000; stroke-width: 1; }
svg .dep { fill: #000; }
svg .lbl { font-size: 12px; paint-order: stroke; stroke: #fff; stroke-width: 3px; }
svg .lbl-dev { font-weight: bold; }
svg .sym-plan { stroke: #1f5fbf; stroke-width: 2.6; }
svg .sym-dev { stroke: #000; stroke-width: 2; }
svg .sym-t { font-size: 11px; font-weight: bold; }
svg .barb { fill: none; stroke: #222; stroke-width: 1.5; }
svg .barb.pen { fill: #222; }
svg .small { font-size: 11px; }
svg .grid { stroke: #ccc; stroke-width: 0.7; }
svg .ln-plan { fill: none; stroke: #1f5fbf; stroke-width: 2.4; }
svg .ln-dev { fill: none; stroke: #c62828; stroke-width: 2.4; stroke-dasharray: 9 5; }
svg .mk-plan { fill: #fff; stroke: #1f5fbf; stroke-width: 2; }
svg .mk-dev { fill: #c62828; stroke: #000; stroke-width: 1; }
svg .snap-plan { fill: none; stroke: #fff; stroke-dasharray: 8 6; }
svg .snap-dev { fill: none; stroke: #ff1744; }
svg .snap-p { fill: #1f5fbf; stroke: #fff; stroke-width: 2; }
svg .snap-d { fill: #c62828; stroke: #fff; stroke-width: 2; }
`;

function maxText(m: WxMax | undefined, unit: 'kn' | 'm', tz: UtcOffset): string {
    if (!m) {
        return '—';
    }
    const v = unit === 'kn' ? `${f0(msToKn(m.value))} kn` : `${f1(m.value)} m`;
    return `<b>${v}</b><br><span class="muted">${esc(formatShort(m.time, tz))}, ${esc(pos(m))}</span>`;
}

function reduction(a: WxMax | undefined, b: WxMax | undefined, unit: 'kn' | 'm'): string {
    if (!a || !b) {
        return '—';
    }
    const d = unit === 'kn' ? msToKn(a.value) - msToKn(b.value) : a.value - b.value;
    const v = unit === 'kn' ? `${f0(Math.abs(d))} kn` : `${f1(Math.abs(d))} m`;
    return Math.abs(d) < (unit === 'kn' ? 0.5 : 0.05) ? 'same' : `${v} ${d > 0 ? 'less' : 'more'}`;
}

const hoursDiff = (d: number) => (Math.abs(d) < 0.05 ? 'same' : `${r1(Math.abs(d))} h ${d > 0 ? 'less' : 'more'}`);

const shade = (b: { fill: string; text: string }) => ` style="background:${b.fill};color:${b.text}"`;

/** Small legend of the wind and wave bands (symbols, table shading). */
function bandLegend(): string {
    const chip = (b: { fill: string; text: string; label: string }, ring = false) =>
        ring
            ? `<span class="chip"><svg width="18" height="18"><circle cx="9" cy="9" r="6.5" fill="none" stroke="${b.fill}" stroke-width="4"/></svg>${esc(b.label)}</span>`
            : `<span class="chip" style="background:${b.fill};color:${b.text}">${esc(b.label)}</span>`;
    return `<div class="bands"><b>Wind (symbol fill, table):</b> ${WIND_BANDS.map(b => chip(b)).join('')}</div>
<div class="bands"><b>Waves Hs (ring, table):</b> ${WAVE_BANDS.map(b => chip(b, true)).join('')}</div>`;
}

const ap = (wx: WxCell | undefined) => (wx?.approx ? '≈' : '');

function shipCells(p: ShipPosition, wx: WxCell | undefined, arrived?: 'first' | 'after', arrivalTime?: number, tz: UtcOffset = null, positionsOnly = false, next = ''): string[] {
    if (arrived === 'after') {
        return ['<td colspan="5" class="blank"></td>'];
    }
    if (arrived === 'first') {
        return [`<td class="nw">${esc(formatLat(p.lat, 1))}<br>${esc(formatLon(p.lon, 1))}</td>`, `<td colspan="4"><b>arrived</b> ${esc(formatShort(arrivalTime, tz))}</td>`];
    }
    const still = p.status !== 'under way';
    if (positionsOnly) {
        return [
            `<td class="nw">${esc(formatLat(p.lat, 1))}<br>${esc(formatLon(p.lon, 1))}</td>`,
            `<td class="nw">${still ? (p.status === 'in port' ? 'stopped' : p.status) : `${deg3(p.course)} ${f1(p.speedKn)} kn`}${next ? `<br><span class="nextwp">→ ${esc(next)}</span>` : ''}</td>`,
            '<td colspan="3" class="blank"></td>',
        ];
    }
    return [
        `<td class="nw">${esc(formatLat(p.lat, 1))}<br>${esc(formatLon(p.lon, 1))}</td>`,
        `<td class="nw">${still ? (p.status === 'in port' ? 'stopped' : p.status) : `${deg3(p.course)} ${f1(p.speedKn)} kn`}${next ? `<br><span class="nextwp">→ ${esc(next)}</span>` : ''}</td>`,
        `<td class="nw"${wx?.windKn !== undefined ? shade(WIND_BANDS[windBand(wx.windKn)]) : ''}>${wx?.windKn !== undefined ? `${ap(wx)}${deg3(wx.windDir)} ${f0(wx.windKn)} kn<br>F${beaufort(wx.windKn / (3600 / 1852))}` : '—'}</td>`,
        `<td class="num"${wx?.gustKn !== undefined ? shade(WIND_BANDS[windBand(wx.gustKn)]) : ''}>${wx?.gustKn !== undefined ? `${f0(wx.gustKn)} kn` : '—'}</td>`,
        `<td class="nw"${wx?.waveH !== undefined ? shade(WAVE_BANDS[waveBand(wx.waveH)]) : ''}>${wx?.waveH !== undefined ? `${ap(wx)}${f1(wx.waveH)} m ${wx.waveDir !== undefined ? compass16(wx.waveDir) : ''}<br>${wx.wavePeriod !== undefined ? `${f0(wx.wavePeriod)} s` : ''}` : '—'}</td>`,
    ];
}

/** Builds the report HTML. Returns an HTML page with an error message if the deviation is invalid. */
export function buildDeviationReport(v: Voyage, o: ReportOptions): string {
    const data = reportData(v, o);
    const tz = o.tz;
    const tzl = offsetLabel(tz);
    const T = (ms: number | null | undefined) => esc(formatDateTime(ms, tz));
    const model = o.weather ? `${o.weather.windModel.toUpperCase()} (wind), ${o.weather.waveModel} (waves)` : o.field ? o.field.model : '';
    const footText = `${model ? `Forecast data: ${model} via Windy.com.` : 'No forecast loaded.'} Not for navigation. Generated by Voyage Tracker`;
    const cssString = (t: string) => `"${t.replace(/[\\"]/g, m => `\\${m}`).replace(/[\r\n]+/g, ' ')}"`;
    // Footer and page numbers on every printed page: CSS page-margin boxes (Chrome / Edge 131+)
    const pageCss = `@page { @bottom-left { content: ${cssString(footText)}; font: 7.5pt Arial, sans-serif; color: #333; } @bottom-right { content: "Page " counter(page) " of " counter(pages); font: 7.5pt Arial, sans-serif; } }
@page wide { @bottom-left { content: ${cssString(footText)}; font: 7.5pt Arial, sans-serif; color: #333; } @bottom-right { content: "Page " counter(page) " of " counter(pages); font: 7.5pt Arial, sans-serif; } }`;
    const head = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>${esc(`Deviation report — ${v.name || 'Voyage'}`)}</title><style>${CSS}${pageCss}</style></head><body>`;
    const toolbar = `<div class="toolbar"><button type="button" onclick="window.print()">Print / Save as PDF</button> In the print dialog choose “Save as PDF” and untick “Headers and footers” (the report has its own).</div>`;
    if (typeof data === 'string') {
        return `${head}${toolbar}<div class="doc"><h1>Deviation report</h1><p>No report: ${esc(data)}</p></div></body></html>`;
    }
    const { comparison: c, resolved: r, rows } = data;
    const loadedAt = Math.max(o.weather?.loadedAt ?? 0, o.field?.loadedAt ?? 0);
    const forecastLine = model
        ? `${esc(model)}${o.field && o.weather ? ` · weather field ${o.field.grid.nx} × ${o.field.grid.ny} points` : ''}, loaded ${T(loadedAt)} ${esc(tzl)}${data.horizon ? `; <b>forecast available until ${T(data.horizon)} ${esc(tzl)}</b>` : ''}`
        : 'Not loaded — weather columns show “—”.';
    const dep = c.departure;
    const hasWx = data.weatherRows > 0;
    const parts: string[] = [];

    // 1. header
    parts.push(`<h1>Weather deviation report</h1>
<table class="kv">
${v.vessel ? `<tr><th>Vessel</th><td>${esc(v.vessel)}</td></tr>` : ''}
<tr><th>Voyage</th><td>${esc(v.name || '—')}</td></tr>
${o.preparedBy ? `<tr><th>Prepared by</th><td>${esc(o.preparedBy)}</td></tr>` : ''}
<tr><th>Generated</th><td>${T(o.generatedAt)} ${esc(tzl)}</td></tr>
<tr><th>Clock used in this report</th><td>${esc(tzl)}${tz === null ? '' : ` (ship's time, ${esc(tzl)}; UTC = local time ${tz > 0 ? '−' : '+'} ${esc(offsetLabel(Math.abs(tz)).replace('UTC+', ''))} h)`}</td></tr>
<tr><th>Forecast</th><td>${forecastLine}</td></tr>
${o.loadNote ? `<tr><th>Note</th><td>${esc(o.loadNote)}</td></tr>` : ''}
</table>`);

    // 2. reason
    parts.push(`<h2>1. Reason for deviation</h2><div class="reason">${esc(o.reason.trim() || '—')}</div>`);

    // 3. summary
    const depName = dep.atWaypoint !== null ? devVoyageLabel(data, 0) : `${pos(dep)} on the plan track`;
    const rejName = devVoyageLabel(data, r.rejoinIndex);
    const fuel = o.fuelTPerDay && o.fuelTPerDay > 0 ? (o.fuelTPerDay * c.delayRejoinHours) / 24 : undefined;
    const tagJ = (j: number) => (j === 0 ? (dep.atWaypoint !== null ? wpTag(dep.atWaypoint) : 'DEP') : j < r.rejoinIndex ? devTag(j) : wpTag(r.rejoin));
    const devSpeeds = c.legs.map((l, j) => `${tagJ(j)}→${tagJ(j + 1)} ${l.speedKn} kn${l.stayHours ? `, then ${r1(l.stayHours)} h stopped` : ''}`).join('; ');
    const mp = data.maxima.plan;
    const md = data.maxima.dev;
    const ex = exposure(data);
    const exTxt = (e: Exposure) => (e.known > 0 ? `${r1(e.hours)} h` : '—');
    parts.push(`<h2>2. Summary of calculations</h2>
<div class="assess"><b>Assessment.</b> ${esc(assessmentText(data, tz))}</div>
<table class="summary" style="margin-top:2mm">
<thead><tr><th></th><th>Plan</th><th>Deviation</th><th>Difference</th></tr></thead>
<tr><th>Leaves / rejoins the plan</th><td colspan="3">${T(dep.time)} ${esc(tzl)} — ${esc(depName)} → ${esc(rejName)}</td></tr>
<tbody>
<tr><th>Distance, departure → rejoin</th><td class="num">${f1(c.plan.toRejoinNm)} NM</td><td class="num">${f1(c.dev.toRejoinNm)} NM</td><td class="num">${signed(c.extraNmRejoin)} NM</td></tr>
<tr><th>Remaining distance to destination</th><td class="num">${f1(c.plan.toDestinationNm)} NM</td><td class="num">${f1(c.dev.toDestinationNm)} NM</td><td class="num">${signed(c.extraNmDestination)} NM</td></tr>
<tr><th>ETA rejoin waypoint (${esc(tzl)})</th><td class="nw">${T(c.plan.etaRejoin)}</td><td class="nw">${T(c.dev.etaRejoin)}</td><td class="num">${hoursText(c.delayRejoinHours)}</td></tr>
<tr><th>ETA destination (${esc(tzl)})</th><td class="nw">${T(c.plan.etaDestination)}</td><td class="nw">${T(c.dev.etaDestination)}</td><td class="num">${hoursText(c.delayDestinationHours)}</td></tr>
<tr><th>Speeds</th><td>Plan speed at departure ${f1(dep.planSpeedKn)} kn; plan speeds after that</td><td colspan="2">${esc(devSpeeds)}; after the rejoin plan speeds</td></tr>
${
    fuel !== undefined
        ? `<tr><th>Extra fuel (estimate)</th><td colspan="3"><b>${fuel.toFixed(1)} t</b> = ${f1(o.fuelTPerDay)} t/day × ${c.delayRejoinHours.toFixed(2)} h ÷ 24 h <span class="muted">(daily consumption × delay at the rejoin ÷ 24; same consumption at all speeds and while stopped)</span></td></tr>`
        : ''
}
<tr><th>Max wind (departure → rejoin)</th><td>${maxText(mp.wind, 'kn', tz)}</td><td>${maxText(md.wind, 'kn', tz)}</td><td class="num">${reduction(mp.wind, md.wind, 'kn')}</td></tr>
<tr><th>Max gust</th><td>${maxText(mp.gust, 'kn', tz)}</td><td>${maxText(md.gust, 'kn', tz)}</td><td class="num">${reduction(mp.gust, md.gust, 'kn')}</td></tr>
<tr><th>Hours in wind ≥ BF 8 (≥ ${f0(BF8_KN)} kn)</th><td class="num">${exTxt(ex.plan.wind)}</td><td class="num">${exTxt(ex.dev.wind)}</td><td class="num">${ex.plan.wind.known && ex.dev.wind.known ? hoursDiff(ex.plan.wind.hours - ex.dev.wind.hours) : '—'}</td></tr>
<tr><th>Hours in waves Hs ≥ 4 m</th><td class="num">${exTxt(ex.plan.wave)}</td><td class="num">${exTxt(ex.dev.wave)}</td><td class="num">${ex.plan.wave.known && ex.dev.wave.known ? hoursDiff(ex.plan.wave.hours - ex.dev.wave.hours) : '—'}</td></tr>
<tr><th>Max significant wave height</th><td>${maxText(mp.wave, 'm', tz)}</td><td>${maxText(md.wave, 'm', tz)}</td><td class="num">${reduction(mp.wave, md.wave, 'm')}</td></tr>
</tbody></table>
<p class="note">Hours in wind ≥ BF 8 / waves ≥ 4 m: from the rows of section 4 (every ${o.stepHours} h, each row counting until the next), departure → arrival of that ship at the rejoin waypoint.</p>
${hasWx ? '' : '<p class="note">No weather was loaded for these tracks: weather values show “—”. To include it, make the report again and accept loading the forecast.</p>'}
${c.warnings.map(w => `<p class="note">${esc(w)}</p>`).join('')}`);

    // 4. chart
    const bgRow = chartBackgroundRow(data, o.field);
    const plottedN = rows.filter(x => x.plotted).length;
    parts.push(`<div class="chartbox"><h2>3. Chart of the deviation</h2>
${deviationChart(data, o.field)}
<div class="legend">
<span><svg width="34" height="10"><path d="M0 5h34" stroke="#1f5fbf" stroke-width="2.6" stroke-dasharray="7 4"/></svg> Plan</span>
<span><svg width="34" height="10"><path d="M0 5h34" stroke="#c62828" stroke-width="3.4"/></svg> Deviation</span>
<span><svg width="20" height="20"><circle cx="10" cy="10" r="8" fill="#fff" stroke="#1f5fbf" stroke-width="2.4"/></svg> Plan ship (circle)</span>
<span><svg width="20" height="20"><rect x="2" y="2" width="16" height="16" rx="2" fill="#fff" stroke="#000" stroke-width="2"/></svg> Deviation ship (square)</span>
<span><svg width="24" height="24"><rect x="2" y="2" width="20" height="20" rx="2" fill="#fff" stroke="#000" stroke-width="2"/><circle cx="12" cy="12" r="7" fill="#fff" stroke="#1f5fbf" stroke-width="2.2"/></svg> Both ships (same place)</span>
<span>◆ deviation point · ▲ departure</span>
</div>
${hasWx ? bandLegend() : ''}
<p class="note"><b>Two kinds of numbers:</b> inside the ship symbols (circle / square) = rows of the table in section 4, i.e. times; white pills = waypoints — <b>WP n</b> = plan waypoint n as in the Route list, <b>Dn</b> = deviation point n.
The same row number on both tracks is the same time. Every ${data.stride === 1 ? '' : `${data.stride}${data.stride === 2 ? 'nd' : data.stride === 3 ? 'rd' : 'th'} `}time step (${o.stepHours} h${data.stride > 1 ? ` × ${data.stride}` : ''}) is plotted (${plottedN} of ${rows.length} rows) so that symbols do not overlap; a ship that has not moved is drawn once.
${hasWx ? 'Wind barbs at the plotted positions (staff toward where the wind comes from; half barb 5 kn, full barb 10 kn, pennant 50 kn).' : ''}
${o.field && o.frameLayers?.length ? `</p>${framesIntro(o.field, tz)}<p class="note">` : ''}${bgRow ? `Background: forecast wind field at ${esc(formatShort(bgRow.row.time, tz))} ${esc(tzl)} (row ${bgRow.row.n}, the plan's strongest wind), lightly tinted — colours as in “Weather at each step”.` : ''}
Mercator projection, north up; scale bar valid at the latitude shown. Land: Natural Earth 1:110m (public domain), for orientation only.</p></div>`);

    // 5. table
    // inside the forecast: every row; beyond it: a separator, then one row per 24 h; an arrived
    // ship is shown once ("arrived <time>"), then its side stays blank
    // without any forecast every row is "positions only"
    const H = data.horizon ?? (hasWx ? undefined : r.departure.time - 1);
    const noForecast = data.horizon === undefined && !hasWx;
    const tableRows: Array<ReportRow | 'sep'> = [];
    let lastBeyond = -Infinity;
    rows.forEach((x, i) => {
        const beyond = H !== undefined && x.time > H;
        if (!beyond) {
            tableRows.push(x);
            return;
        }
        if (lastBeyond === -Infinity) {
            tableRows.push('sep');
        }
        if (x.time - lastBeyond >= 24 * HOUR - 1 || i === rows.length - 1) {
            tableRows.push(x);
            lastBeyond = x.time;
        }
    });
    const arrivedState = (key: 'plan' | 'dev') => {
        let seen = false;
        return (x: ReportRow): 'first' | 'after' | undefined => {
            if (x[key].status !== 'arrived') {
                return undefined;
            }
            if (seen) {
                return 'after';
            }
            seen = true;
            return 'first';
        };
    };
    const nextPlan = (p: ShipPosition) => (p.status === 'under way' ? `${wpTag(p.nextWaypoint)}` : '');
    const nextDev = (p: ShipPosition) =>
        p.status !== 'under way' ? '' : p.nextWaypoint < r.rejoinIndex ? devTag(p.nextWaypoint) : wpTag(r.rejoin + p.nextWaypoint - r.rejoinIndex);
    const pa = arrivedState('plan');
    const da = arrivedState('dev');
    const rowsHtml = tableRows
        .map(x =>
            x === 'sep'
                ? `<tr class="sep"><td colspan="13">${noForecast ? 'No forecast loaded' : `Beyond the forecast (after ${esc(formatShort(H, tz))} ${esc(tzl)})`}: positions only, one row per 24 h</td></tr>`
                : `<tr${x.plotted ? ' class="plot"' : ''}><td class="num">${x.n}${x.plotted ? ' ●' : ''}</td><td class="nw">${esc(formatShort(x.time, tz))}</td>${shipCells(x.plan, x.planWx, pa(x), r.planTrack.end, tz, H !== undefined && x.time > H, nextPlan(x.plan)).join('')}${shipCells(x.dev, x.devWx, da(x), r.devTrack.end, tz, H !== undefined && x.time > H, nextDev(x.dev)).join('')}<td class="num">${f1(x.separationNm)}</td></tr>`,
        )
        .join('\n');
    const anyApprox = rows.some(x => x.planWx?.approx || x.devWx?.approx);
    parts.push(`<section class="steps"><h2>4. Both ships every ${o.stepHours} h (${esc(tzl)})</h2>
<p class="note">● = plotted on the chart. Row 1 is the departure from the plan; the last row is the later of the two arrivals at the rejoin waypoint. Wind: direction it blows from, speed, Beaufort force. Waves: significant height, direction they come from, period. “—” = no forecast loaded for that time and place.${anyApprox ? ' ≈ = no point forecast for that position: value read from the weather field (grid interpolation, less exact).' : ''}</p>
<table><thead>
<tr><th rowspan="2">No</th><th rowspan="2">Time</th><th colspan="5" class="grp">Plan</th><th colspan="5" class="grp">Deviation</th><th rowspan="2">Apart<br>NM</th></tr>
<tr><th>Position</th><th>Course / speed</th><th>Wind</th><th>Gust</th><th>Waves Hs / from / period</th><th>Position</th><th>Course / speed</th><th>Wind</th><th>Gust</th><th>Waves Hs / from / period</th></tr>
</thead><tbody>
${rowsHtml}
</tbody></table>
</section>`);

    // 6. small charts (only the period the forecast covers)
    const chartRows = data.horizon !== undefined ? rows.filter(x => x.time <= data.horizon!) : rows;
    const chartHasData = chartRows.some(x => x.planWx || x.devWx);
    if (chartHasData) {
    parts.push(`<div class="small-charts"><h2>5. Wind and waves along the two tracks</h2>
    ${timeChart(chartRows, w => w?.windKn, 'kn', 'Wind speed, kn', tz)}
    ${timeChart(chartRows, w => w?.waveH, 'm', 'Significant wave height, m', tz)}
    <p class="note">x axis: table row number · time (${esc(tzl)}).</p></div>`);
    } else {
        parts.push('<h2>5. Wind and waves along the two tracks</h2><p class="note">No forecast loaded — no charts.</p>');
    }

    // 7. route table
    const routeRows: string[] = [];
    const dv = r.voyage;
    const dt = r.devTrack;
    for (let j = 0; j <= r.rejoinIndex; j++) {
        const w = dv.waypoints[j];
        const leg = j < r.rejoinIndex ? c.legs[j] : undefined;
        const prevLeg = j > 0 ? c.legs[j - 1] : undefined;
        const wt = dt.waypoints[j];
        routeRows.push(
            `<tr><td>${esc(devVoyageLabel(data, j))}${j === 0 ? ' (departure)' : j === r.rejoinIndex ? ' (rejoin)' : ''}</td><td class="nw">${esc(formatLat(w.lat, 1))} ${esc(formatLon(w.lon, 1))}</td>` +
                `<td class="num">${leg ? deg3(leg.course) : ''}</td><td class="num">${leg ? f1(leg.distanceNm) : ''}</td><td class="num">${leg ? `${f1(leg.speedKn)} kn` : ''}</td><td>${leg ? leg.leg : ''}</td>` +
                `<td class="num">${prevLeg && prevLeg.stayHours ? `${r1(prevLeg.stayHours)} h` : ''}</td>` +
                `<td class="nw">${j === 0 ? `ETD ${T(wt.etd)}` : `ETA ${T(wt.eta)}${prevLeg?.stayHours ? `<br>ETD ${T(wt.etd)}` : ''}`}</td></tr>`,
        );
    }
    parts.push(`<section class="route"><h2>6. Deviation route (for the passage plan)</h2>
<table><thead><tr><th>Point</th><th>Position</th><th>Course to next</th><th>Distance NM</th><th>Speed</th><th>Sailing</th><th>Stay</th><th>ETA / ETD (${esc(tzl)})</th></tr></thead>
<tbody>${routeRows.join('\n')}</tbody>
<tfoot><tr><th colspan="3">Total departure → rejoin</th><td class="num">${f1(c.dev.toRejoinNm)}</td><td colspan="4"></td></tr></tfoot></table>
<p class="note">Course and distance of the leg FROM the point; RL = rhumb line, GC = great circle; WGS84. After the rejoin waypoint the plan continues unchanged.</p></section>`);

    if (o.field && o.frameLayers && o.frameLayers.length) {
        parts.push(framesSection(data, o.field, o.frameLayers, tz, o.frameSteps ?? 8, o.perPage ?? 4));
    }

    return `${head}${toolbar}<div class="doc">
${parts.join('\n')}
</div>
</body></html>`;
}
