/**
 * Forecast for the deviation report, loaded in one go: point forecasts at the report rows of both
 * ships, then the weather field (one point forecast per grid node). Sequential, cached (shared
 * with the weather table), 150 ms between network requests, progress and cancel; a cancelled or
 * partly failed load returns what it has.
 *
 * Verified in the www.windy.com page console (2026-12-11): `getPointForecastData('ecmwfWaves', …)`
 * returns wind, windGust and windDir (identical to 'ecmwf') together with waves / wavesDir /
 * wavesPeriod; over land the wave values are null and the wind is still there. So one request per
 * position with the wave model gives both; only if its wind is missing the wind model is asked.
 * A request took about 0.4 s.
 */
import type { GridSpec, NodeSeries, WeatherField } from '../core/field';
import { gridNodes } from '../core/field';
import type { LatLon } from '../core/geo';
import type { WxPoint } from '../core/weather';
import { isCached, loadSeries, wavesAt, windAt } from './weatherFetch';

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const hasValues = (a: ArrayLike<number | null> | undefined) => !!a && Array.prototype.some.call(a, (v: unknown) => typeof v === 'number');
const rk = (p: LatLon) => `${(Math.round(p.lat * 4) / 4).toFixed(2)}:${(Math.round(p.lon * 4) / 4).toFixed(2)}`;

export interface TimedPoint extends LatLon {
    time: number;
}

export interface ReportForecastRequest {
    windModel: string;
    waveModel: string;
    days: number;
    plan: TimedPoint[];
    dev: TimedPoint[];
    grid?: GridSpec;
}

/** Number of network requests the load would make (positions already loaded are not counted). */
export function countRequests(q: ReportForecastRequest): { points: number; field: number; total: number } {
    const seen = new Set<string>();
    const count = (list: LatLon[]) => {
        let n = 0;
        for (const p of list) {
            const k = rk(p);
            if (seen.has(k)) {
                continue;
            }
            seen.add(k);
            if (!isCached(q.waveModel, p.lat, p.lon, q.days)) {
                n++;
            }
        }
        return n;
    };
    const points = count([...q.plan, ...q.dev]);
    const field = q.grid ? count(gridNodes(q.grid)) : 0;
    return { points, field, total: points + field };
}

/** Series of one position: wave model (with wind), else the wind model. */
async function seriesAt(q: ReportForecastRequest, p: LatLon): Promise<{ s?: NodeSeries; cached: boolean }> {
    const r = await loadSeries(q.waveModel, p.lat, p.lon, q.days);
    let s = r.series as NodeSeries | undefined;
    let cached = r.cached;
    if (!s || !hasValues(s.wind)) {
        const w = await loadSeries(q.windModel, p.lat, p.lon, q.days);
        if (w.series && hasValues(w.series.wind)) {
            // the two models have their own time axes: keep the wind (waves of this point dropped)
            s = w.series as NodeSeries;
        }
        cached = cached && w.cached;
    }
    return { s, cached };
}

export interface ReportForecast {
    plan: WxPoint[];
    dev: WxPoint[];
    field?: WeatherField;
    loadedAt: number;
    cancelled: boolean;
    failed: number;
}

/** Loads ship positions first, then the field. */
export async function loadReportForecast(
    q: ReportForecastRequest,
    onProgress: (done: number, total: number) => void,
    isCancelled: () => boolean,
): Promise<ReportForecast> {
    const nodes = q.grid ? gridNodes(q.grid) : [];
    const total = q.plan.length + q.dev.length + nodes.length;
    let done = 0;
    let failed = 0;
    let cancelled = false;
    const out: ReportForecast = { plan: [], dev: [], loadedAt: Date.now(), cancelled: false, failed: 0 };
    const step = async (p: LatLon) => {
        onProgress(done, total);
        const r = await seriesAt(q, p);
        done++;
        if (!r.s) {
            failed++;
        }
        if (!r.cached) {
            await sleep(150);
        }
        return r.s;
    };
    for (const key of ['plan', 'dev'] as const) {
        for (const p of q[key]) {
            if (isCancelled()) {
                cancelled = true;
                break;
            }
            const s = await step(p);
            if (s) {
                const series = s as unknown as Parameters<typeof windAt>[0];
                out[key].push({ time: p.time, lat: p.lat, lon: p.lon, wind: windAt(series, p.time), waves: wavesAt(series, p.time) });
            }
        }
    }
    if (q.grid && !cancelled) {
        const ns: Array<NodeSeries | undefined> = [];
        for (const n of nodes) {
            if (isCancelled()) {
                cancelled = true;
                break;
            }
            ns.push(await step(n));
        }
        while (ns.length < nodes.length) {
            ns.push(undefined);
        }
        if (ns.some(Boolean)) {
            out.field = { grid: q.grid, nodes: ns, model: `${q.waveModel} (wind ${q.windModel.toUpperCase()})`, loadedAt: Date.now() };
        }
    }
    onProgress(done, total);
    out.cancelled = cancelled;
    out.failed = failed;
    out.loadedAt = Date.now();
    return out;
}
