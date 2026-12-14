/**
 * The Update button: Windy's own install-from-URL function.
 *
 * Windy facts (read from windy.com client v52.0.0, 2026-12-14; see README "Updates"):
 * - `installExternalPlugin(url, installedBy)` (module `@windy/externalPlugins`, typed in
 *   @windycom/plugin-devtools, not in the plugin docs) is what Windy's own "Load plugin directly
 *   from URL" form calls. It refuses when nobody is logged in (and opens Windy's plugin page), imports
 *   the URL, and for a plugin of the same name removes the old entry from the installed-plugins store
 *   (IndexedDB + the account) and adds the new one. It does not close a plugin that is open and
 *   does not touch localStorage.
 * - Windy's own gallery update does: close the plugin → install → open it again. We do the same.
 */
import bcast from '@windy/broadcast';
import * as externalPlugins from '@windy/externalPlugins';
import * as userModule from '@windy/user';

import config from '../pluginConfig';
import type { LatestInfo } from '../core/update';
import { patchStoredUpdate } from '../lib/storage';

/** Loading the new version before the pane is closed */
const LOAD_TIMEOUT_MS = 30000;

type InstallFn = (url: string, installedBy: 'dev' | 'gallery' | 'url' | 'dashboard') => Promise<unknown>;

function installFn(): InstallFn | null {
    const f = (externalPlugins as { installExternalPlugin?: unknown } | undefined)?.installExternalPlugin;
    return typeof f === 'function' ? (f as InstallFn) : null;
}

function loggedIn(): boolean {
    try {
        const f = (userModule as { isLoggedIn?: unknown } | undefined)?.isLoggedIn;
        return typeof f === 'function' && !!f();
    } catch {
        return false;
    }
}

export type UpdateStart = { started: true } | { started: false; reason: 'unavailable' | 'login' | 'load' };

/**
 * One-click update. First loads the new version (nothing changes if that fails → manual steps),
 * then saves (`beforeClose`), closes this pane, installs through Windy and opens the plugin again.
 * If the install fails after the pane closed, the old version is opened again and shows the
 * manual steps (`failed` in the stored update state).
 */
export async function startUpdate(latest: LatestInfo, beforeClose: () => void): Promise<UpdateStart> {
    const install = installFn();
    if (!install) {
        return { started: false, reason: 'unavailable' };
    }
    if (!loggedIn()) {
        return { started: false, reason: 'login' };
    }
    try {
        let timer: ReturnType<typeof setTimeout> | undefined;
        const mod = (await Promise.race([
            import(/* @vite-ignore */ latest.installUrl),
            new Promise((_, rej) => (timer = setTimeout(() => rej(new Error('timeout')), LOAD_TIMEOUT_MS))),
        ]).finally(() => clearTimeout(timer))) as { __pluginConfig?: { name?: unknown; version?: unknown } };
        const cfg = mod?.__pluginConfig;
        if (!cfg || cfg.name !== config.name || cfg.version !== latest.version) {
            return { started: false, reason: 'load' };
        }
    } catch {
        return { started: false, reason: 'load' };
    }
    beforeClose();
    patchStoredUpdate({ pending: latest.version, failed: undefined });
    bcast.emit('rqstClose', config.name);
    try {
        await install(latest.installUrl, 'url');
    } catch {
        patchStoredUpdate({ pending: undefined, failed: latest.version });
    }
    setTimeout(() => bcast.emit('rqstOpen', config.name, undefined), 300);
    return { started: true };
}

/** Opens Windy's own plugin page (Menu → Install Windy Plugin), which closes this pane. */
export function openWindyPlugins(): void {
    bcast.emit('rqstOpen', 'external-plugins', undefined);
}
