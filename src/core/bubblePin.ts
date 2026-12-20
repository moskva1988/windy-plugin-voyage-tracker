/**
 * Pinned ship info block — pure geometry (no DOM): the free area of the screen, clamping and
 * snapping the block inside it, and the remembered place (relative to the free area, per layout).
 *
 * Screen coordinates are CSS px from the top-left of the viewport.
 */

export interface Rect {
    left: number;
    top: number;
    right: number;
    bottom: number;
}

export interface BoxSize {
    w: number;
    h: number;
}

export interface Pos {
    x: number;
    y: number;
}

/** Place inside the free area: 0 = left / top edge, 1 = right / bottom edge of the movable range. */
export interface RelPlace {
    fx: number;
    fy: number;
}

export type PinLayout = 'phonePortrait' | 'phoneLandscape' | 'desktop';
export const PIN_LAYOUTS: PinLayout[] = ['phonePortrait', 'phoneLandscape', 'desktop'];

/** Snap to an edge of the free area when the block is this close to it, px. */
export const SNAP_PX = 24;
/** A pointer must move this far before a press becomes a drag, px (taps on the buttons still work). */
export const DRAG_THRESHOLD_PX = 6;
/** Gap kept between the block and anything it must not cover, px. */
export const PIN_GAP = 6;

export function pinLayout(phone: boolean, landscape: boolean): PinLayout {
    return phone ? (landscape ? 'phoneLandscape' : 'phonePortrait') : 'desktop';
}

/**
 * First pin. Desktop: top-left, just under Windy's search (the top of the free area). Phone:
 * bottom-left, just above the timeline and the map time buttons — the top of a phone screen holds
 * Windy's search / start-up strip or app banners (measured on windy.com, 2026-12-20).
 */
export function defaultPlace(layout: PinLayout): RelPlace {
    return layout === 'desktop' ? { fx: 0, fy: 0 } : { fx: 0, fy: 1 };
}

const width = (r: Rect) => Math.max(0, r.right - r.left);
const height = (r: Rect) => Math.max(0, r.bottom - r.top);
const areaOf = (r: Rect) => width(r) * height(r);

export function overlaps(a: Rect, b: Rect): boolean {
    return a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
}

/**
 * The free area minus obstacles: for every obstacle that reaches into the area, the area is cut on
 * the side that keeps the most room (above, below, left or right of the obstacle, plus `gap`).
 */
export function shrinkAround(area: Rect, obstacles: Rect[], gap = PIN_GAP): Rect {
    let a = { ...area };
    for (const o of obstacles) {
        if (!overlaps(a, { left: o.left - gap, top: o.top - gap, right: o.right + gap, bottom: o.bottom + gap })) {
            continue;
        }
        const options: Rect[] = [
            { ...a, bottom: Math.min(a.bottom, o.top - gap) },
            { ...a, top: Math.max(a.top, o.bottom + gap) },
            { ...a, right: Math.min(a.right, o.left - gap) },
            { ...a, left: Math.max(a.left, o.right + gap) },
        ];
        a = options.reduce((best, r) => (areaOf(r) > areaOf(best) ? r : best), options[0]);
    }
    return a;
}

/** Top-left of the block kept inside the area (a block larger than the area sticks to its left / top). */
export function clampPos(p: Pos, box: BoxSize, area: Rect): Pos {
    const maxX = Math.max(area.left, area.right - box.w);
    const maxY = Math.max(area.top, area.bottom - box.h);
    return { x: Math.min(maxX, Math.max(area.left, p.x)), y: Math.min(maxY, Math.max(area.top, p.y)) };
}

/** Clamped, then snapped to an edge (both → a corner) within `dist` px. */
export function snapPos(p: Pos, box: BoxSize, area: Rect, dist = SNAP_PX): Pos {
    const c = clampPos(p, box, area);
    const maxX = Math.max(area.left, area.right - box.w);
    const maxY = Math.max(area.top, area.bottom - box.h);
    const x = c.x - area.left <= dist ? area.left : maxX - c.x <= dist ? maxX : c.x;
    const y = c.y - area.top <= dist ? area.top : maxY - c.y <= dist ? maxY : c.y;
    return { x, y };
}

const clamp01 = (v: number) => (Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0);

/** Absolute top-left → place relative to the movable range of the area. */
export function toRelative(p: Pos, box: BoxSize, area: Rect): RelPlace {
    const rx = width(area) - box.w;
    const ry = height(area) - box.h;
    return { fx: rx > 0 ? clamp01((p.x - area.left) / rx) : 0, fy: ry > 0 ? clamp01((p.y - area.top) / ry) : 0 };
}

/** Relative place → absolute top-left, inside the area (a right / bottom place stays at that edge). */
export function fromRelative(r: RelPlace, box: BoxSize, area: Rect): Pos {
    const rx = Math.max(0, width(area) - box.w);
    const ry = Math.max(0, height(area) - box.h);
    return clampPos({ x: Math.round(area.left + clamp01(r.fx) * rx), y: Math.round(area.top + clamp01(r.fy) * ry) }, box, area);
}

/** Does a block of this size fit in the area? */
export function fits(box: BoxSize, area: Rect): boolean {
    return box.w <= width(area) && box.h <= height(area);
}

/** Remembered places, cleaned (from settings). */
export function sanitizePlaces(v: unknown): Partial<Record<PinLayout, RelPlace>> {
    const out: Partial<Record<PinLayout, RelPlace>> = {};
    if (!v || typeof v !== 'object' || Array.isArray(v)) {
        return out;
    }
    for (const k of PIN_LAYOUTS) {
        const p = (v as Record<string, unknown>)[k] as Record<string, unknown> | undefined;
        if (p && typeof p.fx === 'number' && typeof p.fy === 'number' && Number.isFinite(p.fx) && Number.isFinite(p.fy)) {
            out[k] = { fx: clamp01(p.fx), fy: clamp01(p.fy) };
        }
    }
    return out;
}
