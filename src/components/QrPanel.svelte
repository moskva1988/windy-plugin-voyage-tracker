<!--
    The voyage link as a QR code (File tab → Show QR): scan it with the phone camera to open the same
    voyage there. Thinned when the route is long (core/qrlink.ts), refused when it still does not fit.
-->
<div class="qr" bind:this={box}>
    <div class="qr__head">
        <b>Voyage QR</b>
        <button class="qr__x" on:click={() => dispatch('close')} title="Close" aria-label="Close QR code">✕</button>
    </div>
    {#if busy}
        <div class="qr__muted">Making the code…</div>
    {:else if fit && fit.ok && drawing}
        <div class="qr__code" style="width: {px}px; height: {px}px">
            <svg viewBox="0 0 {drawing.size} {drawing.size}" width={px} height={px} shape-rendering="crispEdges" role="img" aria-label="QR code of the voyage link">
                <rect width={drawing.size} height={drawing.size} fill="#fff" />
                <path d={drawing.path} fill="#000" />
            </svg>
        </div>
        <div class="qr__cap">Scan with the phone camera</div>
        <div class="qr__name">{name || 'Unnamed voyage'}</div>
        <div class="qr__facts">
            {#each qrFacts(fit.qr) as f}<span>{f}</span>{/each}
            <span>{fit.qr.link.length} characters</span>
        </div>
    {:else if fit && !fit.ok && fit.reason === 'too-long'}
        <div class="qr__err">Route too long for a QR code</div>
        <div class="qr__muted">Use Save voyage JSON</div>
    {:else if fit && !fit.ok}
        <div class="qr__muted">At least two waypoints are needed.</div>
    {/if}
</div>

<script lang="ts">
    import { createEventDispatcher, onDestroy, onMount } from 'svelte';

    import { fitQrLink, maxVersionForWidth, qrFacts } from '../core/qrlink';
    import type { QrFit } from '../core/qrlink';
    import type { Voyage } from '../core/voyage';
    import { qrDrawing } from '../lib/qr';
    import type { QrDrawing } from '../lib/qr';

    export let voyage: Voyage;
    /** Makes the voyage link (async: the token is compressed) */
    export let encode: (v: Voyage) => Promise<string>;

    const dispatch = createEventDispatcher<{ close: void }>();
    /** Largest code drawn, px (a bigger one does not scan better) */
    const MAX_PX = 380;

    let box: HTMLElement;
    let busy = true;
    let fit: QrFit | null = null;
    let drawing: QrDrawing | null = null;
    let px = 0;
    let name = '';
    let run = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let mounted = false;

    async function make(v: Voyage) {
        const id = ++run;
        busy = true;
        const width = Math.min(MAX_PX, Math.max(0, (box?.clientWidth ?? 0) - 4));
        const r = await fitQrLink(v, encode, maxVersionForWidth(width));
        if (id !== run) {
            return;
        }
        fit = r;
        name = v.name ?? '';
        drawing = r.ok ? qrDrawing(r.qr.link, r.qr.ec, r.qr.version) : null;
        // whole pixels per module, as large as fits
        px = drawing ? drawing.size * Math.max(1, Math.min(8, Math.floor(width / drawing.size))) : 0;
        busy = false;
    }

    // re-made (debounced) when the voyage changes while the code is shown
    $: if (mounted) {
        clearTimeout(timer);
        const v = voyage;
        timer = setTimeout(() => void make(v), fit ? 400 : 0);
    }

    onMount(() => {
        mounted = true;
    });
    onDestroy(() => {
        run++;
        clearTimeout(timer);
    });
</script>

<style lang="less">
    .qr {
        margin: 8px 0 4px;
        padding: 10px;
        border-radius: 6px;
        background: rgba(255, 255, 255, 0.06);
        text-align: center;
    }
    .qr__head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        margin-bottom: 8px;
    }
    .qr__x {
        min-width: 40px;
        min-height: 36px;
        border: 0;
        border-radius: 4px;
        background: rgba(255, 255, 255, 0.12);
        color: inherit;
        font-size: 16px;
        cursor: pointer;
    }
    .qr__code {
        margin: 0 auto;
        background: #fff;
        line-height: 0;
    }
    .qr__code svg {
        display: block;
    }
    .qr__cap {
        margin-top: 8px;
        font-weight: bold;
    }
    .qr__name {
        margin-top: 2px;
        overflow-wrap: anywhere;
    }
    .qr__facts {
        display: flex;
        flex-wrap: wrap;
        justify-content: center;
        gap: 2px 10px;
        margin-top: 4px;
        opacity: 0.75;
        font-size: 12px;
    }
    .qr__muted {
        opacity: 0.7;
        padding: 6px 0;
    }
    .qr__err {
        color: #ff8a80;
        font-weight: bold;
        padding-top: 6px;
    }
</style>
