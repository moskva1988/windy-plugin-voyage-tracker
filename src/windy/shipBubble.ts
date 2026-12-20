/**
 * The ship info bubble: a small callout with a tail, drawn in a Leaflet DivIcon marker that sits
 * on the ship. The DOM is built once; every update only changes text nodes, classes and
 * transforms (checked on windy.com: 500 updates of text + transform + setLatLng took ~3 ms, and
 * the marker keeps its element). The marker itself is not interactive (pointer-events: none);
 * only the box takes the pointer, and its events are stopped so a click on the bubble neither
 * opens Windy's picker nor reaches "Add points on map" (verified with real clicks on windy.com).
 */
import type { BubbleRow, Placement, Size } from '../core/shipInfo';

/**
 * Row colours on the dark box: wind amber, waves sky blue, swell bluish green (Okabe–Ito hues,
 * colour-blind safe), rain violet (asked for by the owner), the rest neutral.
 */
export const BUBBLE_COLORS = {
    wind: '#f0b429',
    gust: '#f0b429',
    waves: '#56b4e9',
    swell: '#2fd09c',
    current: '#e2e6ea',
    rain: '#b48cff',
    temp: '#d0d4d8',
    pressure: '#d0d4d8',
    other: '#d0d4d8',
} as const;

export const BUBBLE_CSS = `
.vt-bub-icon { pointer-events: none; }
.vt-bub { position: absolute; left: 0; top: 0; pointer-events: none; }
.vt-bub__box { position: relative; pointer-events: auto; cursor: default; box-sizing: border-box;
  padding: 3px 42px 3px 7px; border-radius: 7px; background: rgb(18, 24, 32); border: 1px solid rgba(255,255,255,0.7);
  box-shadow: 0 1px 5px rgba(0,0,0,0.55); color: #fff; font: 12px/17px -apple-system, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
  white-space: nowrap; user-select: none; -webkit-user-select: none; }
.vt-bub__tail { position: absolute; width: 0; height: 0; margin-left: -7px; border: 7px solid transparent; }
.vt-bub--up .vt-bub__tail { bottom: -13px; border-top-color: rgba(255,255,255,0.7); }
.vt-bub--up .vt-bub__tail::after { content: ''; position: absolute; left: -6px; top: -8px; border: 6px solid transparent; border-top-color: rgb(18, 24, 32); }
.vt-bub--down .vt-bub__tail { top: -13px; border-bottom-color: rgba(255,255,255,0.7); }
.vt-bub--down .vt-bub__tail::after { content: ''; position: absolute; left: -6px; top: -4px; border: 6px solid transparent; border-bottom-color: rgb(18, 24, 32); }
.vt-bub__grid { display: grid; grid-template-columns: auto auto auto auto; column-gap: 5px; align-items: center; }
.vt-bub__row { display: contents; }
.vt-bub__lbl { font-weight: 600; }
.vt-bub__lbl::before { content: ''; display: inline-block; width: 7px; height: 7px; border-radius: 50%; margin: 0 4px 1px 0; background: currentColor; vertical-align: middle; }
.vt-bub__val { font-variant-numeric: tabular-nums; color: #fff; }
.vt-bub__sm { color: #c9ced4; font-size: 11px; }
.vt-bub__dir { justify-self: end; display: flex; align-items: center; justify-content: flex-end; }
.vt-bub__arr { display: block; width: 14px; height: 14px; transform-origin: 50% 50%; }
.vt-bub__arr--none { visibility: hidden; }
.vt-bub__head { display: flex; align-items: center; gap: 5px; min-height: 17px; }
.vt-bub__tag { position: absolute; right: 41px; top: 5px; font: bold 10px/13px sans-serif; padding: 0 3px; border-radius: 3px; background: #ff3b30; color: #fff; display: none; }
.vt-bub--tagged .vt-bub__box { padding-right: 60px; }
.vt-bub--tagged .vt-bub__tag { display: inline-block; }
.vt-bub__tag--dev { background: #ff4fd8; color: #000; }
.vt-bub__btn, .vt-bub__pinb { position: absolute; right: 3px; top: 3px; width: 18px; height: 17px; padding: 0; border: 0; border-radius: 3px;
  background: transparent; color: #fff; cursor: pointer; opacity: 0.85; }
.vt-bub__pinb { right: 21px; }
.vt-bub__btn:hover, .vt-bub__pinb:hover { background: rgba(255,255,255,0.18); opacity: 1; }
.vt-bub__btn svg, .vt-bub__pinb svg { display: block; margin: 0 auto; transition: transform 0.15s; }
.vt-bub--pinned .vt-bub__pinb { color: #ffb02e; opacity: 1; }
.vt-bub--pinned .vt-bub__pinb path { fill: currentColor; }
.vt-bub--open .vt-bub__btn svg { transform: rotate(180deg); }
.vt-bub__rows { display: none; margin-top: 2px; padding-top: 2px; border-top: 1px solid rgba(255,255,255,0.25); }
.vt-bub--open .vt-bub__rows { display: block; }
.vt-bub--open.vt-bub--dup .vt-bub__head { display: none; }
.vt-bub--open.vt-bub--dup .vt-bub__rows { margin-top: 0; padding-top: 0; border-top: 0; }
.vt-bub--stale .vt-bub__rows .vt-bub__val, .vt-bub--stale .vt-bub__rows .vt-bub__sm, .vt-bub--stale .vt-bub__rows .vt-bub__dir { opacity: 0.45; }
.vt-bub__grp { display: none; }
.vt-bub__row--rain .vt-bub__val { grid-column: 2 / 5; display: flex; align-items: center; }
.vt-bub__row--rain .vt-bub__sm, .vt-bub__row--rain .vt-bub__dir { display: none; }
.vt-bub__row--rain .vt-bub__grp { display: flex; align-items: center; margin-left: auto; padding-left: 10px; }
.vt-bub__rain { display: flex; gap: 1px; margin-left: 5px; color: ${BUBBLE_COLORS.rain}; }
.vt-bub__rain svg { display: block; width: 9px; height: 11px; }
.vt-bub__rain .vt-bub__flake { display: none; }
.vt-bub__rain--snow .vt-bub__drop { display: none; }
.vt-bub__rain--snow .vt-bub__flake { display: block; }
.vt-bub__rain .vt-bub__off { opacity: 0.55; }
.vt-bub__rain .vt-bub__off path { fill: none; }
.vt-bub__bolt { display: none; width: 8px; height: 11px; margin-left: 3px; color: #ffd54a; }
.vt-bub__bolt--on { display: block; }
.vt-bub__nofc { display: none; color: #c9ced4; }
.vt-bub--nofc .vt-bub__nofc { display: block; }
.vt-bub--nofc .vt-bub__rows .vt-bub__grid { display: none; }
`;

const ARROW = `<svg class="vt-bub__arr" viewBox="0 0 14 14"><path d="M7 1 L11.5 8 H8.4 V13 H5.6 V8 H2.5 Z" fill="currentColor" stroke="rgba(0,0,0,0.55)" stroke-width="0.8" stroke-linejoin="round"/></svg>`;
/** Push pin (outline; filled amber while pinned). */
const PIN = `<svg width="11" height="11" viewBox="0 0 11 11"><path d="M4 1 H7 L6.6 4.2 L8.6 6.2 H2.4 L4.4 4.2 Z M5.5 6.2 V10.2" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round" stroke-linecap="round"/></svg>`;
const CHEVRON = `<svg width="10" height="10" viewBox="0 0 10 10"><path d="M1.5 3.5 L5 7 L8.5 3.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

/** Droplet / snowflake (outline when "off", so the scale reads "2 of 3") and a small bolt. */
export const DROP = `<svg class="vt-bub__drop" viewBox="0 0 9 11"><path d="M4.5 0.8 C3.3 2.8 1 5.2 1 7.2 A3.5 3.5 0 0 0 8 7.2 C8 5.2 5.7 2.8 4.5 0.8 Z" fill="currentColor" stroke="currentColor" stroke-width="1.1" stroke-linejoin="round"/></svg>`;
export const FLAKE = `<svg class="vt-bub__flake" viewBox="0 0 9 11"><path d="M4.5 1.5 V9.5 M1 3.5 L8 7.5 M1 7.5 L8 3.5" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>`;
export const BOLT = `<svg class="vt-bub__bolt" viewBox="0 0 8 11"><path d="M5 0.5 L1 6.2 H3.8 L2.8 10.5 L7 4.6 H4.2 Z" fill="currentColor"/></svg>`;

const rowHtml = () =>
    `<div class="vt-bub__row"><span class="vt-bub__lbl"></span><span class="vt-bub__val"><span class="vt-bub__grp">${BOLT}<span class="vt-bub__rain">${(DROP + FLAKE).repeat(3)}</span></span></span><span class="vt-bub__sm"></span><span class="vt-bub__dir">${ARROW}</span></div>`;

interface RowEls {
    root: HTMLElement;
    lbl: Text;
    lblEl: HTMLElement;
    val: Text;
    sm: Text;
    arr: SVGElement;
    kind: string;
    arrow: number | undefined | null;
    valEl: HTMLElement;
    rain: HTMLElement;
    word: Text;
    bolt: SVGElement;
    rainKey: string;
}

function textNode(el: HTMLElement): Text {
    const t = document.createTextNode('');
    el.appendChild(t);
    return t;
}

const STOP_EVENTS = ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'click', 'dblclick', 'touchstart', 'touchend', 'contextmenu'];

/** HTML of the marker icon (empty container; the bubble is built into it after the marker is added). */
export const BUBBLE_ICON_HTML = '<div class="vt-bub vt-bub--up"></div>';

export class ShipBubble {
    readonly el: HTMLElement;
    private readonly box: HTMLElement;
    private readonly tail: HTMLElement;
    private readonly line: RowEls;
    private readonly rows: RowEls[];
    private size: Size | null = null;
    private place = '';

    private readonly pinBtn: HTMLButtonElement;

    constructor(el: HTMLElement, kind: 'plan' | 'dev', onToggle: () => void, onPin: () => void = () => {}) {
        this.el = el;
        el.innerHTML = `<div class="vt-bub__box"><button class="vt-bub__btn" type="button" title="More / less">${CHEVRON}</button><button class="vt-bub__pinb" type="button" title="Pin to screen">${PIN}</button><span class="vt-bub__tag${kind === 'dev' ? ' vt-bub__tag--dev' : ''}">${
            kind === 'plan' ? 'P' : 'D'
        }</span><div class="vt-bub__head"><div class="vt-bub__grid vt-bub__line">${rowHtml()}</div></div>` +
            `<div class="vt-bub__rows"><div class="vt-bub__nofc">no forecast</div><div class="vt-bub__grid">${rowHtml().repeat(4)}</div></div></div><div class="vt-bub__tail"></div>`;
        this.box = el.querySelector('.vt-bub__box') as HTMLElement;
        this.tail = el.querySelector('.vt-bub__tail') as HTMLElement;
        const mk = (root: Element): RowEls => {
            const lblEl = root.querySelector('.vt-bub__lbl') as HTMLElement;
            const valEl = root.querySelector('.vt-bub__val') as HTMLElement;
            const rain = root.querySelector('.vt-bub__rain') as HTMLElement;
            const bolt = valEl.querySelector('.vt-bub__bolt') as SVGElement;
            const grp = valEl.querySelector('.vt-bub__grp') as HTMLElement;
            // value text, then the right-hand rain group: word, bolt, droplets
            const val = document.createTextNode('');
            valEl.insertBefore(val, grp);
            const word = document.createTextNode('');
            grp.insertBefore(word, bolt);
            return {
                root: root as HTMLElement,
                lblEl,
                lbl: textNode(lblEl),
                val,
                sm: textNode(root.querySelector('.vt-bub__sm') as HTMLElement),
                arr: root.querySelector('.vt-bub__arr') as SVGElement,
                kind: '',
                arrow: null,
                valEl,
                rain,
                word,
                bolt,
                rainKey: '',
            };
        };
        const all = Array.from(el.querySelectorAll('.vt-bub__row'));
        this.line = mk(all[0]);
        this.rows = all.slice(1).map(mk);
        for (const ev of STOP_EVENTS) {
            this.box.addEventListener(ev, e => e.stopPropagation());
        }
        (el.querySelector('.vt-bub__btn') as HTMLElement).addEventListener('click', e => {
            e.preventDefault();
            e.stopPropagation();
            onToggle();
        });
        this.pinBtn = el.querySelector('.vt-bub__pinb') as HTMLButtonElement;
        this.pinBtn.addEventListener('click', e => {
            e.preventDefault();
            e.stopPropagation();
            onPin();
        });
        // phone layout (windy/phoneLayout.ts marks the page): a tap anywhere on the bubble opens / closes it
        this.box.addEventListener('click', () => {
            if (document.documentElement.classList.contains('vt-phone')) {
                onToggle();
            }
        });
    }

    private setRow(r: RowEls, row: BubbleRow): boolean {
        let changed = false;
        const set = (t: Text, v: string) => {
            if (t.nodeValue !== v) {
                t.nodeValue = v;
                changed = true;
            }
        };
        const hasDrops = row.drops !== undefined;
        set(r.lbl, row.label);
        set(r.val, row.value);
        set(r.sm, row.small ?? '');
        set(r.word, hasDrops ? row.word ?? '' : '');
        const rainKey = hasDrops ? `${row.drops}:${row.snow ? 1 : 0}:${row.thunder ? 1 : 0}` : '';
        if (rainKey !== r.rainKey) {
            r.rainKey = rainKey;
            changed = true;
            r.root.classList.toggle('vt-bub__row--rain', hasDrops);
            r.rain.classList.toggle('vt-bub__rain--snow', !!row.snow);
            r.bolt.classList.toggle('vt-bub__bolt--on', hasDrops && !!row.thunder);
            Array.from(r.rain.children).forEach((c, i) => c.classList.toggle('vt-bub__off', Math.floor(i / 2) >= (row.drops ?? 0)));
        }
        const title = row.title ?? '';
        if (r.valEl.title !== title) {
            r.valEl.title = title;
            r.lblEl.title = title;
        }
        if (r.kind !== row.kind) {
            r.kind = row.kind;
            r.lblEl.style.color = BUBBLE_COLORS[row.kind];
            r.arr.style.color = BUBBLE_COLORS[row.kind];
        }
        if (r.arrow !== row.arrow) {
            r.arrow = row.arrow;
            r.arr.classList.toggle('vt-bub__arr--none', row.arrow === undefined);
            if (row.arrow !== undefined) {
                r.arr.style.transform = `rotate(${row.arrow}deg)`;
            }
        }
        return changed;
    }

    /** The collapsed line (layer on show). `dup` hides it while open when a row below shows the same. */
    setLine(row: BubbleRow, dup: boolean): void {
        if (this.setRow(this.line, row)) {
            this.size = null;
        }
        if (this.el.classList.contains('vt-bub--dup') !== dup) {
            this.el.classList.toggle('vt-bub--dup', dup);
            this.size = null;
        }
    }

    /** Expanded rows; null = "no forecast". */
    setRows(rows: BubbleRow[] | null): void {
        this.el.classList.toggle('vt-bub--nofc', rows === null);
        let changed = false;
        (rows ?? []).forEach((r, i) => {
            if (this.rows[i]) {
                changed = this.setRow(this.rows[i], r) || changed;
            }
        });
        if (changed || rows === null) {
            this.size = null;
        }
    }

    setStale(stale: boolean): void {
        this.el.classList.toggle('vt-bub--stale', stale);
    }

    setOpen(open: boolean): void {
        if (this.el.classList.contains('vt-bub--open') !== open) {
            this.el.classList.toggle('vt-bub--open', open);
            this.size = null;
        }
    }

    setTagged(on: boolean): void {
        if (this.el.classList.contains('vt-bub--tagged') !== on) {
            this.el.classList.toggle('vt-bub--tagged', on);
            this.size = null;
        }
    }

    /** Pinned to the screen (in the dock: no tail, no placement) or on the ship. */
    setPinned(on: boolean): void {
        if (this.el.classList.contains('vt-bub--pinned') !== on) {
            this.el.classList.toggle('vt-bub--pinned', on);
            this.pinBtn.title = on ? 'Back to ship' : 'Pin to screen';
            this.pinBtn.setAttribute('aria-pressed', String(on));
            this.size = null;
            this.place = '';
        }
    }

    /** Box size (measured once per content change). */
    measure(): Size {
        if (!this.size) {
            this.size = { w: this.box.offsetWidth, h: this.box.offsetHeight };
        }
        return this.size;
    }

    setPlacement(p: Placement): void {
        const key = `${p.up}:${p.left}:${p.top}:${p.tailX}`;
        if (key === this.place) {
            return;
        }
        this.place = key;
        this.el.classList.toggle('vt-bub--up', p.up);
        this.el.classList.toggle('vt-bub--down', !p.up);
        this.el.style.transform = `translate(${p.left}px, ${p.top}px)`;
        this.tail.style.left = `${p.tailX}px`;
    }
}
