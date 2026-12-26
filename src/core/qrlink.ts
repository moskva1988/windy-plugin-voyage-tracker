/**
 * Voyage link as a QR code — the pure part (no Windy, no DOM): how big a code may be, which error
 * correction to use, and what is sent in one code or split into several (core/qrparts.ts). Nothing
 * is thinned: every waypoint with its name and attributes travels.
 *
 * The QR code itself is drawn by lib/qr.ts (qrcode-generator). A phone camera reads a code from a
 * screen comfortably when one module is at least ~3 px and the code is not too dense; above
 * version 25 (117 modules) codes get hard to read, so the plugin never shows those.
 */
import type { PartMarker } from './deeplink';
import { partMarker, partVoyage } from './qrparts';
import type { QrSource } from './qrparts';
import type { Voyage } from './voyage';

export type EcLevel = 'L' | 'M';

/** Byte-mode capacity (bytes) of QR versions 1…40 (ISO/IEC 18004 table 7). */
export const QR_BYTES: Record<EcLevel, readonly number[]> = {
    L: [17, 32, 53, 78, 106, 134, 154, 192, 230, 271, 321, 367, 425, 458, 520, 586, 644, 718, 792, 858, 929, 1003, 1091, 1171, 1273, 1367, 1465, 1528, 1628, 1732, 1840, 1952, 2068, 2188, 2303, 2431, 2563, 2699, 2809, 2953],
    M: [14, 26, 42, 62, 84, 106, 122, 152, 180, 213, 251, 287, 331, 362, 412, 450, 504, 560, 624, 666, 711, 779, 857, 911, 997, 1059, 1125, 1190, 1264, 1370, 1452, 1538, 1628, 1722, 1809, 1911, 1989, 2099, 2213, 2331],
};

/** Densest code ever shown */
export const QR_MAX_VERSION = 25;
/** Links up to this length use error correction M, longer ones L */
export const QR_M_MAX_CHARS = 600;
/** Smallest module on screen, px */
export const QR_MIN_MODULE_PX = 3;
/** Quiet zone, modules on each side */
export const QR_QUIET = 4;

export const modulesOf = (version: number): number => 17 + 4 * version;

export function ecFor(length: number): EcLevel {
    return length <= QR_M_MAX_CHARS ? 'M' : 'L';
}

/** Smallest version that holds `length` bytes at `ec`, or 0 if none does. */
export function versionFor(length: number, ec: EcLevel): number {
    const i = QR_BYTES[ec].findIndex(c => c >= length);
    return i < 0 ? 0 : i + 1;
}

/** Densest version that still has modules of QR_MIN_MODULE_PX within `widthPx` (quiet zone included). */
export function maxVersionForWidth(widthPx: number): number {
    const modules = Math.floor(widthPx / QR_MIN_MODULE_PX) - 2 * QR_QUIET;
    return Math.max(0, Math.min(QR_MAX_VERSION, Math.floor((modules - 17) / 4)));
}

/** The code for a link: EC level and version, or null when it would be denser than `maxVersion`. */
export function qrSpec(length: number, maxVersion = QR_MAX_VERSION): { ec: EcLevel; version: number } | null {
    const ec = ecFor(length);
    const version = versionFor(length, ec);
    return version > 0 && version <= maxVersion ? { ec, version } : null;
}

/** One code. */
export interface QrPart {
    link: string;
    ec: EcLevel;
    version: number;
    /** 1-based waypoint numbers (sender's route) of its first own and its last waypoint */
    first: number;
    last: number;
}

export interface QrSet {
    parts: QrPart[];
    /** Waypoints sent (all parts) */
    points: number;
    /** The whole voyage in one code (the facts then say "N points" as before) */
    whole: boolean;
    /** The deviation could not be included */
    deviationLeftOut: boolean;
}

export type QrFit = { ok: true; qr: QrSet } | { ok: false; reason: 'empty' | 'too-long'; minLength: number };

/** Makes the voyage link of a voyage, with the part marker when given (async: compressed). */
export type LinkEncoder = (v: Voyage, part?: PartMarker) => Promise<string>;

/** Placeholder part count while splitting (two digits, as long as any real count) */
const TOTAL_GUESS = 99;

/**
 * What is sent, as QR codes: one code when it fits (a whole voyage or From ship exactly as a plain
 * voyage link — no marker; the deviation stays only when the whole voyage fits one code), else parts,
 * greedily: each takes as many waypoints as fit `maxVersion`.
 */
export async function fitQr(src: QrSource, encode: LinkEncoder, maxVersion = QR_MAX_VERSION): Promise<QrFit> {
    const v = src.voyage;
    const own = src.to - src.from + 1;
    if (v.waypoints.length < 2 || own < 1 || (src.from === 0 && own < 2)) {
        return { ok: false, reason: 'empty', minLength: 0 };
    }
    let shortest = Infinity;
    const attempt = async (cand: Voyage, part: PartMarker | undefined, margin = 0): Promise<{ link: string; ec: EcLevel; version: number } | null> => {
        const link = await encode(cand, part);
        shortest = Math.min(shortest, link.length);
        const spec = qrSpec(link.length + margin, maxVersion);
        return spec ? { link, ...spec } : null;
    };
    const one = (q: { link: string; ec: EcLevel; version: number }): QrPart => ({ ...q, first: src.offset + src.from + 1, last: src.offset + src.to + 1 });
    let deviationLeftOut = false;
    if (src.header) {
        const full = await attempt(v, undefined);
        if (full) {
            return { ok: true, qr: { parts: [one(full)], points: own, whole: src.whole, deviationLeftOut: false } };
        }
        if (v.deviation) {
            deviationLeftOut = true;
            const rest: Voyage = { ...v };
            delete rest.deviation;
            const r = await attempt(rest, undefined);
            if (r) {
                return { ok: true, qr: { parts: [one(r)], points: own, whole: src.whole, deviationLeftOut } };
            }
        }
    }
    for (const margin of [0, 16]) {
        const ranges = await split(src, attempt, margin);
        if (!ranges) {
            break;
        }
        const parts: QrPart[] = [];
        for (const [i, [s, e]] of ranges.entries()) {
            const q = await attempt(partVoyage(src, s, e, src.header && i === 0), partMarker(src, s, e, i + 1, ranges.length));
            if (!q) {
                break;
            }
            parts.push({ ...q, first: src.offset + s + 1, last: src.offset + e + 1 });
        }
        if (parts.length === ranges.length) {
            return { ok: true, qr: { parts, points: own, whole: false, deviationLeftOut } };
        }
    }
    return { ok: false, reason: 'too-long', minLength: shortest };
}

type Attempt = (cand: Voyage, part: PartMarker | undefined, margin?: number) => Promise<unknown>;

/** Greedy split into own ranges [s, e] (0-based); null when even the smallest part does not fit. */
async function split(src: QrSource, attempt: Attempt, margin: number): Promise<Array<[number, number]> | null> {
    const out: Array<[number, number]> = [];
    let s = src.from;
    while (s <= src.to) {
        const header = src.header && out.length === 0;
        const fits = async (e: number) => !!(await attempt(partVoyage(src, s, e, header), partMarker(src, s, e, out.length + 1, TOTAL_GUESS), margin));
        // a part has at least two route points: the junction and one waypoint, or two waypoints
        const minE = s > 0 ? s : s + 1;
        if (minE > src.to || !(await fits(minE))) {
            return null;
        }
        let lo = minE;
        if (await fits(src.to)) {
            lo = src.to;
        } else {
            let hi = src.to;
            while (hi - lo > 1) {
                const mid = (lo + hi) >> 1;
                if (await fits(mid)) {
                    lo = mid;
                } else {
                    hi = mid;
                }
            }
        }
        out.push([s, lo]);
        s = lo + 1;
    }
    return out;
}

/** The short facts under a code: "204 points" (one code of a whole voyage) or "WP 71–140 · 70 points". */
export function qrFacts(q: QrSet, index = 0): string[] {
    const p = q.parts[Math.max(0, Math.min(q.parts.length - 1, index))];
    const facts = [q.whole ? `${q.points} points` : `WP ${p.first}–${p.last} · ${p.last - p.first + 1} points`];
    if (q.deviationLeftOut) {
        facts.push('deviation left out');
    }
    return facts;
}
