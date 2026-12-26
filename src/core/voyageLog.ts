/**
 * Voyage log: every 3 hours (00, 03, … 21 UTC) where the ship was and the weather Windy's
 * forecast gave there for that time. Kept inside the plugin (IndexedDB, see lib/logStore.ts) for
 * 31 or 62 days; written in the background by windy/logRecorder.ts. Pure logic only.
 *
 * Rules
 * - One record per (voyage id, slot); the first write wins, later ones are ignored — except that
 *   records after a position report that was added, changed or deleted are recalculated from the
 *   track as it then runs (marked `rc`). Records at or before the report stay as written.
 * - Every position report is kept in the log too (ReportEntry), with the weather at its time and
 *   position when the loaded forecast spans it.
 * - Each voyage has a stable id (kept with the voyage in localStorage) and a small card in the log
 *   (VoyageCard: name, vessel, ETD, end points). Records written before ids existed carry the
 *   voyage label in `v`; each such label is a voyage of its own (a card is built from it).
 * - A slot is due when it is not in the future, after the last slot logged for the voyage, no
 *   further back than `backHours` (Windy's point forecast starts at the beginning of the point's
 *   local day), and inside the voyage window departure … arrival.
 * - Retention: records older than `keepDays` are dropped; `keepDays` 0 = log off (nothing new is
 *   written, old records age out by the last non-zero setting).
 */
import type { VoyageStatus } from './track';
import type { PositionReport, Voyage } from './voyage';
import type { WaveCell, WindCell } from './weather';

const round = (v: number, digits: number) => {
    const f = 10 ** digits;
    return Math.round(v * f) / f;
};
const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

export const SLOT_MS = 3 * 3600_000;
export const DAY_MS = 86400_000;
/** How far back a slot may be filled afterwards, hours */
export const BACK_HOURS = 18;
/** A record written more than this after its slot time is marked `late` */
export const LATE_AFTER_MS = 3600_000;

/** Retention choices, days (0 = log off) */
export const LOG_KEEP_DAYS = [0, 31, 62] as const;
export type LogKeepDays = (typeof LOG_KEEP_DAYS)[number];
export const DEFAULT_KEEP_DAYS: LogKeepDays = 31;
/** Longest retention: the age limit used when the log is off and no earlier setting is known */
export const MAX_KEEP_DAYS: LogKeepDays = 62;

export interface LogRecord {
    /** Slot time, UTC ms (a multiple of 3 h) */
    t: number;
    /** Voyage id (VoyageCard.id; records written before ids existed: the voyage label) */
    v: string;
    lat: number;
    lon: number;
    /** Ship status on the track at the slot */
    st?: VoyageStatus;
    /** Ship speed on the track at the slot, knots */
    kn?: number;
    /** Wind (m/s, degrees FROM), gust, rain rate (mm/h), snow / thunder marks */
    w?: WindCell;
    /** Waves and primary swell (m, degrees FROM, s) */
    wv?: WaveCell;
    /** Air temperature, K */
    airK?: number;
    /** Sea surface temperature, K (only when the slot was within ~12 h of the request) */
    seaK?: number;
    /** Wind model (e.g. ecmwf) */
    wm: string;
    /** Wave model (e.g. ecmwfWaves) */
    vm: string;
    /** When the record was written, UTC ms */
    at: number;
    /** Written more than LATE_AFTER_MS after the slot (back-filled) */
    late?: true;
    /** Recalculated after a position report (UTC ms when): position, status, speed and weather rewritten */
    rc?: number;
}

/** A position report as kept in the log (one per voyage and report time). */
export interface ReportEntry {
    /** Report time, UTC ms */
    t: number;
    /** Voyage id */
    v: string;
    /** Reported position */
    lat: number;
    lon: number;
    /** New speed from this report on, knots */
    kn?: number;
    w?: WindCell;
    wv?: WaveCell;
    airK?: number;
    seaK?: number;
    /** Models of the weather (only with weather) */
    wm?: string;
    vm?: string;
    /** When the entry was written or last changed, UTC ms */
    at: number;
    /** When the weather was read or found not available (unset: still to do) */
    wxAt?: number;
}

/** A voyage as the log knows it. */
export interface VoyageCard {
    id: string;
    /** Voyage name, else "first – last" waypoint (voyageLabel) */
    name: string;
    vessel?: string;
    /** ETD, UTC ms */
    etd?: number;
    /** First and last waypoint names */
    from?: string;
    to?: string;
    /** First / last time the voyage was seen current with something to log, UTC ms */
    first: number;
    last: number;
    /** Built from a label of records written before voyage ids existed */
    legacy?: true;
    /** Records after this time still wait for recalculation after a report change, UTC ms */
    rcFrom?: number;
}

/** Retention setting from storage: 0, 31 or 62; anything else → undefined (default applies). */
export function sanitizeKeepDays(v: unknown): LogKeepDays | undefined {
    return (LOG_KEEP_DAYS as readonly unknown[]).includes(v) ? (v as LogKeepDays) : undefined;
}

/** The setting in effect (default 31 when not set). */
export function keepDaysOf(v: unknown): LogKeepDays {
    return sanitizeKeepDays(v) ?? DEFAULT_KEEP_DAYS;
}

/** Age limit used for pruning: the setting, or while the log is off the last non-zero setting (else 62). */
export function pruneDays(setting: LogKeepDays, lastNonZero: number | undefined): number {
    if (setting > 0) {
        return setting;
    }
    return typeof lastNonZero === 'number' && lastNonZero > 0 ? lastNonZero : MAX_KEEP_DAYS;
}

/** Start of the 3-hour UTC slot containing `t`. */
export function slotFloor(t: number): number {
    return Math.floor(t / SLOT_MS) * SLOT_MS;
}

function slotCeil(t: number): number {
    return Math.ceil(t / SLOT_MS) * SLOT_MS;
}

export interface SlotQuery {
    now: number;
    /** Latest slot already logged for this voyage (undefined / -Infinity = none) */
    lastSlot?: number;
    /** Departure, UTC ms */
    from: number;
    /** Arrival, UTC ms */
    to: number;
    backHours?: number;
}

/** Slots due for logging, oldest first. */
export function slotsToLog(q: SlotQuery): number[] {
    const back = q.backHours ?? BACK_HOURS;
    if (![q.now, q.from, q.to].every(Number.isFinite) || q.to < q.from) {
        return [];
    }
    let s = Math.max(slotCeil(q.now - back * 3600_000), slotCeil(q.from));
    if (typeof q.lastSlot === 'number' && Number.isFinite(q.lastSlot)) {
        s = Math.max(s, slotFloor(q.lastSlot) + SLOT_MS);
    }
    const end = Math.min(q.now, q.to);
    const out: number[] = [];
    for (; s <= end; s += SLOT_MS) {
        out.push(s);
    }
    return out;
}

/** True when a forecast series' times span `t` (no extrapolation beyond the first / last step). */
export function seriesCovers(ts: ArrayLike<number> | undefined, t: number): boolean {
    return !!ts && ts.length > 0 && t >= ts[0] && t <= ts[ts.length - 1];
}

/**
 * Label that groups records of one voyage: the voyage name (as `fileBase()` in plugin.svelte names
 * files after it), else "first – last" waypoint (name, or position to 0.01°); '' with no waypoints.
 */
export function voyageLabel(v: Pick<Voyage, 'name' | 'waypoints'>): string {
    const name = (v.name ?? '').trim();
    if (name) {
        return name;
    }
    const w = v.waypoints;
    if (!w.length) {
        return '';
    }
    return `${endName(w[0])} – ${endName(w[w.length - 1])}`;
}

/** Latest slot logged for a voyage, -Infinity when none. */
export function lastSlotOf(records: LogRecord[], voyage: string): number {
    let last = -Infinity;
    for (const r of records) {
        if (r.v === voyage && r.t > last) {
            last = r.t;
        }
    }
    return last;
}

export const recordKey = (r: Pick<LogRecord, 'v' | 't'>): string => `${r.v}|${r.t}`;
export const reportKey = (r: Pick<ReportEntry, 'v' | 't'>): string => `rep|${r.v}|${r.t}`;

/** A new voyage id: time and randomness in base 36, e.g. "v-m3k9z1-4f8a2c". */
export function newVoyageId(now = Date.now()): string {
    let rnd = '';
    try {
        const a = new Uint32Array(2);
        crypto.getRandomValues(a);
        rnd = a[0].toString(36) + a[1].toString(36).slice(0, 3);
    } catch {
        rnd = Math.random().toString(36).slice(2, 10);
    }
    return `v-${Math.max(0, Math.floor(now)).toString(36)}-${rnd}`;
}

/** Voyage id from storage: a non-empty string up to 64 characters, else undefined. */
export function sanitizeVoyageId(v: unknown): string | undefined {
    return typeof v === 'string' && v.length > 0 && v.length <= 64 ? v : undefined;
}

const endName = (p: { lat: number; lon: number; name?: string }) => (p.name ?? '').trim() || `${p.lat.toFixed(2)},${p.lon.toFixed(2)}`;

/** The card fields a voyage gives (first / last seen are the recorder's). */
export function cardFields(v: Pick<Voyage, 'name' | 'vessel' | 'etd' | 'waypoints'>): Pick<VoyageCard, 'name' | 'vessel' | 'etd' | 'from' | 'to'> {
    const out: Pick<VoyageCard, 'name' | 'vessel' | 'etd' | 'from' | 'to'> = { name: voyageLabel(v) };
    const vessel = (v.vessel ?? '').trim();
    if (vessel) {
        out.vessel = vessel;
    }
    if (Number.isFinite(v.etd)) {
        out.etd = v.etd;
    }
    if (v.waypoints.length) {
        out.from = endName(v.waypoints[0]);
        out.to = endName(v.waypoints[v.waypoints.length - 1]);
    }
    return out;
}

/** True when the card already holds these fields. */
export function sameCardFields(c: VoyageCard, f: ReturnType<typeof cardFields>): boolean {
    return c.name === f.name && c.vessel === f.vessel && c.etd === f.etd && c.from === f.from && c.to === f.to;
}

/** Card for a label of records written before voyage ids existed. */
export function legacyCard(label: string, times: number[]): VoyageCard {
    const ts = times.filter(Number.isFinite);
    return { id: label, name: label, first: ts.length ? Math.min(...ts) : 0, last: ts.length ? Math.max(...ts) : 0, legacy: true };
}

/** A report entry from a voyage's position report (no weather yet). */
export function entryFromReport(v: string, p: PositionReport, at: number): ReportEntry {
    const e: ReportEntry = { t: p.time, v, lat: round(p.lat, 6), lon: round(p.lon, 6), at };
    if (num(p.speedKn) && p.speedKn > 0) {
        e.kn = round(p.speedKn, 2);
    }
    return e;
}

/** True when the entry holds this report's position and speed. */
export function entryMatches(e: ReportEntry, p: PositionReport): boolean {
    const f = entryFromReport(e.v, p, 0);
    return e.t === f.t && e.lat === f.lat && e.lon === f.lon && e.kn === f.kn;
}

export interface ReportSync {
    /** Entries to write (new or changed reports, weather still to do) */
    put: ReportEntry[];
    /** Times of entries to delete */
    del: number[];
    /** Earliest report time added, changed or deleted (Infinity: none) */
    changedFrom: number;
}

/**
 * Brings the log's report entries of one voyage in step with its reports. `entries` = what the log
 * holds for the voyage; `before` = the reports as last synced (undefined: compare with the log, as on
 * opening — then `addMissing` decides whether reports missing in the log are added).
 */
export function syncReports(o: { voyage: string; entries: ReportEntry[]; reports: PositionReport[]; before?: PositionReport[]; addMissing: boolean; now: number }): ReportSync {
    const valid = (r: PositionReport[]) => r.filter(p => num(p.time) && num(p.lat) && num(p.lon));
    const reports = valid(o.reports);
    const byT = new Map(o.entries.map(e => [e.t, e]));
    const put: ReportEntry[] = [];
    const del: number[] = [];
    let changedFrom = Infinity;
    const mark = (t: number) => (changedFrom = Math.min(changedFrom, t));
    if (o.before) {
        const before = valid(o.before);
        const now = new Map(reports.map(p => [p.time, p]));
        for (const p of before) {
            if (!now.has(p.time) && byT.has(p.time)) {
                del.push(p.time);
                mark(p.time);
            } else if (!now.has(p.time)) {
                mark(p.time);
            }
        }
        const prev = new Map(before.map(p => [p.time, p]));
        for (const p of reports) {
            const old = prev.get(p.time);
            const e = byT.get(p.time);
            const changed = !old || old.lat !== p.lat || old.lon !== p.lon || (old.speedKn || undefined) !== (p.speedKn || undefined);
            if (changed && !(e && entryMatches(e, p))) {
                put.push(entryFromReport(o.voyage, p, o.now));
                mark(p.time);
            } else if (changed) {
                mark(p.time);
            }
        }
    } else {
        const times = new Set(reports.map(p => p.time));
        for (const e of o.entries) {
            if (!times.has(e.t)) {
                del.push(e.t);
                mark(e.t);
            }
        }
        for (const p of reports) {
            const e = byT.get(p.time);
            if (e ? !entryMatches(e, p) : o.addMissing) {
                put.push(entryFromReport(o.voyage, p, o.now));
                mark(p.time);
            }
        }
    }
    return { put, del, changedFrom };
}

/** True when a record's position (4 decimals, as stored) differs from `p`. */
export function movedFrom(r: Pick<LogRecord, 'lat' | 'lon'>, p: { lat: number; lon: number }): boolean {
    return Math.abs(r.lat - round(p.lat, 4)) > 1.5e-4 || Math.abs(r.lon - round(p.lon, 4)) > 1.5e-4;
}

/** Adds the new records whose (voyage, slot) is not there yet — first write wins. */
export function mergeRecords(existing: LogRecord[], incoming: LogRecord[]): { records: LogRecord[]; added: LogRecord[] } {
    const seen = new Set(existing.map(recordKey));
    const added: LogRecord[] = [];
    for (const r of incoming) {
        const k = recordKey(r);
        if (!seen.has(k)) {
            seen.add(k);
            added.push(r);
        }
    }
    return { records: added.length ? [...existing, ...added] : existing, added };
}

/** Records (or report entries) younger than `keepDays` (0 or less: all kept). */
export function prune<T extends { t: number }>(records: T[], now: number, keepDays: number): T[] {
    if (!(keepDays > 0)) {
        return records;
    }
    const cutoff = now - keepDays * DAY_MS;
    return records.filter(r => r.t >= cutoff);
}

// ------------------------------------------------------------------ building and checking records

const WIND_NUM = ['dir', 'ms', 'gustMs', 'rainMmH'] as const;
const WAVE_NUM = ['h', 'dir', 'period', 'swellH', 'swellDir', 'swellPeriod'] as const;

function compactWind(c: unknown): WindCell | undefined {
    if (!c || typeof c !== 'object') {
        return undefined;
    }
    const src = c as Record<string, unknown>;
    const out: WindCell = {};
    for (const k of WIND_NUM) {
        if (num(src[k])) {
            out[k] = round(src[k] as number, 2);
        }
    }
    if (src.snow === true) {
        out.snow = true;
    }
    if (src.thunder === true) {
        out.thunder = true;
    }
    return Object.keys(out).length ? out : undefined;
}

function compactWaves(c: unknown): WaveCell | undefined {
    if (!c || typeof c !== 'object') {
        return undefined;
    }
    const src = c as Record<string, unknown>;
    const out: WaveCell = {};
    for (const k of WAVE_NUM) {
        if (num(src[k])) {
            out[k] = round(src[k] as number, 2);
        }
    }
    return Object.keys(out).length ? out : undefined;
}

const plausibleK = (k: unknown): k is number => num(k) && k > 150 && k < 400;

const STATUSES: VoyageStatus[] = ['before departure', 'under way', 'in port', 'arrived'];

export interface RecordInput {
    t: number;
    voyage: string;
    lat: number;
    lon: number;
    status?: VoyageStatus;
    speedKn?: number;
    wind?: WindCell;
    waves?: WaveCell;
    airK?: number;
    seaK?: number;
    windModel: string;
    waveModel: string;
    loggedAt: number;
}

/** A compact record (numbers rounded, empty parts left out, `late` when back-filled). */
export function buildRecord(i: RecordInput): LogRecord {
    const r: LogRecord = { t: i.t, v: i.voyage, lat: round(i.lat, 4), lon: round(i.lon, 4), wm: i.windModel, vm: i.waveModel, at: i.loggedAt };
    if (i.status && STATUSES.includes(i.status)) {
        r.st = i.status;
    }
    if (num(i.speedKn)) {
        r.kn = round(i.speedKn, 1);
    }
    const w = compactWind(i.wind);
    if (w) {
        r.w = w;
    }
    const wv = compactWaves(i.waves);
    if (wv) {
        r.wv = wv;
    }
    if (plausibleK(i.airK)) {
        r.airK = round(i.airK, 2);
    }
    if (plausibleK(i.seaK)) {
        r.seaK = round(i.seaK, 2);
    }
    if (i.loggedAt - i.t > LATE_AFTER_MS) {
        r.late = true;
    }
    return r;
}

/** Records read back from storage: malformed ones dropped, unknown fields removed. Never throws. */
export function sanitizeRecords(raw: unknown): LogRecord[] {
    if (!Array.isArray(raw)) {
        return [];
    }
    const out: LogRecord[] = [];
    for (const x of raw) {
        try {
            if (!x || typeof x !== 'object') {
                continue;
            }
            const o = x as Record<string, unknown>;
            if (!num(o.t) || o.t % SLOT_MS !== 0 || typeof o.v !== 'string' || !o.v || !num(o.lat) || !num(o.lon)) {
                continue;
            }
            if (Math.abs(o.lat) > 90 || Math.abs(o.lon) > 540 || typeof o.wm !== 'string' || typeof o.vm !== 'string' || !num(o.at)) {
                continue;
            }
            const r: LogRecord = { t: o.t, v: o.v, lat: o.lat, lon: o.lon, wm: o.wm, vm: o.vm, at: o.at };
            if (STATUSES.includes(o.st as VoyageStatus)) {
                r.st = o.st as VoyageStatus;
            }
            if (num(o.kn)) {
                r.kn = o.kn;
            }
            const w = compactWind(o.w);
            if (w) {
                r.w = w;
            }
            const wv = compactWaves(o.wv);
            if (wv) {
                r.wv = wv;
            }
            if (plausibleK(o.airK)) {
                r.airK = o.airK;
            }
            if (plausibleK(o.seaK)) {
                r.seaK = o.seaK;
            }
            if (o.late === true) {
                r.late = true;
            }
            if (num(o.rc)) {
                r.rc = o.rc;
            }
            out.push(r);
        } catch {
            /* skip */
        }
    }
    return out;
}

/** Report entries read back from storage: malformed ones dropped, unknown fields removed. Never throws. */
export function sanitizeReportEntries(raw: unknown): ReportEntry[] {
    if (!Array.isArray(raw)) {
        return [];
    }
    const out: ReportEntry[] = [];
    for (const x of raw) {
        try {
            if (!x || typeof x !== 'object') {
                continue;
            }
            const o = x as Record<string, unknown>;
            if (!num(o.t) || typeof o.v !== 'string' || !o.v || !num(o.lat) || !num(o.lon) || Math.abs(o.lat) > 90 || Math.abs(o.lon) > 540 || !num(o.at)) {
                continue;
            }
            const e: ReportEntry = { t: o.t, v: o.v, lat: o.lat, lon: o.lon, at: o.at };
            if (num(o.kn) && o.kn > 0) {
                e.kn = o.kn;
            }
            const w = compactWind(o.w);
            if (w) {
                e.w = w;
            }
            const wv = compactWaves(o.wv);
            if (wv) {
                e.wv = wv;
            }
            if (plausibleK(o.airK)) {
                e.airK = o.airK;
            }
            if (plausibleK(o.seaK)) {
                e.seaK = o.seaK;
            }
            if (typeof o.wm === 'string' && o.wm) {
                e.wm = o.wm;
            }
            if (typeof o.vm === 'string' && o.vm) {
                e.vm = o.vm;
            }
            if (num(o.wxAt)) {
                e.wxAt = o.wxAt;
            }
            out.push(e);
        } catch {
            /* skip */
        }
    }
    return out;
}

/** Voyage cards read back from storage. Never throws. */
export function sanitizeCards(raw: unknown): VoyageCard[] {
    if (!Array.isArray(raw)) {
        return [];
    }
    const out: VoyageCard[] = [];
    const str = (v: unknown) => (typeof v === 'string' && v ? v.slice(0, 200) : undefined);
    for (const x of raw) {
        try {
            if (!x || typeof x !== 'object') {
                continue;
            }
            const o = x as Record<string, unknown>;
            if (typeof o.id !== 'string' || !o.id || typeof o.name !== 'string' || !num(o.first) || !num(o.last)) {
                continue;
            }
            const c: VoyageCard = { id: o.id, name: o.name.slice(0, 200), first: o.first, last: o.last };
            const vessel = str(o.vessel);
            if (vessel) {
                c.vessel = vessel;
            }
            if (num(o.etd)) {
                c.etd = o.etd;
            }
            const from = str(o.from);
            if (from) {
                c.from = from;
            }
            const to = str(o.to);
            if (to) {
                c.to = to;
            }
            if (o.legacy === true) {
                c.legacy = true;
            }
            if (num(o.rcFrom)) {
                c.rcFrom = o.rcFrom;
            }
            out.push(c);
        } catch {
            /* skip */
        }
    }
    return out;
}

/** Weather fields of a record or report entry (for building an entry from a record's weather). */
export type WxFields = Pick<LogRecord, 'w' | 'wv' | 'airK' | 'seaK'>;

/** True when an entry carries any weather value. */
export function hasWx(e: WxFields): boolean {
    return !!(e.w || e.wv || e.airK !== undefined || e.seaK !== undefined);
}
