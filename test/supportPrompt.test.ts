import { describe, expect, it } from 'vitest';
import {
    accumulateNm,
    AFTER_SUPPORT_DAYS,
    CARD_SECONDS,
    COMPLETED_KEYS_MAX,
    isVoyageCompleted,
    markAnswer,
    markDeferred,
    markShown,
    mayPromptNow,
    nextPromptAt,
    PROMPT_EVERY_NM,
    PROMPT_GAP_DAYS,
    promptReason,
    reportedRunNm,
    sanitizeSupportState,
    supportStatus,
    voyageKey,
} from '../src/core/support';
import type { SupportState } from '../src/core/support';
import { buildTrack } from '../src/core/track';
import type { Voyage } from '../src/core/voyage';

const H = 3600_000;
const DAY = 24 * H;
const T0 = Date.UTC(2026, 11, 1, 0, 0);
const ETD = Date.UTC(2026, 11, 12, 6, 0);
const DEG_EQ_NM = (2 * Math.PI * 6378137) / 360 / 1852;

function voyage(extra: Partial<Voyage> = {}): Voyage {
    return {
        name: 'test',
        etd: ETD,
        defaultSpeedKn: 10,
        waypoints: [
            { lat: 0, lon: 0, name: 'A', kind: 'port' },
            { lat: 0, lon: 1, name: 'B' },
            { lat: 0, lon: 2, name: 'C', kind: 'port' },
        ],
        reports: [],
        ...extra,
    };
}

describe('constants', () => {
    it('as decided by the owner', () => {
        expect(PROMPT_GAP_DAYS).toBe(15);
        expect(AFTER_SUPPORT_DAYS).toBe(30);
        expect(PROMPT_EVERY_NM).toBe(1500);
        expect(CARD_SECONDS).toBe(40);
    });
});

describe('voyageKey', () => {
    it('stable for the same voyage, unchanged by reports, names and speeds', () => {
        const a = voyageKey(voyage());
        expect(a).toMatch(/^[0-9a-f]{8}$/);
        expect(voyageKey(voyage({ reports: [{ time: ETD + 3 * H, lat: 0, lon: 0.5 }] }))).toBe(a);
        expect(voyageKey(voyage({ name: 'other', defaultSpeedKn: 15 }))).toBe(a);
    });
    it('different for another voyage', () => {
        const a = voyageKey(voyage());
        expect(voyageKey(voyage({ etd: ETD + H }))).not.toBe(a);
        const v = voyage();
        v.waypoints = [...v.waypoints, { lat: 0, lon: 3 }];
        expect(voyageKey(v)).not.toBe(a);
        const w = voyage();
        w.waypoints = w.waypoints.slice(0, 2);
        expect(voyageKey(w)).not.toBe(a);
    });
    it('empty for no waypoints', () => {
        expect(voyageKey(voyage({ waypoints: [] }))).toBe('');
    });
});

describe('isVoyageCompleted', () => {
    it('needs the ETA in the past and a report', () => {
        const plain = buildTrack(voyage());
        expect(isVoyageCompleted(plain, plain.end + DAY)).toBe(false);
        const t = buildTrack(voyage({ reports: [{ time: ETD + 3 * H, lat: 0, lon: 0.5 }] }));
        expect(isVoyageCompleted(t, t.end - 1)).toBe(false);
        expect(isVoyageCompleted(t, t.end)).toBe(false);
        expect(isVoyageCompleted(t, t.end + 1)).toBe(true);
        expect(isVoyageCompleted(null, T0)).toBe(false);
    });
});

describe('reportedRunNm', () => {
    it('distance along the reported track', () => {
        expect(reportedRunNm(buildTrack(voyage()))).toBe(0);
        const t = buildTrack(voyage({ reports: [{ time: ETD + 3 * H, lat: 0, lon: 0.5 }] }));
        expect(reportedRunNm(t)).toBeCloseTo(DEG_EQ_NM / 2, 3);
        const t2 = buildTrack(voyage({ reports: [{ time: ETD + 3 * H, lat: 0, lon: 0.5 }, { time: ETD + 9 * H, lat: 0, lon: 1.5 }] }));
        expect(reportedRunNm(t2)).toBeCloseTo(DEG_EQ_NM * 1.5, 3);
    });
});

describe('accumulateNm', () => {
    it('first sight of a voyage sets a baseline with no credit', () => {
        const s = accumulateNm({}, 'aaaaaaaa', ETD + 5 * DAY, 3000);
        expect(s.nmSince ?? 0).toBe(0);
        expect(s.seen).toEqual({ key: 'aaaaaaaa', time: ETD + 5 * DAY, nm: 3000 });
    });
    it('grows by the increase when the latest report advances', () => {
        let s: SupportState = accumulateNm({}, 'aaaaaaaa', undefined, 0);
        s = accumulateNm(s, 'aaaaaaaa', ETD + DAY, 300);
        expect(s.nmSince).toBe(300);
        s = accumulateNm(s, 'aaaaaaaa', ETD + 2 * DAY, 620);
        expect(s.nmSince).toBe(620);
        // same latest report: nothing
        s = accumulateNm(s, 'aaaaaaaa', ETD + 2 * DAY, 700);
        expect(s.nmSince).toBe(620);
    });
    it('never negative; deleted and re-added reports are not counted twice', () => {
        let s: SupportState = accumulateNm({}, 'aaaaaaaa', undefined, 0);
        s = accumulateNm(s, 'aaaaaaaa', ETD + 2 * DAY, 600);
        // the latest report deleted: earlier time, shorter run
        s = accumulateNm(s, 'aaaaaaaa', ETD + DAY, 300);
        expect(s.nmSince).toBe(600);
        // re-added later with a run shorter than the high-water mark
        s = accumulateNm(s, 'aaaaaaaa', ETD + 3 * DAY, 550);
        expect(s.nmSince).toBe(600);
        s = accumulateNm(s, 'aaaaaaaa', ETD + 4 * DAY, 900);
        expect(s.nmSince).toBe(900);
    });
    it('accumulates across voyages; another voyage starts a new baseline', () => {
        let s: SupportState = accumulateNm({}, 'aaaaaaaa', undefined, 0);
        s = accumulateNm(s, 'aaaaaaaa', ETD + DAY, 1000);
        s = accumulateNm(s, 'bbbbbbbb', undefined, 0);
        s = accumulateNm(s, 'bbbbbbbb', ETD + 20 * DAY, 400);
        expect(s.nmSince).toBe(1400);
        s = accumulateNm(s, 'bbbbbbbb', ETD + 21 * DAY, 700);
        expect(s.nmSince).toBe(1700);
    });
    it('no key: unchanged', () => {
        const s = { nmSince: 5 };
        expect(accumulateNm(s, '', ETD, 100)).toBe(s);
    });
});

describe('mayPromptNow / promptReason', () => {
    const now = T0 + 100 * DAY;
    it('no history: allowed', () => {
        expect(mayPromptNow({}, now)).toBe(true);
    });
    it('15-day gap after any prompt', () => {
        expect(mayPromptNow({ promptedAt: now - 15 * DAY + 1 }, now)).toBe(false);
        expect(mayPromptNow({ promptedAt: now - 15 * DAY }, now)).toBe(true);
    });
    it('30 days after Support', () => {
        expect(mayPromptNow({ promptedAt: now - 29 * DAY, supportedAt: now - 29 * DAY }, now)).toBe(false);
        expect(mayPromptNow({ promptedAt: now - 30 * DAY, supportedAt: now - 30 * DAY }, now)).toBe(true);
    });
    it('a time far in the future (wrong clock) does not block for ever', () => {
        expect(mayPromptNow({ promptedAt: now + 16 * DAY }, now)).toBe(true);
        expect(mayPromptNow({ promptedAt: now + 2 * DAY }, now)).toBe(false);
        expect(mayPromptNow({ supportedAt: now + 31 * DAY }, now)).toBe(true);
    });
    it('reasons: completed once per voyage, then distance', () => {
        expect(promptReason({}, now, 'aaaaaaaa', false)).toBeNull();
        expect(promptReason({}, now, 'aaaaaaaa', true)).toBe('completed');
        expect(promptReason({ completed: ['aaaaaaaa'] }, now, 'aaaaaaaa', true)).toBeNull();
        expect(promptReason({ nmSince: PROMPT_EVERY_NM - 1 }, now, 'aaaaaaaa', false)).toBeNull();
        expect(promptReason({ nmSince: PROMPT_EVERY_NM }, now, 'aaaaaaaa', false)).toBe('distance');
        expect(promptReason({ nmSince: 5000, promptedAt: now - DAY }, now, 'aaaaaaaa', true)).toBeNull();
    });
});

describe('outcomes', () => {
    const now = T0 + 100 * DAY;
    it('shown: gap starts, counter restarts, completed voyage remembered', () => {
        const s = markShown({ nmSince: 1600, seen: { key: 'aaaaaaaa', time: 1, nm: 2 } }, now, 'aaaaaaaa', true);
        expect(s.promptedAt).toBe(now);
        expect(s.nmSince).toBe(0);
        expect(s.completed).toEqual(['aaaaaaaa']);
        expect(s.seen).toEqual({ key: 'aaaaaaaa', time: 1, nm: 2 });
        expect(markShown({}, now, 'aaaaaaaa', false).completed).toBeUndefined();
    });
    it('completed list is capped', () => {
        let s: SupportState = {};
        for (let i = 0; i < COMPLETED_KEYS_MAX + 5; i++) {
            s = markShown(s, now, i.toString(16).padStart(8, '0'), true);
        }
        expect(s.completed).toHaveLength(COMPLETED_KEYS_MAX);
        expect(s.completed![COMPLETED_KEYS_MAX - 1]).toBe((COMPLETED_KEYS_MAX + 4).toString(16).padStart(8, '0'));
    });
    it('Support starts the 30-day silence; Not now and no answer only the 15-day gap', () => {
        const shown = markShown({}, now, 'aaaaaaaa', true);
        const sup = markAnswer(shown, 'support', now);
        const no = markAnswer(shown, 'notNow', now);
        const auto = markAnswer(shown, 'timeout', now);
        expect(sup.supportedAt).toBe(now);
        expect(no).toEqual(shown);
        expect(auto).toEqual(shown);
        const at = (d: number) => now + d * DAY;
        expect(mayPromptNow(no, at(14))).toBe(false);
        expect(mayPromptNow(no, at(15))).toBe(true);
        expect(mayPromptNow(auto, at(15))).toBe(true);
        expect(mayPromptNow(sup, at(15))).toBe(false);
        expect(mayPromptNow(sup, at(29))).toBe(false);
        expect(mayPromptNow(sup, at(30))).toBe(true);
    });
    it('deferred (help guide opened over it): the prompt does not count, NM since then kept', () => {
        const before: SupportState = { promptedAt: now - 40 * DAY, nmSince: 1700, completed: ['bbbbbbbb'], seen: { key: 'aaaaaaaa', time: 1, nm: 1 } };
        let s = markShown(before, now, 'aaaaaaaa', true);
        s = { ...s, nmSince: 50, seen: { key: 'aaaaaaaa', time: 2, nm: 51 } };
        const d = markDeferred(s, before);
        expect(d.promptedAt).toBe(before.promptedAt);
        expect(d.completed).toEqual(['bbbbbbbb']);
        expect(d.nmSince).toBe(1750);
        expect(d.seen).toEqual({ key: 'aaaaaaaa', time: 2, nm: 51 });
        expect(promptReason(d, now + 1, 'aaaaaaaa', true)).toBe('completed');
        const fresh = markDeferred(markShown({}, now, 'aaaaaaaa', true), {});
        expect(fresh).toEqual({ nmSince: 0 });
    });
});

describe('sanitizeSupportState', () => {
    it('keeps valid fields, drops wrong types', () => {
        expect(sanitizeSupportState(null)).toEqual({});
        expect(sanitizeSupportState([1])).toEqual({});
        expect(sanitizeSupportState('x')).toEqual({});
        const ok = { promptedAt: 1, supportedAt: 2, nmSince: 3.5, seen: { key: 'abcdef01', time: 4, nm: 5 }, completed: ['abcdef01', '12345678'] };
        expect(sanitizeSupportState(ok)).toEqual(ok);
        expect(
            sanitizeSupportState({
                promptedAt: '1',
                supportedAt: NaN,
                nmSince: -4,
                seen: { key: 'XYZ', time: 1, nm: 1 },
                completed: ['abcdef01', 7, 'abcdef01', 'not-a-key'],
                extra: true,
            }),
        ).toEqual({ completed: ['abcdef01'] });
        expect(sanitizeSupportState({ seen: { key: 'abcdef01', time: 1, nm: -1 }, completed: 'x' })).toEqual({});
        const many = Array.from({ length: 30 }, (_, i) => i.toString(16).padStart(8, '0'));
        expect(sanitizeSupportState({ completed: many }).completed).toEqual(many.slice(-COMPLETED_KEYS_MAX));
    });
});

describe('About tab line', () => {
    const now = T0 + 100 * DAY;
    const fmt = (ms: number) => new Date(ms).toISOString().slice(0, 10);
    it('ready / waiting / shown, next after', () => {
        expect(supportStatus({}, now, 'aaaaaaaa', true, fmt)).toBe('ready');
        expect(supportStatus({ nmSince: 1500 }, now, 'aaaaaaaa', false, fmt)).toBe('ready');
        expect(supportStatus({ nmSince: 412.7 }, now, 'aaaaaaaa', false, fmt)).toBe('waiting for a completed voyage or 1500 NM (now 412 NM)');
        expect(supportStatus({ completed: ['aaaaaaaa'] }, now, 'aaaaaaaa', true, fmt)).toBe('waiting for a completed voyage or 1500 NM (now 0 NM)');
        const shown = markShown({}, now, 'aaaaaaaa', true);
        expect(nextPromptAt(shown, now)).toBe(now + 15 * DAY);
        expect(supportStatus(shown, now + DAY, 'aaaaaaaa', true, fmt)).toBe(`shown ${fmt(now)}, next after ${fmt(now + 15 * DAY)}`);
        const sup = markAnswer(shown, 'support', now);
        expect(nextPromptAt(sup, now + DAY)).toBe(now + 30 * DAY);
        expect(nextPromptAt(sup, now + 30 * DAY)).toBeNull();
    });
});
