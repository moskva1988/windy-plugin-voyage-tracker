/**
 * The pinned ship info block(s): a small fixed box on the screen, not tied to the ship. It holds the
 * bubble element(s) moved out of their map markers (plan first, deviation second), can be dragged
 * with a finger or the mouse, and is kept inside the FREE AREA of the screen:
 *
 *   measured  Windy's `#search` (its bottom is the top of the area, when it is shown), the phone
 *             timeline `#plugin-mobile-calendar` and time bubble `.timecode`, Windy's phone button
 *             column `section.mobile-ui`, our drawer tab `.vt-m-tab` and time buttons `.vt-m-bar`,
 *             the plugin pane on desktop (the left edge of `.vt`)
 *   constant  desktop: 70 px at the top when `#search` is not found, 100 px at the bottom (Windy's
 *             desktop timeline — not measured); phone: 100 px at the bottom when the timeline is not
 *             found; 6 px gap everywhere
 *
 * The place is stored relative to the free area, per layout (phone portrait, phone landscape,
 * desktop), and re-applied on resize / rotation. Pure geometry: core/bubblePin.ts.
 */
import { clampPos, defaultPlace, DRAG_THRESHOLD_PX, fits, fromRelative, PIN_GAP, pinLayout, shrinkAround, snapPos, toRelative } from '../core/bubblePin';
import type { BoxSize, PinLayout, Pos, Rect, RelPlace } from '../core/bubblePin';

const DESKTOP_TOP = 70;
const DESKTOP_BOTTOM = 100;
const PHONE_BOTTOM = 100;

export const DOCK_CSS = `
.vt-dock { position: fixed; left: 0; top: 0; display: flex; flex-direction: column; align-items: flex-start; gap: 4px;
  pointer-events: none; touch-action: none; }
.vt-dock:empty { display: none; }
html.vt-phone:not(.vt-phone--hidden) .vt-dock { display: none; }
.vt-dock .vt-bub { position: relative; transform: none !important; }
.vt-dock .vt-bub__tail { display: none; }
.vt-dock .vt-bub__box { cursor: grab; touch-action: none; }
.vt-dock--drag .vt-bub__box { cursor: grabbing; }
`;

function rectOf(el: Element | null): Rect | null {
    if (!el) {
        return null;
    }
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) {
        return null;
    }
    return { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
}

function union(rs: Array<Rect | null>): Rect | null {
    const list = rs.filter((r): r is Rect => !!r);
    if (!list.length) {
        return null;
    }
    return {
        left: Math.min(...list.map(r => r.left)),
        top: Math.min(...list.map(r => r.top)),
        right: Math.max(...list.map(r => r.right)),
        bottom: Math.max(...list.map(r => r.bottom)),
    };
}

/** The free area of the screen for the pinned block. */
export function measureFreeArea(phone: boolean): Rect {
    const vw = innerWidth;
    const vh = innerHeight;
    const g = PIN_GAP;
    const search = rectOf(document.querySelector('#search'));
    const searchTop = search && search.top < vh / 2 ? search.bottom + g : null;
    if (!phone) {
        const pane = rectOf(document.querySelector('.vt'));
        const right = pane && pane.left > vw / 3 ? pane.left - g : vw - g;
        return { left: g, top: searchTop ?? DESKTOP_TOP, right, bottom: vh - DESKTOP_BOTTOM };
    }
    let bottom = Infinity;
    for (const sel of ['#plugin-mobile-calendar', '.timecode']) {
        const r = rectOf(document.querySelector(sel));
        if (r && r.top > vh / 2) {
            bottom = Math.min(bottom, r.top - g);
        }
    }
    const area: Rect = { left: g, top: searchTop ?? g, right: vw - g, bottom: Number.isFinite(bottom) ? bottom : vh - PHONE_BOTTOM };
    const col = union(
        Array.from(document.querySelectorAll('section.mobile-ui .mobile-ui__icon, section.mobile-ui .mobile-ui__avatar, section.mobile-ui .mobile-ui__hamburger-icon'))
            .map(rectOf)
            .filter(r => !!r && r.left > vw / 2),
    );
    const bar = document.querySelector<HTMLElement>('.vt-m-bar');
    const obstacles = [col, rectOf(document.querySelector('.vt-m-tab')), bar && !bar.hidden ? union(Array.from(bar.children).map(rectOf)) : null];
    return shrinkAround(area, obstacles.filter((r): r is Rect => !!r));
}

export interface DockCallbacks {
    /** Remembered place for a layout (undefined = default) */
    place(layout: PinLayout): RelPlace | undefined;
    /** The block was dropped: remember this place */
    onPlace(layout: PinLayout, place: RelPlace): void;
    /** Phone: the open block does not fit the free area (asked once per pin) */
    onTooBig(): void;
}

export class BubbleDock {
    readonly el: HTMLDivElement;
    private pos: Pos | null = null;
    private raf = 0;
    private tooBigAsked = false;
    private drag: { id: number; x0: number; y0: number; start: Pos; box: BoxSize; area: Rect; moving: boolean } | null = null;
    private noClick = false;
    private late: ReturnType<typeof setTimeout> | undefined;
    private readonly cleanup: Array<() => void> = [];

    constructor(private readonly cb: DockCallbacks) {
        this.el = document.createElement('div');
        this.el.className = 'vt-dock';
        document.body.appendChild(this.el);
        const on = <K extends keyof HTMLElementEventMap>(type: K, f: (e: HTMLElementEventMap[K]) => void) => {
            this.el.addEventListener(type, f, true);
            this.cleanup.push(() => this.el.removeEventListener(type, f, true));
        };
        on('pointerdown', e => this.down(e));
        on('pointermove', e => this.move(e));
        on('pointerup', e => this.up(e));
        on('pointercancel', () => this.end());
        on('click', e => {
            if (this.noClick) {
                this.noClick = false;
                e.preventDefault();
                e.stopPropagation();
            }
        });
        // again a little later: the phone tab and time bar are re-placed after the same resize
        const relayout = () => {
            this.schedule();
            clearTimeout(this.late);
            this.late = setTimeout(() => this.schedule(), 350);
        };
        addEventListener('resize', relayout);
        this.cleanup.push(() => removeEventListener('resize', relayout));
        const land = typeof matchMedia === 'function' ? matchMedia('(orientation: landscape)') : null;
        land?.addEventListener?.('change', relayout);
        this.cleanup.push(() => land?.removeEventListener?.('change', relayout));
        // the phone drawer shows / hides (class on <html>): the time bar comes and goes
        if (typeof MutationObserver === 'function') {
            const mo = new MutationObserver(relayout);
            mo.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
            this.cleanup.push(() => mo.disconnect());
        }
    }

    /** Adds a bubble element (plan before deviation). */
    add(bubbleEl: HTMLElement, first: boolean): void {
        if (first) {
            this.el.prepend(bubbleEl);
        } else {
            this.el.append(bubbleEl);
        }
        this.schedule();
    }

    /** A new pin: the too-big check may run again. */
    resetTooBig(): void {
        this.tooBigAsked = false;
    }

    private get phone(): boolean {
        return document.documentElement.classList.contains('vt-phone');
    }

    get layout(): PinLayout {
        return pinLayout(this.phone, innerWidth > innerHeight);
    }

    schedule(): void {
        if (this.raf || this.drag?.moving) {
            return;
        }
        const run = () => {
            this.raf = 0;
            this.apply();
        };
        this.raf = typeof requestAnimationFrame === 'function' ? requestAnimationFrame(run) : (setTimeout(run, 16) as unknown as number);
    }

    private size(): BoxSize {
        return { w: this.el.offsetWidth, h: this.el.offsetHeight };
    }

    /** Places the dock from the remembered (or default) place, inside the current free area. */
    apply(): void {
        const box = this.size();
        if (!box.w || !box.h) {
            return; // empty or hidden (phone drawer open)
        }
        const area = measureFreeArea(this.phone);
        const layout = this.layout;
        if (this.phone && !this.tooBigAsked && !fits(box, area) && this.el.querySelector('.vt-bub--open')) {
            this.tooBigAsked = true;
            this.cb.onTooBig();
        }
        this.setPos(fromRelative(this.cb.place(layout) ?? defaultPlace(layout), box, area));
        this.el.dataset.area = `${Math.round(area.left)},${Math.round(area.top)},${Math.round(area.right)},${Math.round(area.bottom)}`;
    }

    private setPos(p: Pos): void {
        this.pos = p;
        this.el.style.left = `${Math.round(p.x)}px`;
        this.el.style.top = `${Math.round(p.y)}px`;
    }

    private down(e: PointerEvent): void {
        if (e.button > 0 || !this.pos) {
            return;
        }
        this.noClick = false;
        this.drag = { id: e.pointerId, x0: e.clientX, y0: e.clientY, start: { ...this.pos }, box: this.size(), area: measureFreeArea(this.phone), moving: false };
    }

    private move(e: PointerEvent): void {
        const d = this.drag;
        if (!d || e.pointerId !== d.id) {
            return;
        }
        const dx = e.clientX - d.x0;
        const dy = e.clientY - d.y0;
        if (!d.moving) {
            if (Math.hypot(dx, dy) < DRAG_THRESHOLD_PX) {
                return;
            }
            d.moving = true;
            this.el.classList.add('vt-dock--drag');
            try {
                this.el.setPointerCapture(d.id);
            } catch {
                /* synthetic or finished pointer */
            }
        }
        e.preventDefault();
        e.stopPropagation();
        this.setPos(clampPos({ x: d.start.x + dx, y: d.start.y + dy }, d.box, d.area));
    }

    private up(e: PointerEvent): void {
        const d = this.drag;
        if (!d || e.pointerId !== d.id) {
            return;
        }
        if (d.moving && this.pos) {
            e.preventDefault();
            e.stopPropagation();
            const p = snapPos(this.pos, d.box, d.area);
            this.setPos(p);
            this.noClick = true;
            setTimeout(() => (this.noClick = false), 500);
            this.cb.onPlace(this.layout, toRelative(p, d.box, d.area));
        }
        this.end();
    }

    private end(): void {
        if (this.drag) {
            try {
                this.el.releasePointerCapture(this.drag.id);
            } catch {
                /* not captured */
            }
        }
        this.drag = null;
        this.el.classList.remove('vt-dock--drag');
    }

    destroy(): void {
        if (this.raf && typeof cancelAnimationFrame === 'function') {
            cancelAnimationFrame(this.raf);
        }
        clearTimeout(this.late);
        this.cleanup.forEach(f => f());
        this.el.remove();
    }
}
