/** Weather helpers: unit conversion, Beaufort, relative direction, forecast step picking. */
import { norm360 } from './geo';

export const MS_TO_KN = 3600 / 1852;

export function msToKn(ms: number): number {
    return ms * MS_TO_KN;
}

/** WMO Beaufort upper limits in m/s (10 m wind). */
const BFT_LIMITS = [0.3, 1.6, 3.4, 5.5, 8.0, 10.8, 13.9, 17.2, 20.8, 24.5, 28.5, 32.7];

/** Beaufort force from wind speed in m/s. */
export function beaufort(ms: number): number {
    for (let i = 0; i < BFT_LIMITS.length; i++) {
        if (ms < BFT_LIMITS[i]) {
            return i;
        }
    }
    return 12;
}

/**
 * Where wind or waves come FROM relative to the ship's heading:
 * head (±22.5°), bow, beam, quarter, following (180 ± 22.5°), with side S(tarboard)/P(ort).
 */
export function relativeDirection(fromDirDeg: number, courseDeg: number): string {
    const rel = norm360(fromDirDeg - courseDeg);
    if (rel <= 22.5 || rel >= 337.5) {
        return 'head';
    }
    if (rel >= 157.5 && rel <= 202.5) {
        return 'following';
    }
    const side = rel < 180 ? 'S' : 'P';
    const a = rel < 180 ? rel : 360 - rel;
    if (a < 67.5) {
        return `bow ${side}`;
    }
    if (a <= 112.5) {
        return `beam ${side}`;
    }
    return `quarter ${side}`;
}

/** 16-point compass name for a direction. */
export function compass16(deg: number): string {
    const names = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
    return names[Math.round(norm360(deg) / 22.5) % 16];
}

/**
 * Index of the forecast time step nearest to `target`, or -1 if it is further away than the
 * local step spacing (or the series is empty / the target outside it by more than one step).
 */
export function nearestStep(ts: ArrayLike<number>, target: number): number {
    const n = ts.length;
    if (!n) {
        return -1;
    }
    let lo = 0;
    let hi = n - 1;
    while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (ts[mid] < target) {
            lo = mid + 1;
        } else {
            hi = mid;
        }
    }
    let best = lo;
    if (lo > 0 && Math.abs(ts[lo - 1] - target) <= Math.abs(ts[lo] - target)) {
        best = lo - 1;
    }
    const spacing = n > 1 ? (best < n - 1 ? ts[best + 1] - ts[best] : ts[best] - ts[best - 1]) : 3 * 3600_000;
    return Math.abs(ts[best] - target) <= spacing ? best : -1;
}

/** A finite number from a forecast array, else undefined. */
export function valueAt(arr: ArrayLike<number | null | undefined> | undefined, i: number): number | undefined {
    if (!arr || i < 0 || i >= arr.length) {
        return undefined;
    }
    const v = arr[i];
    return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
}

/** Wave model matching a wind model for point forecasts. */
export function waveModelFor(windModel: string): string {
    return windModel === 'gfs' ? 'gfsWaves' : 'ecmwfWaves';
}

export const GLOBAL_WIND_MODELS = ['ecmwf', 'gfs', 'icon'] as const;

/** Wind model to use: the selected one if global, else ECMWF. */
export function windModelFor(selected: string | undefined): string {
    return (GLOBAL_WIND_MODELS as readonly string[]).includes(selected ?? '') ? selected! : 'ecmwf';
}

/** Wind at one place and time (m/s, degrees FROM). */
export interface WindCell {
    dir?: number;
    ms?: number;
    gustMs?: number;
    /** Rain rate, mm/h (precipitation of the forecast step ÷ its length) */
    rainMmH?: number;
    /** Mostly snow at the step (same rule as the ship info bubble) */
    snow?: boolean;
    /** Thunderstorm icon at the step (same rule as the ship info bubble) */
    thunder?: boolean;
}

/** Waves at one place and time: significant height (m), direction FROM, period (s), primary swell. */
export interface WaveCell {
    h?: number;
    dir?: number;
    period?: number;
    swellH?: number;
    swellDir?: number;
    swellPeriod?: number;
}

/** A forecast value along a track. */
export interface WxPoint {
    time: number;
    lat: number;
    lon: number;
    wind?: WindCell;
    waves?: WaveCell;
}

export interface WxMax {
    value: number;
    time: number;
    lat: number;
    lon: number;
}

export interface WxMaxima {
    /** m/s */
    wind?: WxMax;
    /** m/s */
    gust?: WxMax;
    /** significant wave height, m */
    wave?: WxMax;
}

/** Highest wind, gust and significant wave height among the rows with `from ≤ time ≤ to`. */
export function weatherMaxima(rows: WxPoint[], from = -Infinity, to = Infinity): WxMaxima {
    const out: WxMaxima = {};
    const take = (key: keyof WxMaxima, v: number | undefined, r: WxPoint) => {
        if (v === undefined || !Number.isFinite(v)) {
            return;
        }
        const cur = out[key];
        if (!cur || v > cur.value) {
            out[key] = { value: v, time: r.time, lat: r.lat, lon: r.lon };
        }
    };
    for (const r of rows) {
        if (r.time < from || r.time > to) {
            continue;
        }
        take('wind', r.wind?.ms, r);
        take('gust', r.wind?.gustMs, r);
        take('wave', r.waves?.h, r);
    }
    return out;
}
