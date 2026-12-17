/**
 * Build channel (release | dev | beta), written by the `vt-channel-sources` plugin in
 * rollup.config.js; see scripts/channels.mjs. Dev and beta builds have their own plugin name,
 * router path and localStorage key (all taken from the rewritten pluginConfig), and no update
 * check or support card.
 */
import config from '../pluginConfig';

export type Channel = 'release' | 'dev' | 'beta';

const RAW: string = '__VT_CHANNEL__';
export const CHANNEL: Channel = RAW === 'dev' || RAW === 'beta' ? RAW : 'release';
export const IS_RELEASE = CHANNEL === 'release';
/** "DEV" / "BETA", empty for the release */
export const CHANNEL_TAG = IS_RELEASE ? '' : CHANNEL.toUpperCase();

/** localStorage key of this build: `windy-plugin-voyage-tracker/v1` for the release */
export const STORAGE_KEY = `${config.name}/v1`;

/** Voyage link base of this build: `https://www.windy.com/plugin/voyage-tracker/` for the release */
export const LINK_BASE = `https://www.windy.com/plugin${(config.routerPath ?? '/voyage-tracker').replace(/\/:[^/]*$/, '')}/`;
