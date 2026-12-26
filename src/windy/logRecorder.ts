/**
 * Background recorder of the voyage log (core/voyageLog.ts) while the plugin is open.
 *
 * Checks 2 s after the voyage, track, models or retention change, and every 5 minutes. A check
 * prunes old entries, then
 * 1. keeps the log's copy of the current voyage's position reports in step with the voyage (added,
 *    changed, deleted; on the first check after opening, reports missing in the log are added unless
 *    that voyage's log was cleared) and its voyage card up to date;
 * 2. reads the weather for report entries that have none yet (not for reports in the future);
 * 3. after a report change, recalculates the voyage's records after the earliest changed report
 *    time whose position no longer matches the track (position, status, speed, weather re-read; the
 *    weather is left empty when the loaded forecast does not span the slot) — records at or before
 *    that time are never touched;
 * 4. fills the due 3-hour slots oldest first: the ship's position on the current track (with
 *    position reports, as the ship marker) and the weather there.
 * Weather comes from one point forecast of the wind model and one of the wave model, loaded through
 * the same cache as the ship info bubble (`BUBBLE_GRID`), so answers already loaded for the bubble
 * cost nothing. Requests are sequential with 150 ms between real network requests; at most 6 items
 * that need work per check across steps 2–4 (≤ 12 requests). A failed request ends the check
 * quietly: that item is tried again at the next check.
 */
import { shipTemps } from '../core/shipInfo';
import { positionAt } from '../core/track';
import type { Track } from '../core/track';
import type { PositionReport, Voyage } from '../core/voyage';
import {
    buildRecord,
    cardFields,
    DAY_MS,
    lastSlotOf,
    legacyCard,
    mergeRecords,
    movedFrom,
    prune,
    pruneDays,
    sameCardFields,
    seriesCovers,
    slotsToLog,
    syncReports,
    voyageLabel,
} from '../core/voyageLog';
import type { LogKeepDays, LogRecord, ReportEntry, VoyageCard } from '../core/voyageLog';
import type { WaveCell, WindCell } from '../core/weather';
import { idbLogStore } from '../lib/logStore';
import type { LogStore } from '../lib/logStore';
import { BUBBLE_GRID } from './shipInfo';
import { cachedSst, isCached, loadSeries, wavesAt, windAt } from './weatherFetch';

export const CHECK_EVERY_MS = 5 * 60_000;
export const CHANGE_DEBOUNCE_MS = 2000;
/** Items that need work (a request or a write) per check */
export const MAX_SLOTS_PER_CHECK = 6;
/** Pause after a real network request, ms (as fetchWeather) */
const REQUEST_PAUSE_MS = 150;
/** Days asked for: the bubble's minimum, so its cached answers serve the log */
const LOG_DAYS = 3;
/** Sea temperature (one value per answer) is stored only for slots this close to now */
const SST_WITHIN_MS = 12 * 3600_000;

export interface LogInput {
    track: Track | null;
    /** Id of the current voyage (kept with the voyage, see lib/storage.ts) */
    voyageId: string;
    /** The current voyage (reports, card fields, label for adopting records written before ids) */
    voyage: Voyage | null;
    windModel: string;
    waveModel: string;
    keepDays: LogKeepDays;
}

/** What the Log tab shows: every record, report entry and card. */
export interface LogData {
    records: LogRecord[];
    reports: ReportEntry[];
    cards: VoyageCard[];
}

type Series = { ts?: ArrayLike<number> } & Record<string, ArrayLike<number | null> | undefined>;

export interface RecorderDeps {
    load: (model: string, lat: number, lon: number, days: number, grid: number) => Promise<{ series?: Series; error?: string; cached: boolean }>;
    sst: (model: string, lat: number, lon: number, days: number, grid: number) => number | undefined;
    /** True when an answer for this point is in the loader's cache (no request needed) */
    isCached: (model: string, lat: number, lon: number, days: number, grid: number) => boolean;
    now: () => number;
    sleep: (ms: number) => Promise<void>;
}

const defaultDeps: RecorderDeps = {
    load: loadSeries,
    sst: cachedSst,
    isCached,
    now: () => Date.now(),
    sleep: ms => new Promise(r => setTimeout(r, ms)),
};

const sameInput = (a: LogInput | null, b: LogInput) =>
    !!a &&
    a.track === b.track &&
    a.voyageId === b.voyageId &&
    a.voyage === b.voyage &&
    a.windModel === b.windModel &&
    a.waveModel === b.waveModel &&
    a.keepDays === b.keepDays;

interface Wx {
    wind?: WindCell;
    waves?: WaveCell;
    airK?: number;
    seaK?: number;
}

/** Weather at one place and time: 'fail' = a request failed (try again later); null = the loaded forecast does not span the time. */
type WxResult = { wx: Wx | null; requested: boolean } | 'fail';

const byT = <T extends { t: number; v: string }>(a: T, b: T) => a.t - b.t || a.v.localeCompare(b.v);

export class LogRecorder {
    private inp: LogInput | null = null;
    private mem: LogData | null = null;
    private loading: Promise<LogData> | null = null;
    private running = false;
    private again = false;
    private destroyed = false;
    private migrated = false;
    /** The current voyage's reports as last synced into the log (undefined after opening / another voyage) */
    private synced: { id: string; reports: PositionReport[] } | null = null;
    private debounce: ReturnType<typeof setTimeout> | undefined;
    private readonly interval: ReturnType<typeof setInterval>;
    private readonly listeners = new Set<() => void>();
    private readonly deps: RecorderDeps;

    constructor(
        private readonly store: LogStore = idbLogStore(),
        deps: Partial<RecorderDeps> = {},
    ) {
        this.deps = { ...defaultDeps, ...deps };
        this.interval = setInterval(() => void this.check(), CHECK_EVERY_MS);
    }

    /** New voyage / track / models / retention: checks again after a short quiet time. */
    update(inp: LogInput): void {
        if (this.destroyed || sameInput(this.inp, inp)) {
            return;
        }
        this.inp = inp;
        clearTimeout(this.debounce);
        this.debounce = setTimeout(() => void this.check(), CHANGE_DEBOUNCE_MS);
    }

    /** Records of one voyage id, or all, oldest first. */
    async records(voyage?: string): Promise<LogRecord[]> {
        const all = (await this.load()).records;
        return (voyage === undefined ? all : all.filter(r => r.v === voyage)).slice().sort(byT);
    }

    /** Report entries of one voyage id, or all, oldest first. */
    async reports(voyage?: string): Promise<ReportEntry[]> {
        const all = (await this.load()).reports;
        return (voyage === undefined ? all : all.filter(r => r.v === voyage)).slice().sort(byT);
    }

    /** Voyage cards. */
    async cards(): Promise<VoyageCard[]> {
        return (await this.load()).cards.slice();
    }

    /** Everything the Log tab shows. */
    async data(): Promise<LogData> {
        const m = await this.load();
        return { records: m.records.slice().sort(byT), reports: m.reports.slice().sort(byT), cards: m.cards.slice() };
    }

    /** Deletes everything. */
    async clear(): Promise<boolean> {
        const ok = await this.store.clear();
        if (ok) {
            this.mem = { records: [], reports: [], cards: [] };
            await this.markCleared();
            this.emit();
        }
        return ok;
    }

    /** Deletes the records, report entries and card of one voyage. */
    async clearVoyage(voyage: string): Promise<boolean> {
        const ok = await this.store.removeVoyage(voyage);
        if (ok) {
            const m = await this.load();
            this.mem = { records: m.records.filter(r => r.v !== voyage), reports: m.reports.filter(r => r.v !== voyage), cards: m.cards.filter(c => c.id !== voyage) };
            if (voyage === this.inp?.voyageId) {
                await this.markCleared();
            }
            this.emit();
        }
        return ok;
    }

    /** Called after anything in the log changed; returns the unsubscribe function. */
    onChange(cb: () => void): () => void {
        this.listeners.add(cb);
        return () => this.listeners.delete(cb);
    }

    destroy(): void {
        this.destroyed = true;
        clearTimeout(this.debounce);
        clearInterval(this.interval);
        this.listeners.clear();
        this.inp = null;
    }

    /** The current voyage's log was cleared: its existing reports are not added back on the next opening. */
    private async markCleared(): Promise<void> {
        const id = this.inp?.voyageId;
        if (id) {
            await this.store.setCleared(id, this.deps.now());
        }
    }

    private emit(): void {
        this.listeners.forEach(cb => {
            try {
                cb();
            } catch {
                /* a listener's problem */
            }
        });
    }

    private load(): Promise<LogData> {
        if (this.mem) {
            return Promise.resolve(this.mem);
        }
        if (!this.loading) {
            this.loading = Promise.all([this.store.all(), this.store.reports(), this.store.cards()]).then(([records, reports, cards]) => {
                this.mem = this.mem ?? { records, reports, cards };
                this.loading = null;
                return this.mem;
            });
        }
        return this.loading;
    }

    /** One check; resolves to the number of 3-hour records written. Never rejects. */
    async check(): Promise<number> {
        if (this.destroyed) {
            return 0;
        }
        if (this.running) {
            this.again = true;
            return 0;
        }
        this.running = true;
        let written = 0;
        try {
            written = await this.run();
        } catch {
            /* stop quietly; the next check tries again */
        } finally {
            this.running = false;
        }
        if (this.again && !this.destroyed) {
            this.again = false;
            clearTimeout(this.debounce);
            this.debounce = setTimeout(() => void this.check(), CHANGE_DEBOUNCE_MS);
        }
        return written;
    }

    private get m(): LogData {
        return this.mem ?? { records: [], reports: [], cards: [] };
    }

    private card(id: string): VoyageCard | undefined {
        return this.m.cards.find(c => c.id === id);
    }

    private async saveCard(c: VoyageCard): Promise<boolean> {
        if (!(await this.store.putCards([c]))) {
            return false;
        }
        const m = this.m;
        this.mem = { ...m, cards: [...m.cards.filter(x => x.id !== c.id), c] };
        return true;
    }

    /** The current voyage's card, created or brought up to date (when it has something in the log, or `force`). */
    private async touchCard(inp: LogInput, now: number, force = false, patch: Partial<VoyageCard> = {}): Promise<VoyageCard | undefined> {
        const id = inp.voyageId;
        const old = this.card(id);
        const has = force || !!old || this.m.records.some(r => r.v === id) || this.m.reports.some(r => r.v === id);
        if (!has || !inp.voyage) {
            return old;
        }
        const f = cardFields(inp.voyage);
        const keys = Object.keys(patch) as Array<keyof VoyageCard>;
        if (old && sameCardFields(old, f) && keys.every(k => old[k] === patch[k]) && !force) {
            return old;
        }
        const c: VoyageCard = { id, ...f, first: old?.first ?? now, last: now };
        if (old?.rcFrom !== undefined) {
            c.rcFrom = old.rcFrom;
        }
        Object.assign(c, patch);
        if (c.rcFrom === undefined) {
            delete c.rcFrom;
        }
        return (await this.saveCard(c)) ? c : old;
    }

    private async run(): Promise<number> {
        const inp = this.inp;
        if (!inp) {
            return 0;
        }
        const now = this.deps.now();
        await this.load();
        await this.pruneOld(now, inp.keepDays);
        if (!inp.voyageId) {
            return 0;
        }
        if (!this.migrated) {
            this.migrated = await this.migrate(inp, now);
        }
        if (inp.keepDays === 0 || !inp.voyage) {
            return 0;
        }
        await this.syncReports(inp, now);

        const budget = { worked: 0 };
        const track = inp.track && inp.track.end > inp.track.start ? inp.track : null;
        const written = track ? await this.logSlots(inp, track, now, budget) : 0;
        if (await this.reportWeather(inp, now, budget)) {
            if (track) {
                await this.recalc(inp, track, now, budget);
            }
        }
        return written;
    }

    /**
     * True when the next item must wait for the next check: the check's budget is used up and its
     * weather is not in the cache already (cached answers cost no request), or the input changed.
     */
    private mustWait(inp: LogInput, budget: { worked: number }, lat: number, lon: number): boolean {
        if (this.destroyed || this.inp !== inp) {
            return true;
        }
        if (budget.worked < MAX_SLOTS_PER_CHECK) {
            return false;
        }
        const c = (m: string) => this.deps.isCached(m, lat, lon, LOG_DAYS, BUBBLE_GRID);
        return !(c(inp.windModel) && c(inp.waveModel));
    }

    /** New 3-hour slots on the track as it runs now; resolves to the number written. */
    private async logSlots(inp: LogInput, track: Track, now: number, budget: { worked: number }): Promise<number> {
        const stop = () => budget.worked >= MAX_SLOTS_PER_CHECK || this.destroyed || this.inp !== inp;
        const due = slotsToLog({ now, lastSlot: lastSlotOf(this.m.records, inp.voyageId), from: track.start, to: track.end });
        let written = 0;
        for (const t of due) {
            if (stop()) {
                break;
            }
            const pos = positionAt(track, t);
            const res = await this.weather(inp, t, pos.lat, pos.lon, now);
            if (res === 'fail') {
                break; // failed: not written, tried again at the next check
            }
            if (res.requested) {
                budget.worked++;
            }
            if (this.destroyed || this.inp !== inp) {
                break;
            }
            if (!res.wx) {
                continue; // the loaded forecast does not reach this slot
            }
            const rec = buildRecord({
                t,
                voyage: inp.voyageId,
                lat: pos.lat,
                lon: pos.lon,
                status: pos.status,
                speedKn: pos.speedKn,
                ...res.wx,
                windModel: inp.windModel,
                waveModel: inp.waveModel,
                loggedAt: this.deps.now(),
            });
            if (!(await this.store.add([rec]))) {
                break; // storage unavailable: nothing to do
            }
            if (!res.requested) {
                budget.worked++;
            }
            const m = this.m;
            this.mem = { ...m, records: mergeRecords(m.records, [rec]).records };
            written++;
            await this.touchCard(inp, now, true);
            this.emit();
        }
        return written;
    }

    /** Weather for the current voyage's report entries that have none yet (not for times in the future); false when interrupted. */
    private async reportWeather(inp: LogInput, now: number, budget: { worked: number }): Promise<boolean> {
        for (const e of this.m.reports.filter(r => r.v === inp.voyageId && r.wxAt === undefined && r.t <= now).sort(byT)) {
            if (this.mustWait(inp, budget, e.lat, e.lon)) {
                return false;
            }
            const res = await this.weather(inp, e.t, e.lat, e.lon, now);
            if (res === 'fail' || this.destroyed || this.inp !== inp) {
                return false;
            }
            if (res.requested) {
                budget.worked++;
            }
            const done: ReportEntry = { t: e.t, v: e.v, lat: e.lat, lon: e.lon, at: e.at, wxAt: this.deps.now() };
            if (e.kn !== undefined) {
                done.kn = e.kn;
            }
            if (res.wx) {
                const r = buildRecord({ t: e.t, voyage: e.v, lat: e.lat, lon: e.lon, ...res.wx, windModel: inp.windModel, waveModel: inp.waveModel, loggedAt: 0 });
                Object.assign(done, { w: r.w, wv: r.wv, airK: r.airK, seaK: r.seaK, wm: inp.windModel, vm: inp.waveModel });
                for (const k of ['w', 'wv', 'airK', 'seaK'] as const) {
                    if (done[k] === undefined) {
                        delete done[k];
                    }
                }
            }
            if (!(await this.store.putReports([done], []))) {
                return false;
            }
            const m = this.m;
            this.mem = { ...m, reports: [...m.reports.filter(x => !(x.v === e.v && x.t === e.t)), done] };
            this.emit();
        }
        return true;
    }

    /**
     * After a report change: the voyage's records after the earliest changed report time whose
     * position, status or speed no longer match the track are rewritten (marked `rc`). Records at or
     * before that time are never touched.
     */
    private async recalc(inp: LogInput, track: Track, now: number, budget: { worked: number }): Promise<void> {
        // records after a changed report: recalculated from the track as it runs now
        const card = this.card(inp.voyageId);
        if (card?.rcFrom !== undefined) {
            const from = card.rcFrom;
            let finished = true;
            for (const r of this.m.records.filter(x => x.v === inp.voyageId && x.t > from).sort(byT)) {
                const pos = positionAt(track, r.t);
                if (this.mustWait(inp, budget, pos.lat, pos.lon)) {
                    finished = false;
                    break;
                }
                const moved = movedFrom(r, pos);
                const kn = Number.isFinite(pos.speedKn) ? Math.round(pos.speedKn * 10) / 10 : undefined;
                if (!moved && r.st === pos.status && r.kn === kn) {
                    continue;
                }
                let next: LogRecord;
                if (!moved) {
                    // same place (e.g. a new speed from that time): status and speed only, the weather stays
                    next = { ...r, rc: this.deps.now() };
                    if (pos.status) {
                        next.st = pos.status;
                    }
                    if (kn === undefined) {
                        delete next.kn;
                    } else {
                        next.kn = kn;
                    }
                } else {
                    const res = await this.weather(inp, r.t, pos.lat, pos.lon, now);
                    if (res === 'fail' || this.destroyed || this.inp !== inp) {
                        finished = false;
                        break;
                    }
                    next = buildRecord({
                        t: r.t,
                        voyage: r.v,
                        lat: pos.lat,
                        lon: pos.lon,
                        status: pos.status,
                        speedKn: pos.speedKn,
                        ...(res.wx ?? {}),
                        windModel: inp.windModel,
                        waveModel: inp.waveModel,
                        loggedAt: r.at,
                    });
                    next.rc = this.deps.now();
                    if (res.requested) {
                        budget.worked++;
                    }
                }
                if (r.late) {
                    next.late = true;
                } else {
                    delete next.late;
                }
                if (!(await this.store.put([next]))) {
                    finished = false;
                    break;
                }
                const m = this.m;
                this.mem = { ...m, records: m.records.map(x => (x.v === r.v && x.t === r.t ? next : x)) };
                this.emit();
            }
            if (finished && this.inp === inp) {
                await this.touchCard(inp, now, false, { rcFrom: undefined });
            }
        }
    }


    /**
     * Weather at one place and time from the wind and the wave model (sea temperature only within
     * 12 h of now). Sequential, 150 ms after each real request.
     */
    private async weather(inp: LogInput, t: number, lat: number, lon: number, now: number): Promise<WxResult> {
        let requested = false;
        const get = async (model: string) => {
            const r = await this.deps.load(model, lat, lon, LOG_DAYS, BUBBLE_GRID);
            if (!r.cached) {
                requested = true;
                await this.deps.sleep(REQUEST_PAUSE_MS);
            }
            return r;
        };
        const wind = await get(inp.windModel);
        if (!wind.series && wind.error !== 'no data') {
            return 'fail';
        }
        const wave = await get(inp.waveModel);
        if (!wave.series && wave.error !== 'no data') {
            return 'fail';
        }
        const windS = wind.series && seriesCovers(wind.series.ts, t) ? wind.series : undefined;
        const waveS = wave.series && seriesCovers(wave.series.ts, t) ? wave.series : undefined;
        if (!windS && !waveS) {
            return { wx: null, requested };
        }
        const nearNow = Math.abs(now - t) <= SST_WITHIN_MS;
        const sst = (model: string) => (nearNow ? this.deps.sst(model, lat, lon, LOG_DAYS, BUBBLE_GRID) : undefined);
        const temps = shipTemps(
            [
                { series: windS, sst: sst(inp.windModel) },
                { series: waveS, sst: sst(inp.waveModel) },
            ],
            t,
        );
        return {
            wx: {
                wind: windS ? windAt(windS, t) : undefined,
                waves: waveS ? wavesAt(waveS, t) : undefined,
                airK: temps.airK,
                seaK: nearNow ? temps.seaK : undefined,
            },
            requested,
        };
    }

    /**
     * Records written before voyage ids existed carry the voyage label: those of the current voyage's
     * label are moved to its id, every other label gets a card of its own. Nothing is dropped.
     */
    private async migrate(inp: LogInput, now: number): Promise<boolean> {
        const m = this.m;
        const known = new Set(m.cards.map(c => c.id));
        const orphans = new Map<string, number[]>();
        for (const e of [...m.records, ...m.reports]) {
            if (!known.has(e.v)) {
                const ts = orphans.get(e.v);
                if (ts) {
                    ts.push(e.t);
                } else {
                    orphans.set(e.v, [e.t]);
                }
            }
        }
        if (!orphans.size) {
            return true;
        }
        const label = inp.voyage ? voyageLabel(inp.voyage) : '';
        const cards: VoyageCard[] = [];
        let ok = true;
        for (const [v, ts] of orphans) {
            if (v === inp.voyageId) {
                continue; // the current voyage's own entries: its card follows below
            }
            if (label && v === label && inp.voyage) {
                if (!(await this.store.rekey(v, inp.voyageId))) {
                    ok = false;
                    continue;
                }
                const cur = this.m;
                const taken = new Set(cur.records.filter(r => r.v === inp.voyageId).map(r => r.t));
                const takenRep = new Set(cur.reports.filter(r => r.v === inp.voyageId).map(r => r.t));
                this.mem = {
                    ...cur,
                    records: cur.records.filter(r => !(r.v === v && taken.has(r.t))).map(r => (r.v === v ? { ...r, v: inp.voyageId } : r)),
                    reports: cur.reports.filter(r => !(r.v === v && takenRep.has(r.t))).map(r => (r.v === v ? { ...r, v: inp.voyageId } : r)),
                };
                continue;
            }
            cards.push(legacyCard(v, ts));
        }
        if (cards.length) {
            if (await this.store.putCards(cards)) {
                const cur = this.m;
                this.mem = { ...cur, cards: [...cur.cards, ...cards] };
            } else {
                ok = false;
            }
        }
        await this.touchCard(inp, now);
        this.emit();
        return ok;
    }

    /** The log's copy of the current voyage's position reports follows the voyage. */
    private async syncReports(inp: LogInput, now: number): Promise<void> {
        const voyage = inp.voyage!;
        const id = inp.voyageId;
        const before = this.synced?.id === id ? this.synced.reports : undefined;
        if (before === voyage.reports) {
            await this.touchCard(inp, now);
            return;
        }
        const addMissing = before ? true : (await this.store.getCleared(id)) === undefined;
        const res = syncReports({ voyage: id, entries: this.m.reports.filter(r => r.v === id), reports: voyage.reports, before, addMissing, now });
        if (res.put.length || res.del.length) {
            if (!(await this.store.putReports(res.put, res.del.map(t => ({ v: id, t }))))) {
                return; // tried again at the next check
            }
            const m = this.m;
            const gone = new Set([...res.del, ...res.put.map(e => e.t)]);
            this.mem = { ...m, reports: [...m.reports.filter(r => !(r.v === id && gone.has(r.t))), ...res.put] };
            this.emit();
        }
        if (Number.isFinite(res.changedFrom)) {
            const old = this.card(id)?.rcFrom;
            const rcFrom = old === undefined ? res.changedFrom : Math.min(old, res.changedFrom);
            const hasRecordsAfter = this.m.records.some(r => r.v === id && r.t > rcFrom);
            const c = await this.touchCard(inp, now, res.put.length > 0 || hasRecordsAfter, hasRecordsAfter ? { rcFrom } : {});
            if (hasRecordsAfter && c?.rcFrom === undefined) {
                return; // card not written: the change is seen again at the next check
            }
        } else {
            await this.touchCard(inp, now);
        }
        this.synced = { id, reports: voyage.reports };
    }

    /** Drops entries older than the retention (the last non-zero setting while the log is off) and cards with nothing left. */
    private async pruneOld(now: number, keepDays: LogKeepDays): Promise<void> {
        let last: number | undefined;
        if (keepDays > 0) {
            last = keepDays;
            if ((await this.store.getKeep()) !== keepDays) {
                await this.store.setKeep(keepDays);
            }
        } else {
            last = await this.store.getKeep();
        }
        const days = pruneDays(keepDays, last);
        const m = this.m;
        const records = prune(m.records, now, days);
        const reports = prune(m.reports, now, days);
        let changed = false;
        if (records.length < m.records.length || reports.length < m.reports.length) {
            if (!(await this.store.pruneBefore(now - days * DAY_MS))) {
                return;
            }
            this.mem = { ...m, records, reports };
            changed = true;
        }
        const used = new Set([...records.map(r => r.v), ...reports.map(r => r.v)]);
        const empty = this.m.cards.filter(c => !used.has(c.id)).map(c => c.id);
        if (empty.length && (await this.store.deleteCards(empty))) {
            this.mem = { ...this.m, cards: this.m.cards.filter(c => used.has(c.id)) };
            changed = true;
        }
        if (changed) {
            this.emit();
        }
    }
}
