/**
 * "Support the author" prompt — pure logic (no Windy, no DOM, no network; the clock is passed in).
 *
 * A small card offers to support the author at a moment when the plugin has just been useful:
 * a voyage that is completed (the current time is past the ETA at the last waypoint and the
 * voyage has a position report) or PROMPT_EVERY_NM nautical miles run along reported tracks since
 * the last prompt. Never more often than the gaps below. The plugin only opens the support page
 * when the user presses "Support ♥"; nothing is sent anywhere.
 *
 * All limits are here, in one place.
 */
import type { Track } from './track';
import type { Voyage } from './voyage';

const DAY = 86_400_000;

/** At least this many days between two prompts (also after "Not now" or no answer). */
export const PROMPT_GAP_DAYS = 15;
/** After "Support ♥": this many days of silence. */
export const AFTER_SUPPORT_DAYS = 30;
/** A prompt after this many NM run along reported tracks since the last prompt. */
export const PROMPT_EVERY_NM = 1500;
/** Never within this time after the plugin opened (checked by the caller). Short on purpose: a useful
 * action is the real gate, and a routine visit (add the noon report, close) lasts well under a minute. */
export const OPEN_DELAY_MS = 5_000;
/** An unanswered card leaves by itself after this many seconds on screen and counts as "Not now". */
export const CARD_SECONDS = 40;
/** How many "completed" voyage keys are remembered. */
export const COMPLETED_KEYS_MAX = 20;

export type SupportAnswer = 'support' | 'notNow' | 'timeout';
export type PromptReason = 'completed' | 'distance';

/** What the plugin keeps between sessions (inside its settings). */
export interface SupportState {
    /** Last time the card was shown (ms) */
    promptedAt?: number;
    /** Last time "Support ♥" was pressed (ms) */
    supportedAt?: number;
    /** NM run along reported tracks since the last prompt */
    nmSince?: number;
    /** Voyage whose reported run is being followed: key, latest report time, run at that report (high-water mark) */
    seen?: { key: string; time: number; nm: number };
    /** Keys of voyages already prompted for as completed (most recent last) */
    completed?: string[];
}

/** FNV-1a 32-bit, as 8 hex digits. */
function fnv1a(s: string): string {
    let h = 0x811c9dc5;
    for (let i = 0; i < s.length; i++) {
        h ^= s.charCodeAt(i);
        h = Math.imul(h, 0x01000193) >>> 0;
    }
    return h.toString(16).padStart(8, '0');
}

/**
 * A key that is the same for the same voyage and different for another one: ETD, first and last
 * waypoint (to 1e-4°) and the number of waypoints. Reports, names and speeds do not change it.
 */
export function voyageKey(v: Pick<Voyage, 'etd' | 'waypoints'>): string {
    const w = v.waypoints;
    if (!w.length) {
        return '';
    }
    const p = (x: { lat: number; lon: number }) => `${x.lat.toFixed(4)},${x.lon.toFixed(4)}`;
    return fnv1a(`${v.etd}|${p(w[0])}|${p(w[w.length - 1])}|${w.length}`);
}

/** Completed: the current time is past the ETA at the last waypoint and the voyage has a position report. */
export function isVoyageCompleted(track: Pick<Track, 'end' | 'lastReport'> | null, now: number): boolean {
    return !!track && !!track.lastReport && Number.isFinite(track.end) && now > track.end;
}

/** Distance run along the reported (actual) part of the track, NM (0 without reports). */
export function reportedRunNm(track: Pick<Track, 'segments' | 'lastReport'> | null): number {
    if (!track || !track.lastReport) {
        return 0;
    }
    let nm = 0;
    for (const s of track.segments) {
        if (s.actual && Number.isFinite(s.d1) && s.d1 > nm) {
            nm = s.d1;
        }
    }
    return nm;
}

/**
 * Follows the latest report of the current voyage. The counter grows by the increase in reported
 * run each time the latest report moves to a later time; it never goes down. Deleted or edited-back
 * reports are ignored (high-water mark). Another voyage starts a new baseline with no credit, so an
 * imported voyage with old reports does not count.
 */
export function accumulateNm(s: SupportState, key: string, latestReportTime: number | undefined, runNm: number): SupportState {
    if (!key) {
        return s;
    }
    const time = typeof latestReportTime === 'number' && Number.isFinite(latestReportTime) ? latestReportTime : 0;
    const nm = Number.isFinite(runNm) && runNm > 0 ? runNm : 0;
    const seen = s.seen;
    if (!seen || seen.key !== key) {
        return { ...s, seen: { key, time, nm } };
    }
    if (time <= seen.time) {
        return s;
    }
    const gain = Math.max(0, nm - seen.nm);
    return { ...s, nmSince: (s.nmSince ?? 0) + gain, seen: { key, time, nm: Math.max(seen.nm, nm) } };
}

/** A stored time too far ahead comes from a clock that was wrong: do not wait for it for a month. */
function waited(at: number | undefined, days: number, now: number): boolean {
    if (typeof at !== 'number' || !Number.isFinite(at)) {
        return true;
    }
    const gap = days * DAY;
    return now - at >= gap || at - now > gap;
}

/** Both gaps passed? (PROMPT_GAP_DAYS since the last prompt, AFTER_SUPPORT_DAYS since "Support ♥"). The open delay is the caller's. */
export function mayPromptNow(s: SupportState, now: number): boolean {
    return waited(s.promptedAt, PROMPT_GAP_DAYS, now) && waited(s.supportedAt, AFTER_SUPPORT_DAYS, now);
}

/**
 * Why the card should be shown now, or null. `key` / `completed` describe the current voyage.
 */
export function promptReason(s: SupportState, now: number, key: string, completed: boolean): PromptReason | null {
    if (!mayPromptNow(s, now)) {
        return null;
    }
    if (completed && key && !(s.completed ?? []).includes(key)) {
        return 'completed';
    }
    if ((s.nmSince ?? 0) >= PROMPT_EVERY_NM) {
        return 'distance';
    }
    return null;
}

/** The card was shown: the gap starts now, the NM counter restarts, a completed voyage is remembered. */
export function markShown(s: SupportState, now: number, key: string, completed: boolean): SupportState {
    const out: SupportState = { ...s, promptedAt: now, nmSince: 0 };
    if (completed && key) {
        out.completed = [...(s.completed ?? []).filter(k => k !== key), key].slice(-COMPLETED_KEYS_MAX);
    }
    return out;
}

/**
 * The card was taken away before an answer (the help guide opened over it): the prompt does not
 * count. `before` is the state when it was shown; NM run since then is kept.
 */
export function markDeferred(s: SupportState, before: SupportState): SupportState {
    const out: SupportState = { ...s, nmSince: (before.nmSince ?? 0) + (s.nmSince ?? 0) };
    out.promptedAt = before.promptedAt;
    out.completed = before.completed;
    return clean(out);
}

/** The answer: "Support ♥" starts the AFTER_SUPPORT_DAYS silence; "Not now" and no answer keep only the gap from markShown. */
export function markAnswer(s: SupportState, answer: SupportAnswer, now: number): SupportState {
    return answer === 'support' ? { ...s, supportedAt: now } : s;
}

function clean(o: SupportState): SupportState {
    for (const k of Object.keys(o) as Array<keyof SupportState>) {
        if (o[k] === undefined) {
            delete o[k];
        }
    }
    return o;
}

/** Cleans a stored state (from localStorage): wrong types are dropped. */
export function sanitizeSupportState(s: unknown): SupportState {
    if (!s || typeof s !== 'object' || Array.isArray(s)) {
        return {};
    }
    const o = s as Record<string, unknown>;
    const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
    const key = (v: unknown) => (typeof v === 'string' && /^[0-9a-f]{8}$/.test(v) ? v : undefined);
    const nmSince = num(o.nmSince);
    let seen: SupportState['seen'];
    if (o.seen && typeof o.seen === 'object' && !Array.isArray(o.seen)) {
        const x = o.seen as Record<string, unknown>;
        const k = key(x.key);
        const t = num(x.time);
        const n = num(x.nm);
        if (k && t !== undefined && n !== undefined && n >= 0) {
            seen = { key: k, time: t, nm: n };
        }
    }
    const completed = Array.isArray(o.completed) ? [...new Set(o.completed.map(key).filter((k): k is string => !!k))].slice(-COMPLETED_KEYS_MAX) : undefined;
    return clean({
        promptedAt: num(o.promptedAt),
        supportedAt: num(o.supportedAt),
        nmSince: nmSince !== undefined && nmSince >= 0 ? nmSince : undefined,
        seen,
        completed: completed && completed.length ? completed : undefined,
    });
}

/** When the gaps end (ms), or null when a card may be shown now. */
export function nextPromptAt(s: SupportState, now: number): number | null {
    if (mayPromptNow(s, now)) {
        return null;
    }
    const ends: number[] = [];
    if (!waited(s.promptedAt, PROMPT_GAP_DAYS, now)) {
        ends.push(s.promptedAt! + PROMPT_GAP_DAYS * DAY);
    }
    if (!waited(s.supportedAt, AFTER_SUPPORT_DAYS, now)) {
        ends.push(s.supportedAt! + AFTER_SUPPORT_DAYS * DAY);
    }
    return Math.max(...ends);
}

/**
 * One short line for the About tab: `ready`, `shown <date>, next after <date>`, `next after <date>`
 * or `waiting for a completed voyage or 1500 NM (now <n> NM)`. `fmt` formats a date.
 */
export function supportStatus(s: SupportState, now: number, key: string, completed: boolean, fmt: (ms: number) => string): string {
    const next = nextPromptAt(s, now);
    if (next !== null) {
        const shown = typeof s.promptedAt === 'number' && s.promptedAt <= now ? `shown ${fmt(s.promptedAt)}, ` : '';
        return `${shown}next after ${fmt(next)}`;
    }
    if (promptReason(s, now, key, completed)) {
        return 'ready';
    }
    return `waiting for a completed voyage or ${PROMPT_EVERY_NM} NM (now ${Math.floor(s.nmSince ?? 0)} NM)`;
}
