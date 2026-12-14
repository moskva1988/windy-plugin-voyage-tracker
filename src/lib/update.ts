/**
 * "New version available": the check (one request for the version file).
 * Pure logic — version comparison, validation, when to check — is in core/update.ts;
 * the Update button (Windy's install function) is in windy/pluginInstall.ts.
 */
import { parseLatest } from '../core/update';
import type { LatestInfo } from '../core/update';

/** The version file (latest.json at the root of the public repository). */
export const LATEST_URL = 'https://raw.githubusercontent.com/moskva1988/windy-plugin-voyage-tracker/main/latest.json';
export const CHECK_TIMEOUT_MS = 8000;

export type CheckResult = { ok: true; latest: LatestInfo } | { ok: false; reason: 'offline' | 'invalid' };

/** One request for the version file. Never throws. */
export async function fetchLatest(): Promise<CheckResult> {
    const ctl = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = setTimeout(() => ctl?.abort(), CHECK_TIMEOUT_MS);
    try {
        const r = await fetch(LATEST_URL, { cache: 'no-store', credentials: 'omit', signal: ctl?.signal });
        if (!r.ok) {
            return { ok: false, reason: 'offline' };
        }
        const text = await r.text();
        const latest = text.length <= 4096 ? parseLatest(text) : null;
        return latest ? { ok: true, latest } : { ok: false, reason: 'invalid' };
    } catch {
        return { ok: false, reason: 'offline' };
    } finally {
        clearTimeout(timer);
    }
}
