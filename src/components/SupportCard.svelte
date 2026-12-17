<!--
    "Support the author" card (core/support.ts decides when). Mounted by the plugin straight into
    document.body (see showSupportCard in plugin.svelte) and destroyed on answer, on time-out or when
    the plugin closes. Non-modal: no backdrop, no blocking layer, focus is never moved into it; the
    map and the pane stay usable. Every style is scoped under .vts and set explicitly, so Windy's
    stylesheet does not change it.
-->
<!-- svelte-ignore a11y-no-noninteractive-element-interactions (Esc closes it only while focus is inside) -->
<div
    class="vts"
    bind:this={root}
    role="dialog"
    aria-modal="false"
    aria-labelledby="vts-title"
    aria-describedby="vts-text"
    on:pointerenter={() => ((hover = true), sync())}
    on:pointerleave={() => ((hover = false), sync())}
    on:focusin={() => ((focus = true), sync())}
    on:focusout={() => ((focus = false), sync())}
    on:keydown={onKey}
>
    <div class="vts__head">
        <span class="vts__heart" aria-hidden="true">♥</span>
        <span class="vts__title" id="vts-title">Voyage Tracker</span>
        <button class="vts__x" title="Not now" aria-label="Not now" on:click={() => answer('notNow')}>✕</button>
    </div>
    <p class="vts__text" id="vts-text">If you like Voyage Tracker, you can support the author.</p>
    <div class="vts__row">
        <a class="vts__btn vts__btn--yes" href={url} target="_blank" rel="noopener noreferrer" on:click={() => answer('support')}>Support ♥</a>
        <button class="vts__btn" on:click={() => answer('notNow')}>Not now</button>
    </div>
</div>

<script lang="ts">
    import { createEventDispatcher, onDestroy, onMount } from 'svelte';
    import type { SupportAnswer } from '../core/support';

    /** The support page (opened in a new tab by the user's own click) */
    export let url: string;
    /** Seconds on screen before it leaves by itself (paused while the pointer is over it or it has focus) */
    export let seconds: number;

    const dispatch = createEventDispatcher<{ answer: SupportAnswer }>();
    let hover = false;
    let focus = false;
    let left = seconds * 1000;
    let startedAt = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let done = false;
    let root: HTMLDivElement | undefined;

    /**
     * Is the card really on screen and on top at its centre? (A page rule or a layer of the host
     * could hide it.) Tried once more with the highest z-index before giving up.
     */
    export function isShown(): boolean {
        const check = () => {
            if (!root || !root.isConnected) {
                return false;
            }
            const r = root.getBoundingClientRect();
            const cs = getComputedStyle(root);
            if (r.width < 100 || r.height < 40 || cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) < 0.5) {
                return false;
            }
            const x = Math.min(Math.max(r.left + r.width / 2, 0), window.innerWidth - 1);
            const y = Math.min(Math.max(r.top + r.height / 2, 0), window.innerHeight - 1);
            const hit = document.elementFromPoint(x, y);
            return !!hit && root.contains(hit);
        };
        if (check()) {
            return true;
        }
        if (root) {
            root.style.setProperty('z-index', '2147483647', 'important');
            root.style.setProperty('display', 'block', 'important');
            root.style.setProperty('visibility', 'visible', 'important');
            root.style.setProperty('opacity', '1', 'important');
        }
        return check();
    }

    function answer(a: SupportAnswer) {
        if (done) {
            return;
        }
        done = true;
        clearTimeout(timer);
        dispatch('answer', a);
    }

    /** Runs the countdown unless the pointer is over the card or focus is inside it. */
    function sync() {
        if (done) {
            return;
        }
        if (hover || focus) {
            if (timer !== undefined) {
                clearTimeout(timer);
                timer = undefined;
                left -= Date.now() - startedAt;
            }
        } else if (timer === undefined) {
            startedAt = Date.now();
            timer = setTimeout(() => answer('timeout'), Math.max(0, left));
        }
    }

    function onKey(e: KeyboardEvent) {
        // keys typed here are not Windy shortcuts
        e.stopPropagation();
        if (e.key === 'Escape') {
            answer('notNow');
        }
    }

    onMount(sync);
    onDestroy(() => {
        done = true;
        clearTimeout(timer);
    });
</script>

<style lang="less">
    .vts {
        position: fixed;
        left: 50%;
        top: 50%;
        z-index: 2147483000;
        display: block;
        visibility: visible;
        opacity: 1;
        width: 380px;
        max-width: calc(100vw - 24px);
        box-sizing: border-box;
        margin: 0;
        padding: 14px 16px 16px;
        transform: translate(-50%, -50%);
        background: #fff;
        color: #1d1d1d;
        border-radius: 12px;
        border: 1px solid rgba(0, 0, 0, 0.08);
        box-shadow:
            0 12px 36px rgba(0, 0, 0, 0.28),
            0 2px 8px rgba(0, 0, 0, 0.16);
        font: 14px/1.45 Arial, Helvetica, sans-serif;
        text-align: left;
        animation: vts-in 0.28s ease-out;
        * {
            box-sizing: border-box;
        }
    }
    /* slide only: if the animation never runs (hidden tab, host rule) the card is still fully visible */
    @keyframes vts-in {
        from {
            transform: translate(-50%, calc(-50% + 12px));
        }
        to {
            transform: translate(-50%, -50%);
        }
    }
    .vts__head {
        display: flex;
        align-items: center;
        gap: 8px;
        margin: 0 0 6px;
    }
    .vts__heart {
        flex: none;
        width: 24px;
        height: 24px;
        border-radius: 50%;
        background: #fde8eb;
        color: #d6334a;
        font-size: 14px;
        line-height: 24px;
        text-align: center;
    }
    .vts__title {
        flex: 1 1 auto;
        font-size: 15px;
        font-weight: bold;
        color: #1d1d1d;
    }
    .vts__x {
        flex: none;
        margin: -4px -6px 0 0;
        padding: 3px 7px;
        border: 0;
        border-radius: 4px;
        background: none;
        color: #666;
        font: inherit;
        font-size: 15px;
        line-height: 1;
        cursor: pointer;
        &:hover {
            background: #eee;
            color: #1d1d1d;
        }
    }
    .vts__text {
        margin: 0 0 12px;
        padding: 0;
        font-size: 14px;
        color: #333;
    }
    .vts__row {
        display: flex;
        gap: 8px;
    }
    .vts__btn {
        flex: 1 1 0;
        display: inline-block;
        margin: 0;
        padding: 7px 12px;
        border: 1px solid #c9c9c9;
        border-radius: 6px;
        background: #fff;
        color: #1d1d1d;
        font: inherit;
        font-size: 14px;
        line-height: 1.3;
        text-align: center;
        text-decoration: none;
        cursor: pointer;
        &:hover {
            background: #f2f2f2;
            color: #1d1d1d;
            text-decoration: none;
        }
    }
    .vts__btn--yes {
        background: #d6334a;
        border-color: #d6334a;
        color: #fff;
        font-weight: bold;
        &:hover {
            background: #bf2a3f;
            color: #fff;
        }
    }
    .vts__btn:focus-visible,
    .vts__x:focus-visible {
        outline: 2px solid #d6334a;
        outline-offset: 2px;
    }
    @media (max-width: 600px) {
        .vts {
            left: 12px;
            right: 12px;
            top: auto;
            bottom: 12px;
            width: auto;
            max-width: none;
            transform: none;
            animation-name: vts-up;
        }
        @keyframes vts-up {
            from {
                transform: translateY(16px);
            }
            to {
                transform: none;
            }
        }
    }
    @media (prefers-reduced-motion: reduce) {
        .vts {
            animation: none;
        }
    }
</style>
