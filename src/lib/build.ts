/** Build date (UTC, YYYY-MM-DD), written by the `build-date` plugin in rollup.config.js; empty outside a build. */
const RAW: string = '__BUILD_DATE__';
export const BUILD_DATE = RAW.startsWith('__') ? '' : RAW;
