/** localStorage persistence under one namespaced key, plus small browser helpers. */
import { fromExchange, toExchange } from '../core/exchange';
import type { ExchangeV1 } from '../core/exchange';
import type { Voyage } from '../core/voyage';
import { sanitizeUpdateState } from '../core/update';
import type { UpdateState } from '../core/update';
import { sanitizeSupportState } from '../core/support';
import type { SupportState } from '../core/support';
import { sanitizeUsageState } from '../core/usage';
import type { UsageState } from '../core/usage';
import { sanitizePlaces } from '../core/bubblePin';
import type { PinLayout, RelPlace } from '../core/bubblePin';
import { sanitizeSides } from '../core/bubbleSide';
import type { BubbleSide } from '../core/shipInfo';
import { sanitizeKeepDays, sanitizeVoyageId } from '../core/voyageLog';
import type { LogKeepDays } from '../core/voyageLog';

import { STORAGE_KEY } from './channel';

/** localStorage key (per build channel, see lib/channel.ts) */
export { STORAGE_KEY };

export interface Settings {
    weatherStepHours: 3 | 6 | 12 | 24;
    followShip: boolean;
    /** Last deep-link token imported, so reopening the same URL does not ask again */
    lastLinkToken?: string;
    /** Last local-time offset chosen (minutes), offered again when switching UTC → LT */
    ltOffset?: number;
    /** The "How to use" help was shown once (then only on demand) */
    helpSeen?: boolean;
    /** Open the guide every time the plugin opens ("Show this guide at start") */
    helpAtStart?: boolean;
    /** Waypoint numbers on the map (default on) */
    wpNumbers?: boolean;
    /** Ship info bubble above the ship (default on) */
    shipInfo?: boolean;
    /** Ship info bubble expanded (shared by P and D) */
    shipInfoOpen?: boolean;
    /** Ship info block pinned to the screen instead of following the ship */
    shipInfoPinned?: boolean;
    /** Where the pinned block was dropped, per layout (relative to the free area, see core/bubblePin.ts) */
    shipInfoPlace?: Partial<Record<PinLayout, RelPlace>>;
    /** Side of the ship the block stands on, per layout (allowed sides and defaults: core/bubbleSide.ts) */
    shipInfoSide?: Partial<Record<PinLayout, BubbleSide>>;
    /** Phone: step of the time buttons over the map, hours (MAP_STEPS, default 3) */
    mapStepH?: number;
    /** Phone: time buttons over the map while the drawer is hidden (default on) */
    mapBar?: boolean;
    /** "New version available" check (see core/update.ts) */
    update?: UpdateState;
    /** "Support the author" prompt (see core/support.ts) */
    support?: SupportState;
    /** Voyage log retention, days (0 = off; undefined = 31, see core/voyageLog.ts) */
    logKeepDays?: LogKeepDays;
}

/** Phone: steps offered for the time buttons over the map, hours */
export const MAP_STEPS = [1, 3, 6, 12, 24];

export const defaultSettings: Settings = { weatherStepHours: 6, followShip: false };

interface Stored {
    voyage?: ExchangeV1;
    /** Id of the voyage in the voyage log (core/voyageLog.ts); not part of the exchange format */
    voyageId?: string;
    settings?: Partial<Settings>;
}

export function loadState(): { voyage: Voyage | null; voyageId?: string; settings: Settings } {
    try {
        const raw = localStorage.getItem(STORAGE_KEY);
        if (!raw) {
            return { voyage: null, settings: { ...defaultSettings } };
        }
        const s = JSON.parse(raw) as Stored;
        let voyage: Voyage | null = null;
        if (s.voyage) {
            // Saved voyages may be incomplete (e.g. one waypoint) — accept them anyway
            const r = fromExchange({ ...s.voyage, waypoints: padWaypoints(s.voyage.waypoints) });
            if (r.ok) {
                voyage = { ...r.voyage, waypoints: r.voyage.waypoints.slice(0, s.voyage.waypoints.length) };
            }
        }
        const settings = { ...defaultSettings, ...(s.settings ?? {}) };
        if (![3, 6, 12, 24].includes(settings.weatherStepHours)) {
            settings.weatherStepHours = 6;
        }
        if (settings.mapStepH !== undefined && !MAP_STEPS.includes(settings.mapStepH)) {
            settings.mapStepH = undefined;
        }
        settings.shipInfoPlace = sanitizePlaces(settings.shipInfoPlace);
        settings.shipInfoSide = sanitizeSides(settings.shipInfoSide);
        settings.update = sanitizeUpdateState(settings.update);
        settings.support = sanitizeSupportState(settings.support);
        settings.logKeepDays = sanitizeKeepDays(settings.logKeepDays);
        return { voyage, voyageId: voyage ? sanitizeVoyageId(s.voyageId) : undefined, settings };
    } catch {
        return { voyage: null, settings: { ...defaultSettings } };
    }
}

/** The validator needs two waypoints; pad with dummies so a work-in-progress voyage restores. */
function padWaypoints(w: ExchangeV1['waypoints'] | undefined): ExchangeV1['waypoints'] {
    const list = Array.isArray(w) ? w : [];
    return list.length >= 2 ? list : [...list, { lat: 0, lon: 0 }, { lat: 0, lon: 0 }];
}

export function saveState(voyage: Voyage, settings: Settings, voyageId?: string): void {
    try {
        const s: Stored = { voyage: toExchange(voyage), ...(voyageId ? { voyageId } : {}), settings };
        localStorage.setItem(STORAGE_KEY, JSON.stringify(s));
    } catch {
        /* storage full or blocked */
    }
}

/**
 * Changes only the update state in storage, leaving the voyage and other settings as stored.
 * Used while the pane is closed during an in-app update (the component is gone by then).
 */
export function patchStoredUpdate(patch: Partial<UpdateState>): void {
    try {
        const raw = localStorage.getItem(STORAGE_KEY);
        const s = (raw ? JSON.parse(raw) : {}) as Stored;
        const settings = { ...defaultSettings, ...(s.settings ?? {}) };
        settings.update = { ...sanitizeUpdateState(settings.update), ...patch };
        localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...s, settings }));
    } catch {
        /* storage full or blocked */
    }
}

/** localStorage key of the usage count (install id, last day sent); kept apart from the voyage. */
export const USAGE_KEY = `${STORAGE_KEY}:usage`;

export function loadUsage(): UsageState {
    try {
        const raw = localStorage.getItem(USAGE_KEY);
        return raw ? sanitizeUsageState(JSON.parse(raw)) : {};
    } catch {
        return {};
    }
}

export function saveUsage(s: UsageState): void {
    try {
        localStorage.setItem(USAGE_KEY, JSON.stringify(sanitizeUsageState(s)));
    } catch {
        /* storage full or blocked */
    }
}

export async function copyText(text: string): Promise<boolean> {
    try {
        await navigator.clipboard.writeText(text);
        return true;
    } catch {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        let ok = false;
        try {
            ok = document.execCommand('copy');
        } catch {
            ok = false;
        }
        ta.remove();
        return ok;
    }
}

export function downloadText(fileName: string, text: string, mime = 'application/json'): void {
    const url = URL.createObjectURL(new Blob([text], { type: mime }));
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * Svelte action: keeps keys typed in form fields away from Windy's global keyboard shortcuts
 * (arrows move the timeline, space plays, + / - zoom …). Escape still reaches Windy.
 */
export function noShortcuts(node: HTMLElement): { destroy: () => void } {
    const onKey = (e: KeyboardEvent) => {
        const t = e.target as HTMLElement | null;
        if (e.key !== 'Escape' && t && /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName)) {
            e.stopPropagation();
        }
    };
    node.addEventListener('keydown', onKey);
    node.addEventListener('keyup', onKey);
    node.addEventListener('keypress', onKey);
    return {
        destroy: () => {
            node.removeEventListener('keydown', onKey);
            node.removeEventListener('keyup', onKey);
            node.removeEventListener('keypress', onKey);
        },
    };
}
