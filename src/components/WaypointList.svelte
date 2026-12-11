<!--
    Editable waypoint list. Long routes (hundreds of unnamed route points) are collapsed:
    named points, ports, the first and last point and points with leg settings are shown;
    runs of plain route points become "… N route points" groups that expand on click.
-->
<div class="wpl">
    {#if schedule && waypoints.length}<div class="wpl__tzhead">ETA / ETD ({offsetLabel(tz)})</div>{/if}
    {#each items as item (item.key)}
        {#if item.type === 'group'}
            <div class="wpl__group clickable" on:click={() => toggle(item.start)} role="button" tabindex="0"
                on:keydown={e => e.key === 'Enter' && toggle(item.start)}>
                {expanded.has(item.start) ? '▾' : '▸'} … {item.end - item.start + 1} route points
                (#{item.start + 1}–{item.end + 1})
            </div>
            {#if expanded.has(item.start)}
                {#each range(item.start, Math.min(item.end, item.start + GROUP_PAGE - 1)) as i (i)}
                    {@const w = waypoints[i]}
                    {@const s = schedule?.[i]}
                    <div class="wpl__row wpl__row--sub" class:passed={s?.passed}>
                        <div class="wpl__line">
                            <span class="wpl__idx">{i + 1}</span>
                            <input class="wpl__name" placeholder="name" value={w.name ?? ''}
                                on:change={e => patch(i, { name: e.currentTarget.value.trim() || undefined })} />
                            <input class="wpl__pos" class:bad={posErr[i]} value={fmtPos(w)}
                                title={posErr[i] ?? 'Position'} on:change={e => setPos(i, e.currentTarget.value)} />
                        </div>
                        <div class="wpl__line wpl__line--small">
                            <span class="wpl__eta">{s?.eta != null ? fmtTimeShort(s.eta, tz) : ''}</span>
                            <button class="wpl__btn" title="Insert a waypoint after this one" on:click={() => dispatch('insert', i)}>＋</button>
                            <button class="wpl__btn" title="Delete" on:click={() => dispatch('delete', i)}>✕</button>
                        </div>
                    </div>
                {/each}
                {#if item.end - item.start + 1 > GROUP_PAGE}
                    <div class="wpl__more">… {item.end - item.start + 1 - GROUP_PAGE} more not listed (edit via text or file)</div>
                {/if}
            {/if}
        {:else}
            {@const i = item.index}
            {@const w = waypoints[i]}
            {@const s = schedule?.[i]}
            <div class="wpl__row" class:passed={s?.passed} class:port={w.kind === 'port'}>
                <div class="wpl__line">
                    <span class="wpl__idx">{i + 1}</span>
                    <input class="wpl__name" placeholder="name" value={w.name ?? ''}
                        on:change={e => patch(i, { name: e.currentTarget.value.trim() || undefined })} />
                    <input class="wpl__pos" class:bad={posErr[i]} value={fmtPos(w)}
                        title={posErr[i] ?? 'Position (any accepted format)'} on:change={e => setPos(i, e.currentTarget.value)} />
                </div>
                <div class="wpl__line wpl__line--small">
                    <label title="Port call"><input type="checkbox" checked={w.kind === 'port'}
                        on:change={e => patch(i, { kind: e.currentTarget.checked ? 'port' : undefined })} />port</label>
                    {#if i < waypoints.length - 1}
                        <select value={w.leg ?? 'RL'} title="Sailing to the next waypoint"
                            on:change={e => patch(i, { leg: e.currentTarget.value === 'GC' ? 'GC' : undefined })}>
                            <option value="RL">RL</option>
                            <option value="GC">GC</option>
                        </select>
                        <input class="wpl__num" type="number" min="0.1" max="99" step="0.1" placeholder={String(defaultSpeed)}
                            value={w.speedKn ?? ''} title="Speed to the next waypoint, kn (blank = default)"
                            on:change={e => patch(i, { speedKn: numOrUndef(e.currentTarget.value) })} /><span class="unit">kn</span>
                    {/if}
                    {#if i > 0 && i < waypoints.length - 1}
                        <input class="wpl__num" type="number" min="0" step="0.5" placeholder="0" value={w.stayHours ?? ''}
                            title="Stay at this waypoint, hours"
                            on:change={e => patch(i, { stayHours: numOrUndef(e.currentTarget.value, true) })} /><span class="unit">stay h</span>
                    {/if}
                    <span class="wpl__eta" title={etaTitle(s)}>
                        {#if s}
                            {#if i === 0}ETD {fmtTimeShort(s.etd, tz)}{:else}ETA {fmtTimeShort(s.eta, tz)}{/if}
                        {/if}
                    </span>
                    <button class="wpl__btn" title="Insert a waypoint after this one" on:click={() => dispatch('insert', i)}>＋</button>
                    <button class="wpl__btn" title="Delete" on:click={() => dispatch('delete', i)}>✕</button>
                </div>
            </div>
        {/if}
    {/each}
</div>

<script lang="ts">
    import { createEventDispatcher } from 'svelte';

    import { formatLatLon, parseLatLon } from '../core/coords';
    import type { WaypointTime } from '../core/track';
    import type { Waypoint } from '../core/voyage';
    import { fmtNm, fmtTimeShort, offsetLabel } from '../lib/format';
    import type { UtcOffset } from '../core/time';

    export let waypoints: Waypoint[] = [];
    export let schedule: WaypointTime[] | null = null;
    export let defaultSpeed = 12;
    /** Clock for display (null = UTC) */
    export let tz: UtcOffset = null;

    const GROUP_PAGE = 200;
    const dispatch = createEventDispatcher<{
        update: { index: number; patch: Partial<Waypoint> };
        delete: number;
        insert: number;
    }>();

    type Item = { type: 'row'; index: number; key: string } | { type: 'group'; start: number; end: number; key: string };

    let expanded = new Set<number>();
    let posErr: Record<number, string> = {};

    const important = (w: Waypoint, i: number, n: number) =>
        i === 0 || i === n - 1 || !!w.name || w.kind === 'port' || w.leg === 'GC' || w.speedKn !== undefined || !!w.stayHours;

    $: items = buildItems(waypoints);

    function buildItems(wps: Waypoint[]): Item[] {
        const n = wps.length;
        const out: Item[] = [];
        if (n <= 40) {
            return wps.map((_, i) => ({ type: 'row', index: i, key: `r${i}` }));
        }
        let runStart = -1;
        for (let i = 0; i < n; i++) {
            if (important(wps[i], i, n)) {
                if (runStart >= 0) {
                    out.push({ type: 'group', start: runStart, end: i - 1, key: `g${runStart}` });
                    runStart = -1;
                }
                out.push({ type: 'row', index: i, key: `r${i}` });
            } else if (runStart < 0) {
                runStart = i;
            }
        }
        if (runStart >= 0) {
            out.push({ type: 'group', start: runStart, end: n - 1, key: `g${runStart}` });
        }
        return out;
    }

    function range(a: number, b: number): number[] {
        const r: number[] = [];
        for (let i = a; i <= b; i++) {
            r.push(i);
        }
        return r;
    }

    function toggle(start: number) {
        if (expanded.has(start)) {
            expanded.delete(start);
        } else {
            expanded.add(start);
        }
        expanded = expanded;
    }

    const fmtPos = (w: Waypoint) => formatLatLon(w, 2);

    function patch(index: number, p: Partial<Waypoint>) {
        dispatch('update', { index, patch: p });
    }

    function setPos(i: number, text: string) {
        const r = parseLatLon(text);
        if (r.ok) {
            const { [i]: _drop, ...rest } = posErr;
            posErr = rest;
            patch(i, { lat: r.value.lat, lon: r.value.lon });
        } else {
            posErr = { ...posErr, [i]: r.error };
        }
    }

    function numOrUndef(v: string, allowZero = false): number | undefined {
        const n = Number(v);
        if (v.trim() === '' || !Number.isFinite(n)) {
            return undefined;
        }
        return allowZero ? (n > 0 ? n : undefined) : n > 0 ? n : undefined;
    }

    function etaTitle(s: WaypointTime | undefined): string {
        if (!s) {
            return '';
        }
        const parts = [`Leg ${fmtNm(s.legNm)} NM`, `cumulative ${fmtNm(s.cumNm)} NM`];
        if (s.stayHours > 0) {
            parts.push(`ETD ${fmtTimeShort(s.etd, tz)} ${offsetLabel(tz)}`);
        }
        if (s.passed) {
            parts.push('passed (planned time shown)');
        }
        return parts.join(' · ');
    }
</script>

<style lang="less">
    .wpl {
        font-size: 12px;
    }
    .wpl__row {
        padding: 4px 0 4px 6px;
        border-left: 3px solid rgba(255, 255, 255, 0.25);
        margin-bottom: 4px;
        &.port {
            border-left-color: #ff5a5a;
        }
        &.passed {
            opacity: 0.55;
        }
    }
    .wpl__row--sub {
        border-left-style: dotted;
        margin-left: 10px;
    }
    .wpl__line {
        display: flex;
        align-items: center;
        gap: 4px;
        flex-wrap: wrap;
    }
    .wpl__line--small {
        margin-top: 3px;
        font-size: 11px;
    }
    .wpl__idx {
        width: 28px;
        opacity: 0.7;
        text-align: right;
    }
    .wpl__name {
        flex: 1 1 90px;
        min-width: 70px;
    }
    .wpl__pos {
        flex: 2 1 170px;
        font-family: monospace;
        &.bad {
            outline: 1px solid #ff5a5a;
        }
    }
    .wpl__num {
        width: 52px;
    }
    .unit {
        opacity: 0.7;
        margin-right: 4px;
    }
    .wpl__tzhead {
        font-size: 11px;
        opacity: 0.75;
        text-align: right;
        margin-bottom: 2px;
    }
    .wpl__eta {
        margin-left: auto;
        white-space: nowrap;
        opacity: 0.9;
    }
    .wpl__btn {
        padding: 0 5px;
        font-size: 11px;
        line-height: 18px;
        cursor: pointer;
        background: rgba(255, 255, 255, 0.12);
        color: inherit;
        border: 0;
        border-radius: 3px;
    }
    .wpl__group {
        padding: 4px 6px;
        margin: 2px 0 6px 10px;
        background: rgba(255, 255, 255, 0.07);
        border-radius: 3px;
        cursor: pointer;
    }
    .wpl__more {
        margin-left: 14px;
        opacity: 0.7;
    }
    input,
    select {
        font-size: 12px;
        padding: 2px 4px;
        background: rgba(0, 0, 0, 0.35);
        color: #fff;
        border: 1px solid rgba(255, 255, 255, 0.2);
        border-radius: 3px;
    }
    label {
        display: inline-flex;
        align-items: center;
        gap: 2px;
        margin-right: 4px;
    }
</style>
