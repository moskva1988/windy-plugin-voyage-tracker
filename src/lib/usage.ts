/**
 * Anonymous usage count: the request and the wiring (storage, clock, crypto, Windy's device kind).
 * The rule — once per UTC day, retry after failure, back-off — is in core/usage.ts. README "Usage count".
 */
import config from '../pluginConfig';
import { createUsageCounter, SEND_TIMEOUT_MS, usageOn } from '../core/usage';
import type { UsagePayload } from '../core/usage';
import { windyDeviceKind } from '../windy/device';

import { IS_RELEASE } from './channel';
import { loadUsage, saveUsage } from './storage';

/** The counter address (the owner's separate metrics service, `…/hit`). Empty = the counter is off. */
export const USAGE_URL = 'https://metrics-counter.moskva1988.workers.dev/hit';
/** This product's key at the metrics service (sent as `p`). */
export const USAGE_PRODUCT = 'voyage-tracker';

/** True only in the release build with an address. */
export const USAGE_ON = usageOn(USAGE_URL, IS_RELEASE);

/** One request: plain string body, no custom headers (a CORS simple request). Never throws. */
async function send(payload: UsagePayload): Promise<boolean> {
    const ctl = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = setTimeout(() => ctl?.abort(), SEND_TIMEOUT_MS);
    try {
        const r = await fetch(USAGE_URL, {
            method: 'POST',
            body: JSON.stringify(payload),
            keepalive: true,
            credentials: 'omit',
            cache: 'no-store',
            signal: ctl?.signal,
        });
        return r.ok;
    } catch {
        return false;
    } finally {
        clearTimeout(timer);
    }
}

const counter = createUsageCounter({
    on: USAGE_ON,
    product: USAGE_PRODUCT,
    version: config.version,
    now: () => Date.now(),
    randomBytes: n => crypto.getRandomValues(new Uint8Array(n)),
    device: windyDeviceKind,
    load: loadUsage,
    save: saveUsage,
    send,
});

/** Call on open and on any user action in the pane; does nothing when off or already sent today. */
export function usagePing(): void {
    if (USAGE_ON) {
        counter.ping().catch(() => undefined);
    }
}
