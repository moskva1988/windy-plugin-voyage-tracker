/**
 * The side of the ship the ship info block stands on, chosen in the side picker (the side button in
 * the block opens it; one arrow per allowed side): desktop all four sides, phone portrait top /
 * bottom, phone landscape left / right. Remembered per
 * layout (the same layouts as the pinned block's places, core/bubblePin.ts). Pure, no DOM.
 */
import { PIN_LAYOUTS } from './bubblePin';
import type { PinLayout, Rect } from './bubblePin';
import type { BubbleSide } from './shipInfo';

/** Allowed sides per layout. */
export const BUBBLE_SIDES: Record<PinLayout, readonly BubbleSide[]> = {
    desktop: ['top', 'right', 'bottom', 'left'],
    phonePortrait: ['top', 'bottom'],
    phoneLandscape: ['left', 'right'],
};

export const DEFAULT_SIDE: Record<PinLayout, BubbleSide> = { desktop: 'top', phonePortrait: 'top', phoneLandscape: 'right' };

/** The side to use in a layout: the stored one when allowed there, else the default. */
export function sideFor(layout: PinLayout, stored: unknown): BubbleSide {
    return BUBBLE_SIDES[layout].includes(stored as BubbleSide) ? (stored as BubbleSide) : DEFAULT_SIDE[layout];
}

/** Arrow titles in the side picker. */
export const SIDE_TITLES: Record<BubbleSide, string> = { top: 'Top', right: 'Right', bottom: 'Bottom', left: 'Left' };

/**
 * Grid cell (row, column, from 1) of each arrow in the side picker: all four sides → a cross (up on
 * top, left and right in the middle row, down at the bottom); up / down only → one above the other;
 * left / right only → side by side.
 */
export function pickerCells(sides: readonly BubbleSide[]): Array<{ side: BubbleSide; row: number; col: number }> {
    const v = sides.includes('top') || sides.includes('bottom');
    const h = sides.includes('left') || sides.includes('right');
    const cross: Record<BubbleSide, [number, number]> = { top: [1, 2], left: [2, 1], right: [2, 3], bottom: [3, 2] };
    const column: Record<BubbleSide, [number, number]> = { top: [1, 1], bottom: [2, 1], left: [1, 1], right: [1, 2] };
    const cells = v && h ? cross : column;
    return sides.map(side => ({ side, row: cells[side][0], col: cells[side][1] }));
}

/** Margin of the side picker to the edge of the map view, px */
export const PICK_EDGE = 6;

/**
 * Top-left (screen px) of the side picker of size `size`, next to the side button `btn`: right of it,
 * or left of it when the view has no room there; vertically centred on the button; always kept
 * inside `view` (as far as it fits).
 */
/**
 * Top-left (screen px) of the note panel of size `size` under its anchor (the "today" mark), centred
 * on it; above the anchor when the view has no room below; always kept inside `view`.
 */
export function placeNote(anchor: Rect, size: { w: number; h: number }, view: Rect, gap = 5): { x: number; y: number } {
    const minX = view.left + PICK_EDGE;
    const maxX = view.right - PICK_EDGE - size.w;
    const minY = view.top + PICK_EDGE;
    const maxY = view.bottom - PICK_EDGE - size.h;
    let y = anchor.bottom + gap;
    if (y > maxY) {
        y = anchor.top - gap - size.h;
    }
    y = Math.max(minY, Math.min(y, maxY));
    const x = Math.max(minX, Math.min((anchor.left + anchor.right) / 2 - size.w / 2, maxX));
    return { x: Math.round(x), y: Math.round(y) };
}

export function placePicker(btn: Rect, size: { w: number; h: number }, view: Rect, gap = 4): { x: number; y: number } {
    const minX = view.left + PICK_EDGE;
    const maxX = view.right - PICK_EDGE - size.w;
    const minY = view.top + PICK_EDGE;
    const maxY = view.bottom - PICK_EDGE - size.h;
    let x = btn.right + gap;
    if (x > maxX) {
        x = btn.left - gap - size.w;
    }
    x = Math.max(minX, Math.min(x, maxX));
    let y = (btn.top + btn.bottom) / 2 - size.h / 2;
    y = Math.max(minY, Math.min(y, maxY));
    return { x: Math.round(x), y: Math.round(y) };
}

/** Remembered sides, cleaned (from settings): only known layouts with a side allowed there. */
export function sanitizeSides(v: unknown): Partial<Record<PinLayout, BubbleSide>> {
    const out: Partial<Record<PinLayout, BubbleSide>> = {};
    if (!v || typeof v !== 'object' || Array.isArray(v)) {
        return out;
    }
    for (const k of PIN_LAYOUTS) {
        const s = (v as Record<string, unknown>)[k];
        if (BUBBLE_SIDES[k].includes(s as BubbleSide)) {
            out[k] = s as BubbleSide;
        }
    }
    return out;
}
