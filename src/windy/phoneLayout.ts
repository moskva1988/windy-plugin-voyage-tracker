/**
 * Phone layout (phones only — never on desktop or tablets): the pane becomes a drawer that slides in
 * from the RIGHT edge (right-thumb side) instead of Windy's bottom sheet, in both orientations.
 *
 *   • a 🚢 tab near the right edge shows / hides the drawer (tap; a swipe left / right also works)
 *   • the drawer HIDES, it never closes the plugin: track, waypoint numbers, ship and its info bubble
 *     stay on the map; closing is the ✕ in the plugin's own header (closePlugin)
 *   • while the drawer is hidden, three time buttons (−step / Now / +step) float over the map; a long
 *     press on − / + jumps 24 h
 *   • open / hidden is kept for the browser session; the first time it starts hidden when a voyage
 *     is loaded (to watch the ship), open when there is none
 *
 * The tab and the time bar are placed by MEASURING Windy's own phone controls (button column,
 * timeline) on every layout change, so they never cover them: the tab sits just above the button
 * column when there is room there (portrait), else just left of it (landscape); the time bar sits
 * left of the column, just above the timeline and its time bubble.
 *
 * ── What this relies on (undocumented Windy internals, checked on the windy.com client v52.0.1,
 *    2026-12-17). If Windy changes them, this file is the only one to repair: ──
 *   • `rootScope.isMobile` — Windy's phone detection, decided once at page load from the SCREEN size
 *     and the browser (not the window width): phone-sized screens, or `?forceDevice=mobile`. Tablets
 *     and desktops (any window width) are not "mobile" and keep the right-hand pane.
 *   • A `mobileUI: 'fullscreen'` plugin is mounted in an element with class
 *     `plugin-mobile-bottom-slide` (position: fixed bottom sheet; Windy sets `fixed-height` and
 *     `--plugin-mobile-height` after a drag). Its children: `.plugin__mobile-header` (35 px bar), our
 *     `.plugin__content` (absolute, top 35 px, scrolls), `.closing-x` (Windy's ✕) and
 *     `.resize-handle-height` (drag handle: pulled 80 px below 200 px it CLOSES the plugin — hidden).
 *   • Windy's phone controls: `section.mobile-ui` with `.mobile-ui__icon`, `.mobile-ui__avatar`,
 *     `.mobile-ui__hamburger-icon` (right-hand button column), `#plugin-mobile-calendar` (timeline)
 *     and `.timecode` (its time bubble). Missing ones fall back to fixed estimates.
 *   • Windy's own CSS for an open fullscreen phone plugin: `.on<plugin name>:not(.bottom-sheet-collapsed)
 *     #map-container { transform: scale(0.93) … }` and `.on<plugin name> #search, #plugin-picker-mobile,
 *     #logo-wrapper, #go-premium-mobile { display: none !important }` — overridden here (more specific
 *     selectors) so the map stays full size and, with the drawer hidden, search and picker work.
 *   • The root and these controls have `z-index: auto` (Windy's search and menu come later in the page
 *     and paint above it); the map's marker panes live inside a transformed Leaflet pane, below.
 * If the root element is not found nothing is changed: Windy's stock bottom sheet shows the pane
 * (the content still gets the narrow layout from plugin.svelte), with no tab and no time bar.
 */
import bcast from '@windy/broadcast';
import * as rootScope from '@windy/rootScope';

const ROOT_CLASS = 'plugin-mobile-bottom-slide';
const STYLE_ID = 'vt-phone-style';
/** Portrait drawer: leaves a 56 px strip of map on the left */
const DRAWER_W = 'min(calc(100vw - 56px), 420px)';
/** Landscape drawer */
const PANEL_W = 'min(380px, 60vw)';
const TAB_W = 44;
const TAB_H = 56;
const BTN = 48;
const GAP = 8;
const LONG_PRESS_MS = 500;
export const BIG_STEP_H = 24;

const CSS = `
.vt-m.${ROOT_CLASS} {
  top: 0 !important; bottom: 0 !important; right: 0 !important; left: auto !important;
  width: calc(${DRAWER_W} + env(safe-area-inset-right, 0px)) !important; height: auto !important; max-height: none !important;
  margin: 0 !important; border-radius: 10px 0 0 10px !important;
  transform: none !important; transition: transform .25s ease !important;
  box-shadow: -2px 0 12px rgba(0, 0, 0, .55);
}
.vt-m.vt-m--land.${ROOT_CLASS} { width: calc(${PANEL_W} + env(safe-area-inset-right, 0px)) !important; }
.vt-m.vt-m--hidden.${ROOT_CLASS} { transform: translateX(calc(100% + 16px)) !important; box-shadow: none; }
.vt-m > .resize-handle-height, .vt-m > .closing-x, .vt-m > .plugin__mobile-header { display: none !important; }
.vt-m > .plugin__content {
  top: env(safe-area-inset-top, 0px) !important; left: 0 !important; right: env(safe-area-inset-right, 0px) !important; bottom: 0 !important;
  padding: 0 10px calc(40px + env(safe-area-inset-bottom, 0px)) !important; overscroll-behavior: contain;
}
.vt-m-tab, .vt-m-bar button {
  -webkit-tap-highlight-color: transparent; -webkit-touch-callout: none; -webkit-user-select: none; user-select: none;
}
.vt-m-tab {
  position: fixed; width: ${TAB_W}px; height: ${TAB_H}px; margin: 0; padding: 0; border: 0;
  border-radius: 12px 0 0 12px; background: #3b3b3b; color: #fff; font: 22px/${TAB_H}px sans-serif; text-align: center;
  box-shadow: -2px 1px 8px rgba(0, 0, 0, .6); cursor: pointer; touch-action: none;
  transition: right .25s ease;
}
.vt-m-tab--float { border-radius: 12px; }
.vt-m-bar { position: fixed; display: flex; gap: 6px; pointer-events: none; }
.vt-m-bar[hidden] { display: none; }
.vt-m-bar button {
  pointer-events: auto; min-width: ${BTN}px; height: ${BTN}px; padding: 0 8px; border: 0; border-radius: 10px;
  background: rgba(30, 30, 30, .72); color: #fff; font: bold 15px/1 sans-serif; touch-action: manipulation;
  box-shadow: 0 1px 6px rgba(0, 0, 0, .5); cursor: pointer;
}
.vt-m-bar button:active { background: rgba(255, 176, 46, .9); color: #000; }
/* Windy's own CSS for an open fullscreen phone plugin (body.on<plugin>) shrinks the map to 93 % and
   hides the search bar and the weather picker. Our pane is a drawer: the map stays full size, and
   while the drawer is hidden the search bar and the picker (tap on the map) work as usual. */
html.vt-phone body.vt-phone #map-container { transform: none !important; border-radius: 0 !important; }
html.vt-phone--hidden body.vt-phone #search, html.vt-phone--hidden body.vt-phone #plugin-picker-mobile { display: revert !important; }
/* ship info bubble (windy/shipBubble.ts): finger-sized buttons in one column (more / less, side, pin); a tap on the bubble toggles it */
.vt-phone .vt-bub__btns { right: -1px; top: -1px; bottom: -1px; gap: 2px; }
.vt-phone .vt-bub__btn, .vt-phone .vt-bub__sideb, .vt-phone .vt-bub__pinb { width: 34px; }
.vt-phone .vt-bub__box { padding-right: 36px; cursor: pointer; }
.vt-phone .vt-bub--open .vt-bub__box { min-height: 94px; }
.vt-phone .vt-bub--tagged .vt-bub__box { padding-right: 58px; }
.vt-phone .vt-bub__tag { right: 36px; }
.vt-phone .vt-bub__pick { gap: 10px; padding: 8px; border-radius: 12px; }
.vt-phone .vt-bub__arw { width: 56px; height: 56px; border-radius: 10px; }
.vt-phone .vt-bub__arw svg { width: 28px; height: 28px; }
.vt-phone .vt-bub__tip { max-width: 250px; padding: 9px 12px; border-radius: 10px; font-size: 14px; }
`;

export interface PhoneTimeHandlers {
    /** sign = −1 / +1, hours = the step (or BIG_STEP_H on a long press) */
    step(sign: -1 | 1, hours: number): void;
    now(): void;
}

export interface PhoneLayout {
    readonly open: boolean;
    setOpen(open: boolean): void;
    /** Step of the map time buttons, hours, and whether the bar is wanted */
    setTimeBar(stepH: number, enabled: boolean): void;
    destroy(): void;
}

export interface Box {
    left: number;
    top: number;
    right: number;
    bottom: number;
}

/** Geometry of the tab and the time bar (CSS px from the right / bottom of the viewport). */
export interface PhonePlacement {
    tab: { right: number; bottom: number; float: boolean };
    bar: { right: number; bottom: number };
}

/**
 * Where the tab and the time bar go, from the measured Windy controls. `col` = Windy's button
 * column, `timeTop` = top of the timeline / its time bubble.
 */
export function placeControls(w: number, h: number, col: Box, timeTop: number): PhonePlacement {
    const bar = { right: Math.max(GAP, Math.round(w - col.left + GAP)), bottom: Math.round(h - timeTop + GAP) };
    // portrait: on the right edge just above the button column, if that is still low enough
    if (col.top - GAP - TAB_H >= Math.max(150, h * 0.3)) {
        return { tab: { right: 0, bottom: Math.round(h - col.top + GAP + 4), float: false }, bar };
    }
    // landscape: just left of the column, right above the time bar
    return { tab: { right: bar.right, bottom: bar.bottom + BTN + GAP, float: true }, bar };
}

/** True on phones (Windy's own detection). */
export function isPhone(): boolean {
    try {
        return !!rootScope?.isMobile;
    } catch {
        return false;
    }
}

function measure(): { col: Box; timeTop: number } {
    const w = innerWidth;
    const h = innerHeight;
    let col: Box | null = null;
    for (const el of Array.from(document.querySelectorAll<HTMLElement>('section.mobile-ui .mobile-ui__icon, section.mobile-ui .mobile-ui__avatar, section.mobile-ui .mobile-ui__hamburger-icon'))) {
        const r = el.getBoundingClientRect();
        if (r.width > 0 && r.height > 0 && r.left > w / 2) {
            col = col
                ? { left: Math.min(col.left, r.left), top: Math.min(col.top, r.top), right: Math.max(col.right, r.right), bottom: Math.max(col.bottom, r.bottom) }
                : { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
        }
    }
    let timeTop = Infinity;
    for (const sel of ['#plugin-mobile-calendar', '.timecode']) {
        const r = document.querySelector(sel)?.getBoundingClientRect();
        if (r && r.height > 0 && r.top > h / 2) {
            timeTop = Math.min(timeTop, r.top);
        }
    }
    return { col: col ?? { left: w - 56, top: h * 0.6, right: w - 6, bottom: h - 90 }, timeTop: Number.isFinite(timeTop) ? timeTop : h - 100 };
}

/**
 * Turns the pane that holds `content` into the drawer. Returns null (nothing changed) when not on a
 * phone or when Windy's bottom-sheet root is not there. `sessionKey`: sessionStorage key of the
 * open / hidden state; `startOpen`: used when the session has none.
 */
export function attachPhoneLayout(
    content: HTMLElement,
    sessionKey: string,
    startOpen: boolean,
    time: PhoneTimeHandlers,
    onChange?: (open: boolean) => void,
): PhoneLayout | null {
    if (!isPhone()) {
        return null;
    }
    const root = content.closest<HTMLElement>(`.${ROOT_CLASS}`);
    if (!root) {
        return null;
    }
    if (!document.getElementById(STYLE_ID)) {
        const st = document.createElement('style');
        st.id = STYLE_ID;
        st.textContent = CSS;
        document.head.appendChild(st);
    }
    let open = startOpen;
    try {
        const s = sessionStorage.getItem(sessionKey);
        if (s === '0' || s === '1') {
            open = s === '1';
        }
    } catch {
        /* private mode */
    }
    let stepH = 3;
    let barWanted = true;

    const tab = document.createElement('button');
    tab.type = 'button';
    tab.className = 'vt-m-tab';
    const bar = document.createElement('div');
    bar.className = 'vt-m-bar';
    const mk = (label: string) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.textContent = label;
        bar.appendChild(b);
        return b;
    };
    const minus = mk('');
    const now = mk('Now');
    const plus = mk('');
    now.title = 'Timeline to the current time';
    root.after(tab, bar);
    root.classList.add('vt-m');
    document.documentElement.classList.add('vt-phone');
    document.body.classList.add('vt-phone');
    const land = typeof matchMedia === 'function' ? matchMedia('(orientation: landscape)') : null;

    const apply = () => {
        const isLand = !!land?.matches;
        root.classList.toggle('vt-m--land', isLand);
        root.classList.toggle('vt-m--hidden', !open);
        document.documentElement.classList.toggle('vt-phone--hidden', !open);
        minus.textContent = `−${stepH}h`;
        plus.textContent = `+${stepH}h`;
        minus.title = `Timeline −${stepH} h (hold: −${BIG_STEP_H} h)`;
        plus.title = `Timeline +${stepH} h (hold: +${BIG_STEP_H} h)`;
        bar.hidden = open || !barWanted;
        const { col, timeTop } = measure();
        const p = placeControls(innerWidth, innerHeight, col, timeTop);
        bar.style.right = `${p.bar.right}px`;
        bar.style.bottom = `${p.bar.bottom}px`;
        tab.classList.toggle('vt-m-tab--float', p.tab.float && !open);
        tab.style.bottom = `${p.tab.bottom}px`;
        // open: the tab rides on the drawer's left edge
        tab.style.right = open ? `calc(${isLand ? PANEL_W : DRAWER_W} + env(safe-area-inset-right, 0px))` : `${p.tab.right}px`;
        tab.textContent = open ? '›' : '🚢';
        tab.title = open ? 'Hide Voyage Tracker (route stays on the map)' : 'Show Voyage Tracker';
        tab.setAttribute('aria-label', tab.title);
        tab.setAttribute('aria-expanded', String(open));
    };
    const setOpen = (o: boolean) => {
        open = o;
        try {
            sessionStorage.setItem(sessionKey, o ? '1' : '0');
        } catch {
            /* private mode */
        }
        apply();
        onChange?.(open);
    };

    // tab: tap toggles; a swipe left opens, right hides
    let x0: number | null = null;
    tab.addEventListener('pointerdown', e => (x0 = e.clientX));
    tab.addEventListener('pointercancel', () => (x0 = null));
    tab.addEventListener('pointerup', e => {
        const dx = x0 === null ? 0 : e.clientX - x0;
        x0 = null;
        setOpen(Math.abs(dx) > 30 ? dx < 0 : !open);
    });

    // time buttons: tap = step, long press (− / +) = 24 h; no context menu / text selection
    const holdable = (b: HTMLButtonElement, sign: -1 | 1) => {
        let timer: ReturnType<typeof setTimeout> | undefined;
        let fired = false;
        let down = false;
        b.addEventListener('pointerdown', () => {
            down = true;
            fired = false;
            clearTimeout(timer);
            timer = setTimeout(() => {
                fired = true;
                time.step(sign, BIG_STEP_H);
            }, LONG_PRESS_MS);
        });
        const end = (run: boolean) => {
            clearTimeout(timer);
            if (run && down && !fired) {
                time.step(sign, stepH);
            }
            down = false;
            fired = false;
        };
        b.addEventListener('pointerup', () => end(true));
        b.addEventListener('pointerleave', () => end(false));
        b.addEventListener('pointercancel', () => end(false));
    };
    holdable(minus, -1);
    holdable(plus, 1);
    now.addEventListener('click', () => time.now());
    const noMenu = (e: Event) => e.preventDefault();
    bar.addEventListener('contextmenu', noMenu);
    tab.addEventListener('contextmenu', noMenu);

    const onLayout = () => apply();
    land?.addEventListener?.('change', onLayout);
    addEventListener('resize', onLayout);
    // Windy lays its controls out after the plugin opens: measure again a little later
    const late = [setTimeout(onLayout, 300), setTimeout(onLayout, 1200)];
    apply();

    return {
        get open() {
            return open;
        },
        setOpen,
        setTimeBar(h: number, enabled: boolean) {
            stepH = h;
            barWanted = enabled;
            apply();
        },
        destroy() {
            late.forEach(clearTimeout);
            land?.removeEventListener?.('change', onLayout);
            removeEventListener('resize', onLayout);
            tab.remove();
            bar.remove();
            root.classList.remove('vt-m', 'vt-m--land', 'vt-m--hidden');
            document.documentElement.classList.remove('vt-phone', 'vt-phone--hidden');
            document.body.classList.remove('vt-phone');
        },
    };
}

/** Closes the plugin (Windy's own close; the ✕ in the phone header). */
export function closePlugin(ident: string): void {
    bcast.emit('rqstClose', ident);
}
