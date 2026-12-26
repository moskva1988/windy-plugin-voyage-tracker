/**
 * Weather along the route via `@windy/fetch` `getPointForecastData`.
 *
 * Field names follow the typings in @windycom/plugin-devtools (types/node-forecast-v3.d.ts):
 *   data.ts[] (ms), data.wind[] (m/s), data.windGust[] (m/s), data.windDir[] (deg, from),
 *   wave models (WavesDataHash2): data.waves[] (m), data.wavesDir[], data.wavesPeriod[] (s),
 *   data.swell1[] / swell1Dir[] / swell1Period[] (primary swell), optional data.swell[] …,
 *   data.temperature[] (K); header.sst (K, one value for the point; kept beside the series).
 * Every field is read defensively; anything missing shows as "—".
 */
import { getPointForecastData } from '@windy/fetch';

import { pointKey, precipMarks, rainRateAt, roundTo } from '../core/shipInfo';
import { nearestStep, valueAt } from '../core/weather';
import type { WaveCell, WindCell } from '../core/weather';

export type { WaveCell, WindCell };
import type { SampleRow } from '../core/track';

type PointProducts = Parameters<typeof getPointForecastData>[0];

type Series = Record<string, ArrayLike<number | null> | undefined> & { ts?: ArrayLike<number> };

export interface WeatherRow extends SampleRow {
    wind?: WindCell;
    waves?: WaveCell;
    windError?: string;
    waveError?: string;
}

const GRID = 0.25;

/** Cache by model and rounded position; a series asked for more days serves requests for fewer. */
const cache = new Map<string, { days: number; value: Series | Error; sst?: number }>();
/** Last forecast time with values seen in any loaded series (wind or waves), UTC ms */
let horizonSeen = 0;

function key(model: string, lat: number, lon: number, grid = GRID): string {
    return pointKey(model, lat, lon, grid);
}

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

/** True when a request for this point would be answered from the cache. */
export function isCached(model: string, lat: number, lon: number, days: number, grid = GRID): boolean {
    const hit = cache.get(key(model, lat, lon, grid));
    return !!hit && hit.days >= days;
}

/** The cached series for this point (no request); undefined when not cached or failed. */
export function cachedSeries(model: string, lat: number, lon: number, days: number, grid = GRID): Series | undefined {
    const hit = cache.get(key(model, lat, lon, grid));
    return hit && hit.days >= days && !(hit.value instanceof Error) ? hit.value : undefined;
}

/**
 * Sea surface temperature (K) from the header of the cached answer for this point (no request);
 * undefined when not cached, failed, or the answer has none (land, model without it).
 */
export function cachedSst(model: string, lat: number, lon: number, days: number, grid = GRID): number | undefined {
    const hit = cache.get(key(model, lat, lon, grid));
    return hit && hit.days >= days && !(hit.value instanceof Error) ? hit.sst : undefined;
}

/** Last time with forecast values among the series loaded so far (0 = none). */
export function forecastHorizonSeen(): number {
    return horizonSeen;
}

function lastWithValues(s: Series): number {
    const ts = s.ts!;
    for (let i = ts.length - 1; i >= 0; i--) {
        if (typeof s.wind?.[i] === 'number' || typeof s.waves?.[i] === 'number') {
            return ts[i];
        }
    }
    return 0;
}

/**
 * One point forecast, cached by model and position rounded to `grid` degrees (0.25° for the route
 * table and the report, 0.1° for the ship info bubble); the request is made at the rounded position.
 */
export async function loadSeries(model: string, lat: number, lon: number, days: number, grid = GRID): Promise<{ series?: Series; error?: string; cached: boolean }> {
    const k = key(model, lat, lon, grid);
    const hit = cache.get(k);
    if (hit && hit.days >= days) {
        return hit.value instanceof Error ? { error: hit.value.message, cached: true } : { series: hit.value, cached: true };
    }
    try {
        const payload = await getPointForecastData(
            model as PointProducts,
            { lat: roundTo(lat, grid), lon: roundTo(lon, grid), step: 3, days, extended: true },
            // the header (with `sst`) is sent only when asked for; without this the answer is `data` alone
            { header: true },
        );
        // payload.data is the answer (WeatherDataPayload2): .data = the series, .header.sst = sea temperature
        const answer = (payload as unknown as { data?: { data?: Series; header?: { sst?: unknown } } })?.data;
        const data = answer?.data;
        const sst = answer?.header?.sst;
        if (!data || !data.ts || !data.ts.length) {
            const e = new Error('no data');
            cache.set(k, { days, value: e });
            return { error: e.message, cached: false };
        }
        cache.set(k, { days, value: data, ...(typeof sst === 'number' && Number.isFinite(sst) ? { sst } : {}) });
        horizonSeen = Math.max(horizonSeen, lastWithValues(data));
        return { series: data, cached: false };
    } catch (e) {
        const msg = e instanceof Error ? e.message : typeof e === 'object' && e && 'status' in e ? `HTTP ${(e as { status: unknown }).status}` : String(e);
        // Do not cache failures permanently: a later refresh may succeed
        return { error: msg || 'request failed', cached: false };
    }
}

export function windAt(s: Series, t: number): WindCell | undefined {
    const i = nearestStep(s.ts!, t);
    if (i < 0) {
        return undefined;
    }
    // snow / thunder from the same series (no extra request); flags only when set
    const m = precipMarks(s, t);
    return {
        ms: valueAt(s.wind, i),
        gustMs: valueAt(s.windGust, i),
        dir: valueAt(s.windDir, i),
        rainMmH: rainRateAt(s, i),
        ...(m.snow ? { snow: true } : {}),
        ...(m.thunder ? { thunder: true } : {}),
    };
}

export function wavesAt(s: Series, t: number): WaveCell | undefined {
    const i = nearestStep(s.ts!, t);
    if (i < 0) {
        return undefined;
    }
    const swellH = valueAt(s.swell1, i) ?? valueAt(s.swell, i);
    const fromSwell1 = valueAt(s.swell1, i) !== undefined;
    return {
        h: valueAt(s.waves, i),
        dir: valueAt(s.wavesDir, i),
        period: valueAt(s.wavesPeriod, i),
        swellH,
        swellDir: fromSwell1 ? valueAt(s.swell1Dir, i) : valueAt(s.swellDir, i),
        swellPeriod: fromSwell1 ? valueAt(s.swell1Period, i) : valueAt(s.swellPeriod, i),
    };
}

export interface FetchProgress {
    done: number;
    total: number;
}

/**
 * Fills weather for the rows: sequential requests, small delay between network requests,
 * cache by (model, rounded position). `isCancelled` is checked between requests.
 */
export async function fetchWeather(
    rows: SampleRow[],
    windModel: string,
    waveModel: string,
    days: number,
    onProgress: (p: FetchProgress, rows: WeatherRow[]) => void,
    isCancelled: () => boolean,
): Promise<WeatherRow[]> {
    const out: WeatherRow[] = rows.map(r => ({ ...r }));
    const total = rows.length * 2;
    let done = 0;
    for (const row of out) {
        for (const kind of ['wind', 'waves'] as const) {
            if (isCancelled()) {
                return out;
            }
            const model = kind === 'wind' ? windModel : waveModel;
            const r = await loadSeries(model, row.lat, row.lon, days);
            if (r.series) {
                if (kind === 'wind') {
                    row.wind = windAt(r.series, row.time);
                } else {
                    row.waves = wavesAt(r.series, row.time);
                }
            } else if (kind === 'wind') {
                row.windError = r.error;
            } else {
                row.waveError = r.error;
            }
            done++;
            onProgress({ done, total }, out);
            if (!r.cached) {
                await sleep(150);
            }
        }
    }
    return out;
}

export function clearWeatherCache(): void {
    cache.clear();
}
