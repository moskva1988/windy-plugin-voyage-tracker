import { describe, expect, it } from 'vitest';
import {
    clampPos,
    defaultPlace,
    fits,
    fromRelative,
    overlaps,
    pinLayout,
    sanitizePlaces,
    shrinkAround,
    snapPos,
    SNAP_PX,
    toRelative,
} from '../src/core/bubblePin';
import type { Rect } from '../src/core/bubblePin';

const AREA: Rect = { left: 6, top: 60, right: 314, bottom: 700 };
const BOX = { w: 150, h: 40 };

describe('pinned block: layout and defaults', () => {
    it('layout key', () => {
        expect(pinLayout(true, false)).toBe('phonePortrait');
        expect(pinLayout(true, true)).toBe('phoneLandscape');
        expect(pinLayout(false, true)).toBe('desktop');
        expect(pinLayout(false, false)).toBe('desktop');
    });

    it('desktop: top-left under the search; phone: bottom-left above the timeline', () => {
        expect(fromRelative(defaultPlace('desktop'), BOX, AREA)).toEqual({ x: 6, y: 60 });
        expect(fromRelative(defaultPlace('phonePortrait'), BOX, AREA)).toEqual({ x: 6, y: 660 });
        expect(fromRelative(defaultPlace('phoneLandscape'), BOX, AREA)).toEqual({ x: 6, y: 660 });
    });
});

describe('pinned block: clamping and snapping', () => {
    it('clamps inside the area; a block bigger than the area sticks to its left / top', () => {
        expect(clampPos({ x: -50, y: 900 }, BOX, AREA)).toEqual({ x: 6, y: 660 });
        expect(clampPos({ x: 400, y: 10 }, BOX, AREA)).toEqual({ x: 164, y: 60 });
        expect(clampPos({ x: 100, y: 100 }, { w: 500, h: 900 }, AREA)).toEqual({ x: 6, y: 60 });
    });

    it('snaps to an edge within 24 px, to a corner when near both', () => {
        expect(snapPos({ x: 6 + SNAP_PX, y: 300 }, BOX, AREA)).toEqual({ x: 6, y: 300 });
        expect(snapPos({ x: 6 + SNAP_PX + 1, y: 300 }, BOX, AREA)).toEqual({ x: 31, y: 300 });
        expect(snapPos({ x: 150, y: 650 }, BOX, AREA)).toEqual({ x: 164, y: 660 });
        expect(snapPos({ x: 100, y: 300 }, BOX, AREA)).toEqual({ x: 100, y: 300 });
    });

    it('relative place survives a change of the area (rotation, resize)', () => {
        const p = { x: 164, y: 660 }; // bottom-right corner
        const r = toRelative(p, BOX, AREA);
        expect(r).toEqual({ fx: 1, fy: 1 });
        const land: Rect = { left: 6, top: 6, right: 560, bottom: 300 };
        expect(fromRelative(r, BOX, land)).toEqual({ x: 410, y: 260 });
        const mid = toRelative({ x: 85, y: 360 }, BOX, AREA);
        expect(mid.fx).toBeCloseTo(0.5, 2);
        expect(fromRelative(mid, BOX, AREA)).toEqual({ x: 85, y: 360 });
    });

    it('fits', () => {
        expect(fits(BOX, AREA)).toBe(true);
        expect(fits({ w: 150, h: 700 }, AREA)).toBe(false);
    });
});

describe('pinned block: free area', () => {
    // windy.com phone 375 × 812 (measured): button column x 320–370 y 485–729, time bubble top 717
    const phone: Rect = { left: 6, top: 6, right: 369, bottom: 711 };
    const col: Rect = { left: 320, top: 485, right: 370, bottom: 729 };
    const tab: Rect = { left: 331, top: 417, right: 375, bottom: 473 };
    const bar: Rect = { left: 142, top: 661, right: 312, bottom: 709 };

    it('cuts each obstacle on the side that keeps the most room', () => {
        const a = shrinkAround(phone, [col, tab, bar]);
        for (const o of [col, tab, bar]) {
            expect(overlaps(a, o)).toBe(false);
        }
        expect(a.left).toBe(6);
        expect(a.right).toBe(314);
        expect(a.bottom).toBe(655);
        expect(a.top).toBe(6);
    });

    it('the default phone place is inside the area and clear of the obstacles', () => {
        const a = shrinkAround(phone, [col, tab, bar]);
        const p = fromRelative(defaultPlace('phonePortrait'), BOX, a);
        const r = { left: p.x, top: p.y, right: p.x + BOX.w, bottom: p.y + BOX.h };
        expect(r.left).toBe(6);
        expect(r.bottom).toBe(655);
        for (const o of [col, tab, bar]) {
            expect(overlaps(r, o)).toBe(false);
        }
    });

    it('an obstacle outside the area changes nothing', () => {
        expect(shrinkAround(phone, [{ left: 0, top: 790, right: 375, bottom: 812 }])).toEqual(phone);
    });
});

describe('pinned block: stored places', () => {
    it('keeps valid places only, clamped to 0…1', () => {
        expect(sanitizePlaces({ desktop: { fx: 0.2, fy: 1.4 }, phonePortrait: { fx: 'a', fy: 0 }, other: { fx: 0, fy: 0 } })).toEqual({ desktop: { fx: 0.2, fy: 1 } });
        expect(sanitizePlaces(null)).toEqual({});
        expect(sanitizePlaces([1])).toEqual({});
    });
});
