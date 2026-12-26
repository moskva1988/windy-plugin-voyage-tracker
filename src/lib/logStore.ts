/**
 * Voyage log storage (core/voyageLog.ts) in IndexedDB — stores `records` (3-hourly), `reports`
 * (position reports), `voyages` (voyage cards) and `meta` — one database per build channel (named after
 * the localStorage key, so release and DEV builds never share it). Kept apart from localStorage,
 * which Windy clears on logout.
 *
 * Never throws and never rejects: without IndexedDB (blocked, private mode, quota) reads resolve to
 * empty / undefined and writes to false, and the recorder simply does nothing.
 */
import { sanitizeCards, sanitizeRecords, sanitizeReportEntries } from '../core/voyageLog';
import type { LogRecord, ReportEntry, VoyageCard } from '../core/voyageLog';

import { STORAGE_KEY } from './channel';

export interface LogStore {
    /** Every record (sanitized) */
    all(): Promise<LogRecord[]>;
    /** Adds records; one already stored for the same (voyage, slot) is kept (first write wins). */
    add(records: LogRecord[]): Promise<boolean>;
    /** Writes records over the stored ones of the same (voyage, slot) — only for recalculation after a report. */
    put(records: LogRecord[]): Promise<boolean>;
    /** Every report entry (sanitized) */
    reports(): Promise<ReportEntry[]>;
    /** Writes report entries (replacing the same voyage and time) and deletes others, in one transaction. */
    putReports(put: ReportEntry[], del: Array<Pick<ReportEntry, 'v' | 't'>>): Promise<boolean>;
    /** Every voyage card (sanitized) */
    cards(): Promise<VoyageCard[]>;
    putCards(cards: VoyageCard[]): Promise<boolean>;
    deleteCards(ids: string[]): Promise<boolean>;
    /** Moves the records and report entries of voyage `from` to voyage `to` (kept where `to` has one). */
    rekey(from: string, to: string): Promise<boolean>;
    /** Deletes records and report entries with a time before `t`. */
    pruneBefore(t: number): Promise<boolean>;
    /** Deletes every record, report entry and card. */
    clear(): Promise<boolean>;
    /** Deletes the records, report entries and card of one voyage. */
    removeVoyage(voyage: string): Promise<boolean>;
    /** Last non-zero retention setting seen, days */
    getKeep(): Promise<number | undefined>;
    setKeep(days: number): Promise<boolean>;
    /** When the log of a voyage was last cleared while it was current (its reports are then not added back on opening) */
    getCleared(voyage: string): Promise<number | undefined>;
    setCleared(voyage: string, t: number): Promise<boolean>;
}

/** IndexedDB database of this build: `windy-plugin-voyage-tracker/v1:log` for the release */
export const LOG_DB_NAME = `${STORAGE_KEY}:log`;
const DB_VERSION = 2;
const RECORDS = 'records';
const REPORTS = 'reports';
const VOYAGES = 'voyages';
const META = 'meta';
const ALL = [RECORDS, REPORTS, VOYAGES];
const OPEN_TIMEOUT_MS = 5000;

let dbPromise: Promise<IDBDatabase | null> | null = null;

function openDb(): Promise<IDBDatabase | null> {
    if (dbPromise) {
        return dbPromise;
    }
    dbPromise = new Promise<IDBDatabase | null>(resolve => {
        let done = false;
        const finish = (db: IDBDatabase | null) => {
            if (!done) {
                done = true;
                clearTimeout(timer);
                resolve(db);
            }
        };
        const timer = setTimeout(() => finish(null), OPEN_TIMEOUT_MS);
        try {
            if (typeof indexedDB === 'undefined' || !indexedDB) {
                finish(null);
                return;
            }
            const req = indexedDB.open(LOG_DB_NAME, DB_VERSION);
            req.onupgradeneeded = () => {
                const db = req.result;
                if (!db.objectStoreNames.contains(RECORDS)) {
                    const st = db.createObjectStore(RECORDS, { keyPath: ['v', 't'] });
                    st.createIndex('t', 't');
                }
                if (!db.objectStoreNames.contains(META)) {
                    db.createObjectStore(META);
                }
                // version 2: position reports and voyage cards
                if (!db.objectStoreNames.contains(REPORTS)) {
                    const st = db.createObjectStore(REPORTS, { keyPath: ['v', 't'] });
                    st.createIndex('t', 't');
                }
                if (!db.objectStoreNames.contains(VOYAGES)) {
                    db.createObjectStore(VOYAGES, { keyPath: 'id' });
                }
            };
            req.onsuccess = () => {
                const db = req.result;
                // another tab upgrading or deleting: let it, reopen next time
                db.onversionchange = () => {
                    db.close();
                    dbPromise = null;
                };
                db.onclose = () => {
                    dbPromise = null;
                };
                if (done) {
                    db.close();
                    return;
                }
                finish(db);
            };
            req.onerror = () => finish(null);
            req.onblocked = () => finish(null);
        } catch {
            finish(null);
        }
    }).then(db => {
        if (!db) {
            dbPromise = null; // try again at the next call
        }
        return db;
    });
    return dbPromise;
}

/** Runs `fill` in one transaction; resolves true on commit, `fallback` on any failure. */
async function tx<T>(mode: IDBTransactionMode, stores: string[], fill: (t: IDBTransaction) => () => T, fallback: T): Promise<T> {
    const db = await openDb();
    if (!db) {
        return fallback;
    }
    return new Promise<T>(resolve => {
        try {
            const t = db.transaction(stores, mode);
            const result = fill(t);
            t.oncomplete = () => {
                try {
                    resolve(result());
                } catch {
                    resolve(fallback);
                }
            };
            t.onerror = () => resolve(fallback);
            t.onabort = () => resolve(fallback);
        } catch {
            resolve(fallback);
        }
    });
}

/** Keeps the transaction alive when an add() meets an existing key (first write wins). */
const keepFirst = (req: IDBRequest) => {
    req.onerror = e => {
        e.preventDefault();
        e.stopPropagation();
    };
};

const voyageRange = (v: string) => IDBKeyRange.bound([v, -Infinity], [v, Infinity]);

function deleteBefore(t: IDBTransaction, store: string, before: number) {
    const req = t.objectStore(store).index('t').openCursor(IDBKeyRange.upperBound(before, true));
    req.onsuccess = () => {
        const c = req.result;
        if (c) {
            c.delete();
            c.continue();
        }
    };
}

/** The IndexedDB store of this build. */
export function idbLogStore(): LogStore {
    const getAll = <T>(store: string, clean: (raw: unknown) => T[]) =>
        tx<T[]>(
            'readonly',
            [store],
            t => {
                const req = t.objectStore(store).getAll();
                return () => clean(req.result);
            },
            [],
        );
    const write = (stores: string[], fill: (t: IDBTransaction) => void) =>
        tx(
            'readwrite',
            stores,
            t => {
                fill(t);
                return () => true;
            },
            false,
        );
    return {
        all: () => getAll(RECORDS, sanitizeRecords),
        add: records =>
            write([RECORDS], t => {
                const st = t.objectStore(RECORDS);
                for (const r of records) {
                    keepFirst(st.add(r));
                }
            }),
        put: records =>
            write([RECORDS], t => {
                const st = t.objectStore(RECORDS);
                for (const r of records) {
                    st.put(r);
                }
            }),
        reports: () => getAll(REPORTS, sanitizeReportEntries),
        putReports: (put, del) =>
            write([REPORTS], t => {
                const st = t.objectStore(REPORTS);
                for (const k of del) {
                    st.delete([k.v, k.t]);
                }
                for (const e of put) {
                    st.put(e);
                }
            }),
        cards: () => getAll(VOYAGES, sanitizeCards),
        putCards: cards =>
            write([VOYAGES], t => {
                const st = t.objectStore(VOYAGES);
                for (const c of cards) {
                    st.put(c);
                }
            }),
        deleteCards: ids =>
            write([VOYAGES], t => {
                const st = t.objectStore(VOYAGES);
                for (const id of ids) {
                    st.delete(id);
                }
            }),
        rekey: (from, to) =>
            write([RECORDS, REPORTS], t => {
                for (const name of [RECORDS, REPORTS]) {
                    const st = t.objectStore(name);
                    const req = st.getAll(voyageRange(from));
                    req.onsuccess = () => {
                        const rows = (req.result ?? []) as Array<{ v: string }>;
                        st.delete(voyageRange(from));
                        for (const r of rows) {
                            keepFirst(st.add({ ...r, v: to }));
                        }
                    };
                }
            }),
        pruneBefore: before =>
            write([RECORDS, REPORTS], t => {
                deleteBefore(t, RECORDS, before);
                deleteBefore(t, REPORTS, before);
            }),
        clear: () =>
            write(ALL, t => {
                for (const name of ALL) {
                    t.objectStore(name).clear();
                }
            }),
        removeVoyage: voyage =>
            write(ALL, t => {
                t.objectStore(RECORDS).delete(voyageRange(voyage));
                t.objectStore(REPORTS).delete(voyageRange(voyage));
                t.objectStore(VOYAGES).delete(voyage);
            }),
        getKeep: () =>
            tx<number | undefined>(
                'readonly',
                [META],
                t => {
                    const req = t.objectStore(META).get('keepDays');
                    return () => (typeof req.result === 'number' && req.result > 0 ? req.result : undefined);
                },
                undefined,
            ),
        setKeep: days => write([META], t => void t.objectStore(META).put(days, 'keepDays')),
        getCleared: voyage =>
            tx<number | undefined>(
                'readonly',
                [META],
                t => {
                    const req = t.objectStore(META).get(`cleared:${voyage}`);
                    return () => (typeof req.result === 'number' && Number.isFinite(req.result) ? req.result : undefined);
                },
                undefined,
            ),
        setCleared: (voyage, t0) => write([META], t => void t.objectStore(META).put(t0, `cleared:${voyage}`)),
    };
}
