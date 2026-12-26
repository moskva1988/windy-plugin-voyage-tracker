<!--
    Import preview: shown between choosing a file / pasting text and changing the route.
    All parsing, mapping and checks live in src/core/import; this component only renders and
    collects the user's choices.
-->
<div class="ip">
    <div class="ip__head">
        <b>Import preview</b> — {source}
    </div>
    <div class="ip__line">Format: <b>{outcome.format}</b> <span class="ip__basis">({BASIS[outcome.basis]})</span></div>

    {#if outcome.routes.length > 1}
        <label class="ip__block">The file holds {outcome.routes.length} routes — choose one:
            <select bind:value={routeIndex}>
                {#each outcome.routes as r, i}
                    <option value={i}>{r.name || `Route ${i + 1}`} — {r.waypoints.length} points</option>
                {/each}
            </select>
        </label>
    {/if}

    {#if outcome.table && sample}
        <div class="ip__hint">
            Columns ({describeTable(outcome.table)}): check the assignment; the route updates as you change it.
        </div>
        <div class="ip__scroll">
            <table class="ip__table">
                <thead>
                    <tr>
                        {#each roles as role, c}
                            <th>
                                <select value={role} on:change={e => setRole(c, e.currentTarget.value)}>
                                    {#each COLUMN_ROLES as o}<option value={o.role}>{o.label}</option>{/each}
                                </select>
                            </th>
                        {/each}
                    </tr>
                    {#if sample.header}
                        <tr class="ip__hdr">{#each sample.header as h}<td>{h}</td>{/each}</tr>
                    {/if}
                </thead>
                <tbody>
                    {#each sample.rows as r (r.line)}
                        <tr>{#each r.cells as cell, c}<td class:ip__off={roles[c] === 'ignore'}>{cell}</td>{/each}</tr>
                    {/each}
                </tbody>
            </table>
        </div>
        {#if roles.includes('speed') || roles.includes('leg')}
            <label class="ip__block">Speed / RL-GC in a row describe
                <select bind:value={legOf}>
                    <option value="from">the leg from that waypoint to the next</option>
                    <option value="to">the leg arriving at that waypoint (RTZ / JRC style)</option>
                </select>
            </label>
        {/if}
    {/if}

    <div class="ip__row">
        <label><input type="checkbox" bind:checked={swap} /> Swap lat/lon</label>
        <label><input type="checkbox" bind:checked={reverse} /> Reverse route</label>
    </div>

    {#if result.waypoints.length}
        <div class="ip__summary">
            <b>{result.waypoints.length}</b> waypoints · {fmtNm(result.distanceNm)} NM<br />
            First: {wpText(result.waypoints[0])}<br />
            Last: {wpText(result.waypoints[result.waypoints.length - 1])}
            {#if result.hasSpeeds || result.hasLegTypes}<br />Per leg: {[result.hasSpeeds ? 'speeds' : '', result.hasLegTypes ? 'RL/GC' : ''].filter(Boolean).join(', ')}{/if}
            {#if result.timingSource}<br />Timing from {result.timingSource}{/if}
        </div>
    {:else}
        <div class="ip__err">No waypoints with the current settings.</div>
    {/if}
    {#each [...outcome.notes, ...result.warnings] as w}<div class="ip__note">{w}</div>{/each}
    {#if result.skipped.length}
        <details class="ip__details">
            <summary>{result.skipped.length} line{result.skipped.length > 1 ? 's' : ''} skipped</summary>
            {#each result.skipped.slice(0, 30) as s}<div class="ip__err">Line {s.line}: {s.error} — <code>{s.text}</code></div>{/each}
        </details>
    {/if}

    {#if hasContent || mode === 'replace'}
        <div class="ip__opts">
            {#if result.etd !== undefined}
                <label><input type="checkbox" bind:checked={useEtd} /> Use ETD from the file: {fmt(result.etd)}{canAppend ? ' (not Append)' : ''}</label>
            {/if}
            {#if result.hasSpeeds}
                <label><input type="checkbox" bind:checked={useSpeeds} /> Use leg speeds from the file</label>
            {/if}
            {#if result.name}
                <label><input type="checkbox" bind:checked={useName} /> Use the route name "{result.name}"{canAppend ? ' (not Append)' : ''}</label>
            {/if}
            {#if hasReports}<div class="ip__hint">Amend: position reports are kept.</div>{/if}
        </div>
    {/if}
    <div class="ip__row">
        {#if hasContent}
            {#each choices as c (c.mode)}
                <button class="button size-xs" class:button--variant-orange={c.mode === hot} disabled={!result.waypoints.length} on:click={() => apply(c.mode)}>{c.label}</button>
            {/each}
        {:else}
            <button class="button button--variant-orange size-xs" disabled={!result.waypoints.length} on:click={() => apply(mode === 'append' ? 'append' : 'amend')}>
                {mode === 'append' ? 'Append waypoints' : 'Load route'}
            </button>
        {/if}
        <button class="button size-xs" on:click={() => dispatch('cancel')}>Cancel</button>
    </div>
</div>

<script lang="ts">
    import { createEventDispatcher } from 'svelte';

    import { formatLatLon } from '../core/coords';
    import { buildPreview, COLUMN_ROLES, sampleRows } from '../core/import';
    import type { ColumnRole, ImportOutcome, TableModel } from '../core/import';
    import type { Waypoint } from '../core/voyage';
    import { fmtNm } from '../lib/format';

    export let outcome: ImportOutcome;
    export let source = '';
    /** The choice offered first (orange): what the user asked for, e.g. "Append" in the text box */
    export let mode: 'replace' | 'append' = 'replace';
    /** The voyage has waypoints: Append to route is offered */
    export let canAppend = false;
    /** The voyage has waypoints or reports: the operator chooses New voyage / Amend this voyage */
    export let hasContent = false;
    export let hasReports = false;
    /** Formats a UTC time for display */
    export let fmt: (ms: number) => string;

    const BASIS = {
        spec: 'per published specification',
        manual: 'per manufacturer manual',
        'open-source': 'layout from public / open-source references, not verified on a real export',
        heuristic: 'recognised heuristically — check the result',
    } as const;

    type Mode = 'new' | 'amend' | 'append';
    const CHOICES: Array<{ mode: Mode; label: string }> = [
        { mode: 'new', label: 'New voyage' },
        { mode: 'amend', label: 'Amend this voyage' },
        { mode: 'append', label: 'Append to route' },
    ];
    $: choices = CHOICES.filter(c => c.mode !== 'append' || canAppend);
    /** Highlighted: Amend this voyage, or Append when that was asked for (text box "Append") */
    $: hot = mode === 'append' && canAppend ? 'append' : 'amend';

    const dispatch = createEventDispatcher<{
        apply: { mode: Mode; waypoints: Waypoint[]; etd?: number; name?: string };
        cancel: void;
        preview: Waypoint[];
    }>();

    let routeIndex = 0;
    let roles: ColumnRole[] = outcome.table ? [...outcome.table.mapping.roles] : [];
    let legOf: 'from' | 'to' = outcome.table?.mapping.legOf ?? 'from';
    let swap = false;
    let reverse = false;
    let useEtd = true;
    let useSpeeds = true;
    let useName = false;

    $: sample = outcome.table ? sampleRows(outcome.table) : null;
    $: result = buildPreview(outcome, {
        routeIndex,
        mapping: outcome.table ? { roles, legOf } : undefined,
        swap,
        reverse,
    });
    $: dispatch('preview', result.waypoints);

    function setRole(c: number, v: string) {
        roles = roles.map((r, k) => (k === c ? (v as ColumnRole) : r));
    }

    function describeTable(t: TableModel): string {
        return `${Math.round(t.confidence * 100)}% of the rows read`;
    }

    function wpText(w: Waypoint): string {
        return `${w.name ? `${w.name} ` : ''}${formatLatLon(w, 1)}`;
    }

    function apply(mode: Mode) {
        const waypoints =
            !useSpeeds
                ? result.waypoints.map(w => {
                      const { speedKn: _s, ...rest } = w;
                      return rest;
                  })
                : result.waypoints;
        dispatch('apply', {
            mode,
            waypoints,
            ...(mode !== 'append' && useEtd && result.etd !== undefined ? { etd: result.etd } : {}),
            ...(mode !== 'append' && useName && result.name ? { name: result.name } : {}),
        });
    }
</script>

<style lang="less">
    .ip {
        background: rgba(0, 0, 0, 0.35);
        border: 1px solid rgba(255, 176, 46, 0.6);
        border-radius: 4px;
        padding: 6px 8px;
        margin-bottom: 8px;
        font-size: 12px;
        select {
            font-size: 11px;
            max-width: 100%;
        }
    }
    .ip__head {
        margin-bottom: 3px;
    }
    .ip__basis,
    .ip__hint {
        font-size: 11px;
        opacity: 0.75;
    }
    .ip__line {
        margin: 2px 0;
    }
    .ip__block {
        display: flex;
        flex-direction: column;
        gap: 2px;
        margin: 6px 0;
        font-size: 11px;
    }
    .ip__scroll {
        overflow-x: auto;
        margin: 4px 0;
    }
    .ip__table {
        border-collapse: collapse;
        font-size: 11px;
        th,
        td {
            padding: 2px 4px;
            border-bottom: 1px solid rgba(255, 255, 255, 0.12);
            white-space: nowrap;
            text-align: left;
        }
        select {
            width: 84px;
        }
    }
    .ip__hdr td {
        opacity: 0.6;
        font-style: italic;
    }
    .ip__off {
        opacity: 0.4;
    }
    .ip__row {
        display: flex;
        gap: 10px;
        flex-wrap: wrap;
        align-items: center;
        margin: 6px 0;
        label {
            display: inline-flex;
            gap: 4px;
            align-items: center;
        }
    }
    .ip__summary {
        margin: 6px 0;
        padding: 4px 6px;
        background: rgba(255, 255, 255, 0.07);
        border-radius: 3px;
        line-height: 1.45;
    }
    .ip__opts {
        display: flex;
        flex-direction: column;
        gap: 3px;
        margin: 6px 0;
        label {
            display: inline-flex;
            gap: 4px;
            align-items: center;
        }
    }
    .ip__note {
        color: #ffd36b;
        font-size: 11px;
        margin: 3px 0;
    }
    .ip__err {
        color: #ff8a80;
        font-size: 11px;
        margin: 2px 0;
    }
    .ip__details summary {
        cursor: pointer;
        font-size: 11px;
    }
    code {
        font-size: 10px;
    }
</style>
