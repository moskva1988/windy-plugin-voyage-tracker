/**
 * The ship info bubble: a small callout with a tail, drawn in a Leaflet DivIcon marker that sits
 * on the ship. The DOM is built once; every update only changes text nodes, classes and
 * transforms (checked on windy.com: 500 updates of text + transform + setLatLng took ~3 ms, and
 * the marker keeps its element). The marker itself is not interactive (pointer-events: none);
 * only the box takes the pointer, and its events are stopped so a click on the bubble neither
 * opens Windy's picker nor reaches "Add points on map" (verified with real clicks on windy.com).
 */
import type { BubbleRow, BubbleSide, Placement, Size } from '../core/shipInfo';
import { BUBBLE_SIDES, pickerCells, placeNote, placePicker, SIDE_TITLES } from '../core/bubbleSide';
import type { Rect } from '../core/bubblePin';

/**
 * Row colours on the dark box: wind amber, waves sky blue, swell bluish green (Okabe–Ito hues,
 * colour-blind safe), rain violet (asked for by the owner), the rest neutral. The Temp row keeps a
 * neutral dot and colours its two parts: air vermilion, sea reddish purple (Okabe–Ito hues,
 * lightened for the dark box; each part also carries its word, "air" / "sea").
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

/** Temp row parts: air (Okabe–Ito vermilion, lightened), sea (Okabe–Ito reddish purple, lightened). */
export const TEMP_COLORS = { air: '#ff8a5c', sea: '#e993c8' } as const;

export const BUBBLE_CSS = `
.vt-bub-icon { pointer-events: none; }
.vt-bub { position: absolute; left: 0; top: 0; pointer-events: none; }
.vt-bub__box { position: relative; pointer-events: auto; cursor: default; box-sizing: border-box;
  padding: 3px 24px 3px 7px; border-radius: 7px; background: rgb(18, 24, 32); border: 1px solid rgba(255,255,255,0.7);
  box-shadow: 0 1px 5px rgba(0,0,0,0.55); color: #fff; font: 12px/17px -apple-system, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
  white-space: nowrap; user-select: none; -webkit-user-select: none; }
.vt-bub__tail { position: absolute; width: 0; height: 0; margin-left: -7px; border: 7px solid transparent; }
.vt-bub--up .vt-bub__tail { bottom: -13px; border-top-color: rgba(255,255,255,0.7); }
.vt-bub--up .vt-bub__tail::after { content: ''; position: absolute; left: -6px; top: -8px; border: 6px solid transparent; border-top-color: rgb(18, 24, 32); }
.vt-bub--down .vt-bub__tail { top: -13px; border-bottom-color: rgba(255,255,255,0.7); }
.vt-bub--down .vt-bub__tail::after { content: ''; position: absolute; left: -6px; top: -4px; border: 6px solid transparent; border-bottom-color: rgb(18, 24, 32); }
/* beside the ship: the tail on the box's side edge, pointing at the ship */
.vt-bub--right .vt-bub__tail, .vt-bub--left .vt-bub__tail { margin-left: 0; margin-top: -7px; }
.vt-bub--right .vt-bub__tail { left: -13px; border-right-color: rgba(255,255,255,0.7); }
.vt-bub--right .vt-bub__tail::after { content: ''; position: absolute; left: -4px; top: -6px; border: 6px solid transparent; border-right-color: rgb(18, 24, 32); }
.vt-bub--left .vt-bub__tail { right: -13px; border-left-color: rgba(255,255,255,0.7); }
.vt-bub--left .vt-bub__tail::after { content: ''; position: absolute; left: -8px; top: -6px; border: 6px solid transparent; border-left-color: rgb(18, 24, 32); }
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
.vt-bub__tag { position: absolute; right: 24px; top: 5px; font: bold 10px/13px sans-serif; padding: 0 3px; border-radius: 3px; background: #ff3b30; color: #fff; display: none; }
.vt-bub--tagged .vt-bub__box { padding-right: 42px; }
.vt-bub--tagged .vt-bub__tag { display: inline-block; }
.vt-bub__tag--dev { background: #ff4fd8; color: #000; }
/* the buttons, one column at the right edge over the block's whole height, which they share equally: more / less,
   side, pin; collapsed: only more / less; pinned: no side (the other two share the height) */
.vt-bub__btns { position: absolute; right: 3px; top: 3px; bottom: 3px; display: flex; flex-direction: column; gap: 3px; }
.vt-bub__btn, .vt-bub__sideb, .vt-bub__pinb { display: flex; align-items: center; justify-content: center; flex: 1 1 0; min-height: 0; width: 18px; padding: 0; border: 0; border-radius: 3px;
  background: transparent; color: #fff; cursor: pointer; opacity: 0.85; }
.vt-bub__sideb, .vt-bub__pinb { display: none; }
.vt-bub--open .vt-bub__sideb, .vt-bub--open .vt-bub__pinb { display: flex; }
.vt-bub--open.vt-bub--pinned .vt-bub__sideb { display: none; }
.vt-bub--open .vt-bub__box { min-height: 63px; }
.vt-bub__btn:hover, .vt-bub__sideb:hover, .vt-bub__pinb:hover { background: rgba(255,255,255,0.18); opacity: 1; }
.vt-bub__btn svg, .vt-bub__sideb svg, .vt-bub__pinb svg { display: block; margin: 0 auto; transition: transform 0.15s; }
.vt-bub__sideb--on { background: rgba(255,255,255,0.18); opacity: 1; }
/* side picker: one arrow per allowed side, the chosen one amber (phone sizes: windy/phoneLayout.ts) */
.vt-bub__pick { position: absolute; left: 0; top: 0; z-index: 5; display: grid; gap: 2px; padding: 3px; border-radius: 6px; cursor: default;
  background: rgb(18, 24, 32); border: 1px solid rgba(255,255,255,0.7); box-shadow: 0 1px 6px rgba(0,0,0,0.6); }
.vt-bub__arw { display: flex; align-items: center; justify-content: center; width: 20px; height: 18px; padding: 0; border: 0; border-radius: 3px;
  background: rgba(255,255,255,0.1); color: #fff; cursor: pointer; }
.vt-bub__arw:hover { background: rgba(255,255,255,0.25); }
.vt-bub__arw svg { display: block; width: 12px; height: 12px; }
.vt-bub__arw--on, .vt-bub__arw--on:hover { background: #ffb02e; color: #000; }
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
.vt-bub__tmp { display: none; }
.vt-bub__row--temp .vt-bub__val { grid-column: 2 / 5; }
.vt-bub__row--temp .vt-bub__sm, .vt-bub__row--temp .vt-bub__dir { display: none; }
.vt-bub__row--temp .vt-bub__tmp { display: inline-flex; gap: 8px; }
.vt-bub__air { color: ${TEMP_COLORS.air}; }
.vt-bub__sea { color: ${TEMP_COLORS.sea}; }
/* live ship: the sea value and its "today" mark sit in a box of their own, so "today" reads as the sea value's only */
.vt-bub__seabox { display: inline-flex; align-items: center; gap: 5px; }
.vt-bub__seabox--on { padding: 0 5px; border-radius: 4px; background: rgba(233,147,200,0.12); box-shadow: inset 0 0 0 1px rgba(233,147,200,0.6); }
.vt-bub__today { display: none; align-items: center; gap: 3px; color: #aeb6bd; font-size: 0.85em; cursor: pointer; }
.vt-bub__today:hover, .vt-bub__today--tip { color: #fff; }
/* the note of the "today" mark: shown on hover and on a press (a press keeps it until the next press anywhere) */
.vt-bub__tip { position: absolute; left: 0; top: 0; z-index: 6; box-sizing: border-box; width: max-content; max-width: 230px; padding: 6px 9px; border-radius: 6px; cursor: default;
  background: rgb(18, 24, 32); border: 1px solid rgba(255,255,255,0.7); box-shadow: 0 1px 6px rgba(0,0,0,0.6);
  color: #fff; font: 12px/1.4 sans-serif; white-space: pre-line; text-shadow: none; }
.vt-bub__today--on { display: inline-flex; }
.vt-bub__info { display: inline-flex; align-items: center; justify-content: center; box-sizing: border-box; width: 11px; height: 11px;
  border: 1px solid currentColor; border-radius: 50%; font: italic 700 8px/1 Georgia, 'Times New Roman', serif; }
.vt-bub__row--off { display: none; }
.vt-bub--log .vt-bub__box { border-color: #ffb02e; box-shadow: 0 0 0 1px #ffb02e, 0 1px 5px rgba(0,0,0,0.55); }
.vt-bub--log .vt-bub__line .vt-bub__lbl, .vt-bub--log .vt-bub__line .vt-bub__val { color: #ffb02e !important; }
.vt-bub__nofc { display: none; color: #c9ced4; }
.vt-bub--nofc .vt-bub__nofc { display: block; }
.vt-bub--nofc .vt-bub__rows .vt-bub__grid { display: none; }
`;

const ARROW = `<svg class="vt-bub__arr" viewBox="0 0 14 14"><path d="M7 1 L11.5 8 H8.4 V13 H5.6 V8 H2.5 Z" fill="currentColor" stroke="rgba(0,0,0,0.55)" stroke-width="0.8" stroke-linejoin="round"/></svg>`;
/** Push pin (outline; filled amber while pinned). */
const PIN = `<svg width="11" height="11" viewBox="0 0 11 11"><path d="M4 1 H7 L6.6 4.2 L8.6 6.2 H2.4 L4.4 4.2 Z M5.5 6.2 V10.2" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round" stroke-linecap="round"/></svg>`;
/** Side button: four arrows out of the centre (opens the side picker). */
const SIDE = `<svg width="11" height="11" viewBox="0 0 11 11"><path d="M5.5 1 V10 M1 5.5 H10 M3.9 2.6 L5.5 1 L7.1 2.6 M3.9 8.4 L5.5 10 L7.1 8.4 M2.6 3.9 L1 5.5 L2.6 7.1 M8.4 3.9 L10 5.5 L8.4 7.1" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
/** Picker arrow (drawn pointing up, turned per side). */
const ARW = `<svg viewBox="0 0 12 12"><path d="M6 10.5 V1.8 M2.4 5.4 L6 1.8 L9.6 5.4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
const ARW_TURN: Record<BubbleSide, number> = { top: 0, right: 90, bottom: 180, left: 270 };
const CHEVRON = `<svg width="10" height="10" viewBox="0 0 10 10"><path d="M1.5 3.5 L5 7 L8.5 3.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

/** Droplet / snowflake (outline when "off", so the scale reads "2 of 3") and a small bolt. */
export const DROP = `<svg class="vt-bub__drop" viewBox="0 0 9 11"><path d="M4.5 0.8 C3.3 2.8 1 5.2 1 7.2 A3.5 3.5 0 0 0 8 7.2 C8 5.2 5.7 2.8 4.5 0.8 Z" fill="currentColor" stroke="currentColor" stroke-width="1.1" stroke-linejoin="round"/></svg>`;
export const FLAKE = `<svg class="vt-bub__flake" viewBox="0 0 9 11"><path d="M4.5 1.5 V9.5 M1 3.5 L8 7.5 M1 7.5 L8 3.5" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>`;
export const BOLT = `<svg class="vt-bub__bolt" viewBox="0 0 8 11"><path d="M5 0.5 L1 6.2 H3.8 L2.8 10.5 L7 4.6 H4.2 Z" fill="currentColor"/></svg>`;

const rowHtml = () =>
    `<div class="vt-bub__row"><span class="vt-bub__lbl"></span><span class="vt-bub__val"><span class="vt-bub__tmp"><span class="vt-bub__air"></span><span class="vt-bub__seabox"><span class="vt-bub__sea"></span><span class="vt-bub__today">today<span class="vt-bub__info">i</span></span></span></span><span class="vt-bub__grp">${BOLT}<span class="vt-bub__rain">${(DROP + FLAKE).repeat(3)}</span></span></span><span class="vt-bub__sm"></span><span class="vt-bub__dir">${ARROW}</span></div>`;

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
    air: Text;
    sea: Text;
    airEl: HTMLElement;
    seaEl: HTMLElement;
    todayEl: HTMLElement;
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
    private readonly sideBtn: HTMLButtonElement;
    private readonly onSide: (side: BubbleSide) => void;
    private allowed: readonly BubbleSide[] = BUBBLE_SIDES.desktop;
    private pick: HTMLElement | null = null;
    private offOutside: (() => void) | null = null;
    /** The open note of the "today" mark, its anchor, and whether a press (not just the pointer over it) opened it */
    private tip: HTMLElement | null = null;
    private tipAnchor: HTMLElement | null = null;
    private tipKept = false;
    private offTipOutside: (() => void) | null = null;

    constructor(el: HTMLElement, kind: 'plan' | 'dev', onToggle: () => void, onPin: () => void = () => {}, onSide: (side: BubbleSide) => void = () => {}) {
        this.onSide = onSide;
        this.el = el;
        el.innerHTML = `<div class="vt-bub__box"><div class="vt-bub__btns"><button class="vt-bub__btn" type="button" title="More / less">${CHEVRON}</button><button class="vt-bub__sideb" type="button" title="Side" aria-haspopup="true" aria-expanded="false">${SIDE}</button><button class="vt-bub__pinb" type="button" title="Pin to screen">${PIN}</button></div><span class="vt-bub__tag${kind === 'dev' ? ' vt-bub__tag--dev' : ''}">${
            kind === 'plan' ? 'P' : 'D'
        }</span><div class="vt-bub__head"><div class="vt-bub__grid vt-bub__line">${rowHtml()}</div></div>` +
            `<div class="vt-bub__rows"><div class="vt-bub__nofc">no forecast</div><div class="vt-bub__grid">${rowHtml().repeat(5)}</div></div></div><div class="vt-bub__tail"></div>`;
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
            const airEl = root.querySelector('.vt-bub__air') as HTMLElement;
            const seaEl = root.querySelector('.vt-bub__sea') as HTMLElement;
            const todayEl = root.querySelector('.vt-bub__today') as HTMLElement;
            // the "today" mark: the pointer over it shows the note, a press keeps it (phone: the only way); nothing reaches the box or the map
            for (const ev of STOP_EVENTS) {
                todayEl.addEventListener(ev, e => e.stopPropagation());
            }
            todayEl.addEventListener('click', e => {
                e.preventDefault();
                if (this.tip && this.tipAnchor === todayEl && this.tipKept) {
                    this.closeTip();
                } else {
                    this.openTip(todayEl, true);
                }
            });
            todayEl.addEventListener('mouseenter', () => {
                if (!this.tip) {
                    this.openTip(todayEl, false);
                }
            });
            todayEl.addEventListener('mouseleave', () => {
                if (this.tip && !this.tipKept) {
                    this.closeTip();
                }
            });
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
                air: textNode(airEl),
                sea: textNode(seaEl),
                airEl,
                seaEl,
                todayEl,
            };
        };
        const all = Array.from(el.querySelectorAll('.vt-bub__row'));
        this.line = mk(all[0]);
        this.rows = all.slice(1).map(mk);
        // the optional Temp slot stays hidden until a Temp row arrives
        this.rows.slice(4).forEach(r => r.root.classList.add('vt-bub__row--off'));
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
        this.sideBtn = el.querySelector('.vt-bub__sideb') as HTMLButtonElement;
        this.sideBtn.addEventListener('click', e => {
            e.preventDefault();
            e.stopPropagation();
            if (this.pick) {
                this.closePicker();
            } else {
                this.openPicker();
            }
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
        // Temp row: the air and sea parts, each in its own colour; a part without a value is not shown
        const isTemp = row.air !== undefined || row.sea !== undefined;
        set(r.air, row.air ?? '');
        set(r.sea, row.sea ?? '');
        if (r.root.classList.contains('vt-bub__row--temp') !== isTemp) {
            r.root.classList.toggle('vt-bub__row--temp', isTemp);
            changed = true;
        }
        r.airEl.style.display = row.air ? '' : 'none';
        r.seaEl.style.display = row.sea ? '' : 'none';
        // live ship: "today" and an info mark after the sea value (hover: no forecast for sea temperature)
        const seaNote = row.sea ? row.seaNote ?? '' : '';
        if ((r.todayEl.dataset.note ?? '') !== seaNote) {
            const shown = !!r.todayEl.dataset.note !== !!seaNote;
            r.todayEl.dataset.note = seaNote;
            r.todayEl.classList.toggle('vt-bub__today--on', !!seaNote);
            r.todayEl.parentElement?.classList.toggle('vt-bub__seabox--on', !!seaNote);
            if (this.tipAnchor === r.todayEl) {
                if (seaNote && this.tip) {
                    this.tip.textContent = seaNote;
                } else {
                    this.closeTip();
                }
            }
            changed = changed || shown;
        }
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

    /** Expanded rows; null = "no forecast". Row slots without a row (the Temp row is optional) are hidden. */
    setRows(rows: BubbleRow[] | null): void {
        this.el.classList.toggle('vt-bub--nofc', rows === null);
        let changed = false;
        (rows ?? []).forEach((r, i) => {
            if (this.rows[i]) {
                changed = this.setRow(this.rows[i], r) || changed;
            }
        });
        if (rows) {
            this.rows.forEach((el, i) => {
                const off = i >= rows.length;
                if (el.root.classList.contains('vt-bub__row--off') !== off) {
                    el.root.classList.toggle('vt-bub__row--off', off);
                    changed = true;
                }
            });
        }
        if (changed || rows === null) {
            this.size = null;
        }
    }

    /** Shows a logged moment (voyage log), not the live forecast: amber frame and line. */
    setLogged(on: boolean): void {
        this.el.classList.toggle('vt-bub--log', on);
    }

    setStale(stale: boolean): void {
        this.el.classList.toggle('vt-bub--stale', stale);
    }

    setOpen(open: boolean): void {
        if (!open) {
            this.closePicker();
            this.closeTip();
        }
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
        if (on) {
            this.closePicker();
        }
        if (this.el.classList.contains('vt-bub--pinned') !== on) {
            this.el.classList.toggle('vt-bub--pinned', on);
            this.pinBtn.title = on ? 'Back to ship' : 'Pin to screen';
            this.pinBtn.setAttribute('aria-pressed', String(on));
            this.size = null;
            this.place = '';
        }
    }

    /**
     * The chosen side and the sides allowed in the current layout (the picker's arrows); where the
     * block stands comes with setPlacement. Other allowed sides (rotation) close an open picker.
     */
    setSide(side: BubbleSide, allowed: readonly BubbleSide[]): void {
        if (allowed.join() !== this.allowed.join()) {
            this.closePicker();
            this.allowed = allowed;
        }
        if (this.el.dataset.side !== side) {
            this.el.dataset.side = side;
            this.pick?.querySelectorAll<HTMLElement>('.vt-bub__arw').forEach(b => b.classList.toggle('vt-bub__arw--on', b.dataset.side === side));
        }
    }

    /** Side picker: a small panel by the side button with one arrow per allowed side. */
    private openPicker(): void {
        this.closePicker();
        this.closeTip();
        const pick = document.createElement('div');
        pick.className = 'vt-bub__pick';
        pick.setAttribute('role', 'group');
        for (const c of pickerCells(this.allowed)) {
            const b = document.createElement('button');
            b.type = 'button';
            b.className = `vt-bub__arw${c.side === this.el.dataset.side ? ' vt-bub__arw--on' : ''}`;
            b.dataset.side = c.side;
            b.title = SIDE_TITLES[c.side];
            b.innerHTML = ARW;
            (b.firstChild as SVGElement).style.transform = `rotate(${ARW_TURN[c.side]}deg)`;
            b.style.gridRow = String(c.row);
            b.style.gridColumn = String(c.col);
            b.addEventListener('click', e => {
                e.preventDefault();
                this.closePicker();
                this.onSide(c.side);
            });
            pick.appendChild(b);
        }
        // nothing inside reaches the map, the box (phone tap = open / close) or a drag of the block
        for (const ev of STOP_EVENTS) {
            pick.addEventListener(ev, e => e.stopPropagation());
        }
        pick.style.visibility = 'hidden';
        this.box.appendChild(pick);
        this.pick = pick;
        this.sideBtn.classList.add('vt-bub__sideb--on');
        this.sideBtn.setAttribute('aria-expanded', 'true');
        this.placePick();
        pick.style.visibility = '';
        // a press anywhere else closes it (the side button itself toggles it)
        const outside = (e: Event) => {
            const t = e.target as Node | null;
            if (t && (pick.contains(t) || this.sideBtn.contains(t))) {
                return;
            }
            this.closePicker();
        };
        document.addEventListener('pointerdown', outside, true);
        this.offOutside = () => document.removeEventListener('pointerdown', outside, true);
    }

    /** The note of the "today" mark: a small panel under it (above when there is no room). `keep`: opened by a press. */
    private openTip(anchor: HTMLElement, keep: boolean): void {
        const text = anchor.dataset.note;
        this.closeTip();
        if (!text) {
            return;
        }
        this.closePicker();
        const tip = document.createElement('div');
        tip.className = 'vt-bub__tip';
        tip.setAttribute('role', 'tooltip');
        tip.textContent = text;
        for (const ev of STOP_EVENTS) {
            tip.addEventListener(ev, e => e.stopPropagation());
        }
        tip.style.visibility = 'hidden';
        this.box.appendChild(tip);
        this.tip = tip;
        this.tipAnchor = anchor;
        this.tipKept = keep;
        anchor.classList.add('vt-bub__today--tip');
        this.placeTip();
        tip.style.visibility = '';
        if (keep) {
            // a press anywhere else closes it (a press on the mark itself toggles it)
            const outside = (e: Event) => {
                const t = e.target as Node | null;
                if (t && (tip.contains(t) || anchor.contains(t))) {
                    return;
                }
                this.closeTip();
            };
            document.addEventListener('pointerdown', outside, true);
            this.offTipOutside = () => document.removeEventListener('pointerdown', outside, true);
        }
    }

    closeTip(): void {
        if (!this.tip) {
            return;
        }
        this.offTipOutside?.();
        this.offTipOutside = null;
        this.tip.remove();
        this.tip = null;
        this.tipAnchor?.classList.remove('vt-bub__today--tip');
        this.tipAnchor = null;
        this.tipKept = false;
    }

    private placeTip(): void {
        const tip = this.tip;
        const anchor = this.tipAnchor?.parentElement ?? this.tipAnchor;
        if (!tip || !anchor) {
            return;
        }
        const a = anchor.getBoundingClientRect();
        const b = this.box.getBoundingClientRect();
        const p = placeNote({ left: a.left, top: a.top, right: a.right, bottom: a.bottom }, { w: tip.offsetWidth, h: tip.offsetHeight }, this.viewRect());
        // the note's containing block is the box's padding box
        tip.style.left = `${p.x - b.left - this.box.clientLeft}px`;
        tip.style.top = `${p.y - b.top - this.box.clientTop}px`;
    }

    closePicker(): void {
        if (!this.pick) {
            return;
        }
        this.offOutside?.();
        this.offOutside = null;
        this.pick.remove();
        this.pick = null;
        this.sideBtn.classList.remove('vt-bub__sideb--on');
        this.sideBtn.setAttribute('aria-expanded', 'false');
    }

    /** The map view on screen (the Leaflet container, else the window), minus the plugin pane on the right (desktop). */
    private viewRect(): Rect {
        const c = this.el.closest('.leaflet-container')?.getBoundingClientRect();
        // on windy.com the Leaflet container is 0 px high (the map is drawn by its parent), so a container without a height is not a view
        const v: Rect = c && c.width > 0 && c.height > 0 ? { left: c.left, top: c.top, right: c.right, bottom: c.bottom } : { left: 0, top: 0, right: innerWidth, bottom: innerHeight };
        const pane = document.querySelector('.vt')?.getBoundingClientRect();
        if (!document.documentElement.classList.contains('vt-phone') && pane && pane.width > 0 && pane.left > innerWidth / 3) {
            v.right = Math.min(v.right, pane.left);
        }
        return v;
    }

    private placePick(): void {
        const pick = this.pick;
        if (!pick) {
            return;
        }
        const s = this.sideBtn.getBoundingClientRect();
        const b = this.box.getBoundingClientRect();
        const p = placePicker({ left: s.left, top: s.top, right: s.right, bottom: s.bottom }, { w: pick.offsetWidth, h: pick.offsetHeight }, this.viewRect());
        // the picker's containing block is the box's padding box
        pick.style.left = `${p.x - b.left - this.box.clientLeft}px`;
        pick.style.top = `${p.y - b.top - this.box.clientTop}px`;
    }

    /** Box size (measured once per content change). */
    measure(): Size {
        if (!this.size) {
            this.size = { w: this.box.offsetWidth, h: this.box.offsetHeight };
        }
        return this.size;
    }

    setPlacement(p: Placement): void {
        const key = `${p.side}:${p.left}:${p.top}:${p.tailX}:${p.tailY}`;
        if (key === this.place) {
            return;
        }
        this.place = key;
        const beside = p.side === 'left' || p.side === 'right';
        this.el.classList.toggle('vt-bub--up', p.side === 'top');
        this.el.classList.toggle('vt-bub--down', p.side === 'bottom');
        this.el.classList.toggle('vt-bub--left', p.side === 'left');
        this.el.classList.toggle('vt-bub--right', p.side === 'right');
        this.el.style.transform = `translate(${p.left}px, ${p.top}px)`;
        this.tail.style.left = beside ? '' : `${p.tailX}px`;
        this.tail.style.top = beside ? `${p.tailY}px` : '';
        this.placePick();
        this.placeTip();
    }
}
