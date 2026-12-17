import resolve from '@rollup/plugin-node-resolve';
import commonjs from '@rollup/plugin-commonjs';
import terser from '@rollup/plugin-terser';

import serve from 'rollup-plugin-serve';
import rollupSvelte from 'rollup-plugin-svelte';
import rollupSwc from 'rollup-plugin-swc3';
import rollupCleanup from 'rollup-plugin-cleanup';

import { less } from 'svelte-preprocess-less';
import sveltePreprocess from 'svelte-preprocess';

import { transformCodeToESMPlugin, keyPEM, certificatePEM } from '@windycom/plugin-devtools';
import { readFileSync, writeFileSync } from 'node:fs';
import MagicString from 'magic-string';

import { channelConfig, channelFromEnv, readConfigSource, rewriteConfigSource } from './scripts/channels.mjs';

const useSourceMaps = true;

const buildConfigurations = {
    src: {
        input: 'src/plugin.svelte',
        out: 'plugin',
    },
};

/** Writes the build date (UTC, YYYY-MM-DD) into src/lib/build.ts for the About tab. */
const buildDate = () => ({
    name: 'build-date',
    transform(code, id) {
        if (id.endsWith('/src/lib/build.ts')) {
            return { code: code.replace("'__BUILD_DATE__'", JSON.stringify(new Date().toISOString().slice(0, 10))), map: null };
        }
        return null;
    },
});

/**
 * Build channel (scripts/channels.mjs): `npm start` serves the dev channel, `npm run build` is the
 * release, `npm run build:dev` / `build:beta` the others. The release channel is left untouched.
 */
const CHANNEL = channelFromEnv(process.env.SERVE !== 'false' ? 'dev' : 'release');
const CHANNEL_CFG = channelConfig(CHANNEL, readConfigSource(readFileSync('src/pluginConfig.ts', 'utf8')), process.env.VT_VERSION || '');

const channelSources = () => ({
    name: 'vt-channel-sources',
    transform(code, id) {
        if (id.endsWith('/src/lib/channel.ts')) {
            return { code: code.replace("'__VT_CHANNEL__'", JSON.stringify(CHANNEL)), map: null };
        }
        if (CHANNEL_CFG && id.endsWith('/src/pluginConfig.ts')) {
            return { code: rewriteConfigSource(code, CHANNEL_CFG), map: null };
        }
        return null;
    },
});

const channelConfigOut = () => ({
    name: 'vt-channel-config',
    // after Windy's transform-to-esm-plugin, which reads pluginConfig.ts from disk: rewrite the
    // config it embedded (`__pluginConfig`) and the plugin.json it wrote
    renderChunk(code, _chunk, options) {
        if (!CHANNEL_CFG) {
            return null;
        }
        const head = 'const __pluginConfig =  ';
        const start = code.indexOf(head);
        const end = start < 0 ? -1 : code.indexOf('\n};', start);
        if (start < 0 || end < 0) {
            throw new Error('vt-channel: __pluginConfig not found');
        }
        const cfg = { ...JSON.parse(code.slice(start + head.length, end + 2)), ...CHANNEL_CFG };
        const json = JSON.stringify(cfg, undefined, 2);
        writeFileSync(options.file.replace(/[\\/][^\\/]*$/, '') + '/plugin.json', json);
        const ms = new MagicString(code);
        ms.overwrite(start + head.length, end + 2, json);
        return { code: ms.toString(), map: options.sourcemap ? ms.generateMap({ hires: true }) : null };
    },
});

const requiredConfig = process.env.CONFIG || 'src';
const { input, out } = buildConfigurations[requiredConfig];

export default {
    input,
    output: [
        {
            file: `dist/${out}.js`,
            format: 'module',
            // no source map in the published build: it is 4 MB and the upload is size-limited
            sourcemap: process.env.SERVE !== 'false',
        },
        {
            file: `dist/${out}.min.js`,
            format: 'module',
            plugins: [rollupCleanup({ comments: 'none', extensions: ['ts'] }), terser()],
        },
    ],

    onwarn: () => {
        /* We disable all warning messages */
    },
    external: id => id.startsWith('@windy/'),
    watch: {
        include: ['src/**'],
        exclude: 'node_modules/**',
        clearScreen: false,
    },
    plugins: [
        buildDate(),
        channelSources(),
        rollupSvelte({
            emitCss: false,
            preprocess: {
                style: less({
                    sourceMap: false,
                    math: 'always',
                }),
                script: data => {
                    const preprocessed = sveltePreprocess({ sourceMap: useSourceMaps });
                    return preprocessed.script(data);
                },
            },
        }),
        rollupSwc({
            include: ['**/*.ts', '**/*.svelte'],
            sourceMaps: useSourceMaps,
        }),
        resolve({
            browser: true,
            mainFields: ['module', 'jsnext:main', 'main'],
            preferBuiltins: false,
            dedupe: ['svelte'],
        }),
        commonjs(),
        transformCodeToESMPlugin(),
        channelConfigOut(),
        process.env.SERVE !== 'false' &&
            serve({
                contentBase: 'dist',
                host: '0.0.0.0',
                port: 9999,
                headers: {
                    'Access-Control-Allow-Origin': '*',
                },
                https: {
                    key: keyPEM,
                    cert: certificatePEM,
                },
            }),
    ],
};
