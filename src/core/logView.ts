/**
 * Voyage log on screen and in the report: the table rows (records and position reports of the log
 * in time order, grouped by voyage when all voyages are shown), the `Show` list, cell texts in the
 * Weather table's units (kn, m, s, °C), and what a selected record puts on the map. Pure logic.
 */
import { kToDeg, rainCell } from './shipInfo';
import type { RainCell, ShipWx } from './shipInfo';
import { rhumbInverse } from './geo';
import type { ShipPosition } from './track';
import { recordKey, reportKey } from './voyageLog';
import type { LogRecord, ReportEntry, VoyageCard, WxFields } from './voyageLog';
import { beaufort, compass16, msToKn } from './weather';
import type { WaveCell, WindCell } from './weather';

export type LogRow =
    /** Voyage heading (all voyages shown) */
    | { kind: 'head'; key: string; voyage: string; name: string; count: number }
    /** A logged 3-hourly record; `course` from the neighbouring entries of the same voyage */
    | { kind: 'rec'; key: string; t: number; rec: LogRecord; course: number }
    /** A position report kept in the log */
    | { kind: 'report'; key: string; t: number; rep: ReportEntry; course: number };

type Entry = { kind: 'rec'; t: number; e: LogRecord } | { kind: 'report'; t: number; e: ReportEntry };

/** Course at each entry: rhumb line from the previous to the next entry of the same voyage (0 when alone). */
function courses(list: Array<{ lat: number; lon: number }>): number[] {
    return list.map((r, i) => {
        const a = list[i - 1] ?? r;
        const b = list[i + 1] ?? r;
        if (a === b || (a.lat === b.lat && a.lon === b.lon)) {
            return 0;
        }
        try {
            const c = rhumbInverse(a, b).course;
            return Number.isFinite(c) ? c : 0;
        } catch {
            return 0;
        }
    });
}

/** Name of a voyage from its card ("Voyage" when it has none). */
export function voyageName(cards: VoyageCard[], id: string): string {
    return cards.find(c => c.id === id)?.name || 'Voyage';
}

/**
 * Table rows, oldest first. `voyage` = the voyage id shown, or null for every voyage, each under a
 * heading (voyages ordered by their first entry). Records and the voyage's position reports in time
 * order; a report at the same time as a record comes after it.
 */
export function logRows(records: LogRecord[], reports: ReportEntry[], voyage: string | null, cards: VoyageCard[] = []): LogRow[] {
    const all = voyage === null;
    const groups = new Map<string, Entry[]>();
    const push = (v: string, x: Entry) => {
        const g = groups.get(v);
        if (g) {
            g.push(x);
        } else {
            groups.set(v, [x]);
        }
    };
    for (const r of records) {
        if (all || r.v === voyage) {
            push(r.v, { kind: 'rec', t: r.t, e: r });
        }
    }
    for (const r of reports) {
        if (all || r.v === voyage) {
            push(r.v, { kind: 'report', t: r.t, e: r });
        }
    }
    for (const g of groups.values()) {
        g.sort((a, b) => a.t - b.t || (a.kind === 'rec' ? -1 : 0) - (b.kind === 'rec' ? -1 : 0));
    }
    const order = [...groups.keys()].sort((a, b) => groups.get(a)![0].t - groups.get(b)![0].t || a.localeCompare(b));
    const out: LogRow[] = [];
    for (const v of order) {
        const g = groups.get(v)!;
        const cs = courses(g.map(x => x.e));
        if (all) {
            out.push({ kind: 'head', key: `head|${v}`, voyage: v, name: voyageName(cards, v), count: g.filter(x => x.kind === 'rec').length });
        }
        g.forEach((x, i) => {
            out.push(x.kind === 'rec' ? { kind: 'rec', key: recordKey(x.e), t: x.t, rec: x.e, course: cs[i] } : { kind: 'report', key: reportKey(x.e), t: x.t, rep: x.e, course: cs[i] });
        });
    }
    return out;
}

/** Records and report entries that "Clear log" removes: of one voyage, or all (null). */
export function clearCount(records: LogRecord[], reports: ReportEntry[], voyage: string | null): number {
    const n = (l: Array<{ v: string }>) => (voyage === null ? l.length : l.filter(r => r.v === voyage).length);
    return n(records) + n(reports);
}

export interface ShowOption {
    /** 'voyage' (the current one), a past voyage's id, or 'all' */
    value: string;
    label: string;
}

const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/**
 * The `Show` list: "This voyage", each past voyage that still has entries (most recent first; the
 * departure date added when two names are equal), "All voyages".
 */
export function showOptions(cards: VoyageCard[], records: LogRecord[], reports: ReportEntry[], current: string): ShowOption[] {
    const lastT = new Map<string, number>();
    for (const e of [...records, ...reports]) {
        if (e.v !== current) {
            lastT.set(e.v, Math.max(lastT.get(e.v) ?? -Infinity, e.t));
        }
    }
    const firstT = (id: string) => Math.min(...[...records, ...reports].filter(e => e.v === id).map(e => e.t));
    const past = [...lastT.keys()].sort((a, b) => lastT.get(b)! - lastT.get(a)! || a.localeCompare(b));
    const names = past.map(id => voyageName(cards, id));
    const count = new Map<string, number>();
    names.forEach(n => count.set(n, (count.get(n) ?? 0) + 1));
    const curName = cards.find(c => c.id === current)?.name;
    const opts: ShowOption[] = past.map((id, i) => {
        const n = names[i];
        const dup = (count.get(n) ?? 0) > 1 || n === curName;
        const etd = cards.find(c => c.id === id)?.etd;
        return { value: id, label: dup ? `${n} · ${day(etd ?? firstT(id))}` : n };
    });
    return [{ value: 'voyage', label: 'This voyage' }, ...opts, { value: 'all', label: 'All voyages' }];
}

// ------------------------------------------------------------------ cell texts

const f0 = (v: number) => String(Math.round(v));
const dirTxt = (d: number | undefined) => (d === undefined ? '' : compass16(d));
const join = (...p: string[]) => p.filter(Boolean).join(' ');

/** "NE 19 kn F5" (as the Weather table); "—" without a speed. */
export function windText(w: WindCell | undefined): string {
    if (!w || w.ms === undefined) {
        return '—';
    }
    return join(dirTxt(w.dir), `${f0(msToKn(w.ms))} kn`, `F${beaufort(w.ms)}`);
}

/** "2.1 m ENE 8 s" (as the Weather table). */
export function waveText(w: WaveCell | undefined): string {
    if (!w || w.h === undefined) {
        return '—';
    }
    return join(`${w.h.toFixed(1)} m`, dirTxt(w.dir), w.period === undefined ? '' : `${f0(w.period)} s`);
}

/** Primary swell: height and period, "1.6 m 11 s". */
export function swellText(w: WaveCell | undefined): string {
    if (!w || w.swellH === undefined) {
        return '—';
    }
    return join(`${w.swellH.toFixed(1)} m`, w.swellPeriod === undefined ? '' : `${f0(w.swellPeriod)} s`);
}

/** Air / sea in whole °C: "28° / 29°", a missing one "—"; "—" when both are missing. */
export function tempText(airK: number | undefined, seaK: number | undefined): string {
    const a = kToDeg(airK);
    const s = kToDeg(seaK);
    if (a === undefined && s === undefined) {
        return '—';
    }
    const t = (v: number | undefined) => (v === undefined ? '—' : `${v}°`);
    return `${t(a)} / ${t(s)}`;
}

/** Rain cell as in the Weather table. */
export function rainOf(w: WindCell | undefined): RainCell {
    return rainCell(w?.rainMmH, !!w?.snow, !!w?.thunder);
}

/** "Position report" plus the new speed when the report set one. */
export function reportText(speedKn: number | undefined): string {
    return speedKn ? `Position report · new speed ${speedKn} kn` : 'Position report';
}

/** Title of a record rewritten after a position report. */
export const RECALC_TITLE = 'Recalculated after a position report';

// ------------------------------------------------------------------ the selected record on the map

/** The logged weather in the ship info block's terms. */
export function recordWx(r: WxFields): ShipWx {
    const w = r.w ?? {};
    const v = r.wv ?? {};
    const out: ShipWx = {
        windMs: w.ms,
        gustMs: w.gustMs,
        windDir: w.dir,
        rainMmH: w.rainMmH,
        waveH: v.h,
        waveDir: v.dir,
        wavePeriod: v.period,
        swellH: v.swellH,
        swellDir: v.swellDir,
        swellPeriod: v.swellPeriod,
        airK: r.airK,
        seaK: r.seaK,
    };
    if (w.snow) {
        out.snow = true;
    }
    if (w.thunder) {
        out.thunder = true;
    }
    return out;
}

/** The ship marker at a logged record or position report. */
export function recordShip(r: Pick<LogRecord, 'lat' | 'lon' | 'kn' | 'st'>, course: number): ShipPosition {
    return {
        lat: r.lat,
        lon: r.lon,
        course,
        speedKn: r.kn ?? 0,
        status: r.st ?? 'under way',
        legIndex: 0,
        nextWaypoint: 0,
        distRunNm: 0,
        distToGoNm: 0,
        actual: true,
    };
}

/** First and last entry time, undefined when empty. */
export function logPeriod(records: Array<{ t: number }>): { from: number; to: number } | undefined {
    if (!records.length) {
        return undefined;
    }
    let from = Infinity;
    let to = -Infinity;
    for (const r of records) {
        from = Math.min(from, r.t);
        to = Math.max(to, r.t);
    }
    return { from, to };
}

/** Models used, e.g. ["ECMWF (wind), ecmwfWaves (waves)"], one entry per pair, in order of first use. */
export function logModels(records: Array<{ t: number; wm?: string; vm?: string }>): string[] {
    const seen = new Set<string>();
    for (const r of [...records].sort((a, b) => a.t - b.t)) {
        if (r.wm && r.vm) {
            seen.add(`${r.wm.toUpperCase()} (wind), ${r.vm} (waves)`);
        }
    }
    return [...seen];
}
