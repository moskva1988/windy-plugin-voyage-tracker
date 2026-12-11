<!--
    Illustrated "How to use" guide in a modal centred over the whole Windy window. Mounted by the
    plugin straight into document.body (see openHelp in plugin.svelte) and destroyed on close or
    when the plugin closes. Every style is scoped under .vth and set explicitly, so Windy's
    stylesheet (which resets lists, headings and buttons) does not change it.
-->
<!-- svelte-ignore a11y-click-events-have-key-events a11y-no-static-element-interactions (backdrop click = close; Esc and ✕ are the keyboard ways) -->
<div class="vth" on:click|self={close} on:keydown={onKey}>
    <div class="vth__dlg" role="dialog" aria-modal="true" aria-labelledby="vth-title" bind:this={dialog}>
        <div class="vth__head">
            <h2 id="vth-title" class="vth__title">Voyage Tracker — how to use</h2>
            <button class="vth__x" title="Close (Esc)" aria-label="Close" bind:this={closeBtn} on:click={close}>✕</button>
        </div>
        <div class="vth__body" bind:this={body}>
            <nav class="vth__toc" aria-label="Contents">
                {#each GUIDE as s, i}
                    <button class="vth__toclink" on:click={() => go(s.id)}>{i + 1}. {s.title}</button>
                {/each}
            </nav>
            {#each GUIDE as s, i}
                {@const img = HELP_IMAGES[s.id]}
                <section class="vth__sec" id="vth-{s.id}">
                    <h3 class="vth__h">{i + 1}. {s.title}</h3>
                    <div class="vth__row" class:vth__row--wide={img && img.w > 560}>
                        {#if img && !failed[s.id]}
                            <img class="vth__img" src={img.src} width={img.w} height={img.h} alt="{s.title}: the numbers match the steps"
                                loading="lazy" on:error={() => (failed = { ...failed, [s.id]: true })} />
                        {:else}
                            <div class="vth__noimg">(picture not available — follow the numbered steps)</div>
                        {/if}
                        <div class="vth__steps">
                            <ol class="vth__ol">
                                {#each s.lines as line, n}
                                    <li class="vth__li"><span class="vth__num">{n + 1}</span><span>{line}</span></li>
                                {/each}
                            </ol>
                            {#if s.note}<p class="vth__note">{s.note}</p>{/if}
                        </div>
                    </div>
                </section>
            {/each}
            <p class="vth__limits">{GUIDE_LIMITS}</p>
        </div>
        <div class="vth__foot">
            <label class="vth__check"><input type="checkbox" checked={showAtStart} on:change={e => dispatch('showAtStart', e.currentTarget.checked)} /> Show this guide at start</label>
            <span class="vth__right">
                {#if SUPPORT_QR_URL || SUPPORT_LINK_URL}
                    <button class="vth__support" on:click={() => dispatch('support')}>{SUPPORT_LABEL}</button>
                {/if}
                <button class="vth__btn" on:click={close}>Close</button>
            </span>
        </div>
    </div>
</div>

<script lang="ts">
    import { createEventDispatcher, onDestroy, onMount } from 'svelte';

    import { GUIDE, GUIDE_LIMITS } from '../help/guide';
    import { HELP_IMAGES } from '../help/helpImages.generated';
    import { SUPPORT_LABEL, SUPPORT_LINK_URL, SUPPORT_QR_URL } from '../lib/support';

    export let showAtStart = false;

    const dispatch = createEventDispatcher<{ close: void; showAtStart: boolean; support: void }>();

    let dialog: HTMLDivElement;
    let closeBtn: HTMLButtonElement;
    let body: HTMLDivElement;
    let failed: Record<string, boolean> = {};
    const previousFocus = document.activeElement as HTMLElement | null;

    function close() {
        dispatch('close');
    }

    function go(id: string) {
        const el = body?.querySelector(`#vth-${id}`) as HTMLElement | null;
        if (el && body) {
            body.scrollTo({ top: el.offsetTop - body.offsetTop - 6, behavior: 'smooth' });
        }
    }

    /** Keys stay inside the guide (Windy uses arrows, space, Esc …); Esc closes; Tab cycles. */
    function onKey(e: KeyboardEvent) {
        e.stopPropagation();
        if (e.key === 'Escape') {
            e.preventDefault();
            close();
            return;
        }
        if (e.key === 'Tab' && dialog) {
            const f = Array.from(dialog.querySelectorAll<HTMLElement>('button, input, [href], [tabindex]:not([tabindex="-1"])'));
            if (!f.length) {
                return;
            }
            const first = f[0];
            const last = f[f.length - 1];
            if (e.shiftKey && document.activeElement === first) {
                e.preventDefault();
                last.focus();
            } else if (!e.shiftKey && document.activeElement === last) {
                e.preventDefault();
                first.focus();
            }
        }
    }

    /** Esc pressed while focus is outside the dialog (e.g. after a click on the map behind it). */
    function onWindowKey(e: KeyboardEvent) {
        if (e.key === 'Escape' && !dialog?.contains(e.target as Node)) {
            e.stopPropagation();
            close();
        }
    }

    onMount(() => {
        closeBtn?.focus();
        window.addEventListener('keydown', onWindowKey, true);
    });

    onDestroy(() => {
        window.removeEventListener('keydown', onWindowKey, true);
        try {
            previousFocus?.focus();
        } catch {
            /* element gone */
        }
    });
</script>

<style lang="less">
    .vth {
        position: fixed;
        inset: 0;
        z-index: 100000;
        background: rgba(0, 0, 0, 0.55);
        display: flex;
        align-items: center;
        justify-content: center;
        font: 14px/1.45 Arial, Helvetica, sans-serif;
        color: #1d1d1d;
        text-align: left;
        * {
            box-sizing: border-box;
        }
    }
    .vth__dlg {
        width: min(900px, 94vw);
        height: 85vh;
        max-height: 85vh;
        background: #fff;
        border-radius: 8px;
        box-shadow: 0 10px 40px rgba(0, 0, 0, 0.5);
        display: flex;
        flex-direction: column;
        overflow: hidden;
    }
    .vth__head,
    .vth__foot {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 10px 16px;
        background: #f3f3f3;
        flex: none;
    }
    .vth__head {
        border-bottom: 1px solid #ddd;
    }
    .vth__foot {
        border-top: 1px solid #ddd;
    }
    .vth__title {
        margin: 0;
        padding: 0;
        font-size: 18px;
        font-weight: bold;
        color: #1d1d1d;
    }
    .vth__x,
    .vth__btn,
    .vth__toclink {
        font: inherit;
        color: #1d1d1d;
        cursor: pointer;
        border-radius: 4px;
        margin: 0;
    }
    .vth__x {
        border: 0;
        background: none;
        font-size: 20px;
        line-height: 1;
        padding: 4px 8px;
        &:hover {
            background: #e2e2e2;
        }
    }
    .vth__btn {
        border: 1px solid #bbb;
        background: #fff;
        padding: 5px 14px;
        &:hover {
            background: #eee;
        }
    }
    .vth__right {
        display: flex;
        align-items: center;
        gap: 14px;
    }
    .vth__support {
        font: inherit;
        font-size: 12px;
        color: #666;
        background: none;
        border: 0;
        padding: 2px 0;
        margin: 0;
        cursor: pointer;
        text-decoration: underline;
        &:hover {
            color: #b36b00;
        }
    }
    .vth__support:focus-visible,
    .vth__x:focus-visible,
    .vth__btn:focus-visible,
    .vth__toclink:focus-visible {
        outline: 2px solid #e08a00;
        outline-offset: 1px;
    }
    .vth__body {
        flex: 1 1 auto;
        overflow-y: auto;
        padding: 12px 18px 18px;
        position: relative;
    }
    .vth__toc {
        display: flex;
        flex-wrap: wrap;
        gap: 6px;
        margin: 0 0 8px;
        padding: 0 0 10px;
        border-bottom: 1px solid #e3e3e3;
    }
    .vth__toclink {
        border: 1px solid #d3d3d3;
        background: #fafafa;
        padding: 3px 9px;
        font-size: 13px;
        &:hover {
            background: #fff1d6;
            border-color: #e08a00;
        }
    }
    .vth__sec {
        padding: 12px 0 14px;
        border-bottom: 1px solid #ececec;
    }
    .vth__h {
        margin: 0 0 8px;
        padding: 0;
        font-size: 16px;
        font-weight: bold;
        color: #1d1d1d;
    }
    .vth__row {
        display: flex;
        gap: 16px;
        align-items: flex-start;
    }
    .vth__row--wide {
        flex-direction: column;
        .vth__img {
            max-width: 100%;
        }
    }
    .vth__img {
        display: block;
        flex: 0 1 auto;
        max-width: 58%;
        height: auto;
        border: 1px solid #cfcfcf;
        border-radius: 4px;
        background: #2b2b2b;
    }
    .vth__noimg {
        flex: 0 0 40%;
        padding: 20px;
        border: 1px dashed #bbb;
        color: #666;
        font-size: 13px;
    }
    .vth__steps {
        flex: 1 1 0;
        min-width: 200px;
    }
    .vth__ol {
        list-style: none;
        margin: 0;
        padding: 0;
    }
    .vth__li {
        display: flex;
        gap: 8px;
        margin: 0 0 9px;
        padding: 0;
    }
    .vth__num {
        flex: none;
        width: 22px;
        height: 22px;
        border-radius: 50%;
        background: #ffb02e;
        border: 1.5px solid #000;
        color: #000;
        font-weight: bold;
        font-size: 13px;
        line-height: 19px;
        text-align: center;
    }
    .vth__note {
        margin: 4px 0 0 30px;
        color: #444;
        font-size: 13px;
    }
    .vth__limits {
        margin: 14px 0 0;
        color: #444;
        font-size: 13px;
    }
    .vth__check {
        display: flex;
        align-items: center;
        gap: 6px;
        font-size: 13px;
        cursor: pointer;
        input {
            margin: 0;
            width: auto;
            height: auto;
        }
    }
    @media (max-width: 700px) {
        .vth__dlg {
            width: 100vw;
            height: 100%;
            max-height: none;
            border-radius: 0;
        }
        .vth__row {
            flex-direction: column;
        }
        .vth__img {
            max-width: 100%;
        }
    }
</style>
