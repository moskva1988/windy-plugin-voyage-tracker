/**
 * Anonymous usage count — pure logic (no Windy, no DOM, no network; the clock, the random source,
 * the storage and the request are passed in).
 *
 * Rule: once per UTC day the plugin sends ONE mark `{ p, id, v, d }` (product key, random install id,
 * plugin version, device kind). It is checked when the plugin opens and on any user action in the pane.
 * A day counts as sent only after a successful answer; a failure is retried on a later action, but
 * not within RETRY_AFTER_FAIL_MS. Never more than one request at a time. Off when the counter
 * address is empty or the build is not the release (see lib/usage.ts).
 */

/** No new attempt within this time after a failed one (ms). */
export const RETRY_AFTER_FAIL_MS = 5 * 60_000;
/** A request is abandoned after this time (ms). */
export const SEND_TIMEOUT_MS = 10_000;
/** Random bytes in an install id (base64url, 22 characters). */
export const ID_BYTES = 16;

export type DeviceKind = 'phone' | 'tablet' | 'desktop';

/** Exactly what is sent. */
export interface UsagePayload {
    /** Product key at the owner's metrics service ('voyage-tracker') */
    p: string;
    id: string;
    v: string;
    d: DeviceKind;
}

/** What the plugin keeps between sessions. */
export interface UsageState {
    /** Random install id */
    id?: string;
    /** Last UTC day (YYYY-MM-DD) with a successful mark */
    day?: string;
}

/** UTC day of a time (ms): YYYY-MM-DD. */
export function utcDay(ms: number): string {
    return new Date(ms).toISOString().slice(0, 10);
}

const B64URL = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

/** base64url without padding. */
export function base64url(bytes: Uint8Array): string {
    let out = '';
    for (let i = 0; i < bytes.length; i += 3) {
        const n = (bytes[i] << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0);
        const chars = i + 2 < bytes.length ? 4 : i + 1 < bytes.length ? 3 : 2;
        for (let k = 0; k < chars; k++) {
            out += B64URL[(n >> (18 - 6 * k)) & 63];
        }
    }
    return out;
}

/** A new install id from `randomBytes(n)` (crypto.getRandomValues in the plugin). */
export function newInstallId(randomBytes: (n: number) => Uint8Array): string {
    return base64url(randomBytes(ID_BYTES));
}

export function isInstallId(s: unknown): s is string {
    return typeof s === 'string' && /^[A-Za-z0-9_-]{22}$/.test(s);
}

/** Cleans a stored state: wrong values are dropped. */
export function sanitizeUsageState(s: unknown): UsageState {
    if (!s || typeof s !== 'object' || Array.isArray(s)) {
        return {};
    }
    const o = s as Record<string, unknown>;
    const out: UsageState = {};
    if (isInstallId(o.id)) {
        out.id = o.id;
    }
    if (typeof o.day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(o.day)) {
        out.day = o.day;
    }
    return out;
}

/**
 * Device kind from Windy's `rootScope.device` ('mobile' | 'tablet' | 'desktop'); when that is not
 * one of them, from the `isMobile` / `isTablet` flags; else 'desktop'.
 */
export function deviceKind(device: unknown, flags: { isMobile?: unknown; isTablet?: unknown } = {}): DeviceKind {
    if (device === 'mobile') {
        return 'phone';
    }
    if (device === 'tablet' || device === 'desktop') {
        return device;
    }
    if (flags.isMobile === true) {
        return 'phone';
    }
    return flags.isTablet === true ? 'tablet' : 'desktop';
}

export function buildPayload(product: string, id: string, version: string, d: DeviceKind): UsagePayload {
    return { p: product, id, v: version, d };
}

/** The counter works only with an address and in the release build. */
export function usageOn(url: string, isRelease: boolean): boolean {
    return isRelease && typeof url === 'string' && url.length > 0;
}

export interface UsageDeps {
    /** false: ping() does nothing at all */
    on: boolean;
    /** Product key sent as `p` */
    product: string;
    version: string;
    now: () => number;
    randomBytes: (n: number) => Uint8Array;
    device: () => DeviceKind;
    load: () => UsageState;
    save: (s: UsageState) => void;
    /** One request; resolves true only on success. Must not throw (a throw counts as failure). */
    send: (p: UsagePayload) => Promise<boolean>;
}

export interface UsageCounter {
    /** Check and, when due, send the day's mark. Cheap when already sent today. */
    ping: () => Promise<void>;
}

export function createUsageCounter(deps: UsageDeps): UsageCounter {
    let state: UsageState | null = null;
    let inFlight = false;
    let failedAt = -Infinity;

    const ping = async (): Promise<void> => {
        if (!deps.on) {
            return;
        }
        const now = deps.now();
        const day = utcDay(now);
        if (state && state.day === day) {
            return;
        }
        if (inFlight || now - failedAt < RETRY_AFTER_FAIL_MS) {
            return;
        }
        if (!state) {
            state = sanitizeUsageState(deps.load());
            if (state.day === day) {
                return;
            }
        }
        if (!state.id) {
            state = { ...state, id: newInstallId(deps.randomBytes) };
            deps.save(state);
        }
        inFlight = true;
        let ok = false;
        try {
            ok = (await deps.send(buildPayload(deps.product, state.id as string, deps.version, deps.device()))) === true;
        } catch {
            ok = false;
        } finally {
            inFlight = false;
        }
        if (ok) {
            failedAt = -Infinity;
            state = { ...state, day };
            deps.save(state);
        } else {
            failedAt = now;
        }
    };

    return { ping };
}
