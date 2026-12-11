/** Display formatting. Times: UTC or the ship's clock chosen in the pane (see core/time.ts). */
import { dateInputValue, formatDateTime, formatShort, parseLocalDateTime, timeInputValue } from '../core/time';
import type { UtcOffset } from '../core/time';

export { offsetLabel } from '../core/time';

const pad = (n: number) => String(n).padStart(2, '0');

/** 2026-12-12 06:00 on the selected clock (UTC when `off` is null). The zone label goes in the header. */
export function fmtTime(ms: number | null | undefined, off: UtcOffset = null): string {
    return formatDateTime(ms, off);
}

/** 12 Dec 06:00 on the selected clock. */
export function fmtTimeShort(ms: number | null | undefined, off: UtcOffset = null): string {
    return formatShort(ms, off);
}

/** Date input value (YYYY-MM-DD) on the selected clock */
export function dateInput(ms: number, off: UtcOffset = null): string {
    return dateInputValue(ms, off);
}

/** Time input value (HH:MM) on the selected clock */
export function timeInput(ms: number, off: UtcOffset = null): string {
    return timeInputValue(ms, off);
}

/** Parses date "YYYY-MM-DD" + time "HH:MM" read on the selected clock → UTC ms. */
export function parseUtc(date: string, time: string, off: UtcOffset = null): number {
    return parseLocalDateTime(date, time, off);
}

export function fmtNm(nm: number | undefined, decimals = 1): string {
    return nm === undefined || !Number.isFinite(nm) ? '—' : nm.toFixed(decimals);
}

export function fmtDeg(deg: number | undefined): string {
    return deg === undefined || !Number.isFinite(deg) ? '—' : `${String(Math.round(deg) % 360).padStart(3, '0')}°`;
}

/** Duration in hours → "3d 04h" / "5h 30m" */
export function fmtDuration(ms: number): string {
    if (!Number.isFinite(ms)) {
        return '—';
    }
    const sign = ms < 0 ? '−' : '';
    const totalMin = Math.round(Math.abs(ms) / 60000);
    const d = Math.floor(totalMin / 1440);
    const h = Math.floor((totalMin % 1440) / 60);
    const m = totalMin % 60;
    return d > 0 ? `${sign}${d}d ${pad(h)}h` : `${sign}${h}h ${pad(m)}m`;
}

export function escapeHtml(text: string): string {
    return text.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}
