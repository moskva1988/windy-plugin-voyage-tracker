<!-- Weather along the plan, the deviation, or both (Compare): rows every N hours, fetched on request only. -->
<div class="wx">
    {#if deviation}
        <div class="wx__modes">
            {#each MODES as m}
                <button class="wx__mode" class:on={mode === m.id} on:click={() => setWeatherMode(m.id)}>{m.label}</button>
            {/each}
        </div>
    {/if}
    <div class="wx__bar">
        <label>Every
            <select bind:value={stepHours} on:change={() => dispatch('step', stepHours)}>
                {#each [3, 6, 12, 24] as h}<option value={h}>{h} h</option>{/each}
            </select>
        </label>
        <button class="button button--variant-orange size-xs" on:click={refresh} disabled={$weather.busy || !track || (mode !== 'plan' && !deviation)}>
            {$weather.busy ? 'Loading…' : 'Refresh weather'}
        </button>
        {#if $weather.busy}<button class="button size-xs" on:click={cancelWeather}>Stop</button>{/if}
        <button class="button size-xs" on:click={copyTable} disabled={!shown.length && !pairs.length}>Copy table</button>
    </div>
    <div class="wx__info">
        Wind: <b>{windModel}</b>, waves: <b>{waveModel}</b>.
        {#if $weather.busy}Fetched {$weather.progress.done}/{$weather.progress.total}.{/if}
        {#if $weather.loadedAt && !$weather.busy}Loaded {fmtTimeShort($weather.loadedAt, tz)} {offsetLabel(tz)}.{/if}
        {#if copied}<span class="ok">Copied.</span>{/if}
    </div>
    {#if $weather.loadedMode === modeShown}
        {#each $weather.notes as n}<div class="wx__note">{n}</div>{/each}
        {#if $weather.errorSummary}<div class="wx__err">{$weather.errorSummary}</div>{/if}
    {/if}

    {#if modeShown === 'compare'}
        {#if pairs.length}
            <div class="wx__scroll">
                <table>
                    <thead>
                        <tr>
                            <th>Time ({offsetLabel(tz)})</th>
                            <th title="Plan: wind from, knots, Beaufort / significant wave height">Plan wind / waves</th>
                            <th title="Deviation: wind from, knots, Beaufort / significant wave height">Deviation wind / waves</th>
                            <th title="Distance between the two ships">Apart NM</th>
                        </tr>
                    </thead>
                    <tbody>
                        {#each pairs as [p, d] (p.time)}
                            <tr class="clickable" class:sel={p.time === selected} on:click={() => pick(d)}>
                                <td class="nowrap">{fmtTimeShort(p.time, tz)}</td>
                                <td class="nowrap plan">{windText(p)}<br />{waveText(p)}</td>
                                <td class="nowrap dev">{windText(d)}<br />{waveText(d)}</td>
                                <td>{gcInverse(p, d).distanceNm.toFixed(1)}</td>
                            </tr>
                        {/each}
                    </tbody>
                </table>
            </div>
            <div class="wx__foot">Same times for both ships, from the deviation departure to the later arrival at the rejoin waypoint. Click a row to move the timeline there.</div>
        {:else if !$weather.busy}
            <div class="wx__foot">Press "Refresh weather" to load the forecast along the plan and the deviation (same times for both).</div>
        {/if}
    {:else if shown.length}
        <div class="wx__scroll">
            <table>
                <thead>
                    <tr>
                        <th>Time ({offsetLabel(tz)})</th><th>Position</th><th>Co</th>
                        <th title="Wind from, knots, Beaufort">Wind</th><th>Gust</th>
                        <th title="Significant wave height / from / period">Waves</th>
                        <th title="Primary swell height / from / period">Swell</th>
                        <th title="Wind and waves relative to the ship's course">Rel. wind / sea</th>
                    </tr>
                </thead>
                <tbody>
                    {#each shown as r (r.time)}
                        <tr class="clickable" class:sel={r.time === selected} on:click={() => pick(r)}>
                            <td class="nowrap">{fmtTimeShort(r.time, tz)}{#if r.status === 'in port'} <i>{modeShown === 'dev' ? 'stopped' : 'port'}</i>{/if}</td>
                            <td class="nowrap mono">{formatLat(r.lat, 1)}<br />{formatLon(r.lon, 1)}</td>
                            <td>{r.status === 'in port' ? '—' : fmtDeg(r.course)}</td>
                            <td class="nowrap">{windText(r)}</td>
                            <td class="nowrap">{gustText(r)}</td>
                            <td class="nowrap">{waveText(r)}</td>
                            <td class="nowrap">{swellText(r)}</td>
                            <td class="nowrap">{relText(r)}</td>
                        </tr>
                    {/each}
                </tbody>
            </table>
        </div>
        <div class="wx__foot">Click a row to move the timeline and the map there. "—" = no data for that time/place.</div>
    {:else if !$weather.busy}
        <div class="wx__foot">Press "Refresh weather" to load the forecast along the {modeShown === 'dev' ? 'deviation' : 'route'}.</div>
    {/if}
</div>

<script lang="ts">
    import { createEventDispatcher } from 'svelte';

    import { formatLat, formatLon } from '../core/coords';
    import type { ResolvedDeviation } from '../core/deviation';
    import { gcInverse } from '../core/geo';
    import type { Track } from '../core/track';
    import { beaufort, compass16, msToKn, relativeDirection, waveModelFor, windModelFor } from '../core/weather';
    import { fmtDeg, fmtTime, fmtTimeShort, offsetLabel } from '../lib/format';
    import type { UtcOffset } from '../core/time';
    import { copyText } from '../lib/storage';
    import { cancelWeather, loadWeather, setWeatherMode, weather } from '../lib/weatherStore';
    import type { WeatherMode } from '../lib/weatherStore';
    import { selectedProduct } from '../windy/timeline';
    import type { WeatherRow } from '../windy/weatherFetch';

    export let track: Track | null;
    export let stepHours: 3 | 6 | 12 | 24 = 6;
    export let product = '';
    /** Clock for display (null = UTC) */
    export let tz: UtcOffset = null;
    /** The resolved deviation, if any (enables Deviation / Compare) */
    export let deviation: ResolvedDeviation | null = null;

    const MODES: Array<{ id: WeatherMode; label: string }> = [
        { id: 'plan', label: 'Plan' },
        { id: 'dev', label: 'Deviation' },
        { id: 'compare', label: 'Compare' },
    ];
    const dispatch = createEventDispatcher<{ select: { time: number; lat: number; lon: number }; step: number }>();

    let selected = 0;
    let copied = false;

    $: windModel = windModelFor(product || selectedProduct());
    $: waveModel = waveModelFor(windModel);
    $: mode = $weather.mode;
    $: modeShown = deviation ? mode : 'plan';
    $: shown = modeShown === 'dev' ? $weather.dev : modeShown === 'plan' ? $weather.plan : [];
    $: pairs =
        modeShown === 'compare' && $weather.loadedMode === 'compare'
            ? $weather.plan.map((p, i) => [p, $weather.dev[i]] as [WeatherRow, WeatherRow]).filter(x => x[1] && x[1].time === x[0].time)
            : [];

    function refresh() {
        void loadWeather({ mode: modeShown, stepHours, track, deviation, windModel, waveModel, tz });
    }

    const kn = (ms: number | undefined) => (ms === undefined ? undefined : msToKn(ms));
    const f1 = (v: number | undefined) => (v === undefined ? '—' : v.toFixed(1));
    const f0 = (v: number | undefined) => (v === undefined ? '—' : Math.round(v).toString());
    const dirTxt = (d: number | undefined) => (d === undefined ? '—' : `${compass16(d)}`);

    function windText(r: WeatherRow): string {
        if (!r.wind || r.wind.ms === undefined) {
            return '—';
        }
        return `${dirTxt(r.wind.dir)} ${f0(kn(r.wind.ms))} kn F${beaufort(r.wind.ms)}`;
    }
    const gustText = (r: WeatherRow) => (r.wind?.gustMs === undefined ? '—' : `${f0(kn(r.wind.gustMs))} kn`);
    function waveText(r: WeatherRow): string {
        const w = r.waves;
        if (!w || w.h === undefined) {
            return '—';
        }
        return `${f1(w.h)} m ${dirTxt(w.dir)} ${w.period === undefined ? '' : `${f0(w.period)} s`}`.trim();
    }
    function swellText(r: WeatherRow): string {
        const w = r.waves;
        if (!w || w.swellH === undefined) {
            return '—';
        }
        return `${f1(w.swellH)} m ${dirTxt(w.swellDir)} ${w.swellPeriod === undefined ? '' : `${f0(w.swellPeriod)} s`}`.trim();
    }
    function relText(r: WeatherRow): string {
        if (r.status === 'in port') {
            return '—';
        }
        const a = r.wind?.dir !== undefined ? relativeDirection(r.wind.dir, r.course) : '—';
        const b = r.waves?.dir !== undefined ? relativeDirection(r.waves.dir, r.course) : '—';
        return `${a} / ${b}`;
    }

    function pick(r: WeatherRow) {
        selected = r.time;
        dispatch('select', { time: r.time, lat: r.lat, lon: r.lon });
    }

    const num = (v: number | undefined, d = 0) => (v === undefined ? '' : d ? v.toFixed(d) : String(Math.round(v)));

    async function copyTable() {
        let text: string;
        if (modeShown === 'compare') {
            const head = [`Time (${offsetLabel(tz)})`, 'Plan lat', 'Plan lon', 'Plan wind dir', 'Plan wind kn', 'Plan gust kn', 'Plan wave m', 'Dev lat', 'Dev lon', 'Dev wind dir', 'Dev wind kn', 'Dev gust kn', 'Dev wave m', 'Apart NM'];
            const cells = (r: WeatherRow) => [formatLat(r.lat, 1), formatLon(r.lon, 1), num(r.wind?.dir), num(kn(r.wind?.ms)), num(kn(r.wind?.gustMs)), num(r.waves?.h, 1)];
            text = [head.join('\t'), ...pairs.map(([p, d]) => [fmtTime(p.time, tz), ...cells(p), ...cells(d), gcInverse(p, d).distanceNm.toFixed(1)].join('\t'))].join('\n');
        } else {
            const head = [`Time (${offsetLabel(tz)})`, 'Lat', 'Lon', 'Course', 'Wind dir', 'Wind kn', 'Bft', 'Gust kn', 'Wave m', 'Wave dir', 'Wave s', 'Swell m', 'Swell dir', 'Swell s', 'Rel wind', 'Rel waves'];
            const lines = shown.map(r => {
                const rel = relText(r).split(' / ');
                return [
                    fmtTime(r.time, tz),
                    formatLat(r.lat, 1),
                    formatLon(r.lon, 1),
                    r.status === 'in port' ? '' : String(Math.round(r.course)),
                    num(r.wind?.dir),
                    num(kn(r.wind?.ms)),
                    r.wind?.ms === undefined ? '' : String(beaufort(r.wind.ms)),
                    num(kn(r.wind?.gustMs)),
                    num(r.waves?.h, 1),
                    num(r.waves?.dir),
                    num(r.waves?.period),
                    num(r.waves?.swellH, 1),
                    num(r.waves?.swellDir),
                    num(r.waves?.swellPeriod),
                    rel[0] === '—' ? '' : rel[0],
                    rel[1] === '—' ? '' : rel[1],
                ].join('\t');
            });
            text = [head.join('\t'), ...lines].join('\n');
        }
        copied = await copyText(text);
        setTimeout(() => (copied = false), 2000);
    }
</script>

<style lang="less">
    .wx {
        font-size: 12px;
    }
    .wx__bar {
        display: flex;
        gap: 6px;
        align-items: center;
        flex-wrap: wrap;
        margin-bottom: 6px;
    }
    .wx__info,
    .wx__foot {
        opacity: 0.8;
        margin: 4px 0;
    }
    .wx__note {
        color: #ffd36b;
        margin: 3px 0;
    }
    .wx__err {
        color: #ff8a80;
        margin: 3px 0;
    }
    .wx__modes {
        display: flex;
        gap: 2px;
        margin-bottom: 6px;
    }
    .wx__mode {
        flex: 1;
        font-size: 12px;
        padding: 3px 0;
        border: 0;
        border-radius: 3px;
        background: rgba(255, 255, 255, 0.12);
        color: inherit;
        cursor: pointer;
        &.on {
            background: #ffb02e;
            color: #000;
            font-weight: bold;
        }
    }
    td.plan {
        border-left: 3px solid #fff;
    }
    td.dev {
        border-left: 3px solid #ff4fd8;
    }
    .ok {
        color: #8f8;
    }
    .wx__scroll {
        overflow-x: auto;
    }
    table {
        border-collapse: collapse;
        width: 100%;
        font-size: 11px;
    }
    th,
    td {
        padding: 3px 4px;
        border-bottom: 1px solid rgba(255, 255, 255, 0.12);
        text-align: left;
        vertical-align: top;
    }
    th {
        position: sticky;
        top: 0;
        background: rgba(40, 40, 40, 0.95);
    }
    tr.clickable {
        cursor: pointer;
        &:hover {
            background: rgba(255, 255, 255, 0.08);
        }
        &.sel {
            background: rgba(255, 176, 46, 0.25);
        }
    }
    .nowrap {
        white-space: nowrap;
    }
    .mono {
        font-family: monospace;
    }
    select {
        font-size: 12px;
        background: rgba(0, 0, 0, 0.35);
        color: #fff;
        border: 1px solid rgba(255, 255, 255, 0.2);
    }
</style>
