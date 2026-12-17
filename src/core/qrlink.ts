/**
 * Voyage link as a QR code — the pure part (no Windy, no DOM): how big a code may be, which error
 * correction to use, and thinning the route until the link fits.
 *
 * The QR code itself is drawn by lib/qr.ts (qrcode-generator). A phone camera reads a code from a
 * screen comfortably when one module is at least ~3 px and the code is not too dense; above
 * version 25 (117 modules) codes get hard to read, so the plugin never shows those.
 */
import { thinVoyage } from './thin';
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
/** Thinning tolerances tried in turn, NM */
export const THIN_STEPS_NM = [0.05, 0.1, 0.2, 0.3, 0.5] as const;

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

export interface QrLink {
    link: string;
    ec: EcLevel;
    version: number;
    /** Route points in the link / in the voyage */
    points: number;
    totalPoints: number;
    /** Largest distance of a removed point from the route in the link, NM (0 = full route) */
    maxDevNm: number;
    /** The deviation could not be included */
    deviationLeftOut: boolean;
}

export type QrFit = { ok: true; qr: QrLink } | { ok: false; reason: 'empty' | 'too-long'; minLength: number };

/**
 * The voyage link for a QR code: the full voyage if it fits, else the route thinned step by step
 * (THIN_STEPS_NM), else the same without the deviation. `encode` makes the link (async: the token
 * is compressed with the browser's CompressionStream).
 */
export async function fitQrLink(v: Voyage, encode: (v: Voyage) => Promise<string>, maxVersion = QR_MAX_VERSION): Promise<QrFit> {
    if (v.waypoints.length < 2) {
        return { ok: false, reason: 'empty', minLength: 0 };
    }
    const total = v.waypoints.length;
    let shortest = Infinity;
    const attempt = async (cand: Voyage, maxDevNm: number, deviationLeftOut: boolean): Promise<QrLink | null> => {
        const link = await encode(cand);
        shortest = Math.min(shortest, link.length);
        const spec = qrSpec(link.length, maxVersion);
        return spec ? { link, ...spec, points: cand.waypoints.length, totalPoints: total, maxDevNm, deviationLeftOut } : null;
    };
    const variants: Array<{ base: Voyage; left: boolean }> = [{ base: v, left: false }];
    if (v.deviation) {
        const rest: Voyage = { ...v };
        delete rest.deviation;
        variants.push({ base: rest, left: true });
    }
    for (const { base, left } of variants) {
        const full = await attempt(base, 0, left);
        if (full) {
            return { ok: true, qr: full };
        }
        let prevCount = base.waypoints.length;
        for (const tol of THIN_STEPS_NM) {
            const t = thinVoyage(base, tol);
            if (t.voyage.waypoints.length === prevCount) {
                continue;
            }
            prevCount = t.voyage.waypoints.length;
            const r = await attempt(t.voyage, t.maxDevNm, left);
            if (r) {
                return { ok: true, qr: r };
            }
        }
    }
    return { ok: false, reason: 'too-long', minLength: shortest };
}

/** The two short facts shown under a thinned code, e.g. ["412 → 96 points", "max deviation 0.3 NM"]. */
export function qrFacts(q: QrLink): string[] {
    const facts: string[] = [];
    if (q.points < q.totalPoints) {
        facts.push(`${q.totalPoints} → ${q.points} points`);
        facts.push(`max deviation ${q.maxDevNm < 0.05 ? '< 0.1' : q.maxDevNm.toFixed(1)} NM`);
    } else {
        facts.push(`${q.points} points`);
    }
    if (q.deviationLeftOut) {
        facts.push('deviation left out');
    }
    return facts;
}
