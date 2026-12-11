/**
 * Ship's-clock time zone: display and entry of times as UTC or as local time with a fixed offset
 * chosen by the user (never the browser's zone). All calculation and storage stay in UTC ms;
 * these pure functions only convert at the edges.
 *
 * An offset is minutes east of Greenwich, −720…+840; `null` means UTC (no local time selected).
 */

export type UtcOffset = number | null;

export const MIN_OFFSET = -720;
export const MAX_OFFSET = 840;

/** Whole hours −12…+14 plus the half/quarter-hour zones in use. */
export const LT_OFFSETS: number[] = (() => {
    const extra = [210, 270, 330, 345, 390, 525, 570, 630, 765, -210, -570];
    const set = new Set<number>(extra);
    for (let h = -12; h <= 14; h++) {
        set.add(h * 60);
    }
    return [...set].sort((a, b) => a - b);
})();

export function isValidOffset(x: unknown): x is number {
    return typeof x === 'number' && Number.isInteger(x) && x >= MIN_OFFSET && x <= MAX_OFFSET;
}

const pad = (n: number) => String(n).padStart(2, '0');
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MINUS = '−';

/** "UTC", "UTC+4", "UTC+5:30", "UTC−3:30", "UTC+0" (local time equal to UTC). */
export function offsetLabel(off: UtcOffset): string {
    if (off === null) {
        return 'UTC';
    }
    const a = Math.abs(off);
    const h = Math.floor(a / 60);
    const m = a % 60;
    return `UTC${off < 0 ? MINUS : '+'}${h}${m ? `:${pad(m)}` : ''}`;
}

/** Dropdown text: "UTC+05:30", "UTC−12:00", "UTC+00:00". */
export function offsetOptionLabel(off: number): string {
    const a = Math.abs(off);
    return `UTC${off < 0 ? MINUS : '+'}${pad(Math.floor(a / 60))}:${pad(a % 60)}`;
}

/** The UTC instant shifted so that its UTC fields read as the local clock. */
function local(ms: number, off: UtcOffset): Date {
    return new Date(Math.round(ms / 60000) * 60000 + (off ?? 0) * 60000);
}

/** "2026-12-12 10:00" in the given zone (no zone suffix — labels go in headers). */
export function formatDateTime(ms: number | null | undefined, off: UtcOffset): string {
    if (ms === null || ms === undefined || !Number.isFinite(ms)) {
        return '—';
    }
    const d = local(ms, off);
    return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
}

/** "12 Dec 10:00" in the given zone. */
export function formatShort(ms: number | null | undefined, off: UtcOffset): string {
    if (ms === null || ms === undefined || !Number.isFinite(ms)) {
        return '—';
    }
    const d = local(ms, off);
    return `${pad(d.getUTCDate())} ${MONTHS[d.getUTCMonth()]} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
}

/** Value for <input type="date"> (YYYY-MM-DD) in the given zone. */
export function dateInputValue(ms: number, off: UtcOffset): string {
    const d = new Date(ms + (off ?? 0) * 60000);
    return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

/** Value for <input type="time"> (HH:MM) in the given zone. */
export function timeInputValue(ms: number, off: UtcOffset): string {
    const d = new Date(ms + (off ?? 0) * 60000);
    return `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
}

/**
 * Parses a date "YYYY-MM-DD" and time "HH:MM" (or "HHMM") read on the given clock into UTC ms.
 * 08:00 at UTC+4 → 04:00Z. NaN when invalid.
 */
export function parseLocalDateTime(date: string, time: string, off: UtcOffset): number {
    const dm = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date.trim());
    const tm = /^(\d{1,2}):?(\d{2})$/.exec(time.trim());
    if (!dm || !tm) {
        return NaN;
    }
    const [y, mo, da, h, mi] = [Number(dm[1]), Number(dm[2]), Number(dm[3]), Number(tm[1]), Number(tm[2])];
    if (mo < 1 || mo > 12 || da < 1 || da > 31 || h > 23 || mi > 59) {
        return NaN;
    }
    const t = Date.UTC(y, mo - 1, da, h, mi);
    // reject dates such as 2027-02-30 that Date.UTC would roll over
    if (new Date(t).getUTCDate() !== da) {
        return NaN;
    }
    return t - (off ?? 0) * 60000;
}
