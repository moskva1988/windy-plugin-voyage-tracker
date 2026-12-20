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
            <div class="wx__top" class:wx__top--on={wide} bind:this={topEl} on:pointerdown={barDown} on:pointermove={barMove} on:pointerup={barUp} on:pointercancel={barUp} title="Scroll the table sideways"><div class="wx__thumb" style="left: {thumbX}px; width: {thumbW}px"></div></div>
            <div class="wx__scroll" bind:this={boxEl} on:scroll={place}>
                <table bind:this={tableEl}>
                    <thead>
                        <tr>
                            <th>Time ({offsetLabel(tz)})</th>
                            <th title="Plan: wind from, knots, Beaufort / significant wave height / rain">Plan wind / waves / rain</th>
                            <th title="Deviation: wind from, knots, Beaufort / significant wave height / rain">Deviation wind / waves / rain</th>
                            <th title="Distance between the two ships">Apart NM</th>
                        </tr>
                    </thead>
                    <tbody>
                        {#each pairs as [p, d] (p.time)}
                            <tr class="clickable" class:sel={p.time === selected} on:click={() => pick(d)}>
                                <td class="nowrap">{fmtTimeShort(p.time, tz)}</td>
                                <td class="nowrap plan">{windText(p)}<br />{waveText(p)}<br /><RainCell cell={rainOf(p)} /></td>
                                <td class="nowrap dev">{windText(d)}<br />{waveText(d)}<br /><RainCell cell={rainOf(d)} /></td>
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
        <div class="wx__top" class:wx__top--on={wide} bind:this={topEl} on:pointerdown={barDown} on:pointermove={barMove} on:pointerup={barUp} on:pointercancel={barUp} title="Scroll the table sideways"><div class="wx__thumb" style="left: {thumbX}px; width: {thumbW}px"></div></div>
        <div class="wx__scroll" bind:this={boxEl} on:scroll={place}>
            <table bind:this={tableEl}>
                <thead>
                    <tr>
                        <th>Time ({offsetLabel(tz)})</th><th>Position</th><th>Co</th>
                        <th title="Wind from, knots, Beaufort">Wind</th><th>Gust</th>
                        <th title="Significant wave height / from / period">Waves</th>
                        <th title="Primary swell height / from / period">Swell</th>
                        <th title="Rain as in the ship info: No rain, light, moderate, heavy (hover: mm/h)">Rain</th>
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
                            <td class="nowrap"><RainCell cell={rainOf(r)} /></td>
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
    import { afterUpdate, createEventDispatcher, onDestroy } from 'svelte';

    import RainCell from './RainCell.svelte';
    import { rainCell, rainText } from '../core/shipInfo';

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

    // ---------- table box: own height, both scroll directions, a scrollbar on top ----------
    // The top bar is drawn by the plugin (a track and a thumb), not a native scrollbar: phones show
    // native scrollbars only while scrolling. Dragging the thumb (or tapping the track) scrolls the box.
    let topEl: HTMLDivElement | undefined;
    let boxEl: HTMLDivElement | undefined;
    let tableEl: HTMLTableElement | undefined;
    let wide = false;
    let thumbX = 0;
    let thumbW = 0;
    let observed: HTMLTableElement | undefined;
    let barDrag: { id: number; x0: number; left0: number } | null = null;
    const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(() => place()) : null;

    /** Thumb size and position from the box's horizontal scroll. */
    function place() {
        if (!boxEl || !topEl) {
            return;
        }
        const sw = boxEl.scrollWidth;
        const cw = boxEl.clientWidth;
        wide = sw > cw + 1;
        const track = topEl.clientWidth || cw;
        thumbW = wide ? Math.max(28, Math.round((track * cw) / sw)) : track;
        thumbX = wide ? Math.round(((track - thumbW) * boxEl.scrollLeft) / (sw - cw)) : 0;
    }
    afterUpdate(() => {
        if (tableEl !== observed) {
            if (observed) {
                ro?.unobserve(observed);
            }
            observed = tableEl;
            if (tableEl) {
                ro?.observe(tableEl);
            }
        }
        place();
    });
    onDestroy(() => ro?.disconnect());

    function scrollToThumb(left: number) {
        if (!boxEl || !topEl) {
            return;
        }
        const range = topEl.clientWidth - thumbW;
        boxEl.scrollLeft = range > 0 ? (Math.min(range, Math.max(0, left)) / range) * (boxEl.scrollWidth - boxEl.clientWidth) : 0;
        place();
    }
    function barDown(e: PointerEvent) {
        if (!topEl || e.button > 0) {
            return;
        }
        e.preventDefault();
        e.stopPropagation();
        const x = e.clientX - topEl.getBoundingClientRect().left;
        if (x < thumbX || x > thumbX + thumbW) {
            scrollToThumb(x - thumbW / 2); // tap on the track: the thumb jumps there
        }
        barDrag = { id: e.pointerId, x0: e.clientX, left0: thumbX };
        try {
            topEl.setPointerCapture(e.pointerId);
        } catch {
            /* synthetic pointer */
        }
    }
    function barMove(e: PointerEvent) {
        if (barDrag && e.pointerId === barDrag.id) {
            e.preventDefault();
            e.stopPropagation();
            scrollToThumb(barDrag.left0 + e.clientX - barDrag.x0);
        }
    }
    function barUp(e: PointerEvent) {
        if (barDrag && e.pointerId === barDrag.id) {
            try {
                topEl?.releasePointerCapture(e.pointerId);
            } catch {
                /* not captured */
            }
            barDrag = null;
        }
    }

    const rainOf = (r: WeatherRow) => rainCell(r.wind?.rainMmH, !!r.wind?.snow, !!r.wind?.thunder);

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
            const head = [`Time (${offsetLabel(tz)})`, 'Plan lat', 'Plan lon', 'Plan wind dir', 'Plan wind kn', 'Plan gust kn', 'Plan wave m', 'Plan rain mm/h', 'Plan rain', 'Dev lat', 'Dev lon', 'Dev wind dir', 'Dev wind kn', 'Dev gust kn', 'Dev wave m', 'Dev rain mm/h', 'Dev rain', 'Apart NM'];
            const cells = (r: WeatherRow) => [formatLat(r.lat, 1), formatLon(r.lon, 1), num(r.wind?.dir), num(kn(r.wind?.ms)), num(kn(r.wind?.gustMs)), num(r.waves?.h, 1), num(r.wind?.rainMmH, 1), rainText(rainOf(r))];
            text = [head.join('\t'), ...pairs.map(([p, d]) => [fmtTime(p.time, tz), ...cells(p), ...cells(d), gcInverse(p, d).distanceNm.toFixed(1)].join('\t'))].join('\n');
        } else {
            const head = [`Time (${offsetLabel(tz)})`, 'Lat', 'Lon', 'Course', 'Wind dir', 'Wind kn', 'Bft', 'Gust kn', 'Wave m', 'Wave dir', 'Wave s', 'Swell m', 'Swell dir', 'Swell s', 'Rain mm/h', 'Rain', 'Rel wind', 'Rel waves'];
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
                    num(r.wind?.rainMmH, 1),
                    rainText(rainOf(r)),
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
    /* The table box has its own height and scrolls both ways: the header row and the Time column stay
       in view (sticky, solid backgrounds), and a slim scrollbar on top mirrors the one at the bottom. */
    .wx__top {
        display: none;
        position: relative;
        height: 12px;
        margin-bottom: 2px;
        border-radius: 6px;
        background: rgba(255, 255, 255, 0.1);
        cursor: pointer;
        touch-action: none;
    }
    .wx__top--on {
        display: block;
    }
    .wx__thumb {
        position: absolute;
        top: 2px;
        bottom: 2px;
        border-radius: 4px;
        background: rgba(255, 255, 255, 0.55);
    }
    .wx__scroll {
        overflow: auto;
        max-height: min(62vh, 560px);
        overscroll-behavior: contain;
        touch-action: pan-x pan-y;
        scrollbar-width: thin;
        scrollbar-color: rgba(255, 255, 255, 0.45) rgba(255, 255, 255, 0.08);
        &::-webkit-scrollbar {
            width: 8px;
            height: 8px;
        }
        &::-webkit-scrollbar-thumb {
            background: rgba(255, 255, 255, 0.45);
            border-radius: 4px;
        }
        &::-webkit-scrollbar-track,
        &::-webkit-scrollbar-corner {
            background: rgba(255, 255, 255, 0.08);
        }
    }
    table {
        border-collapse: separate;
        border-spacing: 0;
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
        z-index: 2;
        background: rgb(40, 40, 40);
    }
    th:first-child,
    td:first-child {
        position: sticky;
        left: 0;
        z-index: 1;
        background: rgb(60, 60, 60);
        box-shadow: 1px 0 0 rgba(255, 255, 255, 0.18);
    }
    th:first-child {
        z-index: 3;
        background: rgb(40, 40, 40);
    }
    tr.clickable {
        cursor: pointer;
        &:hover {
            background: rgba(255, 255, 255, 0.08);
            td:first-child {
                background: rgb(76, 76, 76);
            }
        }
        &.sel {
            background: rgba(255, 176, 46, 0.25);
            td:first-child {
                background: rgb(109, 89, 57);
            }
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
