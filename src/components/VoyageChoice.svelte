<!-- A whole voyage (voyage JSON, voyage link) over a voyage that has content: a new voyage, amend this one, or append only its route; or (`part`) one part of a voyage sent in several QR codes. -->
{#if part}
    <!-- One part of a voyage sent in several QR codes, or a route section: appended only where it continues the route. -->
    <div class="vc vc--part">
        <div class="vc__head"><b>{partTitle(part)}</b>{source ? ` — ${source}` : ''}</div>
        <div class="vc__sum">{partRange(part)}</div>
        {#if match}
            <div class="vc__ok">Continues the route here</div>
        {:else}
            <div class="vc__bad">{mismatch}</div>
        {/if}
        <div class="vc__row">
            {#if match}
                <button class="button button--variant-orange size-xs" on:click={() => dispatch('choose', 'append')}>Append to route</button>
            {/if}
            <button class="button size-xs" on:click={() => dispatch('choose', 'cancel')}>Cancel</button>
        </div>
    </div>
{:else}
    <div class="vc">
        <div class="vc__head"><b>Voyage</b> — {source}</div>
        <div class="vc__sum">
            {incoming.name || 'Unnamed voyage'}<br />
            {incoming.waypoints.length} waypoints · {incoming.reports.length} reports{incoming.deviation ? ' · deviation' : ''}
        </div>
        <div class="vc__row">
            <button class="button button--variant-orange size-xs" on:click={() => dispatch('choose', 'new')}>New voyage</button>
            <button class="button button--variant-orange size-xs" on:click={() => dispatch('choose', 'amend')}>Amend this voyage</button>
            {#if canAppend && incoming.waypoints.length}
                <button class="button size-xs" on:click={() => dispatch('choose', 'append')}>Append to route</button>
            {/if}
            <button class="button size-xs" on:click={() => dispatch('choose', 'cancel')}>Cancel</button>
        </div>
        {#if canAppend && incoming.waypoints.length}<div class="vc__hint">Append adds the waypoints only.</div>{/if}
    </div>
{/if}

<script lang="ts">
    import { createEventDispatcher } from 'svelte';

    import type { PartMarker } from '../core/deeplink';
    import { partRange, partTitle } from '../core/qrparts';
    import type { Voyage } from '../core/voyage';

    export let incoming: Voyage;
    /** A part / section (core/qrparts.ts): the part card instead of the voyage card */
    export let part: PartMarker | null = null;
    /** The part continues the route on this device */
    export let match = false;
    /** Why it does not (red line) */
    export let mismatch = '';
    export let source = '';
    export let canAppend = false;

    const dispatch = createEventDispatcher<{ choose: 'new' | 'amend' | 'append' | 'cancel' }>();
</script>

<style lang="less">
    .vc {
        background: rgba(0, 0, 0, 0.35);
        border: 1px solid rgba(255, 176, 46, 0.6);
        border-radius: 4px;
        padding: 6px 8px;
        margin-bottom: 8px;
        font-size: 12px;
    }
    .vc__sum {
        margin: 6px 0;
        padding: 4px 6px;
        background: rgba(255, 255, 255, 0.07);
        border-radius: 3px;
        line-height: 1.45;
    }
    .vc__row {
        display: flex;
        gap: 6px;
        flex-wrap: wrap;
        align-items: center;
    }
    .vc__ok {
        color: #7ee08a;
        margin: 0 0 6px;
    }
    .vc__bad {
        color: #ff8a80;
        margin: 0 0 6px;
    }
    .vc__hint {
        font-size: 11px;
        opacity: 0.75;
        margin-top: 3px;
    }
</style>
