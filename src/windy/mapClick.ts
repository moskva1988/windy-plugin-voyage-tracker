/**
 * Map clicks for "Add points on map". Uses `@windy/singleclick`: while the mode is on, the
 * plugin registers itself as the high-priority single-click consumer, so clicks come to the
 * plugin instead of opening Windy's weather picker; when the mode is off it releases the
 * priority and Windy behaves as usual. The plugin config does NOT set `listenToSingleclick`
 * (that would take every click while the plugin is open).
 *
 * Verified at runtime on www.windy.com (2026-12-11, page console): `register(ident, 'high')`
 * routes real map clicks to `singleclick.on(ident, …)` with `{ lat, lon, x, y, source }`;
 * after `release(ident, 'high')` they go to the picker ('click') again. Not yet verified from
 * inside an installed plugin.
 */
import { register, release, singleclick } from '@windy/singleclick';

import config from '../pluginConfig';

type Ident = Parameters<typeof register>[0];
const IDENT = config.name as unknown as Ident;

let handler: ((p: { lat: number; lon: number }) => void) | undefined;
const listener = (ev: { lat: number; lon: number }) => handler?.({ lat: ev.lat, lon: ev.lon });

/** Starts taking map clicks; returns a function that stops. */
export function captureMapClicks(cb: (p: { lat: number; lon: number }) => void): () => void {
    stopCapture();
    handler = cb;
    (singleclick as unknown as { on: (t: string, f: typeof listener) => void }).on(IDENT as string, listener);
    register(IDENT, 'high');
    return stopCapture;
}

export function stopCapture(): void {
    if (!handler) {
        return;
    }
    handler = undefined;
    (singleclick as unknown as { off: (t: string, f: typeof listener) => void }).off(IDENT as string, listener);
    release(IDENT, 'high');
}
