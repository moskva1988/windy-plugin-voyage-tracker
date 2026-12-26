/**
 * Everything the plugin draws on the Windy map (Leaflet GL): planned / actual / predicted
 * track polylines, markers for named waypoints, ports and position reports, and the ship.
 * The only module that touches `@windy/map`.
 */
import { map as windyMap } from '@windy/map';

import { formatLatLon } from '../core/coords';
import type { ResolvedDeviation } from '../core/deviation';
import { nearestCopy, normLon, unwrapLongitudes } from '../core/geo';
import type { LatLon } from '../core/geo';
import { declutter, waypointPriorities } from '../core/declutter';
import type { Candidate } from '../core/declutter';
import { lineBetween, trackLines } from '../core/track';
import type { ShipPosition, Track, WaypointTime } from '../core/track';
import type { Voyage } from '../core/voyage';
import { escapeHtml, fmtTime, offsetLabel } from '../lib/format';
import { isValidOffset } from '../core/time';
import { layoutBubbles } from '../core/shipInfo';
import type { BubbleSide } from '../core/shipInfo';
import { pinLayout } from '../core/bubblePin';
import type { PinLayout, RelPlace } from '../core/bubblePin';
import { BUBBLE_SIDES, sideFor } from '../core/bubbleSide';
import { BubbleDock, DOCK_CSS } from './bubbleDock';
import { BUBBLE_CSS, BUBBLE_ICON_HTML, ShipBubble } from './shipBubble';

const map = windyMap as L.LeafletGlMap;

const STYLE_PLAN = { color: '#ffffff', weight: 2, opacity: 0.9 };
const STYLE_PLAN_FADED = { color: '#ffffff', weight: 1.5, opacity: 0.45, dashArray: '6 6' };
const STYLE_ACTUAL = { color: '#ffb02e', weight: 3, opacity: 1 };
const STYLE_PREDICTED = { color: '#5ad1ff', weight: 2.5, opacity: 0.95, dashArray: '8 5' };
const STYLE_PREVIEW = { color: '#ff7a00', weight: 3, opacity: 0.95, dashArray: '4 6' };
/** The plan (or prediction) along the section a deviation bypasses */
const STYLE_BYPASSED = { color: '#ffffff', weight: 1.5, opacity: 0.4, dashArray: '3 7' };
const STYLE_DEVIATION = { color: '#ff4fd8', weight: 3.5, opacity: 1 };

export const DEV_COLOR = STYLE_DEVIATION.color;

const SHIP_SIZE = 28;
const NUM_SIZE = 18;
/** Minimum distance between two numbered waypoint circles on screen, px */
const NUM_MIN_PX = 30;
/** Most numbered waypoint markers at a time */
const NUM_MAX = 150;

const CSS = `
.vt-mk { position: relative; }
.vt-mk__dot { width: 8px; height: 8px; border-radius: 50%; background: #fff; border: 2px solid #333; box-sizing: border-box; margin: 2px; }
.vt-mk--port .vt-mk__dot { width: 12px; height: 12px; margin: 0; border-radius: 2px; background: #ff5a5a; border-color: #fff; }
.vt-mk--report .vt-mk__dot { background: #ffb02e; border-color: #fff; }
.vt-mk--passed .vt-mk__dot { opacity: 0.55; }
.vt-mk__tip { display: none; position: absolute; left: 50%; bottom: 16px; transform: translateX(-50%);
  padding: 3px 7px; border-radius: 4px; background: rgba(255,255,255,0.95); color: #222; font-size: 12px;
  line-height: 1.35; white-space: nowrap; box-shadow: 0 1px 4px rgba(0,0,0,0.4); pointer-events: none; z-index: 10; }
@media (hover: hover) { .vt-mk:hover .vt-mk__tip { display: block; } }
.vt-mk__label { position: absolute; left: 14px; top: -2px; white-space: nowrap; color: #fff; font-size: 11px;
  text-shadow: 0 0 3px #000, 0 0 3px #000; pointer-events: none; display: none; }
body.zoom6 .vt-mk__label, body.zoom7 .vt-mk__label, body.zoom8 .vt-mk__label, body.zoom9 .vt-mk__label,
body.zoom10 .vt-mk__label, body.zoom11 .vt-mk__label, body.zoom12 .vt-mk__label, body.zoom13 .vt-mk__label,
body.zoom14 .vt-mk__label, body.zoom15 .vt-mk__label, body.zoom16 .vt-mk__label,
.vt-mk--port .vt-mk__label { display: block; }
.vt-num { position: relative; width: ${NUM_SIZE}px; height: ${NUM_SIZE}px; border-radius: 50%; background: #fff; color: #123;
  border: 1.5px solid #1f3f7a; box-sizing: border-box; font: bold 10px/15px sans-serif; text-align: center; box-shadow: 0 0 2px rgba(0,0,0,0.6); }
.vt-num--port { border-radius: 3px; background: #ff5a5a; color: #fff; border-color: #fff; }
.vt-num--passed { opacity: 0.55; }
.vt-num .vt-mk__label { left: 20px; top: 1px; font-weight: normal; }
@media (hover: hover) { .vt-num:hover .vt-mk__tip { display: block; } }
.vt-ship { width: ${SHIP_SIZE}px; height: ${SHIP_SIZE}px; pointer-events: none; }
.vt-ship svg { display: block; transform-origin: 50% 50%; filter: drop-shadow(0 0 2px rgba(0,0,0,0.8)); }
.vt-ship__lbl { position: absolute; left: 22px; top: -6px; font: bold 11px/14px sans-serif; color: #fff; background: #000;
  border-radius: 3px; padding: 0 3px; display: none; }
.vt-ship--labelled .vt-ship__lbl { display: block; }
.vt-ship--dev .vt-ship__lbl { background: ${STYLE_DEVIATION.color}; color: #000; }
.vt-dev { position: relative; width: 22px; height: 18px; border-radius: 9px; background: ${STYLE_DEVIATION.color}; border: 2px solid #fff;
  box-sizing: border-box; color: #000; font: bold 10px/14px sans-serif; text-align: center; cursor: move; }
.vt-dev--sel { box-shadow: 0 0 0 3px #ffb02e; }
.vt-dev--dep { border-radius: 2px; background: #fff; cursor: default; font-size: 9px; }
.vt-dev .vt-mk__tip { bottom: 20px; }
@media (hover: hover) { .vt-dev:hover .vt-mk__tip { display: block; } }
`;

const shipSvg = (fill: string) => `<svg viewBox="0 0 28 28" width="${SHIP_SIZE}" height="${SHIP_SIZE}">
<path d="M14 1 C18 6 19 11 19 16 L19 25 Q14 27 9 25 L9 16 C9 11 10 6 14 1 Z" fill="${fill}" stroke="#fff" stroke-width="1.6" stroke-linejoin="round"/>
<circle cx="14" cy="15" r="2.2" fill="#fff"/></svg>`;

interface ShipMarker {
    marker?: L.Marker;
    pos?: LatLon;
    course: number;
    /** Ship info bubble (its own marker at the ship, above everything else) */
    bubbleMarker?: L.Marker;
    bubble?: ShipBubble;
    /** The marker element the bubble lives in while not pinned */
    bubbleHome?: HTMLElement;
}

/** Pinned ship info block: on / off, remembered places, and what to call when they change. */
export interface PinOptions {
    pinned: boolean;
    places: Partial<Record<PinLayout, RelPlace>>;
    onToggle(): void;
    onPlace(layout: PinLayout, place: RelPlace): void;
    /** Phone: the open block does not fit the free corner — collapse it */
    onTooBig(): void;
}

export type ShipKind = 'plan' | 'dev';

export interface DeviationHandlers {
    /** A deviation point marker was dragged to a new position */
    onDragPoint?: (index: number, lat: number, lon: number) => void;
    /** A deviation point marker was clicked (select it) */
    onClickPoint?: (index: number) => void;
}

function markerIcon(cls: string, label: string, tip: string): L.DivIcon {
    const size = 12;
    return new L.DivIcon({
        html: `<div class="vt-mk ${cls}"><div class="vt-mk__dot"></div>${
            label ? `<span class="vt-mk__label">${escapeHtml(label)}</span>` : ''
        }<span class="vt-mk__tip">${tip}</span></div>`,
        className: 'vt-mk-icon',
        iconSize: [size, size],
        iconAnchor: [size / 2, size / 2],
    });
}

function devIcon(cls: string, label: string, tip: string): L.DivIcon {
    const size = 18;
    return new L.DivIcon({
        html: `<div class="vt-dev ${cls}">${escapeHtml(label)}<span class="vt-mk__tip">${tip}</span></div>`,
        className: 'vt-dev-icon',
        iconSize: [size, size],
        iconAnchor: [size / 2, size / 2],
    });
}

/** Map centre longitude (Leaflet GL reports it unwrapped, e.g. 200 or -240). */
function centerLon(): number {
    try {
        return map.getCenter().lng;
    } catch {
        return 0;
    }
}

/** Shift of a whole line (k·360) that puts it nearest the map centre. */
function lineShift(pts: LatLon[], c: number): number {
    if (!pts.length) {
        return 0;
    }
    let min = Infinity;
    let max = -Infinity;
    for (const p of pts) {
        min = Math.min(min, p.lon);
        max = Math.max(max, p.lon);
    }
    const mid = (min + max) / 2;
    return nearestCopy(mid, c) - mid;
}

interface LineSpec {
    pts: LatLon[];
    style: L.PolylineOptions;
    layer?: L.Polyline;
    shift: number;
}

interface MarkerSpec {
    lat: number;
    lon: number;
    layer: L.Marker;
    shownLon: number;
}

/**
 * Leaflet GL on Windy does not repeat layers in neighbouring world copies (checked at runtime:
 * a marker at lon -150 is off-screen when the map centre is 180). So every line and marker is
 * placed in the copy nearest the current map centre, and re-placed after the map moves.
 */
export class VoyageLayers {
    private lines: LineSpec[] = [];
    private markers: MarkerSpec[] = [];
    private preview: LineSpec | undefined;
    private ships: Record<'plan' | 'dev', ShipMarker> = { plan: { course: -1 }, dev: { course: -1 } };
    private handlers: DeviationHandlers = {};
    private showNumbers = true;
    private numbered: { wps: WaypointTime[]; prio: number[]; tip: (w: WaypointTime) => string } | undefined;
    private numberMarkers: L.Marker[] = [];
    private readonly style: HTMLStyleElement;
    private readonly onMoveEnd = () => this.reposition();
    private bubblesOn = false;
    private bubblesOpen = false;
    private onBubbleToggle: () => void = () => {};
    private pin: PinOptions = { pinned: false, places: {}, onToggle: () => {}, onPlace: () => {}, onTooBig: () => {} };
    private dock: BubbleDock | null = null;
    private sides: Partial<Record<PinLayout, BubbleSide>> = {};
    private onSide: (layout: PinLayout, side: BubbleSide) => void = () => {};
    /** Rotation / resize: the layout (and so the allowed side) may change; again once the map has its new size */
    private readonly onResize = () => {
        this.layoutBubbles();
        clearTimeout(this.resizeTimer);
        this.resizeTimer = setTimeout(() => this.layoutBubbles(), 150);
    };
    private resizeTimer: ReturnType<typeof setTimeout> | undefined;

    constructor() {
        this.style = document.createElement('style');
        this.style.textContent = CSS + BUBBLE_CSS + DOCK_CSS;
        document.head.appendChild(this.style);
        map.on('moveend', this.onMoveEnd);
        map.on('resize', this.onResize);
        addEventListener('resize', this.onResize);
    }

    setHandlers(h: DeviationHandlers): void {
        this.handlers = h;
    }

    private addLine(pts: LatLon[], style: L.PolylineOptions, c: number): void {
        if (pts.length < 2) {
            return;
        }
        const spec: LineSpec = { pts, style, shift: lineShift(pts, c) };
        spec.layer = new L.Polyline(this.latLngs(spec), style).addTo(map);
        this.lines.push(spec);
    }

    /**
     * Redraws tracks and markers (not the ships). With a deviation the plan (or the prediction
     * after reports) is drawn faint and dashed along the bypassed section, the deviation in its
     * own colour with numbered, draggable point markers.
     */
    draw(voyage: Voyage, track: Track | null, dev: ResolvedDeviation | null = null, selectedPoint = -1): void {
        this.clearTracks();
        if (!track) {
            return;
        }
        const c = centerLon();
        const lines = trackLines(voyage);
        const hasReports = !!track.lastReport;
        this.addLine(lines.plan, hasReports ? STYLE_PLAN_FADED : dev ? STYLE_PLAN_FADED : STYLE_PLAN, c);
        this.addLine(lines.actual, STYLE_ACTUAL, c);
        if (dev) {
            // the current line (plan, or prediction after reports), split around the bypassed section
            const main = hasReports ? STYLE_PREDICTED : STYLE_PLAN;
            const startNm = track.segments.find(sg => !sg.actual)?.d0 ?? 0;
            const depNm = Math.max(startNm, dev.departure.distRunNm);
            const rejNm = track.waypoints[dev.rejoin].cumNm;
            // the full plan stays underneath, faint; the current line is drawn on top except where bypassed
            this.addLine(lineBetween(track, startNm, depNm), main, c);
            this.addLine(lineBetween(track, depNm, rejNm), hasReports ? STYLE_BYPASSED : STYLE_PLAN_FADED, c);
            this.addLine(lineBetween(track, rejNm, track.totalNm), main, c);
            this.addLine(lineBetween(dev.devTrack, 0, dev.devTrack.waypoints[dev.rejoinIndex].cumNm), STYLE_DEVIATION, c);
        } else {
            this.addLine(lines.predicted, STYLE_PREDICTED, c);
        }
        const n = track.waypoints.length;
        const tz = isValidOffset(voyage.utcOffsetMinutes) ? voyage.utcOffsetMinutes : null;
        const zl = ` ${offsetLabel(tz)}`;
        const tipOf = (w: WaypointTime) => {
            const isPort = w.kind === 'port';
            const title = `${w.index + 1}${w.name ? ` ${w.name}` : ''}`;
            const times = [
                w.eta !== null ? `ETA ${fmtTime(w.eta, tz)}${zl}` : '',
                w.etd !== null && w.index > 0 && w.stayHours > 0 ? `ETD ${fmtTime(w.etd, tz)}${zl}` : '',
                w.index === 0 && w.etd !== null ? `ETD ${fmtTime(w.etd, tz)}${zl}` : '',
            ].filter(Boolean);
            return `<b>WP ${escapeHtml(title)}</b>${isPort ? ' (port)' : ''}${w.passed ? ' — passed' : ''}<br>${formatLatLon(w)}<br>${times.join('<br>')}`;
        };
        if (this.showNumbers) {
            // numbered circles, decluttered on every move / zoom (refreshNumbers)
            this.numbered = { wps: track.waypoints, prio: waypointPriorities(voyage.waypoints), tip: tipOf };
        } else {
            this.numbered = undefined;
            for (const w of track.waypoints) {
                const isPort = w.kind === 'port';
                if (!w.name && !isPort && w.index !== 0 && w.index !== n - 1) {
                    continue; // unnamed route points: no marker (routes can have hundreds)
                }
                const cls = `${isPort ? 'vt-mk--port' : 'vt-mk--wp'}${w.passed ? ' vt-mk--passed' : ''}`;
                this.addMarker(w.lat, w.lon, markerIcon(cls, w.name ?? '', tipOf(w)), c);
            }
        }
        for (const r of [...voyage.reports].sort((a, b) => a.time - b.time)) {
            const tip = `<b>Report</b> ${fmtTime(r.time, tz)}${zl}<br>${formatLatLon(r)}${r.speedKn ? `<br>new speed ${r.speedKn} kn` : ''}`;
            this.addMarker(r.lat, r.lon, markerIcon('vt-mk--report', '', tip), c);
        }
        if (dev) {
            const dt = dev.devTrack.waypoints;
            const depTip = `<b>Deviation departure</b><br>${formatLatLon(dev.departure)}<br>${fmtTime(dev.departure.time, tz)}${zl}`;
            this.addMarker(dev.departure.lat, dev.departure.lon, devIcon('vt-dev--dep', 'D', depTip), c);
            dev.deviation.points.forEach((p, i) => {
                const w = dt[i + 1];
                const tip = `<b>${escapeHtml(p.name || `DEV${i + 1}`)}</b> — drag to move<br>${formatLatLon(p)}<br>ETA ${fmtTime(w?.eta, tz)}${zl}${
                    p.stayHours ? `<br>stopped ${p.stayHours} h, ETD ${fmtTime(w?.etd, tz)}${zl}` : ''
                }`;
                const m = this.addMarker(p.lat, p.lon, devIcon(i === selectedPoint ? 'vt-dev--sel' : '', `D${i + 1}`, tip), c, true);
                let draggedAt = 0;
                m.on('dragend', () => {
                    draggedAt = Date.now();
                    const ll = m.getLatLng();
                    this.handlers.onDragPoint?.(i, ll.lat, normLon(ll.lng));
                });
                // a drag ends with a click (seen at runtime): not a selection
                m.on('click', () => Date.now() - draggedAt > 400 && this.handlers.onClickPoint?.(i));
            });
        }
        this.refreshNumbers();
    }

    /**
     * Waypoint numbers in small circles (1-based, as in the Route list): only waypoints in view,
     * never two closer than NUM_MIN_PX, priority first / last, ports, named, turning points, at
     * most NUM_MAX markers. Called after drawing and after every move / zoom.
     */
    private refreshNumbers(): void {
        this.numberMarkers.forEach(m => m.remove());
        this.numberMarkers = [];
        const nb = this.numbered;
        if (!nb) {
            return;
        }
        const c = centerLon();
        let size = { x: 1e4, y: 1e4 };
        try {
            size = map.getSize();
        } catch {
            /* keep */
        }
        const cands: Candidate[] = [];
        const pts: Array<{ lat: number; lon: number }> = [];
        nb.wps.forEach((w, i) => {
            const lon = nearestCopy(w.lon, c);
            let p: { x: number; y: number };
            try {
                p = map.latLngToContainerPoint([w.lat, lon]);
            } catch {
                return;
            }
            if (p.x < -20 || p.y < -20 || p.x > size.x + 20 || p.y > size.y + 20) {
                return;
            }
            pts[i] = { lat: w.lat, lon };
            cands.push({ x: p.x, y: p.y, priority: nb.prio[i] ?? 10, index: i });
        });
        for (const i of declutter(cands, NUM_MIN_PX, NUM_MAX)) {
            const w = nb.wps[i];
            const cls = `vt-num${w.kind === 'port' ? ' vt-num--port' : ''}${w.passed ? ' vt-num--passed' : ''}`;
            const label = w.name ? `<span class="vt-mk__label vt-num__name">${escapeHtml(w.name)}</span>` : '';
            const icon = new L.DivIcon({
                html: `<div class="${cls}">${i + 1}${label}<span class="vt-mk__tip">${nb.tip(w)}</span></div>`,
                className: 'vt-num-icon',
                iconSize: [NUM_SIZE, NUM_SIZE],
                iconAnchor: [NUM_SIZE / 2, NUM_SIZE / 2],
            });
            const m = new L.Marker([pts[i].lat, pts[i].lon], { icon, interactive: false, keyboard: false, zIndexOffset: 100 }).addTo(map);
            this.numberMarkers.push(m);
        }
    }

    setNumbers(on: boolean): void {
        this.showNumbers = on;
    }

    private latLngs(spec: LineSpec): L.LatLngTuple[] {
        return spec.pts.map((p): L.LatLngTuple => [p.lat, p.lon + spec.shift]);
    }

    private addMarker(lat: number, lon: number, icon: L.DivIcon, c: number, draggable = false): L.Marker {
        const shownLon = nearestCopy(lon, c);
        const layer = new L.Marker([lat, shownLon], { icon, interactive: draggable, draggable, keyboard: false, zIndexOffset: draggable ? 500 : 0 }).addTo(map);
        this.markers.push({ lat, lon, layer, shownLon });
        return layer;
    }

    /** After a pan: move lines and markers to the world copy nearest the centre. */
    private reposition(): void {
        this.refreshNumbers();
        const c = centerLon();
        for (const spec of this.preview ? [...this.lines, this.preview] : this.lines) {
            const shift = lineShift(spec.pts, c);
            if (shift !== spec.shift && spec.layer) {
                spec.shift = shift;
                spec.layer.setLatLngs(this.latLngs(spec));
            }
        }
        for (const m of this.markers) {
            const lon = nearestCopy(m.lon, c);
            if (lon !== m.shownLon) {
                m.shownLon = lon;
                m.layer.setLatLng([m.lat, lon]);
            }
        }
        for (const sh of Object.values(this.ships)) {
            if (sh.marker && sh.pos) {
                sh.marker.setLatLng([sh.pos.lat, nearestCopy(sh.pos.lon, c)]);
                sh.bubbleMarker?.setLatLng([sh.pos.lat, nearestCopy(sh.pos.lon, c)]);
            }
        }
        this.layoutBubbles();
    }

    // ---------- ship info bubbles ----------

    /** Turns the ship info bubbles on / off and sets their shared open state. */
    setBubbles(on: boolean, open: boolean, onToggle: () => void): void {
        this.onBubbleToggle = onToggle;
        this.bubblesOpen = open;
        if (this.bubblesOn !== on) {
            this.bubblesOn = on;
            for (const kind of ['plan', 'dev'] as const) {
                const sh = this.ships[kind];
                if (on && sh.pos) {
                    this.ensureBubble(kind);
                } else if (!on) {
                    this.removeBubble(kind);
                }
            }
        }
        for (const sh of Object.values(this.ships)) {
            sh.bubble?.setOpen(open);
        }
        this.layoutBubbles();
    }

    /**
     * Pinned / on the ship. Pinned: the bubble element(s) move from their map markers into a fixed,
     * draggable box on the screen (windy/bubbleDock.ts); unpinned: back to the ships.
     */
    setPin(o: PinOptions): void {
        const was = this.pin.pinned;
        this.pin = o;
        if (o.pinned && !this.dock) {
            this.dock = new BubbleDock({
                place: l => this.pin.places[l],
                onPlace: (l, p) => this.pin.onPlace(l, p),
                onTooBig: () => this.pin.onTooBig(),
            });
        }
        if (o.pinned && !was) {
            this.dock?.resetTooBig();
        }
        for (const kind of ['plan', 'dev'] as const) {
            this.seat(kind);
        }
        if (!o.pinned && this.dock) {
            this.dock.destroy();
            this.dock = null;
        }
        this.layoutBubbles();
    }

    /**
     * Side of the ship the bubbles stand on, per layout (core/bubbleSide.ts); `onSide` is called by
     * the side picker with the current layout and the side chosen.
     */
    setSides(sides: Partial<Record<PinLayout, BubbleSide>>, onSide: (layout: PinLayout, side: BubbleSide) => void): void {
        this.sides = sides;
        this.onSide = onSide;
        this.layoutBubbles();
    }

    /** Phone portrait / landscape or desktop, as for the pinned block (windy/bubbleDock.ts). */
    private get layout(): PinLayout {
        return pinLayout(document.documentElement.classList.contains('vt-phone'), innerWidth > innerHeight);
    }

    /** Puts a bubble where it belongs: in the dock when pinned, else in its ship marker. */
    private seat(kind: ShipKind): void {
        const sh = this.ships[kind];
        const b = sh.bubble;
        if (!b) {
            return;
        }
        b.setPinned(this.pin.pinned);
        if (this.pin.pinned && this.dock) {
            if (b.el.parentElement !== this.dock.el) {
                this.dock.add(b.el, kind === 'plan');
            }
        } else if (sh.bubbleHome && b.el.parentElement !== sh.bubbleHome) {
            sh.bubbleHome.appendChild(b.el);
        }
    }

    /** The bubble of a ship on show (undefined when bubbles are off or the ship is hidden). */
    bubble(kind: ShipKind): ShipBubble | undefined {
        return this.ships[kind].bubble;
    }

    private ensureBubble(kind: ShipKind): void {
        const sh = this.ships[kind];
        if (sh.bubbleMarker || !sh.pos) {
            return;
        }
        sh.bubbleMarker = new L.Marker([sh.pos.lat, nearestCopy(sh.pos.lon, centerLon())], {
            icon: new L.DivIcon({ html: BUBBLE_ICON_HTML, className: 'vt-bub-icon', iconSize: [0, 0], iconAnchor: [0, 0] }),
            interactive: false,
            keyboard: false,
            zIndexOffset: 3000,
        }).addTo(map);
        const el = sh.bubbleMarker.getElement()?.querySelector('.vt-bub') as HTMLElement | null | undefined;
        if (!el) {
            sh.bubbleMarker.remove();
            sh.bubbleMarker = undefined;
            return;
        }
        sh.bubbleHome = el.parentElement ?? undefined;
        sh.bubble = new ShipBubble(
            el,
            kind,
            () => this.onBubbleToggle(),
            () => this.pin.onToggle(),
            side => this.onSide(this.layout, side),
        );
        sh.bubble.setOpen(this.bubblesOpen);
        this.seat(kind);
    }

    private removeBubble(kind: ShipKind): void {
        const sh = this.ships[kind];
        sh.bubble?.el.remove();
        sh.bubbleMarker?.remove();
        sh.bubbleMarker = undefined;
        sh.bubble = undefined;
        sh.bubbleHome = undefined;
    }

    /** Places the bubble(s) beside their ships on screen (two ships: never on top of each other). */
    layoutBubbles(): void {
        const all = (['plan', 'dev'] as const).filter(k => this.ships[k].bubble && this.ships[k].pos);
        if (!all.length) {
            return;
        }
        const layout = this.layout;
        const side = sideFor(layout, this.sides[layout]);
        all.forEach(k => this.ships[k].bubble!.setSide(side, BUBBLE_SIDES[layout]));
        if (this.pin.pinned && this.dock) {
            all.forEach(k => this.ships[k].bubble!.setTagged(all.length === 2));
            this.dock.schedule();
            return;
        }
        const kinds = all;
        const c = centerLon();
        const two = kinds.length === 2;
        try {
            const size = map.getSize();
            const pts = kinds.map(k => {
                const p = this.ships[k].pos!;
                const pt = map.latLngToContainerPoint([p.lat, nearestCopy(p.lon, c)]);
                return { x: pt.x, y: pt.y };
            });
            const boxes = kinds.map(k => {
                const b = this.ships[k].bubble!;
                b.setTagged(two);
                return b.measure();
            });
            const places = layoutBubbles(pts, boxes, { w: size.x, h: size.y }, side);
            kinds.forEach((k, i) => this.ships[k].bubble!.setPlacement(places[i]));
        } catch {
            /* map not ready */
        }
    }

    /** Places / rotates the ship marker; null hides it. */
    updateShip(pos: ShipPosition | null): void {
        this.updateShips(pos, null);
    }

    /**
     * Places the plan ship and, when given, the deviation ship (labelled P and D); null hides one.
     */
    updateShips(plan: ShipPosition | null, dev: ShipPosition | null): void {
        this.placeShip('plan', plan, !!dev);
        this.placeShip('dev', dev, true);
        this.layoutBubbles();
    }

    private placeShip(kind: 'plan' | 'dev', pos: ShipPosition | null, labelled: boolean): void {
        const sh = this.ships[kind];
        if (!pos) {
            sh.marker?.remove();
            sh.marker = undefined;
            sh.pos = undefined;
            this.removeBubble(kind);
            return;
        }
        sh.pos = { lat: pos.lat, lon: pos.lon };
        const ll: L.LatLngTuple = [pos.lat, nearestCopy(pos.lon, centerLon())];
        if (!sh.marker) {
            const fill = kind === 'plan' ? '#ff3b30' : STYLE_DEVIATION.color;
            sh.marker = new L.Marker(ll, {
                icon: new L.DivIcon({
                    html: `<div class="vt-ship vt-ship--${kind}">${shipSvg(fill)}<span class="vt-ship__lbl">${kind === 'plan' ? 'P' : 'D'}</span></div>`,
                    className: 'vt-ship-icon',
                    iconSize: [SHIP_SIZE, SHIP_SIZE],
                    iconAnchor: [SHIP_SIZE / 2, SHIP_SIZE / 2],
                }),
                interactive: false,
                keyboard: false,
                zIndexOffset: kind === 'plan' ? 1000 : 1001,
            }).addTo(map);
            sh.course = -1;
        } else {
            sh.marker.setLatLng(ll);
        }
        if (this.bubblesOn) {
            if (sh.bubbleMarker) {
                sh.bubbleMarker.setLatLng(ll);
            } else {
                this.ensureBubble(kind);
            }
        }
        const el = sh.marker.getElement()?.querySelector('.vt-ship');
        el?.classList.toggle('vt-ship--labelled', labelled);
        // Rotate the inner SVG, not the marker element (Leaflet GL owns the element transform)
        const course = Math.round(pos.course);
        const svg = el?.querySelector('svg') as SVGElement | null | undefined;
        if (svg && course !== sh.course) {
            svg.style.transform = `rotate(${course}deg)`;
            sh.course = course;
        }
    }

    /** Fits a set of points (e.g. the deviation section) on screen. */
    fitPoints(points: LatLon[]): void {
        const pts = unwrapLongitudes(points);
        if (pts.length < 1) {
            return;
        }
        const bounds = new L.LatLngBounds(pts.map((p): L.LatLngTuple => [p.lat, p.lon]));
        if (bounds.isValid()) {
            map.fitBounds(bounds, { paddingTopLeft: [40, 70], paddingBottomRight: [60, 110] });
        }
    }

    /** Pans to the point only when it is outside the map view. */
    bringIntoView(lat: number, lon: number): void {
        try {
            const b = map.getBounds();
            const lo = nearestCopy(lon, centerLon());
            if (lat < b.getSouth() || lat > b.getNorth() || lo < b.getWest() || lo > b.getEast()) {
                this.panTo(lat, lon);
            }
        } catch {
            /* map not ready */
        }
    }

    panTo(lat: number, lon: number): void {
        map.panTo([lat, nearestCopy(lon, centerLon())], { animate: false });
    }

    /** Fits the plan on screen (unwrapped, so routes across the antimeridian fit too). */
    fit(voyage: Voyage): void {
        const pts = unwrapLongitudes(voyage.waypoints);
        if (pts.length < 1) {
            return;
        }
        const bounds = new L.LatLngBounds(pts.map((p): L.LatLngTuple => [p.lat, p.lon]));
        if (bounds.isValid()) {
            map.fitBounds(bounds, { paddingTopLeft: [40, 70], paddingBottomRight: [60, 110] });
        }
    }

    /** Dashed orange preview of a route being imported (replaced by the next call, removed by clearPreview). */
    previewRoute(points: LatLon[]): void {
        this.clearPreview();
        if (points.length < 2) {
            return;
        }
        const pts = unwrapLongitudes(points);
        const spec: LineSpec = { pts, style: STYLE_PREVIEW, shift: lineShift(pts, centerLon()) };
        spec.layer = new L.Polyline(this.latLngs(spec), STYLE_PREVIEW).addTo(map);
        this.preview = spec;
        const bounds = new L.LatLngBounds(pts.map((p): L.LatLngTuple => [p.lat, p.lon]));
        if (bounds.isValid()) {
            map.fitBounds(bounds, { paddingTopLeft: [40, 70], paddingBottomRight: [60, 110] });
        }
    }

    clearPreview(): void {
        this.preview?.layer?.remove();
        this.preview = undefined;
    }

    private clearTracks(): void {
        this.numberMarkers.forEach(m => m.remove());
        this.numberMarkers = [];
        this.lines.forEach(l => l.layer?.remove());
        this.markers.forEach(m => m.layer.remove());
        this.lines = [];
        this.markers = [];
    }

    destroy(): void {
        map.off('moveend', this.onMoveEnd);
        map.off('resize', this.onResize);
        removeEventListener('resize', this.onResize);
        clearTimeout(this.resizeTimer);
        this.clearTracks();
        this.clearPreview();
        this.updateShips(null, null);
        this.dock?.destroy();
        this.dock = null;
        this.style.remove();
    }
}
