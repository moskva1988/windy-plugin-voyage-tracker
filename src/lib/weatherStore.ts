/**
 * Weather along the plan and the deviation, kept in a store so it survives tab switches and the
 * deviation report can use it. Loaded only on request ("Refresh weather"), sequentially, through
 * the cached and capped fetcher in windy/weatherFetch.ts — never in a loop.
 */
import { get, writable } from 'svelte/store';

import { sampleResolved } from '../core/deviation';
import type { ResolvedDeviation } from '../core/deviation';
import { formatShort, offsetLabel } from '../core/time';
import type { UtcOffset } from '../core/time';
import { sampleVoyage } from '../core/track';
import type { SampleRow, Track } from '../core/track';
import { forecastRange } from '../windy/timeline';
import { fetchWeather } from '../windy/weatherFetch';
import type { FetchProgress, WeatherRow } from '../windy/weatherFetch';

export type WeatherMode = 'plan' | 'dev' | 'compare';

/** Rows per track and refresh (two tracks in Compare: up to 2 × 60 positions, 240 requests). */
export const MAX_ROWS = 60;

export interface WeatherState {
    mode: WeatherMode;
    busy: boolean;
    progress: FetchProgress;
    notes: string[];
    errorSummary: string;
    /** Rows along the plan (Plan or Compare) */
    plan: WeatherRow[];
    /** Rows along the deviation (Deviation or Compare); in Compare the same times as `plan` */
    dev: WeatherRow[];
    /** What the rows on show were loaded for */
    loadedMode: WeatherMode | null;
    windModel: string;
    waveModel: string;
    loadedAt: number | null;
}

export const weather = writable<WeatherState>({
    mode: 'plan',
    busy: false,
    progress: { done: 0, total: 0 },
    notes: [],
    errorSummary: '',
    plan: [],
    dev: [],
    loadedMode: null,
    windModel: 'ecmwf',
    waveModel: 'ecmwfWaves',
    loadedAt: null,
});

let runId = 0;

export function setWeatherMode(mode: WeatherMode): void {
    weather.update(s => ({ ...s, mode }));
}

export function cancelWeather(): void {
    runId++;
    weather.update(s => ({ ...s, busy: false }));
}

export interface LoadInput {
    mode: WeatherMode;
    stepHours: number;
    track: Track | null;
    deviation: ResolvedDeviation | null;
    windModel: string;
    waveModel: string;
    tz: UtcOffset;
}

/** Rows ahead on one track: from max(now, start) to its end or the forecast horizon. */
function aheadRows(track: Track, start: number, stepHours: number, notes: string[], tz: UtcOffset): SampleRow[] {
    const now = Date.now();
    const from = Math.max(now, start);
    const range = forecastRange();
    let to = track.end;
    if (range && range.end < to) {
        to = range.end;
        notes.push(`The voyage extends beyond the forecast horizon (${formatShort(range.end, tz)} ${offsetLabel(tz)}); rows stop there.`);
    }
    if (to < from) {
        notes.push(from > track.end ? 'The voyage is already completed — nothing to forecast.' : 'No forecast available for the voyage time.');
        return [];
    }
    let sample = sampleVoyage(track, stepHours, { from, to, maxRows: 10000 });
    if (!sample.length) {
        sample = sampleVoyage(track, stepHours, { from, to, includeEnd: true });
    }
    if (sample.length > MAX_ROWS) {
        notes.push(`Showing the first ${MAX_ROWS} of ${sample.length} rows — choose a longer step to cover the whole passage.`);
        sample = sample.slice(0, MAX_ROWS);
    }
    return sample;
}

function daysFor(rows: SampleRow[]): number {
    const last = rows.length ? rows[rows.length - 1].time : Date.now();
    return Math.min(16, Math.max(1, Math.ceil((last - Date.now()) / 86400000) + 1));
}

/** Loads the weather for the chosen mode. Returns when done or cancelled. */
export async function loadWeather(inp: LoadInput): Promise<void> {
    const id = ++runId;
    const notes: string[] = [];
    let planRows: SampleRow[] = [];
    let devRows: SampleRow[] = [];
    if (inp.mode === 'plan') {
        if (!inp.track) {
            return;
        }
        planRows = aheadRows(inp.track, inp.track.lastReport ? inp.track.lastReport.time : inp.track.start, inp.stepHours, notes, inp.tz);
    } else if (inp.mode === 'dev') {
        if (!inp.deviation) {
            return;
        }
        devRows = aheadRows(inp.deviation.devTrack, inp.deviation.departure.time, inp.stepHours, notes, inp.tz);
    } else {
        if (!inp.deviation) {
            return;
        }
        let both = sampleResolved(inp.deviation, inp.stepHours, { maxRows: 10000 });
        if (both.length > MAX_ROWS) {
            notes.push(`Showing the first ${MAX_ROWS} of ${both.length} rows — choose a longer step to cover the deviation.`);
            both = both.slice(0, MAX_ROWS);
        }
        const range = forecastRange();
        if (range && both.length && both[both.length - 1].time > range.end) {
            notes.push(`Rows after the forecast horizon (${formatShort(range.end, inp.tz)} ${offsetLabel(inp.tz)}) show “—”.`);
        }
        planRows = both.map(b => ({ time: b.time, ...b.plan }));
        devRows = both.map(b => ({ time: b.time, ...b.dev }));
    }
    const total = (planRows.length + devRows.length) * 2;
    const keep = get(weather);
    weather.set({
        ...keep,
        busy: total > 0,
        notes,
        errorSummary: '',
        progress: { done: 0, total },
        plan: inp.mode === 'dev' ? keep.plan : planRows.map(r => ({ ...r })),
        dev: inp.mode === 'plan' ? keep.dev : devRows.map(r => ({ ...r })),
        loadedMode: inp.mode,
        windModel: inp.windModel,
        waveModel: inp.waveModel,
    });
    if (!total) {
        return;
    }
    let doneBefore = 0;
    const run = async (rows: SampleRow[], key: 'plan' | 'dev') => {
        if (!rows.length) {
            return [] as WeatherRow[];
        }
        const out = await fetchWeather(
            rows,
            inp.windModel,
            inp.waveModel,
            daysFor(rows),
            (p, partial) => {
                if (id === runId) {
                    weather.update(s => ({ ...s, progress: { done: doneBefore + p.done, total }, [key]: partial.slice() }));
                }
            },
            () => id !== runId,
        );
        doneBefore += rows.length * 2;
        return out;
    };
    const p = await run(planRows, 'plan');
    if (id !== runId) {
        return;
    }
    const d = await run(devRows, 'dev');
    if (id !== runId) {
        return;
    }
    const all = [...p, ...d];
    const windErr = all.filter(r => r.windError).length;
    const waveErr = all.filter(r => r.waveError).length;
    const sampleErr = all.find(r => r.windError || r.waveError);
    weather.update(s => ({
        ...s,
        busy: false,
        plan: planRows.length ? p : s.plan,
        dev: devRows.length ? d : s.dev,
        loadedAt: Date.now(),
        errorSummary:
            windErr || waveErr ? `Failed: wind ${windErr}, waves ${waveErr} of ${all.length} points (${sampleErr?.windError ?? sampleErr?.waveError}).` : '',
    }));
}
