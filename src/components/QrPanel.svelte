<!--
    The voyage link as a QR code (File tab → Show QR): scan it with the phone camera to open the same
    voyage there. Send the whole voyage, the rest of it from the ship, or a section; what does not fit
    one code goes in several (core/qrlink.ts fitQr, core/qrparts.ts) — nothing is thinned.
-->
<div class="qr" bind:this={box}>
    <div class="qr__head">
        <b>Voyage QR</b>
        <button class="qr__x" on:click={() => dispatch('close')} title="Close" aria-label="Close QR code">✕</button>
    </div>
    <div class="qr__send">
        <span class="qr__lbl">Send</span>
        <button class="button size-xs" class:button--variant-orange={mode === 'whole'} class:qr__on={mode === 'whole'} aria-pressed={mode === 'whole'} on:click={() => setMode('whole')}>Whole voyage</button>
        <span title={ship.ok ? '' : ship.why}>
            <button class="button size-xs" class:button--variant-orange={mode === 'ship'} class:qr__on={mode === 'ship'} aria-pressed={mode === 'ship'} disabled={!ship.ok} on:click={() => setMode('ship')}>From ship</button>
        </span>
        <button class="button size-xs" class:button--variant-orange={mode === 'section'} class:qr__on={mode === 'section'} aria-pressed={mode === 'section'} on:click={() => setMode('section')}>Section</button>
    </div>
    <div class="qr__range">
        WP <input type="number" min="1" max={n} step="1" value={range.from} disabled={mode !== 'section'} on:change={e => setFrom(e.currentTarget.valueAsNumber)} aria-label="From waypoint" />
        to <input type="number" min="1" max={n} step="1" value={range.to} disabled={mode !== 'section'} on:change={e => setTo(e.currentTarget.valueAsNumber)} aria-label="To waypoint" />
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
        {#if fit.qr.parts.length > 1}
            <div class="qr__pager">
                <button class="qr__nav" on:click={() => (index = Math.max(0, index - 1))} disabled={index === 0} aria-label="Previous code">‹</button>
                <span class="qr__count">Code {index + 1} of {fit.qr.parts.length}</span>
                <button class="qr__nav" on:click={() => (index = Math.min(fit && fit.ok ? fit.qr.parts.length - 1 : 0, index + 1))} disabled={index >= fit.qr.parts.length - 1} aria-label="Next code">›</button>
            </div>
        {/if}
        <div class="qr__cap">Scan with the phone camera</div>
        <div class="qr__name">{name || 'Unnamed voyage'}</div>
        <div class="qr__facts">
            {#each qrFacts(fit.qr, index) as f}<span>{f}</span>{/each}
            <span>{fit.qr.parts[Math.min(index, fit.qr.parts.length - 1)].link.length} characters</span>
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

    import { fitQr, maxVersionForWidth, qrFacts } from '../core/qrlink';
    import type { LinkEncoder, QrFit } from '../core/qrlink';
    import { clampSection, fromShipVoyage, sectionSource, shipSource, wholeSource } from '../core/qrparts';
    import type { FromShip, QrSource, SendMode } from '../core/qrparts';
    import type { Voyage } from '../core/voyage';
    import { qrDrawing } from '../lib/qr';
    import type { QrDrawing } from '../lib/qr';

    export let voyage: Voyage;
    /** Makes the voyage link, with the part marker when given (async: the token is compressed) */
    export let encode: LinkEncoder;
    /** Clock (the harness and tests may set it) */
    export let now: () => number = Date.now;

    const dispatch = createEventDispatcher<{ close: void }>();
    /** Largest code drawn, px (a bigger one does not scan better) */
    const MAX_PX = 380;

    let box: HTMLElement;
    let busy = true;
    let fit: QrFit | null = null;
    let index = 0;
    let drawing: QrDrawing | null = null;
    let px = 0;
    let width = 0;
    let name = '';
    let run = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let mounted = false;

    let mode: SendMode = 'whole';
    /** Section, 1-based waypoint numbers */
    let secFrom = 1;
    let secTo = 0;

    $: n = voyage.waypoints.length;
    $: ship = fromShipVoyage(voyage, now()) as FromShip;
    $: if (mode === 'ship' && !ship.ok) {
        mode = 'whole';
    }
    $: section = clampSection(n, secFrom, secTo || n);
    $: range = mode === 'section' ? section : mode === 'ship' && ship.ok ? { from: ship.cut + 1, to: n } : { from: 1, to: n };

    function setMode(m: SendMode) {
        mode = m;
        index = 0;
    }
    function setFrom(x: number) {
        if (!Number.isFinite(x)) {
            return;
        }
        const from = Math.max(1, Math.min(n - 1, Math.round(x)));
        const to = Math.max(section.to, from + 1);
        secFrom = from;
        secTo = to;
        index = 0;
    }
    function setTo(x: number) {
        if (!Number.isFinite(x)) {
            return;
        }
        const r = clampSection(n, section.from, x);
        secFrom = r.from;
        secTo = r.to;
        index = 0;
    }

    function sourceOf(v: Voyage, m: SendMode, sec: { from: number; to: number }): QrSource {
        if (m === 'ship') {
            const s = shipSource(v, now());
            if (s) {
                return s;
            }
        }
        return m === 'section' ? sectionSource(v, sec.from, sec.to) : wholeSource(v);
    }

    async function make(src: QrSource, voyageName: string) {
        const id = ++run;
        busy = !fit;
        width = Math.min(MAX_PX, Math.max(0, (box?.clientWidth ?? 0) - 4));
        const r = await fitQr(src, encode, maxVersionForWidth(width));
        if (id !== run) {
            return;
        }
        fit = r;
        name = voyageName;
        index = r.ok ? Math.min(index, r.qr.parts.length - 1) : 0;
        busy = false;
    }

    $: {
        const p = fit && fit.ok ? (fit.qr.parts[index] ?? null) : null;
        drawing = p ? qrDrawing(p.link, p.ec, p.version) : null;
        // whole pixels per module, as large as fits
        px = drawing ? drawing.size * Math.max(1, Math.min(8, Math.floor(width / drawing.size))) : 0;
    }

    /** Debounce of a re-make: none for the first code (a function, so that `fit` is no dependency below) */
    const delay = () => (fit ? 400 : 0);

    // re-made (debounced) when the voyage or the choice changes while the code is shown
    $: if (mounted) {
        clearTimeout(timer);
        const src = sourceOf(voyage, mode, section);
        const nm = voyage.name ?? '';
        timer = setTimeout(() => void make(src, nm), delay());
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
    .qr__send {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: center;
        gap: 4px 6px;
    }
    .qr__on {
        box-shadow: 0 0 0 2px #fff;
        font-weight: bold;
    }
    .qr__lbl {
        opacity: 0.75;
        font-size: 12px;
    }
    .qr__range {
        margin: 6px 0 8px;
        font-size: 12px;
        input {
            width: 4.5em;
            margin: 0 4px;
            text-align: center;
        }
        input:disabled {
            opacity: 0.6;
        }
    }
    .qr__code {
        margin: 0 auto;
        background: #fff;
        line-height: 0;
    }
    .qr__code svg {
        display: block;
    }
    .qr__pager {
        display: flex;
        align-items: center;
        justify-content: center;
        gap: 10px;
        margin-top: 8px;
    }
    .qr__nav {
        min-width: 44px;
        min-height: 40px;
        border: 0;
        border-radius: 4px;
        background: rgba(255, 255, 255, 0.14);
        color: inherit;
        font-size: 22px;
        line-height: 1;
        cursor: pointer;
    }
    .qr__nav:disabled {
        opacity: 0.35;
        cursor: default;
    }
    .qr__count {
        font-weight: bold;
        min-width: 7em;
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
