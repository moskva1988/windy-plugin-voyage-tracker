/**
 * "New version available" — pure logic (no Windy, no DOM, no network).
 *
 * The plugin reads a small JSON file (`latest.json` at the root of the GitHub repository, see
 * README "Updates") describing the version that is PUBLISHED on windy-plugins.com. The answer is
 * trusted only if the install URL is exactly this plugin's own folder on windy-plugins.com for the
 * same version; anything else is treated as no answer.
 */

/** Install URL of a published version: INSTALL_URL_PREFIX + version + INSTALL_URL_SUFFIX. */
export const INSTALL_URL_PREFIX = 'https://windy-plugins.com/18311901/windy-plugin-voyage-tracker/';
export const INSTALL_URL_SUFFIX = '/plugin.min.js';

/** At most one automatic check per this interval. */
export const CHECK_INTERVAL_MS = 24 * 3600_000;

/** Longest release note kept (characters). */
export const NOTES_MAX = 80;

export interface LatestInfo {
    version: string;
    installUrl: string;
    /** YYYY-MM-DD, when given */
    released?: string;
    /** Plain text, at most NOTES_MAX characters */
    notes?: string;
}

/** What the plugin keeps between sessions (inside its settings). */
export interface UpdateState {
    /** Last automatic or manual check attempt (ms), successful or not */
    triedAt?: number;
    /** Last successful check (ms) */
    checkedAt?: number;
    /** Validated answer of the last successful check */
    latest?: LatestInfo;
    /** The strip was closed for this version */
    dismissed?: string;
    /** An in-app update to this version was started (shown as "Updated" by that version) */
    pending?: string;
    /** The in-app update to this version failed after the pane closed (show the manual steps) */
    failed?: string;
}

/** [major, minor, patch] or null. Accepts a leading "v"/"V" and surrounding spaces only. */
export function parseVersion(v: unknown): [number, number, number] | null {
    if (typeof v !== 'string') {
        return null;
    }
    const m = /^\s*[vV]?(\d{1,6})\.(\d{1,6})\.(\d{1,6})\s*$/.exec(v);
    return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

/** −1 / 0 / 1 numerically (0.2.9 < 0.2.10), or null when either side is not a version. */
export function compareVersions(a: unknown, b: unknown): -1 | 0 | 1 | null {
    const x = parseVersion(a);
    const y = parseVersion(b);
    if (!x || !y) {
        return null;
    }
    for (let i = 0; i < 3; i++) {
        if (x[i] !== y[i]) {
            return x[i] > y[i] ? 1 : -1;
        }
    }
    return 0;
}

/** True only when `candidate` is a version strictly newer than `current`; anything unparsable → false. */
export function isNewer(candidate: unknown, current: unknown): boolean {
    return compareVersions(candidate, current) === 1;
}

/** Is an automatic check due? (never tried, 24 h passed, or the clock went back by more than a day) */
export function isCheckDue(triedAt: number | undefined, now: number, interval = CHECK_INTERVAL_MS): boolean {
    if (typeof triedAt !== 'number' || !Number.isFinite(triedAt)) {
        return true;
    }
    return now - triedAt >= interval || triedAt - now > interval;
}

/** The only install URL accepted for `version`. */
export function installUrlFor(version: string): string {
    return `${INSTALL_URL_PREFIX}${version}${INSTALL_URL_SUFFIX}`;
}

/** Plain one-line text: control characters removed, spaces collapsed, cut to NOTES_MAX. */
export function cleanNotes(s: unknown): string | undefined {
    if (typeof s !== 'string') {
        return undefined;
    }
    // eslint-disable-next-line no-control-regex
    const t = s.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069]/g, ' ').replace(/\s+/g, ' ').trim();
    if (!t) {
        return undefined;
    }
    return t.length > NOTES_MAX ? `${t.slice(0, NOTES_MAX - 1).trimEnd()}…` : t;
}

/**
 * Validates the answer (already parsed JSON). Returns null unless `version` is a plain
 * major.minor.patch and `installUrl` is exactly installUrlFor(version).
 */
export function validateLatest(json: unknown): LatestInfo | null {
    if (!json || typeof json !== 'object' || Array.isArray(json)) {
        return null;
    }
    const o = json as Record<string, unknown>;
    const version = o.version;
    if (typeof version !== 'string' || !/^\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(version)) {
        return null;
    }
    if (o.installUrl !== installUrlFor(version)) {
        return null;
    }
    const out: LatestInfo = { version, installUrl: installUrlFor(version) };
    if (typeof o.released === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(o.released)) {
        out.released = o.released;
    }
    const notes = cleanNotes(o.notes);
    if (notes) {
        out.notes = notes;
    }
    return out;
}

/** Parses the raw response text; null for bad JSON or an invalid answer. */
export function parseLatest(text: string): LatestInfo | null {
    try {
        return validateLatest(JSON.parse(text));
    } catch {
        return null;
    }
}

/** A newer version to offer, or null. */
export function availableUpdate(state: UpdateState | undefined, current: string): LatestInfo | null {
    const l = state?.latest ? validateLatest(state.latest) : null;
    return l && isNewer(l.version, current) ? l : null;
}

/** Show the strip under the status box? (a newer version that was not dismissed) */
export function showStrip(state: UpdateState | undefined, current: string): boolean {
    const l = availableUpdate(state, current);
    return !!l && state?.dismissed !== l.version;
}

/** Cleans a stored state (from localStorage): wrong types are dropped. */
export function sanitizeUpdateState(s: unknown): UpdateState {
    if (!s || typeof s !== 'object' || Array.isArray(s)) {
        return {};
    }
    const o = s as Record<string, unknown>;
    const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
    const ver = (v: unknown) => (parseVersion(v) ? (v as string) : undefined);
    const latest = validateLatest(o.latest) ?? undefined;
    const out: UpdateState = {
        triedAt: num(o.triedAt),
        checkedAt: num(o.checkedAt),
        latest,
        dismissed: ver(o.dismissed),
        pending: ver(o.pending),
        failed: ver(o.failed),
    };
    for (const k of Object.keys(out) as Array<keyof UpdateState>) {
        if (out[k] === undefined) {
            delete out[k];
        }
    }
    return out;
}
