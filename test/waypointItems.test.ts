import { describe, expect, it } from 'vitest';

import type { Waypoint } from '../src/core/voyage';
import { FOLD_OVER, GROUP_PAGE, waypointItems } from '../src/core/waypointItems';

const plain = (n: number): Waypoint[] => Array.from({ length: n }, (_, i) => ({ lat: i * 0.1, lon: 100 + i * 0.1 }));

describe('waypoint list items', () => {
    it('lists a short route in full, every point an ordinary row', () => {
        const items = waypointItems(plain(FOLD_OVER), new Set());
        expect(items).toHaveLength(FOLD_OVER);
        expect(items.every(x => x.type === 'row' && !x.sub)).toBe(true);
    });

    it('folds plain points of a long route into a group between the ends', () => {
        const items = waypointItems(plain(48), new Set());
        expect(items.map(x => x.type)).toEqual(['row', 'group', 'row']);
        expect(items[1]).toMatchObject({ start: 1, end: 46 });
    });

    it('an open group lists its points as rows of the same kind as the others', () => {
        const items = waypointItems(plain(48), new Set([1]));
        const rows = items.filter(x => x.type === 'row');
        // every waypoint is there exactly once, as a row (the component draws one row markup for all)
        expect(rows.map(x => (x.type === 'row' ? x.index : -1))).toEqual(Array.from({ length: 48 }, (_, i) => i));
        expect(rows.filter(x => x.type === 'row' && x.sub)).toHaveLength(46);
    });

    it('points appended to a long route are reachable: the new run is a group that opens into rows', () => {
        const wps = [...plain(45).map((w, i) => (i % 5 === 0 ? { ...w, name: `P${i}` } : w)), ...plain(6)];
        const closed = waypointItems(wps, new Set());
        const last = closed.filter(x => x.type === 'group').pop();
        expect(last).toMatchObject({ type: 'group', end: wps.length - 2 });
        const start = last && last.type === 'group' ? last.start : -1;
        const opened = waypointItems(wps, new Set([start]));
        const subRows = opened.filter(x => x.type === 'row' && x.sub).map(x => (x.type === 'row' ? x.index : -1));
        expect(subRows).toEqual(Array.from({ length: wps.length - 1 - start }, (_, i) => start + i));
    });

    it('a point given a port call or leg settings leaves the group and is always listed', () => {
        const wps = plain(48);
        wps[20] = { ...wps[20], kind: 'port' };
        wps[30] = { ...wps[30], speedKn: 11 };
        const idx = waypointItems(wps, new Set()).filter(x => x.type === 'row').map(x => (x.type === 'row' ? x.index : -1));
        expect(idx).toEqual([0, 20, 30, 47]);
    });

    it('a very long open group is cut with a "more" line', () => {
        const items = waypointItems(plain(GROUP_PAGE + 60), new Set([1]));
        expect(items.filter(x => x.type === 'row' && x.sub)).toHaveLength(GROUP_PAGE);
        expect(items.find(x => x.type === 'more')).toMatchObject({ count: 58 });
    });
});
