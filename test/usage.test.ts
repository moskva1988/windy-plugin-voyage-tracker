import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
    base64url,
    buildPayload,
    createUsageCounter,
    deviceKind,
    isInstallId,
    newInstallId,
    RETRY_AFTER_FAIL_MS,
    sanitizeUsageState,
    usageOn,
    utcDay,
} from '../src/core/usage';
import type { UsageDeps, UsagePayload, UsageState } from '../src/core/usage';

const T = (iso: string) => Date.parse(iso);

/** A counter with a fake clock, storage and request. */
function rig(opts: { on?: boolean; stored?: UsageState; answers?: boolean[] } = {}) {
    let now = T('2026-12-18T10:00:00Z');
    let stored: UsageState = { ...(opts.stored ?? {}) };
    const sent: UsagePayload[] = [];
    const answers = [...(opts.answers ?? [])];
    let release: (() => void) | null = null;
    let hold = false;
    let loads = 0;
    const deps: UsageDeps = {
        on: opts.on ?? true,
        product: 'voyage-tracker',
        version: '0.3.1',
        now: () => now,
        randomBytes: n => Uint8Array.from({ length: n }, (_, i) => (i * 37 + 11) & 255),
        device: () => 'tablet',
        load: () => {
            loads++;
            return stored;
        },
        save: s => (stored = { ...s }),
        send: async p => {
            sent.push(p);
            if (hold) {
                await new Promise<void>(r => (release = r));
            }
            return answers.length ? (answers.shift() as boolean) : true;
        },
    };
    const c = createUsageCounter(deps);
    return {
        c,
        sent,
        get stored() {
            return stored;
        },
        get loads() {
            return loads;
        },
        set now(v: number) {
            now = v;
        },
        get now() {
            return now;
        },
        holdNext() {
            hold = true;
        },
        release() {
            hold = false;
            release?.();
        },
    };
}

describe('UTC day', () => {
    it('cuts at 00:00 UTC, not local time', () => {
        expect(utcDay(T('2026-12-18T23:59:59.999Z'))).toBe('2026-12-18');
        expect(utcDay(T('2026-12-19T00:00:00Z'))).toBe('2026-12-19');
        expect(utcDay(T('2026-12-19T01:00:00+03:00'))).toBe('2026-12-18');
        expect(utcDay(T('2026-12-31T23:59:59Z'))).toBe('2026-12-31');
        expect(utcDay(T('2027-01-01T00:00:00Z'))).toBe('2027-01-01');
    });
});

describe('install id', () => {
    it('16 random bytes as base64url, 22 characters', () => {
        const id = newInstallId(n => new Uint8Array(n).fill(255));
        expect(id).toBe('_'.repeat(21) + 'w');
        expect(id).toHaveLength(22);
        expect(isInstallId(id)).toBe(true);
        expect(isInstallId(newInstallId(n => new Uint8Array(n)))).toBe(true);
        let asked = 0;
        newInstallId(n => {
            asked = n;
            return new Uint8Array(n);
        });
        expect(asked).toBe(16);
    });

    it('base64url matches the standard encoding', () => {
        const b = Uint8Array.from([0xfb, 0xff, 0xbf, 0x00, 0x10, 0x83]);
        expect(base64url(b)).toBe('-_-_ABCD');
        const c = Uint8Array.from({ length: 16 }, (_, i) => i * 17);
        expect(base64url(c)).toBe('ABEiM0RVZneImaq7zN3u_w');
    });

    it('rejects anything else as a stored id', () => {
        for (const v of ['', 'short', 'a'.repeat(23), 'a'.repeat(21) + '=', 'a'.repeat(21) + '+', 5, null, undefined]) {
            expect(isInstallId(v)).toBe(false);
        }
        expect(sanitizeUsageState({ id: 'bad', day: '18-12-2026', x: 1 })).toEqual({});
        expect(sanitizeUsageState({ id: 'A'.repeat(22), day: '2026-12-18' })).toEqual({ id: 'A'.repeat(22), day: '2026-12-18' });
        expect(sanitizeUsageState('x')).toEqual({});
    });
});

describe('payload and device kind', () => {
    it('has exactly p, id, v, d', () => {
        const p = buildPayload('voyage-tracker', 'A'.repeat(22), '0.3.1', 'phone');
        expect(p).toEqual({ p: 'voyage-tracker', id: 'A'.repeat(22), v: '0.3.1', d: 'phone' });
        expect(Object.keys(p).sort()).toEqual(['d', 'id', 'p', 'v']);
        expect(JSON.stringify(p)).toBe('{"p":"voyage-tracker","id":"AAAAAAAAAAAAAAAAAAAAAA","v":"0.3.1","d":"phone"}');
    });

    it('maps Windy device to phone / tablet / desktop', () => {
        expect(deviceKind('mobile')).toBe('phone');
        expect(deviceKind('tablet')).toBe('tablet');
        expect(deviceKind('desktop')).toBe('desktop');
        expect(deviceKind(undefined, { isMobile: true })).toBe('phone');
        expect(deviceKind('other', { isTablet: true })).toBe('tablet');
        expect(deviceKind(undefined)).toBe('desktop');
    });
});

describe('feature switch', () => {
    it('off with an empty address or outside the release', () => {
        expect(usageOn('', true)).toBe(false);
        expect(usageOn('https://x.example/hit', false)).toBe(false);
        expect(usageOn('https://x.example/hit', true)).toBe(true);
    });

    it('the shipped address is the https /hit endpoint (or empty) and the switch needs the release build', () => {
        // lib/usage.ts imports Windy modules, so its source is read instead of imported
        const src = readFileSync(new URL('../src/lib/usage.ts', import.meta.url), 'utf8');
        expect(src).toMatch(/\nexport const USAGE_URL = '(https:\/\/[a-z0-9.-]+\/hit)?';\n/);
        expect(src).toMatch(/\nexport const USAGE_PRODUCT = 'voyage-tracker';\n/);
        expect(src).toMatch(/\nexport const USAGE_ON = usageOn\(USAGE_URL, IS_RELEASE\);\n/);
    });

    it('off: no id, no storage, no request', async () => {
        const r = rig({ on: false });
        await r.c.ping();
        await r.c.ping();
        expect(r.sent).toHaveLength(0);
        expect(r.loads).toBe(0);
        expect(r.stored).toEqual({});
    });
});

describe('once per UTC day', () => {
    it('first ping creates the id and sends; later pings the same day send nothing', async () => {
        const r = rig();
        await r.c.ping();
        expect(r.sent).toHaveLength(1);
        expect(isInstallId(r.sent[0].id)).toBe(true);
        expect(r.sent[0]).toEqual({ p: 'voyage-tracker', id: r.sent[0].id, v: '0.3.1', d: 'tablet' });
        expect(r.stored).toEqual({ id: r.sent[0].id, day: '2026-12-18' });
        r.now = T('2026-12-18T23:59:59Z');
        for (let i = 0; i < 5; i++) {
            await r.c.ping();
        }
        expect(r.sent).toHaveLength(1);
        expect(r.loads).toBe(1);
    });

    it('already sent today (stored): nothing is sent', async () => {
        const r = rig({ stored: { id: 'B'.repeat(22), day: '2026-12-18' } });
        await r.c.ping();
        expect(r.sent).toHaveLength(0);
    });

    it('a new UTC day sends again with the same id, without reopening', async () => {
        const r = rig({ stored: { id: 'B'.repeat(22), day: '2026-12-17' } });
        await r.c.ping();
        expect(r.sent.map(p => p.id)).toEqual(['B'.repeat(22)]);
        r.now = T('2026-12-19T00:00:01Z');
        await r.c.ping();
        expect(r.sent).toHaveLength(2);
        expect(r.sent[1].id).toBe('B'.repeat(22));
        expect(r.stored.day).toBe('2026-12-19');
    });
});

describe('failures', () => {
    it('a failure does not mark the day; retried after the back-off', async () => {
        const r = rig({ answers: [false, true] });
        await r.c.ping();
        expect(r.sent).toHaveLength(1);
        expect(r.stored.day).toBeUndefined();
        expect(isInstallId(r.stored.id)).toBe(true);
        const id = r.stored.id;
        const t0 = r.now;
        r.now = t0 + RETRY_AFTER_FAIL_MS - 1;
        await r.c.ping();
        expect(r.sent).toHaveLength(1);
        r.now = t0 + RETRY_AFTER_FAIL_MS;
        await r.c.ping();
        expect(r.sent).toHaveLength(2);
        expect(r.sent[1].id).toBe(id);
        expect(r.stored.day).toBe('2026-12-18');
    });

    it('a thrown error counts as a failure and is not passed on', async () => {
        const r = rig();
        const c = createUsageCounter({
            on: true,
            product: 'voyage-tracker',
            version: '1.0.0',
            now: () => r.now,
            randomBytes: n => new Uint8Array(n),
            device: () => 'desktop',
            load: () => ({}),
            save: () => undefined,
            send: () => Promise.reject(new Error('offline')),
        });
        await expect(c.ping()).resolves.toBeUndefined();
    });

    it('back-off is 5 minutes', () => {
        expect(RETRY_AFTER_FAIL_MS).toBe(300_000);
    });

    it('never more than one request in flight', async () => {
        const r = rig();
        r.holdNext();
        const first = r.c.ping();
        await Promise.resolve();
        await r.c.ping();
        await r.c.ping();
        expect(r.sent).toHaveLength(1);
        r.release();
        await first;
        expect(r.stored.day).toBe('2026-12-18');
        await r.c.ping();
        expect(r.sent).toHaveLength(1);
    });
});
