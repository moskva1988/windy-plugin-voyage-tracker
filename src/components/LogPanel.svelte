<!-- Voyage log (Log tab): retention, which voyage, the logged records and position reports, the report and clearing. -->
<div class="lg">
    <div class="lg__bar">
        <label>Keep log
            <select value={String(keepDays)} on:change={e => dispatch('keep', Number(e.currentTarget.value) === 0 ? 0 : Number(e.currentTarget.value) === 62 ? 62 : 31)}>
                <option value="0">Off</option>
                <option value="31">1 month</option>
                <option value="62">2 months</option>
            </select>
        </label>
        <label>Show
            <select bind:value={show}>
                {#each options as o (o.value)}
                    <option value={o.value}>{o.label}</option>
                {/each}
            </select>
        </label>
    </div>

    {#if confirmClear}
        <div class="lg__confirm">
            <div class="lg__q">Clear {confirmClear} record{confirmClear === 1 ? '' : 's'}?</div>
            <div class="lg__row">
                <button class="button button--variant-orange size-xs" on:click={doClear}>Clear</button>
                <button class="button size-xs" on:click={() => (confirmClear = 0)}>Cancel</button>
            </div>
        </div>
    {/if}

    {#if keepDays === 0}<div class="lg__off">Log is off.</div>{/if}
    {#if hasRows}
        <div class="lg__top" class:lg__top--on={wide} bind:this={topEl} on:pointerdown={barDown} on:pointermove={barMove} on:pointerup={barUp} on:pointercancel={barUp} title="Scroll the table sideways"><div class="lg__thumb" style="left: {thumbX}px; width: {thumbW}px"></div></div>
        <div class="lg__scroll" bind:this={boxEl} on:scroll={place}>
            <table bind:this={tableEl}>
                <thead>
                    <tr>
                        <th>Time ({offsetLabel(tz)})</th><th>Position</th>
                        <th title="Wind from, knots, Beaufort">Wind</th>
                        <th title="Significant wave height / from / period">Waves</th>
                        <th title="Primary swell height / period">Swell</th>
                        <th>Rain</th>
                        <th title="Air / sea, °C">Temp</th>
                    </tr>
                </thead>
                <tbody>
                    {#each rows as r (r.key)}
                        {#if r.kind === 'head'}
                            <tr class="grp"><td class="nowrap">{r.name}</td><td colspan="6"></td></tr>
                        {:else}
                            {@const x = r.kind === 'rec' ? r.rec : r.rep}
                            <tr class="clickable" class:rep={r.kind === 'report'} class:sel={r.key === selected} title={r.kind === 'rec' && r.rec.rc ? RECALC_TITLE : undefined} on:click={() => pick(r)}>
                                <td class="nowrap">{fmtTimeShort(r.t, tz)}{#if r.kind === 'rec' && r.rec.rc}<span class="lg__rc"> ↻</span>{/if}{#if r.kind === 'report'}<br /><span class="lg__tag">{repTag(r.rep.kn)}</span>{/if}</td>
                                <td class="nowrap mono">{formatLat(x.lat, 1)}<br />{formatLon(x.lon, 1)}</td>
                                <td class="nowrap">{windText(x.w)}</td>
                                <td class="nowrap">{waveText(x.wv)}</td>
                                <td class="nowrap">{swellText(x.wv)}</td>
                                <td class="nowrap"><RainCell cell={rainOf(x.w)} /></td>
                                <td class="nowrap">{tempText(x.airK, x.seaK)}</td>
                            </tr>
                        {/if}
                    {/each}
                </tbody>
            </table>
        </div>
        <div class="lg__foot">Selected row shows that moment on the map.</div>
    {:else if keepDays !== 0}
        <div class="lg__empty">No records yet.</div>
        <div class="lg__foot">Recorded every 3 h while the plugin is open.</div>
    {/if}

    <div class="lg__row lg__actions">
        <button class="button button--variant-orange size-xs" on:click={makeReport} disabled={!hasRows}>Voyage report</button>
        <button class="button size-xs" on:click={askClear} disabled={!count}>Clear log</button>
    </div>
</div>

<script lang="ts">
    import { afterUpdate, createEventDispatcher, onDestroy } from 'svelte';

    import RainCell from './RainCell.svelte';
    import { formatLat, formatLon } from '../core/coords';
    import { buildLogReport } from '../core/logReport';
    import { clearCount, logRows, rainOf, RECALC_TITLE, showOptions, swellText, tempText, voyageName, waveText, windText } from '../core/logView';
    import type { LogRow } from '../core/logView';
    import type { UtcOffset } from '../core/time';
    import type { LogKeepDays, LogRecord, ReportEntry, VoyageCard } from '../core/voyageLog';
    import { fmtTimeShort, offsetLabel } from '../lib/format';
    import { downloadText } from '../lib/storage';
    import type { LogRecorder } from '../windy/logRecorder';

    export let recorder: LogRecorder | undefined;
    /** Id of the current voyage */
    export let voyageId = '';
    export let keepDays: LogKeepDays = 31;
    export let tz: UtcOffset = null;
    /** Key of the entry shown on the map (null = live ship) */
    export let selected: string | null = null;

    type LogPick = { key: string; entry: LogRecord | ReportEntry; course: number };
    const dispatch = createEventDispatcher<{ keep: LogKeepDays; pick: LogPick | null }>();

    /** 'voyage' (the current one), a past voyage's id, or 'all' */
    let show = 'voyage';
    let records: LogRecord[] = [];
    let reports: ReportEntry[] = [];
    let cards: VoyageCard[] = [];
    let confirmClear = 0;

    let off: (() => void) | undefined;
    let bound: LogRecorder | undefined;
    $: bind(recorder);
    function bind(r: LogRecorder | undefined) {
        if (r === bound) {
            return;
        }
        off?.();
        bound = r;
        off = r?.onChange(() => void reload());
        void reload();
    }
    async function reload() {
        const d = bound ? await bound.data() : { records: [], reports: [], cards: [] };
        records = d.records;
        reports = d.reports;
        cards = d.cards;
    }

    // another voyage became current: back to "This voyage"
    let seenId = voyageId;
    $: if (voyageId !== seenId) {
        seenId = voyageId;
        show = 'voyage';
    }
    $: options = showOptions(cards, records, reports, voyageId);
    // a past voyage that has nothing left (cleared, pruned): back to "This voyage"
    $: if (!options.some(o => o.value === show)) {
        show = 'voyage';
    }
    /** Voyage id shown, null = all */
    $: shown = show === 'all' ? null : show === 'voyage' ? voyageId : show;
    $: rows = logRows(records, reports, shown, cards) as LogRow[];
    $: hasRows = rows.some(r => r.kind !== 'head');
    $: count = clearCount(records, reports, shown);
    $: if (show || voyageId) {
        confirmClear = 0;
    }

    const repTag = (kn: number | undefined) => (kn ? `Report · ${kn} kn` : 'Report');

    function pick(r: Exclude<LogRow, { kind: 'head' }>) {
        dispatch('pick', r.key === selected ? null : { key: r.key, entry: r.kind === 'rec' ? r.rec : r.rep, course: r.course });
    }

    function askClear() {
        confirmClear = count;
    }

    async function doClear() {
        confirmClear = 0;
        if (!bound) {
            return;
        }
        dispatch('pick', null);
        if (shown === null) {
            await bound.clear();
        } else {
            await bound.clearVoyage(shown);
        }
    }

    function makeReport() {
        const card = shown === null ? undefined : cards.find(c => c.id === shown);
        const name = shown === null ? null : voyageName(cards, shown);
        const html = buildLogReport({ voyage: name, vessel: card?.vessel, rows, tz, generatedAt: Date.now() });
        const base = ((name ?? 'all_voyages') || 'voyage').replace(/[^\w.-]+/g, '_').slice(0, 60);
        downloadText(`${base}_voyage_log.html`, html, 'text/html');
    }

    // ---------- table box: the Weather table's box (own height, both scroll directions, a scrollbar on top) ----------
    let topEl: HTMLDivElement | undefined;
    let boxEl: HTMLDivElement | undefined;
    let tableEl: HTMLTableElement | undefined;
    let wide = false;
    let thumbX = 0;
    let thumbW = 0;
    let observed: HTMLTableElement | undefined;
    let barDrag: { id: number; x0: number; left0: number } | null = null;
    const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(() => place()) : null;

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
    onDestroy(() => {
        ro?.disconnect();
        off?.();
    });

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
            scrollToThumb(x - thumbW / 2);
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
</script>

<style lang="less">
    .lg {
        font-size: 12px;
    }
    .lg__bar {
        display: flex;
        gap: 10px;
        align-items: center;
        flex-wrap: wrap;
        margin-bottom: 6px;
        label {
            display: inline-flex;
            gap: 4px;
            align-items: center;
        }
    }
    .lg__row {
        display: flex;
        gap: 6px;
        flex-wrap: wrap;
        align-items: center;
    }
    .lg__actions {
        margin-top: 8px;
    }
    .lg__confirm {
        background: rgba(0, 0, 0, 0.35);
        border: 1px solid rgba(255, 176, 46, 0.6);
        border-radius: 4px;
        padding: 6px 8px;
        margin-bottom: 8px;
    }
    .lg__q {
        margin-bottom: 6px;
        font-weight: bold;
    }
    .lg__off,
    .lg__empty {
        margin: 6px 0 2px;
    }
    .lg__foot {
        opacity: 0.8;
        margin: 4px 0;
    }
    /* the Weather table's look (WeatherPanel.svelte) */
    .lg__top {
        display: none;
        position: relative;
        height: 12px;
        margin-bottom: 2px;
        border-radius: 6px;
        background: rgba(255, 255, 255, 0.1);
        cursor: pointer;
        touch-action: none;
    }
    .lg__top--on {
        display: block;
    }
    .lg__thumb {
        position: absolute;
        top: 2px;
        bottom: 2px;
        border-radius: 4px;
        background: rgba(255, 255, 255, 0.55);
    }
    .lg__scroll {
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
    tr.grp td {
        font-weight: bold;
        background: rgb(48, 48, 48);
    }
    tr.rep td {
        color: #ffcf7a;
    }
    .lg__tag {
        font-size: 10px;
        font-style: italic;
    }
    .lg__rc {
        opacity: 0.7;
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
