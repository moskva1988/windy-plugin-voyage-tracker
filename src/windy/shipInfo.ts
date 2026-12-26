/**
 * Content of the ship info bubbles.
 *
 * Collapsed line: the overlay Windy shows, read at the ship from Windy's own interpolator for the
 * rendered layer — no network request. Refreshed when the ship moves (throttled), when Windy
 * reports `redrawFinished`, when the overlay changes and after the map moves.
 *
 * Expanded rows (wind, waves, swell, rain): from the route weather already loaded (Weather tab)
 * when two loaded rows bracket the timeline time on this track; otherwise from one point forecast
 * at the ship, fetched only while the bubble is open, 0.6 s after the timeline stops (never while
 * Windy's timeline animation plays), cached by model and position rounded to 0.1°. The wave model
 * is asked first (it also returns wind, gust and precipitation); the wind model only when the
 * wave model has no wind or rain there. The chance of rain compares ECMWF, GFS and ICON at the
 * ship (the wave model's series counts for its air model), so a stop costs up to 3 requests.
 * The Temp row (air + sea) comes from those same loaded answers: no request of its own.
 */
import bcast from '@windy/broadcast';
import * as interpolatorModule from '@windy/interpolator';
import store from '@windy/store';

import {
    expandedRows,
    hasAnyWx,
    isSupportedOverlay,
    mergeWx,
    overlayName,
    overlayRow,
    precipMarks,
    rainChance,
    rainSamples,
    shipTemps,
    wxFromRows,
    wxFromSeries,
} from '../core/shipInfo';
import type { BubbleRow, LoadedWxRow, ShipWx, TempSource, WxSeries } from '../core/shipInfo';
import type { LatLon } from '../core/geo';
import type { VoyageLayers, ShipKind } from './mapLayers';
import { forecastRange } from './timeline';
import { cachedSeries, cachedSst, isCached, loadSeries } from './weatherFetch';

/** Point-forecast cache grid for the bubble, degrees */
export const BUBBLE_GRID = 0.1;
/** Quiet time after the last timeline change before a forecast request, ms */
export const FETCH_DEBOUNCE_MS = 600;
/** Interpolator answers slower than this count as "no data" (it never answers for points off screen) */
const INTERP_TIMEOUT_MS = 1500;
const LINE_THROTTLE_MS = 150;

type Interp = (ll: { lat: number; lon: number }) => Promise<unknown>;

/**
 * Windy's lat/lon interpolator for the rendered layer. The typings name `getLatLonInterpolator`
 * (async); the live windy.com (checked 2026-12-14) exports `getLatLonInterpolatorSync` instead —
 * both are tried.
 */
async function getInterpolator(): Promise<Interp | null> {
    const mod = interpolatorModule as unknown as Record<string, unknown>;
    try {
        if (typeof mod.getLatLonInterpolatorSync === 'function') {
            const f = (mod.getLatLonInterpolatorSync as () => unknown)();
            if (typeof f === 'function') {
                return f as Interp;
            }
        }
        if (typeof mod.getLatLonInterpolator === 'function') {
            const f = await (mod.getLatLonInterpolator as () => Promise<unknown>)();
            return typeof f === 'function' ? (f as Interp) : null;
        }
    } catch {
        /* no interpolator for this layer */
    }
    return null;
}

const withTimeout = <T>(p: Promise<T>, ms: number): Promise<T | null> =>
    Promise.race([p.catch(() => null), new Promise<null>(r => setTimeout(() => r(null), ms))]);

export interface ShipInfoShip {
    pos: LatLon;
    /** Position on this ship's current track at a time (checks that loaded rows belong to it) */
    posAt: (t: number) => LatLon | null;
    /** Route weather loaded for this ship's track (Weather tab) */
    rows: LoadedWxRow[];
}

export interface ShipInfoInput {
    ts: number;
    plan: ShipInfoShip | null;
    dev: ShipInfoShip | null;
    stepHours: number;
    windModel: string;
    waveModel: string;
    /**
     * A logged moment (voyage log, Log tab): the plan ship stands at the logged position (`plan`),
     * its block shows these values and "Log <time>" in place of the layer line; no requests.
     */
    logged?: { wx: ShipWx | null; time: string } | null;
}

const KINDS: ShipKind[] = ['plan', 'dev'];
/** Collapsed-line overlays already covered by an expanded row */
const DUP_OVERLAYS = ['wind', 'gust', 'waves', 'swell1', 'rain'];

function daysFor(t: number): number {
    return Math.min(16, Math.max(3, Math.ceil((t - Date.now()) / 86400_000) + 1));
}

export class ShipInfo {
    private on = false;
    private open = false;
    private inp: ShipInfoInput | null = null;
    private lineSeq = 0;
    private lineTimer: ReturnType<typeof setTimeout> | undefined;
    private fetchTimer: ReturnType<typeof setTimeout> | undefined;
    private fetchSeq = 0;
    private readonly unsub: Array<() => void> = [];

    constructor(private readonly layers: VoyageLayers) {
        const redraw = () => this.refreshLine();
        bcast.on('redrawFinished', redraw);
        this.unsub.push(() => bcast.off('redrawFinished', redraw));
        const ovId = store.on('overlay', redraw);
        this.unsub.push(() => store.off(ovId as never));
        const animId = store.on('animation', (playing: boolean) => !playing && this.scheduleFetch());
        this.unsub.push(() => store.off(animId as never));
    }

    /** Bubbles on / off and the shared open state; `onToggle` is called by the chevron. */
    setOptions(on: boolean, open: boolean, onToggle: () => void): void {
        const changed = on !== this.on || open !== this.open;
        this.on = on;
        this.open = open;
        this.layers.setBubbles(on, open, onToggle);
        if (changed && this.inp) {
            this.update(this.inp);
        }
    }

    update(inp: ShipInfoInput): void {
        this.inp = inp;
        this.layers.bubble('plan')?.setLogged(!!inp.logged);
        if (!this.on) {
            clearTimeout(this.fetchTimer);
            return;
        }
        this.refreshLine();
        this.refreshRows();
    }

    // ---------- collapsed line ----------

    private refreshLine(): void {
        if (!this.on || this.lineTimer) {
            return;
        }
        this.lineTimer = setTimeout(() => {
            this.lineTimer = undefined;
            void this.readLine();
        }, LINE_THROTTLE_MS);
    }

    private async readLine(): Promise<void> {
        const inp = this.inp;
        if (!inp || !this.on) {
            return;
        }
        const seq = ++this.lineSeq;
        if (inp.logged) {
            this.layers.bubble('plan')?.setLine({ kind: 'other', label: 'Log', value: inp.logged.time }, false);
            this.layers.layoutBubbles();
            return;
        }
        const overlay = String(store.get('overlay') ?? '');
        const interp = isSupportedOverlay(overlay) ? await getInterpolator() : null;
        for (const kind of KINDS) {
            const ship = inp[kind];
            if (!ship) {
                continue;
            }
            let row: BubbleRow = { kind: 'other', label: overlayName(overlay), value: '—' };
            if (interp) {
                const v = await withTimeout(Promise.resolve(interp({ lat: ship.pos.lat, lon: ship.pos.lon })), INTERP_TIMEOUT_MS);
                row = overlayRow(overlay, v);
            } else if (isSupportedOverlay(overlay)) {
                row = overlayRow(overlay, null);
            }
            if (seq !== this.lineSeq) {
                return;
            }
            this.layers.bubble(kind)?.setLine(row, DUP_OVERLAYS.includes(overlay));
        }
        this.layers.layoutBubbles();
    }

    // ---------- expanded rows ----------

    private refreshRows(): void {
        const inp = this.inp;
        if (!inp || !this.on || !this.open) {
            clearTimeout(this.fetchTimer);
            return;
        }
        if (inp.logged) {
            clearTimeout(this.fetchTimer);
            const b = this.layers.bubble('plan');
            // a position report without weather: the position only, no weather rows
            b?.setRows(inp.logged.wx ? expandedRows(inp.logged.wx) : []);
            b?.setStale(false);
            this.layers.layoutBubbles();
            return;
        }
        const range = forecastRange();
        let needFetch = false;
        for (const kind of KINDS) {
            const ship = inp[kind];
            const b = this.layers.bubble(kind);
            if (!ship || !b) {
                continue;
            }
            if (range && inp.ts > range.end + 3 * 3600_000) {
                b.setRows(null);
                b.setStale(false);
                continue;
            }
            const r = computeShip(ship, inp, cacheGetter(ship.pos, inp, new Set()));
            if (r.missing.length) {
                // keep the previous values (dimmed) until the requests are done
                b.setStale(true);
                needFetch = true;
            } else {
                b.setRows(r.wx ? expandedRows(r.wx, 'C', true) : null);
                b.setStale(false);
            }
        }
        this.layers.layoutBubbles();
        if (needFetch) {
            this.scheduleFetch();
        } else {
            clearTimeout(this.fetchTimer);
        }
    }

    private scheduleFetch(): void {
        clearTimeout(this.fetchTimer);
        if (!this.on || !this.open || !this.inp) {
            return;
        }
        this.fetchTimer = setTimeout(() => void this.fetchNow(), FETCH_DEBOUNCE_MS);
    }

    /** Loads the missing series one after the other (ship P first), then shows the rows. */
    private async fetchNow(): Promise<void> {
        if (store.get('animation')) {
            return; // the 'animation' → false listener schedules again
        }
        const inp = this.inp;
        if (!inp || !this.on || !this.open || inp.logged) {
            return;
        }
        const seq = ++this.fetchSeq;
        const days = daysFor(inp.ts);
        for (const kind of KINDS) {
            const ship = inp[kind];
            if (!ship || !this.layers.bubble(kind)?.el.classList.contains('vt-bub--stale')) {
                continue;
            }
            const failed = new Set<string>();
            let r = computeShip(ship, inp, cacheGetter(ship.pos, inp, failed));
            for (let round = 0; r.missing.length && round < 4; round++) {
                for (const model of r.missing) {
                    const res = await loadSeries(model, ship.pos.lat, ship.pos.lon, days, BUBBLE_GRID);
                    if (seq !== this.fetchSeq || this.inp !== inp) {
                        return;
                    }
                    if (!res.series) {
                        failed.add(model);
                    }
                }
                r = computeShip(ship, inp, cacheGetter(ship.pos, inp, failed));
            }
            const b = this.layers.bubble(kind);
            if (b) {
                b.setRows(r.wx ? expandedRows(r.wx, 'C', true) : null);
                b.setStale(false);
            }
        }
        this.layers.layoutBubbles();
    }

    destroy(): void {
        clearTimeout(this.lineTimer);
        clearTimeout(this.fetchTimer);
        this.lineSeq++;
        this.fetchSeq++;
        this.unsub.forEach(u => u());
        this.inp = null;
    }
}

/** The wave model lacks wind or rain at this time (e.g. no value there): ask the wind model too. */
function needsWindModel(w: ShipWx | null): boolean {
    return !!w && (w.windMs === undefined || w.rainMmH === undefined);
}

function combine(wave: ShipWx | null, wind: ShipWx | null): ShipWx | null {
    if (!wave) {
        return wind;
    }
    return hasAnyWx(wind) ? mergeWx(wave, wind) : wave;
}

/** A cached series, 'fail' (request failed or no data), or undefined (not loaded yet). */
type Getter = (model: string) => WxSeries | 'fail' | undefined;

function cacheGetter(pos: LatLon, inp: ShipInfoInput, failed: Set<string>): Getter {
    const days = daysFor(inp.ts);
    return model => {
        if (failed.has(model)) {
            return 'fail';
        }
        const sr = cachedSeries(model, pos.lat, pos.lon, days, BUBBLE_GRID);
        if (sr) {
            return sr;
        }
        return isCached(model, pos.lat, pos.lon, days, BUBBLE_GRID) ? 'fail' : undefined;
    };
}

/** Global models compared for the chance of rain (all return precipitation, 3-h steps; checked on windy.com). */
export const CHANCE_MODELS = ['ecmwf', 'gfs', 'icon'];

/** Air model whose precipitation a wave model repeats (seen identical on windy.com for both pairs). */
function airModelOf(waveModel: string): string {
    return waveModel === 'gfsWaves' ? 'gfs' : waveModel === 'ecmwfWaves' ? 'ecmwf' : waveModel;
}

/**
 * Weather for one ship from what is loaded: route rows or the wave(+wind) model series, then the
 * chance of rain over ECMWF / GFS / ICON (the wave model's series stands in for its air model) and
 * the snow / thunderstorm marks from the primary series. `missing` = series still to load.
 */
function computeShip(ship: ShipInfoShip, inp: ShipInfoInput, get: Getter): { wx: ShipWx | null; missing: string[] } {
    const t = inp.ts;
    let wx: ShipWx | null = wxFromRows(ship.rows, t, inp.stepHours * 3600_000, ship.posAt);
    if (!wx) {
        const wave = get(inp.waveModel);
        if (wave === undefined) {
            return { wx: null, missing: [inp.waveModel] };
        }
        wx = wave === 'fail' ? null : wxFromSeries(wave, t);
        if (wave === 'fail' || needsWindModel(wx)) {
            const wind = get(inp.windModel);
            if (wind === undefined) {
                return { wx: null, missing: [inp.windModel] };
            }
            const ww = wind === 'fail' ? null : wxFromSeries(wind, t);
            wx = wave === 'fail' ? (wind === 'fail' ? {} : ww) : combine(wx, ww);
        }
        if (!wx) {
            return { wx: null, missing: [] }; // outside the forecast
        }
    }
    const primary = airModelOf(inp.waveModel);
    const missing: string[] = [];
    const samples = [];
    let primarySeries: WxSeries | undefined;
    for (const m of CHANCE_MODELS) {
        const key = m === primary ? inp.waveModel : m;
        const sr = get(key);
        if (sr === undefined) {
            missing.push(key);
        } else if (sr !== 'fail') {
            samples.push(rainSamples(sr, t));
            if (m === primary) {
                primarySeries = sr;
            }
        }
    }
    if (missing.length) {
        return { wx, missing };
    }
    // air / sea temperature from the answers already loaded for this ship: wave model, wind model, then the rain-% models
    const days = daysFor(t);
    const temps: TempSource[] = [];
    for (const key of new Set([inp.waveModel, inp.windModel, ...CHANCE_MODELS.map(m => (m === primary ? inp.waveModel : m))])) {
        const sr = get(key);
        if (sr && sr !== 'fail') {
            temps.push({ series: sr, sst: cachedSst(key, ship.pos.lat, ship.pos.lon, days, BUBBLE_GRID) });
        }
    }
    return { wx: { ...wx, rainChance: rainChance(samples), ...precipMarks(primarySeries, t), ...shipTemps(temps, t) }, missing: [] };
}
