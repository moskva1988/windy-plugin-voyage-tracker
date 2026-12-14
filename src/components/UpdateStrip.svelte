<!-- Slim "new version" strip under the status box: offer → Updating… → (if needed) manual steps. Labels only. -->
<div class="vtu" class:vtu--manual={phase === 'manual'} title={latest.notes ?? ''}>
    {#if phase === 'offer'}
        <span class="vtu__text">New version {latest.version}</span>
        <button class="vtu__btn" on:click={() => dispatch('update')}>Update</button>
        <button class="vtu__x" on:click={() => dispatch('dismiss')} title="Hide for this version" aria-label="Hide for this version">✕</button>
    {:else if phase === 'updating'}
        <span class="vtu__text">Updating…</span>
    {:else}
        <ol class="vtu__steps">
            {#if needLogin}<li>Log in</li>{/if}
            <li>
                {#if copied}Link copied{:else}
                    <input class="vtu__url" readonly value={latest.installUrl} on:focus={e => e.currentTarget.select()} aria-label="Install link" />
                {/if}
            </li>
            <li><button class="vtu__link" on:click={() => dispatch('plugins')} title="Menu → Install Windy Plugin">Load plugin directly from URL</button></li>
            <li>Paste · Install</li>
        </ol>
        <button class="vtu__x" on:click={() => dispatch('close')} title="Close" aria-label="Close">✕</button>
    {/if}
</div>

<script lang="ts">
    import { createEventDispatcher } from 'svelte';
    import type { LatestInfo } from '../core/update';

    export let latest: LatestInfo;
    export let phase: 'offer' | 'updating' | 'manual' = 'offer';
    /** Manual steps: the link is on the clipboard (else it is shown in a field) */
    export let copied = false;
    export let needLogin = false;

    const dispatch = createEventDispatcher<{ update: void; dismiss: void; plugins: void; close: void }>();
</script>

<style lang="less">
    .vtu {
        display: flex;
        align-items: center;
        gap: 6px;
        margin: -4px 0 8px;
        padding: 3px 4px 3px 8px;
        border-radius: 4px;
        background: rgba(255, 176, 46, 0.16);
        border: 1px solid rgba(255, 176, 46, 0.55);
        font-size: 12px;
        line-height: 1.3;
        min-height: 26px;
        box-sizing: border-box;
    }
    .vtu__text {
        flex: 1 1 auto;
        min-width: 0;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
        font-weight: bold;
    }
    .vtu__btn {
        flex: none;
        font-size: 11px;
        font-weight: bold;
        padding: 2px 10px;
        border: 0;
        border-radius: 3px;
        background: #ffb02e;
        color: #000;
        cursor: pointer;
        &:hover {
            background: #ffc35c;
        }
    }
    .vtu__x {
        flex: none;
        align-self: flex-start;
        font-size: 11px;
        width: 20px;
        height: 20px;
        padding: 0;
        border: 0;
        border-radius: 3px;
        background: none;
        color: inherit;
        opacity: 0.75;
        cursor: pointer;
        &:hover {
            opacity: 1;
            background: rgba(255, 255, 255, 0.15);
        }
    }
    .vtu__steps {
        flex: 1 1 auto;
        min-width: 0;
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 2px 4px;
        margin: 0;
        padding: 0;
        list-style: none;
        counter-reset: vtu;
        font-size: 11px;
        li {
            display: inline-flex;
            align-items: center;
            gap: 4px;
            max-width: 100%;
            counter-increment: vtu;
            &::before {
                content: counter(vtu);
                flex: none;
                width: 14px;
                height: 14px;
                border-radius: 50%;
                background: #ffb02e;
                color: #000;
                font-size: 10px;
                font-weight: bold;
                line-height: 14px;
                text-align: center;
            }
            & + li {
                margin-left: 4px;
            }
        }
    }
    .vtu__link {
        padding: 0;
        border: 0;
        background: none;
        color: #ffb02e;
        font-size: 11px;
        text-decoration: underline;
        cursor: pointer;
        text-align: left;
    }
    .vtu__url {
        width: 190px;
        max-width: 100%;
        font-size: 10px !important;
        padding: 1px 3px !important;
    }
</style>
