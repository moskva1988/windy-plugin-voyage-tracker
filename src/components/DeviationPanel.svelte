<!--
    Deviation tab: start / discard a weather deviation, edit its departure, points, speeds and
    rejoin, compare it with the plan, export it for the ECDIS and make the report.
-->
<div class="dv">
    {#if !deviation}
        <div class="dv__hint">
            Heavy weather ahead? Start a deviation, add a few points around it (click the map or type positions),
            then compare the two ships as you move the Windy timeline.
        </div>
        {#if !track}
            <div class="dv__muted">Enter a route first.</div>
        {:else}
            <div class="dv__h">Leave the plan</div>
            <label class="dv__radio"><input type="radio" bind:group={startKind} value="time" /> at the planned position at</label>
            <div class="dv__grid">
                <label>Date ({tzl}) <input type="date" bind:value={startDate} /></label>
                <label>Time ({tzl}) <input type="time" bind:value={startTime} /></label>
            </div>
            <button class="vt__b" on:click={useTimeline}>Use timeline time</button>
            <label class="dv__radio"><input type="radio" bind:group={startKind} value="waypoint" /> at a plan waypoint</label>
            <select bind:value={startWp} disabled={startKind !== 'waypoint'}>
                {#each track.waypoints.slice(0, -1) as w (w.index)}
                    {#if !w.passed}<option value={w.index}>{wpLabel(w.index)} — ETD {fmtTimeShort(w.etd, tz)}</option>{/if}
                {/each}
            </select>
            <div class="dv__row">
                <button class="button button--variant-orange size-xs" on:click={start}>Start deviation</button>
            </div>
        {/if}
        {#if canUndo}
            <div class="dv__row">
                <button class="button size-xs" on:click={() => dispatch('undo')}>Undo apply</button>
                <span class="dv__muted">restores the plan as it was before the deviation was applied</span>
            </div>
        {/if}
    {:else}
        {#if error}<div class="dv__err">{error}</div>{/if}
        {#if resolved}
            {@const dep = resolved.departure}
            <div class="dv__box">
                <div>
                    <b>Departure</b> {fmtTimeShort(dep.time, tz)} {tzl} — {dep.atWaypoint !== null ? wpLabel(dep.atWaypoint) : formatLatLon(dep, 1)}
                </div>
                {#if dep.stale}
                    <div class="dv__note">
                        A position report is later than this departure.
                        <button class="vt__b" on:click={() => dispatch('reanchor')}>Re-anchor to the latest report</button>
                    </div>
                {/if}
                {#each resolved.warnings.filter(w => !/Re-anchor/.test(w)) as w}<div class="dv__note">{w}</div>{/each}
            </div>
        {/if}

        <details class="dv__details">
            <summary>Change departure</summary>
            <label class="dv__radio"><input type="radio" checked={deviation.departure.kind === 'time'} on:change={() => setDepTime(depDate, depTime)} /> planned position at</label>
            <div class="dv__grid">
                <label>Date ({tzl}) <input type="date" value={depDate} on:change={e => setDepTime(e.currentTarget.value, depTime)} /></label>
                <label>Time ({tzl}) <input type="time" value={depTime} on:change={e => setDepTime(depDate, e.currentTarget.value)} /></label>
            </div>
            <button class="vt__b" on:click={() => setDep({ kind: 'time', time: Math.ceil(ts / 60000) * 60000 })}>Use timeline time</button>
            <label class="dv__radio"><input type="radio" checked={deviation.departure.kind === 'waypoint'}
                on:change={() => setDep({ kind: 'waypoint', index: firstOpenWp() })} /> plan waypoint</label>
            {#if deviation.departure.kind === 'waypoint' && track}
                <select value={deviation.departure.index} on:change={e => setDep({ kind: 'waypoint', index: Number(e.currentTarget.value) })}>
                    {#each track.waypoints.slice(0, -1) as w (w.index)}<option value={w.index}>{wpLabel(w.index)}</option>{/each}
                </select>
            {/if}
        </details>

        <div class="dv__grid dv__grid--3">
            <label>Deviation speed, kn
                <input type="number" min="0.1" max="99" step="0.1" placeholder={resolved ? String(r1(resolved.departure.planSpeedKn)) : ''}
                    value={deviation.defaultSpeedKn ?? ''} on:change={e => patchDev({ defaultSpeedKn: numOrUndef(e.currentTarget.value) })} />
            </label>
            <label>First leg
                <select value={deviation.firstLeg ?? 'RL'} on:change={e => patchDev({ firstLeg: e.currentTarget.value === 'GC' ? 'GC' : undefined })}>
                    <option value="RL">RL</option><option value="GC">GC</option>
                </select>
            </label>
            <label>First leg speed
                <input type="number" min="0.1" max="99" step="0.1" placeholder={resolved ? String(r1(resolved.defaultSpeedKn)) : ''}
                    value={deviation.firstLegSpeedKn ?? ''} on:change={e => patchDev({ firstLegSpeedKn: numOrUndef(e.currentTarget.value) })} />
            </label>
        </div>

        <div class="dv__row">
            <button class="button size-xs" class:button--variant-orange={addMode} on:click={() => dispatch('addMode', !addMode)}
                title="While on, a click on the map adds a deviation point (or moves the selected one). Windy's weather picker is off meanwhile.">
                {addMode ? 'Adding points on map — click to stop' : 'Add points on map'}
            </button>
            <button class="button size-xs" on:click={() => dispatch('fit')}>Fit on map</button>
        </div>
        {#if addMode}
            <div class="dv__hint">
                {#if moveIndex >= 0}Click the new place of point {moveIndex + 1} on the map.{:else}Click the map to add a point after the last one (or after the selected one).{/if}
                Points can also be dragged on the map.
            </div>
        {/if}

        <div class="dv__h">Points ({deviation.points.length})</div>
        {#each deviation.points as p, i (i)}
            {@const wt = resolved?.devTrack.waypoints[i + 1]}
            <div class="dv__pt" class:sel={i === selected}>
                <div class="dv__line">
                    <button class="dv__idx" title="Select (map clicks then insert after it)" on:click={() => select(i)}>{i + 1}</button>
                    <input class="dv__name" placeholder={`DEV${i + 1}`} value={p.name ?? ''} on:change={e => patchPoint(i, { name: e.currentTarget.value.trim() || undefined })} />
                    <input class="dv__pos" class:bad={posErr[i]} title={posErr[i] ?? 'Position (any accepted format)'} value={formatLatLon(p, 2)}
                        on:change={e => setPos(i, e.currentTarget.value)} />
                </div>
                <div class="dv__line dv__line--small">
                    <select value={p.leg ?? 'RL'} title="Sailing of the leg from this point" on:change={e => patchPoint(i, { leg: e.currentTarget.value === 'GC' ? 'GC' : undefined })}>
                        <option value="RL">RL</option><option value="GC">GC</option>
                    </select>
                    <input class="dv__num" type="number" min="0.1" max="99" step="0.1" placeholder={resolved ? String(r1(resolved.defaultSpeedKn)) : ''}
                        value={p.speedKn ?? ''} title="Speed of the leg from this point, kn" on:change={e => patchPoint(i, { speedKn: numOrUndef(e.currentTarget.value) })} /><span class="unit">kn</span>
                    <input class="dv__num" type="number" min="0" step="0.5" placeholder="0" value={p.stayHours ?? ''} title="Heave-to / wait here, hours"
                        on:change={e => patchPoint(i, { stayHours: numOrUndef(e.currentTarget.value, true) })} /><span class="unit">wait h</span>
                    <span class="dv__eta">{wt ? `ETA ${fmtTimeShort(wt.eta, tz)}` : ''}</span>
                </div>
                <div class="dv__line dv__line--small">
                    <button class="dv__btn" title="Move up" disabled={i === 0} on:click={() => move(i, -1)}>▲</button>
                    <button class="dv__btn" title="Move down" disabled={i === deviation.points.length - 1} on:click={() => move(i, 1)}>▼</button>
                    <button class="dv__btn" title="Insert a point before this one" on:click={() => insert(i)}>＋ before</button>
                    <button class="dv__btn" title="Insert a point after this one" on:click={() => insert(i + 1)}>＋ after</button>
                    <button class="dv__btn" class:on={moveIndex === i} title="Then click its new place on the map" on:click={() => pickMove(i)}>Move on map</button>
                    <button class="dv__btn" title="Delete" on:click={() => removePoint(i)}>✕</button>
                </div>
            </div>
        {/each}
        <div class="dv__line">
            <input class="dv__pos dv__pos--new" placeholder="Add by position, e.g. 15 30 N 125 10 E" bind:value={newPos} on:keydown={e => e.key === 'Enter' && addTyped()} />
            <button class="button size-xs" on:click={addTyped}>Add</button>
        </div>
        {#if newErr}<div class="dv__err">{newErr}</div>{/if}

        {#if track && resolved}
            <label class="dv__block">Rejoin the plan at
                <select value={deviation.rejoin == null ? '' : String(deviation.rejoin)} on:change={e => patchDev({ rejoin: e.currentTarget.value === '' ? null : Number(e.currentTarget.value) })}>
                    <option value="">Automatic — {wpLabel(resolved.autoRejoin)}</option>
                    {#each track.waypoints.slice(resolved.departure.next) as w (w.index)}<option value={String(w.index)}>{wpLabel(w.index)}</option>{/each}
                </select>
            </label>
        {/if}

        {#if cmp}
            <div class="dv__h">Plan vs deviation</div>
            <table class="dv__cmp">
                <thead><tr><th></th><th>Plan</th><th class="dev">Deviation</th></tr></thead>
                <tbody>
                    <tr><td>To rejoin</td><td>{fmtNm(cmp.plan.toRejoinNm)} NM</td><td>{fmtNm(cmp.dev.toRejoinNm)} NM</td></tr>
                    <tr><td>ETA rejoin ({tzl})</td><td>{fmtTimeShort(cmp.plan.etaRejoin, tz)}</td><td>{fmtTimeShort(cmp.dev.etaRejoin, tz)}</td></tr>
                    <tr><td>ETA destination</td><td>{fmtTimeShort(cmp.plan.etaDestination, tz)}</td><td>{fmtTimeShort(cmp.dev.etaDestination, tz)}</td></tr>
                    {#if wx}
                        <tr><td>Max wind</td><td>{maxTxt(wx.plan.wind, 'kn')}</td><td>{maxTxt(wx.dev.wind, 'kn')}</td></tr>
                        <tr><td>Max gust</td><td>{maxTxt(wx.plan.gust, 'kn')}</td><td>{maxTxt(wx.dev.gust, 'kn')}</td></tr>
                        <tr><td>Max wave Hs</td><td>{maxTxt(wx.plan.wave, 'm')}</td><td>{maxTxt(wx.dev.wave, 'm')}</td></tr>
                    {/if}
                </tbody>
            </table>
            <div class="dv__sum">
                Extra <b>{signed(cmp.extraNmRejoin)} NM</b> · delay <b>{fmtDuration(cmp.delayRejoinHours * HOUR)}</b>
                {#if Math.abs(cmp.delayDestinationHours - cmp.delayRejoinHours) > 0.01}(at destination {fmtDuration(cmp.delayDestinationHours * HOUR)}){/if}
            </div>
            {#if wx === null}
                <div class="dv__muted">Max wind / waves: load weather in Weather → Compare.</div>
            {/if}
            {#if nowRow}
                <div class="dv__live">
                    At {fmtTimeShort(ts, tz)}: <span class="p">P</span> {formatLatLon(nowRow.plan, 1)} · <span class="d">D</span> {formatLatLon(nowRow.dev, 1)} · {fmtNm(nowRow.apart)} NM apart
                </div>
            {/if}
        {/if}

        <div class="dv__h">Export the route with the deviation (for the ECDIS)</div>
        <div class="dv__line">
            <select bind:value={exportFormat}>
                <option value="rtz">RTZ 1.1</option><option value="gpx">GPX</option><option value="csv">CSV</option><option value="json">Voyage JSON</option>
            </select>
            <button class="button size-xs" disabled={!resolved} on:click={() => dispatch('export', { format: exportFormat })}>Save whole route</button>
        </div>
        <div class="dv__hint">One route from the first waypoint to the destination, with the deviation in place of the bypassed waypoints. Check it on the ECDIS before use.</div>

        <div class="dv__h">Deviation report (print / PDF)</div>
        <textarea rows="2" bind:value={reason} placeholder="Reason, e.g. TC MAWAR, JTWC warning 12 of 11 Dec 0600 UTC"></textarea>
        <div class="dv__grid dv__grid--3">
            <label>Step
                <select bind:value={reportStep}>{#each [3, 6, 12, 24] as h}<option value={h}>{h} h</option>{/each}</select>
            </label>
            <label>Fuel, t/day <input type="number" min="0" step="0.1" bind:value={fuel} placeholder="optional" /></label>
            <label>Prepared by <input bind:value={preparedBy} placeholder="optional" /></label>
        </div>
        <div class="dv__line">
            <span>Weather pictures:</span>
            <label class="dv__check"><input type="checkbox" bind:checked={frameWind} /> Wind</label>
            <label class="dv__check"><input type="checkbox" bind:checked={frameWaves} /> Waves</label>
            <select bind:value={detail} title="Grid of forecast points over the picture area">
                <option value="normal">Normal grid{info ? ` (${info.normal} points, ~${info.normalNm} NM)` : ''}</option>
                <option value="fine">Fine grid{info ? ` (${info.fine} points, ~${info.fineNm} NM)` : ''}</option>
            </select>
        </div>
        <div class="dv__grid dv__grid--3">
            <label>Area around the route
                <select bind:value={area}><option value="normal">Normal</option><option value="wide">Wide</option></select>
            </label>
            <label>Time steps
                <select bind:value={frameSteps}>{#each [4, 6, 8, 12, 16] as n}<option value={n}>{n}</option>{/each}</select>
            </label>
            <label>Pictures per page
                <select bind:value={perPage}>{#each [1, 2, 4, 6] as n}<option value={n}>{n}</option>{/each}</select>
            </label>
        </div>
        <div class="dv__hint">
            “Deviation report” loads what it needs — the forecast at both ships' positions and a grid of points for the
            pictures — after one confirmation with the number of requests, then opens the report.
        </div>
        <div class="dv__row">
            <button class="button button--variant-orange size-xs" disabled={!resolved || !!fieldLoading} on:click={makeReport}>Deviation report</button>
            {#if fieldLoading}
                <span>Loading forecast {fieldLoading.done}/{fieldLoading.total}…</span>
                <button class="button size-xs" on:click={() => dispatch('cancelField')}>Cancel</button>
            {/if}
        </div>

        <div class="dv__actions">
            <button class="button button--variant-orange size-xs" disabled={!resolved || resolved.departure.stale} on:click={() => dispatch('apply')}
                title="Make the deviation the plan (can be undone once)">Apply deviation to plan</button>
            <button class="button size-xs" on:click={() => dispatch('discard')}>Discard deviation</button>
        </div>
        {#if linkNote}<div class="dv__muted">{linkNote}</div>{/if}
    {/if}
</div>

<script lang="ts">
    import { createEventDispatcher } from 'svelte';

    import { formatLatLon, parseLatLon } from '../core/coords';
    import { startDeviation } from '../core/deviation';
    import type { DeviationComparison, ResolvedDeviation } from '../core/deviation';
    import { gcInverse, normLon } from '../core/geo';
    import { weatherOnTrack } from '../core/report';
    import { positionAt } from '../core/track';
    import type { Track } from '../core/track';
    import type { UtcOffset } from '../core/time';
    import type { Deviation, DeviationDeparture, DeviationPoint, Voyage } from '../core/voyage';
    import { msToKn, weatherMaxima } from '../core/weather';
    import type { WxMax, WxMaxima } from '../core/weather';
    import { dateInput, fmtDuration, fmtNm, fmtTimeShort, offsetLabel, parseUtc, timeInput } from '../lib/format';
    import { weather } from '../lib/weatherStore';

    export let voyage: Voyage;
    export let track: Track | null;
    export let resolved: ResolvedDeviation | null;
    export let cmp: DeviationComparison | null;
    export let error = '';
    export let tz: UtcOffset = null;
    /** Windy timeline time */
    export let ts = Date.now();
    export let addMode = false;
    /** Point whose new place the next map click sets (-1 = none) */
    export let moveIndex = -1;
    export let selected = -1;
    export let canUndo = false;
    export let linkNote = '';
    export let defaultStep: 3 | 6 | 12 | 24 = 6;
    /** Progress of loading the weather field (null = not running) */
    export let fieldLoading: { done: number; total: number } | null = null;
    /** Number of grid points for each detail, and which detail is loaded for the current area */
    export let fieldInfo: Record<'normal' | 'wide', { normal: number; fine: number; normalNm: number; fineNm: number; autoFine: boolean }> | null = null;

    const HOUR = 3600_000;
    const dispatch = createEventDispatcher<{
        set: Deviation | undefined;
        apply: void;
        undo: void;
        discard: void;
        reanchor: void;
        addMode: boolean;
        moveIndex: number;
        select: number;
        fit: void;
        export: { format: 'rtz' | 'gpx' | 'csv' | 'json' };
        report: {
            reason: string;
            stepHours: number;
            fuelTPerDay?: number;
            preparedBy?: string;
            layers: Array<'wind' | 'waves'>;
            detail: 'normal' | 'fine';
            area: 'normal' | 'wide';
            frameSteps: number;
            perPage: 1 | 2 | 4 | 6;
        };
        cancelField: void;
    }>();

    let startKind: 'time' | 'waypoint' = 'time';
    let startDate = '';
    let startTime = '';
    let startWp = 0;
    let newPos = '';
    let newErr = '';
    let posErr: Record<number, string> = {};
    let exportFormat: 'rtz' | 'gpx' | 'csv' | 'json' = 'rtz';
    let reason = '';
    let reportStep: number = defaultStep;
    let fuel: number | null = null;
    let preparedBy = '';
    let frameWind = true;
    let frameWaves = false;
    let detail: 'normal' | 'fine' = 'normal';
    let area: 'normal' | 'wide' = 'normal';
    let frameSteps = 8;
    let perPage: 1 | 2 | 4 | 6 = 4;
    $: info = fieldInfo ? fieldInfo[area] : null;

    $: deviation = voyage.deviation;
    $: tzl = offsetLabel(tz);
    $: depDate = deviation ? dateInput(resolved?.departure.time ?? (deviation.departure.kind === 'time' ? deviation.departure.time : voyage.etd), tz) : '';
    $: depTime = deviation ? timeInput(resolved?.departure.time ?? (deviation.departure.kind === 'time' ? deviation.departure.time : voyage.etd), tz) : '';
    $: if (!deviation && !startDate) {
        useTimeline();
    }
    $: wx = computeMaxima(resolved, cmp, $weather.plan, $weather.dev);
    $: nowRow =
        resolved && ts >= resolved.departure.time
            ? (() => {
                  const plan = positionAt(resolved.planTrack, ts);
                  const dev = positionAt(resolved.devTrack, ts);
                  return { plan, dev, apart: gcInverse(plan, dev).distanceNm };
              })()
            : null;

    const r1 = (v: number) => Math.round(v * 10) / 10;
    const signed = (v: number) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toFixed(1)}`;

    function computeMaxima(r: ResolvedDeviation | null, c: DeviationComparison | null, plan: typeof $weather.plan, dev: typeof $weather.dev): { plan: WxMaxima; dev: WxMaxima } | null {
        if (!r || !c) {
            return null;
        }
        const p = weatherOnTrack(plan, r.planTrack, r.departure.time, c.plan.etaRejoin);
        const d = weatherOnTrack(dev, r.devTrack, r.departure.time, c.dev.etaRejoin);
        if (!p.length && !d.length) {
            return null;
        }
        return { plan: weatherMaxima(p), dev: weatherMaxima(d) };
    }

    function maxTxt(m: WxMax | undefined, unit: 'kn' | 'm'): string {
        if (!m) {
            return '—';
        }
        return `${unit === 'kn' ? `${Math.round(msToKn(m.value))} kn` : `${m.value.toFixed(1)} m`} ${fmtTimeShort(m.time, tz)}`;
    }

    function wpLabel(i: number): string {
        const w = voyage.waypoints[i];
        return w ? `${i + 1}${w.name ? ` ${w.name}` : ''}` : '—';
    }

    function firstOpenWp(): number {
        const w = track?.waypoints.find(x => !x.passed && x.index < voyage.waypoints.length - 1);
        return w ? w.index : 0;
    }

    function useTimeline() {
        startDate = dateInput(ts, tz);
        startTime = timeInput(ts, tz);
    }

    function numOrUndef(v: string, allowZero = false): number | undefined {
        const n = Number(v);
        if (v.trim() === '' || !Number.isFinite(n)) {
            return undefined;
        }
        return allowZero ? (n > 0 ? n : undefined) : n > 0 && n < 100 ? n : undefined;
    }

    function start() {
        if (startKind === 'waypoint') {
            dispatch('set', { departure: { kind: 'waypoint', index: Number(startWp) }, points: [], rejoin: null });
            return;
        }
        const t = parseUtc(startDate, startTime, tz);
        if (!Number.isFinite(t)) {
            return;
        }
        dispatch('set', startDeviation(voyage, t));
    }

    function patchDev(p: Partial<Deviation>) {
        if (!deviation) {
            return;
        }
        const d: Deviation = { ...deviation, ...p };
        for (const k of Object.keys(d) as Array<keyof Deviation>) {
            if (d[k] === undefined) {
                delete d[k];
            }
        }
        dispatch('set', d);
    }

    function setDep(departure: DeviationDeparture) {
        patchDev({ departure });
    }

    function setDepTime(date: string, time: string) {
        const t = parseUtc(date, time, tz);
        if (Number.isFinite(t)) {
            setDep({ kind: 'time', time: t });
        }
    }

    function setPoints(points: DeviationPoint[]) {
        patchDev({ points });
    }

    function patchPoint(i: number, p: Partial<DeviationPoint>) {
        if (!deviation) {
            return;
        }
        const pts = deviation.points.slice();
        const q: DeviationPoint = { ...pts[i], ...p };
        for (const k of Object.keys(q) as Array<keyof DeviationPoint>) {
            if (q[k] === undefined) {
                delete q[k];
            }
        }
        pts[i] = q;
        setPoints(pts);
    }

    function setPos(i: number, text: string) {
        const r = parseLatLon(text);
        if (r.ok) {
            const { [i]: _drop, ...rest } = posErr;
            posErr = rest;
            patchPoint(i, { lat: r.value.lat, lon: r.value.lon });
        } else {
            posErr = { ...posErr, [i]: r.error };
        }
    }

    function move(i: number, d: number) {
        if (!deviation) {
            return;
        }
        const pts = deviation.points.slice();
        const [x] = pts.splice(i, 1);
        pts.splice(i + d, 0, x);
        posErr = {};
        setPoints(pts);
    }

    /** Inserts a point at index i, half way between its neighbours in the chain departure → points → rejoin. */
    function insert(i: number) {
        if (!deviation || !resolved) {
            return;
        }
        const chain = resolved.voyage.waypoints; // [D, p1..pn, R, …]
        const a = chain[i];
        const b = chain[i + 1];
        const dLon = ((((b.lon - a.lon) % 360) + 540) % 360) - 180;
        const pts = deviation.points.slice();
        pts.splice(i, 0, { lat: (a.lat + b.lat) / 2, lon: normLon(a.lon + dLon / 2) });
        posErr = {};
        setPoints(pts);
        dispatch('select', i);
    }

    function removePoint(i: number) {
        if (!deviation) {
            return;
        }
        const pts = deviation.points.slice();
        pts.splice(i, 1);
        posErr = {};
        setPoints(pts);
        dispatch('select', -1);
    }

    function select(i: number) {
        dispatch('select', selected === i ? -1 : i);
    }

    function pickMove(i: number) {
        dispatch('moveIndex', moveIndex === i ? -1 : i);
        if (moveIndex !== i && !addMode) {
            dispatch('addMode', true);
        }
    }

    function addTyped() {
        newErr = '';
        const r = parseLatLon(newPos);
        if (!r.ok) {
            newErr = r.error;
            return;
        }
        if (!deviation) {
            return;
        }
        const pts = deviation.points.slice();
        const at = selected >= 0 && selected < pts.length ? selected + 1 : pts.length;
        pts.splice(at, 0, { lat: r.value.lat, lon: r.value.lon });
        setPoints(pts);
        newPos = '';
    }

    function makeReport() {
        dispatch('report', {
            reason,
            stepHours: reportStep,
            fuelTPerDay: fuel && fuel > 0 ? Number(fuel) : undefined,
            preparedBy: preparedBy.trim() || undefined,
            layers: [...(frameWind ? (['wind'] as const) : []), ...(frameWaves ? (['waves'] as const) : [])],
            detail,
            area,
            frameSteps: Number(frameSteps),
            perPage: Number(perPage) as 1 | 2 | 4 | 6,
        });
    }
</script>

<style lang="less">
    .dv {
        font-size: 12px;
        input,
        select,
        textarea {
            font-size: 12px;
        }
        textarea {
            width: 100%;
            font-family: inherit;
        }
    }
    .dv__hint,
    .dv__muted {
        font-size: 11px;
        opacity: 0.75;
        margin: 4px 0;
    }
    .dv__h {
        font-weight: bold;
        margin: 10px 0 4px;
    }
    .dv__note {
        color: #ffd36b;
        font-size: 11px;
        margin: 3px 0;
    }
    .dv__err {
        color: #ff8a80;
        font-size: 11px;
        margin: 3px 0;
    }
    .dv__box {
        background: rgba(255, 79, 216, 0.12);
        border-left: 3px solid #ff4fd8;
        padding: 4px 6px;
        margin-bottom: 6px;
    }
    .dv__grid {
        display: grid;
        grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
        gap: 6px 8px;
        margin: 6px 0;
        label {
            display: flex;
            flex-direction: column;
            font-size: 11px;
            gap: 2px;
            min-width: 0;
        }
        input,
        select {
            width: 100%;
            min-width: 0;
        }
    }
    .dv__grid--3 {
        grid-template-columns: minmax(0, 1fr) minmax(0, 1fr) minmax(0, 1fr);
    }
    .dv__radio,
    .dv__check {
        display: flex;
        gap: 4px;
        align-items: center;
        margin: 6px 0 2px;
        font-size: 12px;
    }
    .dv__row,
    .dv__actions {
        display: flex;
        gap: 6px;
        flex-wrap: wrap;
        align-items: center;
        margin: 6px 0;
    }
    .dv__actions {
        margin-top: 12px;
        padding-top: 8px;
        border-top: 1px solid rgba(255, 255, 255, 0.15);
    }
    .dv__details summary {
        cursor: pointer;
        font-size: 12px;
        margin: 4px 0;
    }
    .dv__pt {
        padding: 4px 0 4px 6px;
        border-left: 3px solid #ff4fd8;
        margin-bottom: 4px;
        &.sel {
            background: rgba(255, 176, 46, 0.15);
        }
    }
    .dv__line {
        display: flex;
        align-items: center;
        gap: 4px;
        flex-wrap: wrap;
        margin: 2px 0;
    }
    .dv__line--small {
        font-size: 11px;
    }
    .dv__idx {
        width: 24px;
        border: 0;
        border-radius: 50%;
        background: #ff4fd8;
        color: #000;
        font-weight: bold;
        cursor: pointer;
        font-size: 11px;
        padding: 1px 0;
    }
    .dv__name {
        flex: 1 1 70px;
        min-width: 60px;
    }
    .dv__pos {
        flex: 2 1 150px;
        font-family: monospace;
        &.bad {
            border-color: #ff8a80 !important;
        }
    }
    .dv__num {
        width: 52px;
    }
    .unit {
        opacity: 0.7;
    }
    .dv__eta {
        margin-left: auto;
        opacity: 0.85;
    }
    .dv__btn {
        font-size: 11px;
        padding: 1px 5px;
        border: 0;
        border-radius: 3px;
        background: rgba(255, 255, 255, 0.12);
        color: inherit;
        cursor: pointer;
        &:disabled {
            opacity: 0.35;
        }
        &.on {
            background: #ffb02e;
            color: #000;
        }
    }
    .dv__block {
        display: flex;
        flex-direction: column;
        gap: 3px;
        margin: 8px 0;
    }
    .dv__cmp {
        width: 100%;
        border-collapse: collapse;
        font-size: 11px;
        td,
        th {
            padding: 2px 4px;
            border-bottom: 1px solid rgba(255, 255, 255, 0.12);
            text-align: left;
        }
        th.dev {
            color: #ff4fd8;
        }
    }
    .dv__sum {
        margin: 5px 0;
        padding: 4px 6px;
        background: rgba(255, 255, 255, 0.07);
        border-radius: 3px;
    }
    .dv__live {
        font-size: 11px;
        margin: 3px 0;
        .p,
        .d {
            font-weight: bold;
            padding: 0 3px;
            border-radius: 2px;
        }
        .p {
            background: #ff3b30;
        }
        .d {
            background: #ff4fd8;
            color: #000;
        }
    }
</style>
