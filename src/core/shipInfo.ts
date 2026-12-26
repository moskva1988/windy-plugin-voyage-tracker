/**
 * Ship info bubble: pure logic (no Windy, no DOM). Decoding of Windy's interpolator values for the
 * overlay on show, formatting of the bubble rows, rain rating, arrow rotation, weather at the ship
 * from loaded route rows or from a point-forecast series (interpolated in time), cache-key
 * rounding and the placement of one or two bubbles on screen.
 *
 * Units are fixed for seafarers (kn, m, s, °C, hPa, mm/h) and never follow Windy's unit settings
 * (the Temp row's formatter also knows °F, but the bubble passes °C).
 * Directions shown as numbers are where wind / waves come FROM (current: where it sets TO);
 * arrows always point the way the wind blows, the waves travel or the current sets.
 */
import { norm360, normLon } from './geo';
import type { LatLon } from './geo';
import { beaufort, msToKn } from './weather';
import type { WaveCell, WindCell } from './weather';

export type RowKind = 'wind' | 'gust' | 'waves' | 'swell' | 'rain' | 'current' | 'temp' | 'pressure' | 'other';

/** One line of the bubble: label, value, optional small text, optional arrow (rotation, deg, 0 = up/north). */
export interface BubbleRow {
    kind: RowKind;
    label: string;
    value: string;
    small?: string;
    arrow?: number;
    /** Rain strength: 0–3 filled symbols out of 3, followed by `word` */
    drops?: number;
    word?: string;
    /** Snowflakes instead of droplets */
    snow?: boolean;
    /** Thunderstorm mark after the word */
    thunder?: boolean;
    /** Hover text (e.g. the rain rate in mm/h) */
    title?: string;
    /** Temp row: the air part ("air 29°") and the sea part ("sea 28°"), each shown in its own colour */
    air?: string;
    sea?: string;
    /** Temp row, live ship only: the sea value is today's, not a forecast - the bubble writes "today" and an info mark that shows this text */
    seaNote?: string;
}

const NOTE_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/**
 * Text of the info mark after the sea temperature of the live ship (two lines): the value is the one
 * of the current date (UTC, named), whatever date the timeline shows.
 */
export function seaTodayNote(now: number = Date.now()): string {
    const d = new Date(now);
    return `Sea temperature today, ${d.getUTCDate()} ${NOTE_MONTHS[d.getUTCMonth()]}.\nNo forecast for the selected date: Windy gives only today's value.`;
}

export const DASH = '—';

const isNum = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);

/** "045°" */
export function fmtDir(deg: number): string {
    return `${String(Math.round(norm360(deg)) % 360).padStart(3, '0')}°`;
}

/** Rotation of an up-pointing arrow for a direction FROM: it points where the wind blows / waves go. */
export function arrowRotation(fromDeg: number): number {
    return norm360(Math.round(fromDeg) + 180);
}

/**
 * Direction FROM of a vector (u east, v north), as Windy computes it for wind and waves
 * (`utils.vec2dir`: atan2(u, v) + 180, here not floored to 10°).
 */
export function dirFromUV(u: number, v: number): number {
    return norm360((Math.atan2(u, v) * 180) / Math.PI + 180);
}

/** Rain rating by rate (mm/h): < 0.1 dry, < 2.5 light, < 10 moderate, < 50 heavy, else violent. */
export const RAIN_LIMITS: Array<[number, string]> = [
    [0.1, 'dry'],
    [2.5, 'light'],
    [10, 'moderate'],
    [50, 'heavy'],
];

/** Rain rate (mm/h) that counts as "rain" for the chance figure. */
export const WET_MM_H = 0.1;

export function rainRating(mmPerHour: number): string {
    for (const [lim, name] of RAIN_LIMITS) {
        if (mmPerHour < lim) {
            return name;
        }
    }
    return 'violent';
}

/** Droplets out of 3: dry 0, light 1, moderate 2, heavy and violent 3. */
export function rainDrops(mmPerHour: number): number {
    return mmPerHour < 0.1 ? 0 : mmPerHour < 2.5 ? 1 : mmPerHour < 10 ? 2 : 3;
}

/** "1.2 mm/h" (hover text only). */
export function rainTitle(mmPerHour: number): string {
    return `${mmPerHour.toFixed(1)} mm/h`;
}

/** Rain row: optional chance ("70 %"), droplets and word; the rate goes to the hover title. */
export function rainRow(label: string, mmPerHour: number | undefined, chance?: number, snow = false, thunder = false): BubbleRow {
    const row: BubbleRow = { kind: 'rain', label, value: isNum(chance) ? `${chance} %` : '' };
    if (!isNum(mmPerHour) || mmPerHour < 0) {
        row.value = isNum(chance) ? row.value : DASH;
        return row;
    }
    row.drops = rainDrops(mmPerHour);
    row.word = rainRating(mmPerHour);
    row.title = rainTitle(mmPerHour);
    if (snow) {
        row.snow = true;
    }
    if (thunder) {
        row.thunder = true;
    }
    return row;
}

/** Rain in a weather table cell: the bubble's rating, with "No rain" spelled out ("—" = no data). */
export interface RainCell {
    /** "No rain", "light", "moderate", "heavy", "violent" or "—" */
    text: string;
    /** 0–3 filled symbols (undefined = no data) */
    drops?: number;
    snow?: boolean;
    thunder?: boolean;
    /** "1.2 mm/h" */
    title?: string;
}

export const NO_RAIN = 'No rain';

export function rainCell(mmPerHour: number | undefined, snow = false, thunder = false): RainCell {
    const r = rainRow('Rain', mmPerHour, undefined, snow, thunder);
    if (r.drops === undefined) {
        return { text: DASH };
    }
    const cell: RainCell = { text: r.drops === 0 ? NO_RAIN : (r.word ?? ''), drops: r.drops, title: r.title };
    if (r.snow) {
        cell.snow = true;
    }
    if (r.thunder) {
        cell.thunder = true;
    }
    return cell;
}

/** Plain text for copied tables: "No rain", "moderate", "light snow", "heavy, thunder"; "" = no data. */
export function rainText(c: RainCell): string {
    if (c.drops === undefined) {
        return '';
    }
    return `${c.text}${c.snow && c.drops > 0 ? ' snow' : ''}${c.thunder ? ', thunder' : ''}`;
}

/** Rain rates (mm/h) of one model at the forecast step nearest the time and the steps either side. */
export interface RainSamples {
    prev?: number;
    mid?: number;
    next?: number;
}

/**
 * Model-agreement "chance of rain", %: over the models whose step at the time has a value, the
 * weighted share of (model, step) samples with rain ≥ 0.1 mm/h — step at the time weight 2, the steps
 * before and after weight 1 — rounded to the nearest 10 %. Undefined with fewer than two models.
 * Not an official probability of precipitation.
 */
export function rainChance(models: Array<RainSamples | null | undefined>): number | undefined {
    let wet = 0;
    let total = 0;
    let used = 0;
    for (const m of models) {
        if (!m || !isNum(m.mid)) {
            continue;
        }
        used++;
        for (const [v, w] of [
            [m.prev, 1],
            [m.mid, 2],
            [m.next, 1],
        ] as Array<[number | undefined, number]>) {
            if (isNum(v)) {
                total += w;
                if (v >= WET_MM_H) {
                    wet += w;
                }
            }
        }
    }
    if (used < 2 || !total) {
        return undefined;
    }
    return Math.round((wet / total) * 10) * 10;
}

// ------------------------------------------------------------------ collapsed line (Windy overlay)

const WAVE_LABELS: Record<string, string> = {
    waves: 'Waves',
    swell1: 'Swell 1',
    swell2: 'Swell 2',
    swell3: 'Swell 3',
    wwaves: 'Wind waves',
};

/** Overlays the collapsed line can read from Windy's interpolator (format verified on windy.com). */
export const SUPPORTED_OVERLAYS = ['wind', 'gust', 'rain', 'currents', 'temp', 'pressure', ...Object.keys(WAVE_LABELS)];

const OTHER_NAMES: Record<string, string> = {
    gustAccu: 'Gust accu',
    rainAccu: 'Rain accu',
    snowAccu: 'Snow accu',
    thunder: 'Thunder',
    clouds: 'Clouds',
    lclouds: 'Low clouds',
    mclouds: 'Mid clouds',
    hclouds: 'High clouds',
    visibility: 'Visibility',
    fog: 'Fog',
    sst: 'Sea temp',
    currentsTide: 'Tide current',
    wavePower: 'Wave power',
    dewpoint: 'Dew point',
    rh: 'Humidity',
    cape: 'CAPE',
    radar: 'Radar',
    satellite: 'Satellite',
    swell: 'Swell',
};

export function isSupportedOverlay(overlay: string): boolean {
    return SUPPORTED_OVERLAYS.includes(overlay);
}

/** Short display name of a Windy overlay ident. */
export function overlayName(overlay: string): string {
    if (WAVE_LABELS[overlay]) {
        return WAVE_LABELS[overlay];
    }
    const known: Record<string, string> = {
        wind: 'Wind',
        gust: 'Gust',
        rain: 'Rain',
        currents: 'Current',
        temp: 'Temp',
        pressure: 'Pressure',
    };
    const n = known[overlay] ?? OTHER_NAMES[overlay];
    if (n) {
        return n;
    }
    return overlay ? overlay.charAt(0).toUpperCase() + overlay.slice(1) : 'Layer';
}

function kindOf(overlay: string): RowKind {
    if (overlay === 'wind' || overlay === 'gust' || overlay === 'rain' || overlay === 'temp' || overlay === 'pressure') {
        return overlay;
    }
    if (overlay === 'currents') {
        return 'current';
    }
    if (overlay === 'waves' || overlay === 'wwaves') {
        return 'waves';
    }
    if (overlay.startsWith('swell')) {
        return 'swell';
    }
    return 'other';
}

/**
 * The collapsed line from Windy's lat/lon interpolator result for the overlay on show.
 * Formats seen on windy.com (2026-12-14): wind / currents [u, v, 0] m/s; gust [m/s, 0, 0];
 * waves, swell1–3, wwaves [u, v, height m] with |(u, v)| = period s; rain [mm per 3 h, ptype, 0];
 * temp [K, 0, 0]; pressure [Pa, 0, 0]. Anything else (null, NaN, -1, timeout) → "—".
 */
export function overlayRow(overlay: string, values: unknown): BubbleRow {
    const kind = kindOf(overlay);
    const row: BubbleRow = { kind, label: overlayName(overlay), value: DASH };
    if (!isSupportedOverlay(overlay) || !Array.isArray(values)) {
        return row;
    }
    const [a, b, c] = values as unknown[];
    switch (overlay) {
        case 'wind':
            if (isNum(a) && isNum(b)) {
                const from = dirFromUV(a, b);
                row.value = `${fmtDir(from)} ${Math.round(msToKn(Math.hypot(a, b)))} kn`;
                row.arrow = arrowRotation(from);
            }
            break;
        case 'gust':
            if (isNum(a)) {
                row.value = `${Math.round(msToKn(a))} kn`;
            }
            break;
        case 'rain':
            if (isNum(a) && a >= 0) {
                // Windy's rain layer holds the amount over 3 h (its picker labels it "3h")
                return rainRow(row.label, a / 3);
            }
            break;
        case 'currents':
            if (isNum(a) && isNum(b)) {
                const set = norm360(dirFromUV(a, b) + 180);
                row.value = `${msToKn(Math.hypot(a, b)).toFixed(1)} kn ${fmtDir(set)}`;
                row.arrow = Math.round(set) % 360;
            }
            break;
        case 'temp':
            if (isNum(a) && a > 150) {
                row.value = `${(a - 273.15).toFixed(1)} °C`;
            }
            break;
        case 'pressure':
            if (isNum(a) && a > 10000) {
                row.value = `${Math.round(a / 100)} hPa`;
            }
            break;
        default:
            // wave overlays
            if (isNum(a) && isNum(b) && isNum(c) && c >= 0) {
                const from = dirFromUV(a, b);
                row.value = `${c.toFixed(1)} m ${Math.round(Math.hypot(a, b))} s ${fmtDir(from)}`;
                row.arrow = arrowRotation(from);
            }
    }
    return row;
}

// ------------------------------------------------------------------ expanded rows (point forecast)

/** Weather at the ship at one time; undefined = no value. Speeds m/s, heights m, periods s, rain mm/h. */
export interface ShipWx {
    windMs?: number;
    gustMs?: number;
    windDir?: number;
    waveH?: number;
    wavePeriod?: number;
    waveDir?: number;
    swellH?: number;
    swellPeriod?: number;
    swellDir?: number;
    rainMmH?: number;
    /** Model-agreement chance of rain, % (see rainChance) */
    rainChance?: number;
    /** Mostly snow at the forecast step (precipSnowAmount ≥ half of precipAmount) */
    snow?: boolean;
    /** Windy's weather icon at the step is a thunderstorm one */
    thunder?: boolean;
    /** Air temperature at the time, K (interpolated like wind) */
    airK?: number;
    /** Sea surface temperature at the ship, K (one value per point forecast: its header `sst`) */
    seaK?: number;
}

type NumKey = Exclude<keyof ShipWx, 'snow' | 'thunder' | 'rainChance' | 'airK' | 'seaK'>;
const WX_KEYS: NumKey[] = ['windMs', 'gustMs', 'windDir', 'waveH', 'wavePeriod', 'waveDir', 'swellH', 'swellPeriod', 'swellDir', 'rainMmH'];
const DIR_KEYS: NumKey[] = ['windDir', 'waveDir', 'swellDir'];

export function hasAnyWx(w: ShipWx | null | undefined): boolean {
    return !!w && WX_KEYS.some(k => isNum(w[k]));
}

/** Fills the fields missing in `a` from `b`. */
export function mergeWx(a: ShipWx, b: ShipWx | null | undefined): ShipWx {
    const out: ShipWx = { ...a };
    if (b) {
        for (const k of WX_KEYS) {
            if (!isNum(out[k]) && isNum(b[k])) {
                out[k] = b[k];
            }
        }
    }
    return out;
}

function waveText(h: number | undefined, period: number | undefined, dir: number | undefined): string {
    if (!isNum(h)) {
        return DASH;
    }
    return [`${h.toFixed(1)} m`, isNum(period) ? `${Math.round(period)} s` : '', isNum(dir) ? fmtDir(dir) : ''].filter(Boolean).join(' ');
}

/** Temperature unit of the Temp row. */
export type TempUnit = 'C' | 'F';

const plausibleK = (k: number | undefined): k is number => isNum(k) && k > 150 && k < 400;

function kToUnit(k: number, unit: TempUnit): number {
    const c = k - 273.15;
    return unit === 'F' ? (c * 9) / 5 + 32 : c;
}

/** Kelvin → whole degrees in the unit (Math.round, no "-0"); undefined for no value or one outside 150–400 K. */
export function kToDeg(k: number | undefined, unit: TempUnit = 'C'): number | undefined {
    return plausibleK(k) ? Math.round(kToUnit(k, unit)) || 0 : undefined;
}

/**
 * The Temp row: "air 29°" and "sea 28°" side by side (whole degrees; the hover title has one decimal
 * and the unit). Only the part with a value is shown; null when neither has one (no row at all).
 */
export function tempRow(airK: number | undefined, seaK: number | undefined, unit: TempUnit = 'C', seaToday = false, now: number = Date.now()): BubbleRow | null {
    const air = kToDeg(airK, unit);
    const sea = kToDeg(seaK, unit);
    if (air === undefined && sea === undefined) {
        return null;
    }
    const row: BubbleRow = { kind: 'temp', label: 'Temp', value: '' };
    const title: string[] = [];
    if (air !== undefined) {
        row.air = `air ${air}°`;
        title.push(`air ${kToUnit(airK as number, unit).toFixed(1)} °${unit}`);
    }
    if (sea !== undefined) {
        row.sea = `sea ${sea}°`;
        title.push(`sea ${kToUnit(seaK as number, unit).toFixed(1)} °${unit}`);
        if (seaToday) {
            row.seaNote = seaTodayNote(now);
        }
    }
    row.title = title.join(', ');
    return row;
}

/**
 * The expanded rows: wind (with gust), waves, swell, rain, then Temp when there is an air or sea
 * temperature. Missing values → "—", never zero (the Temp row is left out instead).
 */
export function expandedRows(w: ShipWx, unit: TempUnit = 'C', seaToday = false, now: number = Date.now()): BubbleRow[] {
    const wind: BubbleRow = { kind: 'wind', label: 'Wind', value: DASH };
    if (isNum(w.windMs)) {
        wind.value = [isNum(w.windDir) ? fmtDir(w.windDir) : '', `${Math.round(msToKn(w.windMs))} kn`, `F${beaufort(w.windMs)}`].filter(Boolean).join(' ');
        if (isNum(w.windDir)) {
            wind.arrow = arrowRotation(w.windDir);
        }
    }
    if (isNum(w.gustMs)) {
        wind.small = `G ${Math.round(msToKn(w.gustMs))}`;
    }
    const waves: BubbleRow = { kind: 'waves', label: 'Waves', value: waveText(w.waveH, w.wavePeriod, w.waveDir) };
    if (isNum(w.waveH) && isNum(w.waveDir)) {
        waves.arrow = arrowRotation(w.waveDir);
    }
    const swell: BubbleRow = { kind: 'swell', label: 'Swell', value: waveText(w.swellH, w.swellPeriod, w.swellDir) };
    if (isNum(w.swellH) && isNum(w.swellDir)) {
        swell.arrow = arrowRotation(w.swellDir);
    }
    const rain = rainRow('Rain', w.rainMmH, w.rainChance, !!w.snow, !!w.thunder);
    const temp = tempRow(w.airK, w.seaK, unit, seaToday, now);
    return temp ? [wind, waves, swell, rain, temp] : [wind, waves, swell, rain];
}

// ------------------------------------------------------------------ interpolation in time

const lerp = (a: number, b: number, f: number) => a + (b - a) * f;

/** Shortest-arc interpolation of two directions. */
export function lerpDir(a: number, b: number, f: number): number {
    const d = ((((b - a) % 360) + 540) % 360) - 180;
    return norm360(a + d * f);
}

function mix(a: number | undefined, b: number | undefined, f: number, dir: boolean): number | undefined {
    if (f <= 0) {
        return isNum(a) ? a : undefined;
    }
    if (f >= 1) {
        return isNum(b) ? b : undefined;
    }
    if (!isNum(a) || !isNum(b)) {
        return undefined;
    }
    return dir ? lerpDir(a, b, f) : lerp(a, b, f);
}

function mixWx(a: ShipWx, b: ShipWx, f: number): ShipWx {
    const out: ShipWx = {};
    for (const k of WX_KEYS) {
        const v = mix(a[k], b[k], f, DIR_KEYS.includes(k));
        if (v !== undefined) {
            out[k] = v;
        }
    }
    return out;
}

/** Route weather row (as loaded by the Weather tab): position, time, wind and wave cells. */
export interface LoadedWxRow extends LatLon {
    time: number;
    wind?: WindCell;
    waves?: WaveCell;
}

function rowWx(r: LoadedWxRow): ShipWx {
    return {
        windMs: r.wind?.ms,
        gustMs: r.wind?.gustMs,
        windDir: r.wind?.dir,
        rainMmH: r.wind?.rainMmH,
        waveH: r.waves?.h,
        wavePeriod: r.waves?.period,
        waveDir: r.waves?.dir,
        swellH: r.waves?.swellH,
        swellPeriod: r.waves?.swellPeriod,
        swellDir: r.waves?.swellDir,
    };
}

/** Rough distance in NM (equirectangular; fine for a few miles). */
export function approxNm(a: LatLon, b: LatLon): number {
    const dLat = (a.lat - b.lat) * 60;
    const dLon = ((((a.lon - b.lon) % 360) + 540) % 360) - 180;
    return Math.hypot(dLat, dLon * 60 * Math.cos(((a.lat + b.lat) / 2) * (Math.PI / 180)));
}

/**
 * Weather at time `t` from loaded route rows: the two rows that bracket `t` (or one at exactly `t`),
 * no more than `stepMs` apart, both lying on the current track (`posAt(row.time)` within `tolNm`),
 * interpolated in time. Null when the rows cannot be used (then the caller fetches).
 */
export function wxFromRows(rows: LoadedWxRow[], t: number, stepMs: number, posAt: (time: number) => LatLon | null, tolNm = 3): ShipWx | null {
    if (!rows.length) {
        return null;
    }
    let i = -1;
    for (let k = 0; k < rows.length; k++) {
        if (rows[k].time <= t) {
            i = k;
        } else {
            break;
        }
    }
    if (i < 0) {
        return null;
    }
    const a = rows[i];
    const onTrack = (r: LoadedWxRow) => {
        const p = posAt(r.time);
        return !!p && approxNm(p, r) <= tolNm;
    };
    let w: ShipWx;
    if (a.time === t) {
        if (!onTrack(a)) {
            return null;
        }
        w = rowWx(a);
    } else {
        const b = rows[i + 1];
        if (!b || b.time - a.time > stepMs + 60_000 || b.time <= a.time) {
            return null;
        }
        if (!onTrack(a) || !onTrack(b)) {
            return null;
        }
        w = mixWx(rowWx(a), rowWx(b), (t - a.time) / (b.time - a.time));
    }
    return hasAnyWx(w) ? w : null;
}

/** Point-forecast series as returned by `getPointForecastData` (`data.data`). */
export type WxSeries = Record<string, ArrayLike<number | null> | undefined> & { ts?: ArrayLike<number> };

function at(arr: ArrayLike<number | null> | undefined, i: number): number | undefined {
    if (!arr || i < 0 || i >= arr.length) {
        return undefined;
    }
    const v = arr[i];
    return isNum(v) ? v : undefined;
}

/** Hours covered by step i of the series (spacing to the previous step, or the next for the first). */
function stepHours(ts: ArrayLike<number>, i: number): number {
    const n = ts.length;
    if (n < 2) {
        return 3;
    }
    const d = i > 0 ? ts[i] - ts[i - 1] : ts[1] - ts[0];
    return d > 0 ? d / 3600_000 : 3;
}

/** Rain rate (mm/h) at step i: `precipAmount` of the step ÷ its length in hours. */
export function rainRateAt(s: WxSeries, i: number): number | undefined {
    const mm = at(s.precipAmount, i);
    return mm === undefined || !s.ts ? undefined : mm / stepHours(s.ts, i);
}

function stepWx(s: WxSeries, i: number): ShipWx {
    const sw1 = at(s.swell1, i) !== undefined;
    return {
        windMs: at(s.wind, i),
        gustMs: at(s.windGust, i),
        windDir: at(s.windDir, i),
        waveH: at(s.waves, i),
        wavePeriod: at(s.wavesPeriod, i),
        waveDir: at(s.wavesDir, i),
        swellH: sw1 ? at(s.swell1, i) : at(s.swell, i),
        swellPeriod: sw1 ? at(s.swell1Period, i) : at(s.swellPeriod, i),
        swellDir: sw1 ? at(s.swell1Dir, i) : at(s.swellDir, i),
        rainMmH: rainRateAt(s, i),
    };
}

/**
 * Weather at time `t` from a point-forecast series, interpolated between the two steps that bracket
 * it. Null when `t` lies outside the series ("no forecast"); fields without data are left out.
 */
export function wxFromSeries(s: WxSeries | undefined, t: number): ShipWx | null {
    const ts = s?.ts;
    if (!s || !ts || !ts.length || t < ts[0] || t > ts[ts.length - 1]) {
        return null;
    }
    let i = 0;
    while (i < ts.length - 1 && ts[i + 1] <= t) {
        i++;
    }
    if (ts[i] === t || i === ts.length - 1) {
        return mixWx(stepWx(s, i), {}, 0);
    }
    return mixWx(stepWx(s, i), stepWx(s, i + 1), (t - ts[i]) / (ts[i + 1] - ts[i]));
}

/**
 * Air temperature (K, `temperature`) at time `t`, interpolated between the two steps that bracket it
 * by the same rule as wind; undefined outside the series or without a value on either side.
 */
export function airTempAt(s: WxSeries | undefined, t: number): number | undefined {
    const ts = s?.ts;
    if (!s || !ts || !ts.length || t < ts[0] || t > ts[ts.length - 1]) {
        return undefined;
    }
    let i = 0;
    while (i < ts.length - 1 && ts[i + 1] <= t) {
        i++;
    }
    if (ts[i] === t || i === ts.length - 1) {
        return at(s.temperature, i);
    }
    return mix(at(s.temperature, i), at(s.temperature, i + 1), (t - ts[i]) / (ts[i + 1] - ts[i]), false);
}

/** A loaded point forecast: its series and its header's sea surface temperature (K). */
export interface TempSource {
    series?: WxSeries;
    sst?: number;
}

/**
 * Air and sea temperature for one ship from the point forecasts already loaded for it, in order of
 * preference: the first source with an air value at `t` gives `airK`, the first with a sea value
 * gives `seaK` (each left out when no source has one).
 */
export function shipTemps(sources: Array<TempSource | null | undefined>, t: number): { airK?: number; seaK?: number } {
    const out: { airK?: number; seaK?: number } = {};
    for (const src of sources) {
        if (!src) {
            continue;
        }
        if (out.airK === undefined) {
            const a = airTempAt(src.series, t);
            if (plausibleK(a)) {
                out.airK = a;
            }
        }
        if (out.seaK === undefined && plausibleK(src.sst)) {
            out.seaK = src.sst;
        }
    }
    return out;
}

/** Index of the series step nearest `t`, or -1 when `t` lies outside the series. */
export function nearestIndex(s: WxSeries | undefined, t: number): number {
    const ts = s?.ts;
    if (!ts || !ts.length || t < ts[0] || t > ts[ts.length - 1]) {
        return -1;
    }
    let best = 0;
    for (let i = 1; i < ts.length; i++) {
        if (Math.abs(ts[i] - t) < Math.abs(ts[best] - t)) {
            best = i;
        }
    }
    return best;
}

/** Rain rates of one model at the step nearest `t` and the steps before / after; null outside the series. */
export function rainSamples(s: WxSeries | undefined, t: number): RainSamples | null {
    const i = nearestIndex(s, t);
    if (!s || i < 0) {
        return null;
    }
    return { prev: rainRateAt(s, i - 1), mid: rainRateAt(s, i), next: rainRateAt(s, i + 1) };
}

/** Windy weather-icon codes with a thunderstorm (typings: WeatherConditionIcon 14, 15, 16, 21, 23, 24). */
export const THUNDER_ICONS = [14, 15, 16, 21, 23, 24];

/** Snow / thunderstorm marks at the step nearest `t` (both false when unknown). */
export function precipMarks(s: WxSeries | undefined, t: number): { snow: boolean; thunder: boolean } {
    const i = nearestIndex(s, t);
    if (!s || i < 0) {
        return { snow: false, thunder: false };
    }
    const mm = at(s.precipAmount, i);
    const snowMm = at(s.precipSnowAmount, i);
    const icon = at(s.icon, i);
    return {
        snow: isNum(mm) && mm > 0 && isNum(snowMm) && snowMm >= mm / 2,
        thunder: isNum(icon) && THUNDER_ICONS.includes(icon),
    };
}

/** True when the series has any wind or wave value at or after `t` (the forecast reaches `t`). */
export function seriesReaches(s: WxSeries | undefined, t: number): boolean {
    const ts = s?.ts;
    if (!s || !ts) {
        return false;
    }
    for (let i = ts.length - 1; i >= 0 && ts[i] >= t; i--) {
        if (isNum(s.wind?.[i]) || isNum(s.waves?.[i])) {
            return true;
        }
    }
    return false;
}

// ------------------------------------------------------------------ cache key

/** Value rounded to a grid (e.g. 0.1°), without float noise. */
export function roundTo(v: number, grid: number): number {
    const r = Math.round(v / grid) * grid;
    return Number(r.toFixed(6)) || 0;
}

/** Point-forecast cache key: model + position rounded to the grid (longitude normalised). */
export function pointKey(model: string, lat: number, lon: number, grid: number): string {
    return `${model}:${roundTo(lat, grid).toFixed(2)}:${roundTo(normLon(lon), grid).toFixed(2)}`;
}

// ------------------------------------------------------------------ layout

export interface Pt {
    x: number;
    y: number;
}

export interface Size {
    w: number;
    h: number;
}

/** Side of the ship the bubble stands on (chosen with the side button; see core/bubbleSide.ts). */
export type BubbleSide = 'top' | 'right' | 'bottom' | 'left';

/**
 * Where a bubble goes, relative to its ship's screen point. `side` = the side it ended up on (the
 * chosen one, or the opposite one when the view has no room); `up` = above the ship (top side).
 * The tail sits on the edge facing the ship: `tailX` = its position along the box for top / bottom,
 * `tailY` = down the box for left / right (0 when unused).
 */
export interface Placement {
    side: BubbleSide;
    up: boolean;
    left: number;
    top: number;
    tailX: number;
    tailY: number;
}

/**
 * Which way the box extends from the ship along its edge. Above / below the ship: 'left' / 'right'.
 * Beside the ship (left / right side): 'left' = the box extends upwards, 'right' = downwards.
 */
export type Side = 'center' | 'left' | 'right';

/** Ship symbol radius + clearance, px: the bubble (tail tip included) stays outside it. */
export const SHIP_CLEAR = 16;
/** Tail height, px */
export const TAIL = 7;
/** Smallest distance of the tail from a box corner, px */
export const TAIL_INSET = 14;
/** Same along a side edge (beside the ship), px; never more than half the box height */
export const TAIL_INSET_V = 10;
/** Margin to the edge of the map, px */
export const EDGE = 6;

/**
 * Places one bubble on the chosen side of the ship (`dir`): above / below it extending to a side,
 * or beside it (vertically centred, or extending up / down). When the chosen side has no room in
 * the view and the opposite side has, the opposite side is used. Kept inside the view when possible.
 */
export function placeBubble(ship: Pt, box: Size, view: Size, side: Side = 'center', dir: BubbleSide = 'top'): Placement {
    if (dir === 'left' || dir === 'right') {
        return placeBeside(ship, box, view, side, dir);
    }
    const topUp = -(SHIP_CLEAR + TAIL + box.h);
    const topDown = SHIP_CLEAR + TAIL;
    let isUp = dir === 'top';
    if (isUp && ship.y + topUp < EDGE && ship.y + topDown + box.h <= view.h - EDGE) {
        isUp = false;
    } else if (!isUp && ship.y + topDown + box.h > view.h - EDGE && ship.y + topUp >= EDGE) {
        isUp = true;
    }
    let left = side === 'center' ? -box.w / 2 : side === 'left' ? -box.w + TAIL_INSET : -TAIL_INSET;
    const minLeft = EDGE - ship.x;
    const maxLeft = view.w - EDGE - box.w - ship.x;
    left = Math.max(minLeft, Math.min(left, maxLeft));
    // the tail must stay on the box
    left = Math.max(-(box.w - TAIL_INSET), Math.min(left, -TAIL_INSET));
    left = Math.round(left);
    return { side: isUp ? 'top' : 'bottom', up: isUp, left, top: Math.round(isUp ? topUp : topDown), tailX: -left, tailY: 0 };
}

/** Beside the ship: the box left or right of it, the tail on the box's side edge pointing at the ship. */
function placeBeside(ship: Pt, box: Size, view: Size, side: Side, dir: 'left' | 'right'): Placement {
    const leftL = -(SHIP_CLEAR + TAIL + box.w);
    const leftR = SHIP_CLEAR + TAIL;
    let onLeft = dir === 'left';
    if (onLeft && ship.x + leftL < EDGE && ship.x + leftR + box.w <= view.w - EDGE) {
        onLeft = false;
    } else if (!onLeft && ship.x + leftR + box.w > view.w - EDGE && ship.x + leftL >= EDGE) {
        onLeft = true;
    }
    const inset = Math.min(TAIL_INSET_V, box.h / 2);
    let top = side === 'center' ? -box.h / 2 : side === 'left' ? -box.h + inset : -inset;
    const minTop = EDGE - ship.y;
    const maxTop = view.h - EDGE - box.h - ship.y;
    top = Math.max(minTop, Math.min(top, maxTop));
    // the tail must stay on the box
    top = Math.max(-(box.h - inset), Math.min(top, -inset));
    top = Math.round(top);
    return { side: onLeft ? 'left' : 'right', up: false, left: Math.round(onLeft ? leftL : leftR), top, tailX: 0, tailY: -top };
}

interface Rect {
    x: number;
    y: number;
    w: number;
    h: number;
}

/** Screen rectangle of a placed bubble, tail included. */
export function rectOf(ship: Pt, box: Size, p: Placement): Rect {
    switch (p.side) {
        case 'left':
            return { x: ship.x + p.left, y: ship.y + p.top, w: box.w + TAIL, h: box.h };
        case 'right':
            return { x: ship.x + p.left - TAIL, y: ship.y + p.top, w: box.w + TAIL, h: box.h };
        default:
            return { x: ship.x + p.left, y: ship.y + p.top - (p.up ? 0 : TAIL), w: box.w, h: box.h + TAIL };
    }
}

function intersects(a: Rect, b: Rect, pad = 4): boolean {
    return a.x < b.x + b.w + pad && b.x < a.x + a.w + pad && a.y < b.y + b.h + pad && b.y < a.y + a.h + pad;
}

function coversShip(r: Rect, s: Pt): boolean {
    const c = SHIP_CLEAR - 2;
    return s.x > r.x - c && s.x < r.x + r.w + c && s.y > r.y - c && s.y < r.y + r.h + c;
}

/** The two bubbles touch each other, or one covers the other ship. */
export function clash(ships: [Pt, Pt], boxes: [Size, Size], p: [Placement, Placement]): boolean {
    const r0 = rectOf(ships[0], boxes[0], p[0]);
    const r1 = rectOf(ships[1], boxes[1], p[1]);
    return intersects(r0, r1) || coversShip(r0, ships[1]) || coversShip(r1, ships[0]);
}

/**
 * Placement of the bubbles of one or two ships (index 0 = P, 1 = D) on the chosen side `dir`.
 * Above / below: both centred when they do not touch; otherwise extending to opposite sides (the
 * left ship's bubble left, the other's right), and if they still touch, the upper ship's bubble
 * above and the other's below. Beside (left / right): the same turned by 90°: both centred; else
 * the upper ship's bubble extending up and the other's down; else the left ship's bubble on the
 * left and the other's on the right; if that does not fit (a view edge), as for the top side.
 */
export function layoutBubbles(ships: Pt[], boxes: Size[], view: Size, dir: BubbleSide = 'top'): Placement[] {
    if (ships.length < 2) {
        return ships.map((s, i) => placeBubble(s, boxes[i], view, 'center', dir));
    }
    const s: [Pt, Pt] = [ships[0], ships[1]];
    const b: [Size, Size] = [boxes[0], boxes[1]];
    let p: [Placement, Placement] = [placeBubble(s[0], b[0], view, 'center', dir), placeBubble(s[1], b[1], view, 'center', dir)];
    if (!clash(s, b, p)) {
        return p;
    }
    const beside = dir === 'left' || dir === 'right';
    const leftIdx = s[0].x <= s[1].x ? 0 : 1;
    const upIdx = s[0].y <= s[1].y ? 0 : 1;
    if (beside) {
        const extOf = (i: number): Side => (i === upIdx ? 'left' : 'right');
        p = [placeBubble(s[0], b[0], view, extOf(0), dir), placeBubble(s[1], b[1], view, extOf(1), dir)];
        if (!clash(s, b, p)) {
            return p;
        }
        const dirOf = (i: number): BubbleSide => (i === leftIdx ? 'left' : 'right');
        p = [placeBubble(s[0], b[0], view, extOf(0), dirOf(0)), placeBubble(s[1], b[1], view, extOf(1), dirOf(1))];
        // no room for one of them on its side (at a view edge): above / below as the last resort
        return clash(s, b, p) ? layoutBubbles(ships, boxes, view, 'top') : p;
    }
    const sideOf = (i: number): Side => (i === leftIdx ? 'left' : 'right');
    p = [placeBubble(s[0], b[0], view, sideOf(0), dir), placeBubble(s[1], b[1], view, sideOf(1), dir)];
    if (!clash(s, b, p)) {
        return p;
    }
    const dirOf = (i: number): BubbleSide => (i === upIdx ? 'top' : 'bottom');
    return [placeBubble(s[0], b[0], view, sideOf(0), dirOf(0)), placeBubble(s[1], b[1], view, sideOf(1), dirOf(1))];
}
