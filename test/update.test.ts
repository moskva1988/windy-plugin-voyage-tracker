import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
    availableUpdate,
    CHECK_INTERVAL_MS,
    cleanNotes,
    compareVersions,
    installUrlFor,
    isCheckDue,
    isNewer,
    NOTES_MAX,
    parseLatest,
    parseVersion,
    sanitizeUpdateState,
    showStrip,
    validateLatest,
} from '../src/core/update';
import { loadState, patchStoredUpdate, saveState, STORAGE_KEY } from '../src/lib/storage';
import { emptyVoyage } from '../src/core/voyage';

const URL_OF = (v: string) => `https://windy-plugins.com/18311901/windy-plugin-voyage-tracker/${v}/plugin.min.js`;
const answer = (v: string, extra: Record<string, unknown> = {}) => ({ version: v, installUrl: URL_OF(v), ...extra });

describe('version comparison', () => {
    it('parses major.minor.patch with an optional leading v', () => {
        expect(parseVersion('0.2.1')).toEqual([0, 2, 1]);
        expect(parseVersion('v1.10.3')).toEqual([1, 10, 3]);
        expect(parseVersion(' V2.0.0 ')).toEqual([2, 0, 0]);
    });

    it('rejects anything else', () => {
        for (const v of ['', '1.2', '1.2.3.4', '1.2.x', '1.2.3-beta', 'latest', 'vv1.2.3', '-1.2.3', undefined, null, 3, {}]) {
            expect(parseVersion(v)).toBeNull();
        }
    });

    it('compares numerically: 0.2.0 < 0.2.1 < 0.2.10 < 0.3.0', () => {
        const order = ['0.2.0', '0.2.1', '0.2.10', '0.3.0'];
        for (let i = 0; i < order.length; i++) {
            for (let j = 0; j < order.length; j++) {
                expect(compareVersions(order[i], order[j])).toBe(Math.sign(i - j));
                expect(isNewer(order[i], order[j])).toBe(i > j);
            }
        }
        expect(isNewer('0.2.1', '0.2.0')).toBe(true);
        expect(isNewer('0.2.10', '0.2.9')).toBe(true);
        expect(isNewer('1.0.0', '0.99.99')).toBe(true);
        expect(isNewer('v0.2.1', '0.2.0')).toBe(true);
        expect(isNewer('0.2.0', '0.2.0')).toBe(false);
    });

    it('unparsable is never newer', () => {
        expect(isNewer('9.9', '0.2.0')).toBe(false);
        expect(isNewer('nightly', '0.2.0')).toBe(false);
        expect(isNewer('0.3.0', 'dev')).toBe(false);
        expect(compareVersions('x', '0.2.0')).toBeNull();
    });
});

describe('isCheckDue', () => {
    const now = Date.UTC(2026, 11, 14, 12);
    it('due when never tried or after 24 h', () => {
        expect(isCheckDue(undefined, now)).toBe(true);
        expect(isCheckDue(NaN, now)).toBe(true);
        expect(isCheckDue(now - CHECK_INTERVAL_MS, now)).toBe(true);
        expect(isCheckDue(now - CHECK_INTERVAL_MS - 1, now)).toBe(true);
    });
    it('not due within 24 h', () => {
        expect(isCheckDue(now, now)).toBe(false);
        expect(isCheckDue(now - CHECK_INTERVAL_MS + 1000, now)).toBe(false);
        expect(isCheckDue(now + 3600_000, now)).toBe(false);
    });
    it('due when the clock went back by more than a day', () => {
        expect(isCheckDue(now + CHECK_INTERVAL_MS + 1, now)).toBe(true);
    });
});

describe('validateLatest', () => {
    it('accepts the plugin’s own install URL for the same version', () => {
        expect(validateLatest(answer('0.2.1', { released: '2026-12-20', notes: 'Update check' }))).toEqual({
            version: '0.2.1',
            installUrl: URL_OF('0.2.1'),
            released: '2026-12-20',
            notes: 'Update check',
        });
        expect(installUrlFor('0.2.1')).toBe(URL_OF('0.2.1'));
    });

    it('rejects a URL for another version, folder, host or scheme', () => {
        const bad = [
            URL_OF('0.2.0'),
            'https://windy-plugins.com/18311901/windy-plugin-voyage-tracker/0.2.1/plugin.js',
            'https://windy-plugins.com/18311902/windy-plugin-voyage-tracker/0.2.1/plugin.min.js',
            'https://windy-plugins.com/18311901/windy-plugin-other/0.2.1/plugin.min.js',
            'http://windy-plugins.com/18311901/windy-plugin-voyage-tracker/0.2.1/plugin.min.js',
            'https://windy-plugins.com.evil.example/18311901/windy-plugin-voyage-tracker/0.2.1/plugin.min.js',
            'https://evil.example/?https://windy-plugins.com/18311901/windy-plugin-voyage-tracker/0.2.1/plugin.min.js',
            `${URL_OF('0.2.1')}?x=1`,
            ` ${URL_OF('0.2.1')}`,
            'https://windy-plugins.com/18311901/windy-plugin-voyage-tracker/0.2.1/../../evil/plugin.min.js',
        ];
        for (const installUrl of bad) {
            expect(validateLatest({ version: '0.2.1', installUrl })).toBeNull();
        }
    });

    it('rejects a missing or non-plain version', () => {
        expect(validateLatest({ installUrl: URL_OF('0.2.1') })).toBeNull();
        expect(validateLatest({ version: 'v0.2.1', installUrl: URL_OF('v0.2.1') })).toBeNull();
        expect(validateLatest({ version: '0.2', installUrl: URL_OF('0.2') })).toBeNull();
        expect(validateLatest({ version: 21, installUrl: URL_OF('21') })).toBeNull();
    });

    it('rejects non-objects and bad JSON', () => {
        for (const v of [null, undefined, 'x', 1, [answer('0.2.1')]]) {
            expect(validateLatest(v)).toBeNull();
        }
        expect(parseLatest('{"version": "0.2.1",')).toBeNull();
        expect(parseLatest('<html>rate limited</html>')).toBeNull();
        expect(parseLatest(JSON.stringify(answer('0.2.1')))?.version).toBe('0.2.1');
    });

    it('drops a malformed release date and non-text notes', () => {
        const r = validateLatest(answer('0.2.1', { released: 'yesterday', notes: { html: '<b>x</b>' } }));
        expect(r).toEqual({ version: '0.2.1', installUrl: URL_OF('0.2.1') });
    });
});

describe('notes', () => {
    it('kept as one line of plain text, at most NOTES_MAX characters', () => {
        expect(cleanNotes('  Ship info\n\tbubble\u0000 on the map ')).toBe('Ship info bubble on the map');
        const long = cleanNotes('x'.repeat(200));
        expect(long).toHaveLength(NOTES_MAX);
        expect(long?.endsWith('…')).toBe(true);
        expect(cleanNotes('   ')).toBeUndefined();
        expect(cleanNotes(5)).toBeUndefined();
    });
    it('HTML stays text (rendered as text by Svelte)', () => {
        expect(cleanNotes('<img src=x onerror=alert(1)>')).toBe('<img src=x onerror=alert(1)>');
    });
});

describe('what the user sees', () => {
    const latest = validateLatest(answer('0.2.1'))!;
    it('offers a newer version only', () => {
        expect(availableUpdate({ latest }, '0.2.0')?.version).toBe('0.2.1');
        expect(availableUpdate({ latest }, '0.2.1')).toBeNull();
        expect(availableUpdate({ latest }, '0.2.10')).toBeNull();
        expect(availableUpdate({}, '0.2.0')).toBeNull();
        expect(availableUpdate(undefined, '0.2.0')).toBeNull();
    });
    it('dismissing hides the strip for that version only', () => {
        expect(showStrip({ latest }, '0.2.0')).toBe(true);
        expect(showStrip({ latest, dismissed: '0.2.1' }, '0.2.0')).toBe(false);
        const later = validateLatest(answer('0.2.2'))!;
        expect(showStrip({ latest: later, dismissed: '0.2.1' }, '0.2.0')).toBe(true);
    });
    it('a stored answer that does not validate shows nothing', () => {
        const forged = { version: '0.2.1', installUrl: 'https://evil.example/plugin.min.js' };
        expect(showStrip({ latest: forged }, '0.2.0')).toBe(false);
        expect(sanitizeUpdateState({ latest: forged, triedAt: 'x', dismissed: 'y', checkedAt: 5 })).toEqual({ checkedAt: 5 });
        expect(sanitizeUpdateState(null)).toEqual({});
    });
});

describe('latest.json in the repository', () => {
    it('is a valid answer whose install URL is the published one', () => {
        const text = readFileSync(new URL('../latest.json', import.meta.url), 'utf8');
        const l = parseLatest(text);
        expect(l).not.toBeNull();
        expect(l!.installUrl).toBe(URL_OF(l!.version));
        expect(JSON.parse(text).notes).toBe(l!.notes);
    });
});

describe('stored data across an update', () => {
    let mem: Map<string, string>;
    const g = globalThis as { localStorage?: unknown };
    let had: unknown;
    beforeEach(() => {
        had = g.localStorage;
        mem = new Map();
        g.localStorage = {
            getItem: (k: string) => (mem.has(k) ? mem.get(k)! : null),
            setItem: (k: string, v: string) => void mem.set(k, String(v)),
            removeItem: (k: string) => void mem.delete(k),
        };
    });
    afterEach(() => {
        g.localStorage = had;
    });

    it('the update state is patched without touching the voyage or other settings', () => {
        const v = { ...emptyVoyage(), name: 'Rotterdam – Singapore', waypoints: [{ lat: 51.98, lon: 4.05 }, { lat: 1.26, lon: 103.84 }] };
        saveState(v, { weatherStepHours: 12, followShip: true, wpNumbers: false, update: { triedAt: 1, dismissed: '0.2.1' } });
        const before = JSON.parse(mem.get(STORAGE_KEY)!);
        patchStoredUpdate({ pending: '0.2.1' });
        patchStoredUpdate({ pending: undefined, failed: '0.2.1' });
        const after = JSON.parse(mem.get(STORAGE_KEY)!);
        expect(after.voyage).toEqual(before.voyage);
        const s = loadState();
        expect(s.voyage?.name).toBe('Rotterdam – Singapore');
        expect(s.voyage?.waypoints).toHaveLength(2);
        expect(s.settings).toMatchObject({ weatherStepHours: 12, followShip: true, wpNumbers: false });
        expect(s.settings.update).toEqual({ triedAt: 1, dismissed: '0.2.1', failed: '0.2.1' });
    });

    it('settings stored by 0.2.0 (no update state) still load', () => {
        mem.set(STORAGE_KEY, JSON.stringify({ settings: { weatherStepHours: 6, followShip: false, helpSeen: true } }));
        const s = loadState();
        expect(s.settings.helpSeen).toBe(true);
        expect(s.settings.update).toEqual({});
    });
});
