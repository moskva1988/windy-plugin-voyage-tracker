// Serves a frozen copy of the built plugin (dist-stable/) on https://localhost:9999, with the same
// self-signed certificate as `npm start`. Use it to keep a known-good build loadable in Windy
// developer mode while the sources are being changed.
//   node scripts/serve-stable.mjs            serve dist-stable/ as it is
//   node scripts/serve-stable.mjs --snapshot copy dist/ to dist-stable/ first (dist/ must be a DEV
//                                            build: npm run build:dev)
// Developer mode INSTALLS what it loads into the Windy account, on every device. A dev-channel build
// (windy-plugin-voyage-tracker-dev) installs beside the real plugin; a release-named build would
// replace the real install everywhere — so --snapshot refuses it, and serving one prints a warning.
import { createServer } from 'node:https';
import { cpSync, existsSync, readFileSync, rmSync } from 'node:fs';
import { dirname, extname, join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { keyPEM, certificatePEM } from '@windycom/plugin-devtools';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const dir = join(root, 'dist-stable');
const channelName = d => {
    try {
        return JSON.parse(readFileSync(join(d, 'plugin.json'), 'utf8')).name ?? '';
    } catch {
        return '';
    }
};
if (process.argv.includes('--snapshot')) {
    if (!channelName(join(root, 'dist')).endsWith('-dev')) {
        console.error('dist/ is not a dev-channel build: run `npm run build:dev` first (a release-named build would replace the real install)');
        process.exit(1);
    }
    rmSync(dir, { recursive: true, force: true });
    cpSync(join(root, 'dist'), dir, { recursive: true });
}
if (!existsSync(join(dir, 'plugin.js'))) {
    console.error('dist-stable/plugin.js is missing: run with --snapshot after a build');
    process.exit(1);
}
if (!channelName(dir).endsWith('-dev')) {
    console.warn(`WARNING: dist-stable/ is "${channelName(dir) || '?'}", not a dev-channel build — installing it in developer mode replaces the real plugin in the Windy account`);
}
const types = { '.js': 'text/javascript; charset=utf-8', '.json': 'application/json', '.map': 'application/json' };

createServer({ key: keyPEM, cert: certificatePEM }, (req, res) => {
    const path = normalize(decodeURIComponent((req.url ?? '/').split('?')[0])).replace(/^(\.\.[/\\])+/, '');
    const file = join(dir, path);
    if (!file.startsWith(dir) || !existsSync(file) || path.endsWith('/')) {
        res.writeHead(404, { 'Access-Control-Allow-Origin': '*' }).end('Not found');
        return;
    }
    res.writeHead(200, {
        'Content-Type': types[extname(file)] ?? 'application/octet-stream',
        'Access-Control-Allow-Origin': '*',
        'Cache-Control': 'no-store',
    }).end(readFileSync(file));
}).listen(9999, '127.0.0.1', () => console.log('Stable plugin build on https://localhost:9999/plugin.js'));
