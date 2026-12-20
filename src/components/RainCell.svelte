<!-- Rain in a weather table: the same rating and symbols as the ship info bubble (core/shipInfo.ts rainCell). -->
<span class="rc" class:rc--none={cell.drops === undefined} title={cell.title ?? ''}>
    {#if cell.drops !== undefined && cell.drops > 0}
        <span class="rc__sym" class:rc__sym--snow={cell.snow}>{#each [0, 1, 2] as i}<span class="rc__s" class:rc__s--off={i >= (cell.drops ?? 0)}>{@html cell.snow ? FLAKE : DROP}</span>{/each}</span>
    {/if}
    {#if cell.thunder}<span class="rc__bolt">{@html BOLT}</span>{/if}
    <span class="rc__txt">{cell.text}</span>
</span>

<script lang="ts">
    import type { RainCell } from '../core/shipInfo';
    import { BOLT, DROP, FLAKE } from '../windy/shipBubble';

    export let cell: RainCell;
</script>

<style lang="less">
    .rc {
        display: inline-flex;
        align-items: center;
        gap: 3px;
        white-space: nowrap;
    }
    .rc--none {
        opacity: 0.8;
    }
    .rc__sym {
        display: inline-flex;
        gap: 1px;
        color: #b48cff;
    }
    .rc__s :global(svg) {
        display: block;
        width: 8px;
        height: 10px;
    }
    .rc__s--off {
        opacity: 0.55;
    }
    .rc__s--off :global(path) {
        fill: none;
    }
    .rc__bolt {
        color: #ffd54a;
    }
    .rc__bolt :global(svg) {
        display: block;
        width: 7px;
        height: 10px;
    }
</style>
