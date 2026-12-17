/**
 * Build channels — the ONE place that says how a dev or beta build differs from the release.
 *
 *   release  windy-plugin-voyage-tracker       "Voyage Tracker"       /voyage-tracker/:v?
 *   dev      windy-plugin-voyage-tracker-dev   "Voyage Tracker DEV"   /voyage-tracker-dev/:v?
 *   beta     windy-plugin-voyage-tracker-beta  "Voyage Tracker BETA"  /voyage-tracker-beta/:v?
 *
 * Windy keeps ONE installed copy per plugin name in the user's account (on its server, the same on
 * every device). A dev build installed in developer mode under the release name replaces the real
 * install everywhere — on a phone it then points at https://localhost:9999 and does nothing. Giving
 * dev and beta builds their own name, router path and localStorage key keeps them apart.
 *
 * The plugin derives its storage key and voyage-link base from the (rewritten) name and router path,
 * and turns the update check and the support card off when the channel is not `release`
 * (src/lib/channel.ts). The release channel is not rewritten at all.
 *
 * Select with env VT_CHANNEL (release | dev | beta). VT_VERSION overrides the version (used for beta
 * uploads: 0.0.<run number>, see README "Publishing").
 */
export const CHANNELS = {
    release: { nameSuffix: '', titleSuffix: '' },
    dev: { nameSuffix: '-dev', titleSuffix: ' DEV' },
    beta: { nameSuffix: '-beta', titleSuffix: ' BETA' },
};

/** Channel from the environment; `fallback` when VT_CHANNEL is not set. */
export function channelFromEnv(fallback = 'release') {
    const c = process.env.VT_CHANNEL || fallback;
    if (!(c in CHANNELS)) {
        throw new Error(`VT_CHANNEL must be one of ${Object.keys(CHANNELS).join(', ')} (got "${c}")`);
    }
    return c;
}

/**
 * The config fields of a channel, from the release values (name, title, routerPath, version).
 * Returns null for the release channel without a version override (nothing to change).
 */
export function channelConfig(channel, base, version = '') {
    const ch = CHANNELS[channel];
    if (!ch) {
        throw new Error(`unknown channel ${channel}`);
    }
    if (!ch.nameSuffix && !version) {
        return null;
    }
    const routerPath = base.routerPath.replace(/^\/([a-z0-9-]+)/, (_, p) => `/${p}${ch.nameSuffix}`);
    return {
        name: base.name + ch.nameSuffix,
        title: base.title + ch.titleSuffix,
        routerPath,
        version: version || base.version,
    };
}

/** Rewrites the fields of a pluginConfig.ts source (plain object literal, as Windy's tools require). */
export function rewriteConfigSource(src, cfg) {
    let out = src;
    for (const key of ['name', 'title', 'routerPath', 'version']) {
        const re = new RegExp(`(\\n\\s*${key}:\\s*)'[^']*'`);
        if (!re.test(out)) {
            throw new Error(`pluginConfig.ts: field ${key} not found`);
        }
        out = out.replace(re, `$1${JSON.stringify(cfg[key]).replace(/^"|"$/g, "'")}`);
    }
    return out;
}

/** Reads name / title / routerPath / version from a pluginConfig.ts source. */
export function readConfigSource(src) {
    const get = key => {
        const m = new RegExp(`\\n\\s*${key}:\\s*'([^']*)'`).exec(src);
        if (!m) {
            throw new Error(`pluginConfig.ts: field ${key} not found`);
        }
        return m[1];
    };
    return { name: get('name'), title: get('title'), routerPath: get('routerPath'), version: get('version') };
}
