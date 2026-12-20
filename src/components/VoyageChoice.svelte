<!-- A whole voyage (voyage JSON, voyage link) over a voyage that has content: replace it, or append only its route. -->
<div class="vc">
    <div class="vc__head"><b>Voyage</b> — {source}</div>
    <div class="vc__sum">
        {incoming.name || 'Unnamed voyage'}<br />
        {incoming.waypoints.length} waypoints · {incoming.reports.length} reports{incoming.deviation ? ' · deviation' : ''}
    </div>
    <div class="vc__row">
        <button class="button button--variant-orange size-xs" on:click={() => dispatch('choose', 'replace')}>Replace voyage</button>
        {#if canAppend && incoming.waypoints.length}
            <button class="button size-xs" on:click={() => dispatch('choose', 'append')}>Append to route</button>
        {/if}
        <button class="button size-xs" on:click={() => dispatch('choose', 'cancel')}>Cancel</button>
    </div>
    {#if canAppend && incoming.waypoints.length}<div class="vc__hint">Append adds the waypoints only.</div>{/if}
</div>

<script lang="ts">
    import { createEventDispatcher } from 'svelte';

    import type { Voyage } from '../core/voyage';

    export let incoming: Voyage;
    export let source = '';
    export let canAppend = false;

    const dispatch = createEventDispatcher<{ choose: 'replace' | 'append' | 'cancel' }>();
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
    .vc__hint {
        font-size: 11px;
        opacity: 0.75;
        margin-top: 3px;
    }
</style>
