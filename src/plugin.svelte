<div class="plugin__mobile-header">{title}</div>
<!-- svelte-ignore a11y-no-static-element-interactions (drop target for route files; the File tab has the accessible "Open file…") -->
<section
    class="plugin__content vt"
    class:vt--drop={dragOver}
    class:vt--narrow={narrow}
    class:vt--phone={!!phone}
    bind:this={contentEl}
    use:noShortcuts
    on:dragover|preventDefault={() => (dragOver = true)}
    on:dragleave={() => (dragOver = false)}
    on:drop|preventDefault={onDrop}
>
    {#if phone}
        <!-- phone drawer header (windy/phoneLayout.ts): hide keeps the route on the map, ✕ closes -->
        <div class="vt__mbar">
            <span class="vt__mtitle">🚢 {title}</span>
            <button class="vt__mbtn" on:click={() => phone?.setOpen(false)} title="Hide (route stays on the map)" aria-label="Hide panel">›</button>
            <button class="vt__mbtn" on:click={() => closePlugin(config.name)} title="Close Voyage Tracker" aria-label="Close">✕</button>
        </div>
    {:else}
        <div
            class="plugin__title plugin__title--chevron-back"
            role="button"
            tabindex="0"
            on:click={() => bcast.emit('rqstOpen', 'menu')}
            on:keydown={e => e.key === 'Enter' && bcast.emit('rqstOpen', 'menu')}
        >
            {title}
        </div>
    {/if}

    <!-- Status + timeline -->
    <div class="vt__status">
        {#if pos && track}
            <div class="vt__statusline">
                <span><b>{fmtTime(ts, tz)}</b> <span class="vt__tz">{tzl}</span></span>
                <span class="tag tag--{pos.status.replace(' ', '-')}">{pos.status}</span>
            </div>
            <div class="mono">{formatLatLon(pos)}</div>
            <div>
                Co {fmtDeg(pos.course)} · {pos.speedKn.toFixed(1)} kn{pos.actual ? ' (made good)' : ''} · run {fmtNm(pos.distRunNm)} NM · to go {fmtNm(pos.distToGoNm)} NM
            </div>
            {#if nextWp}
                <div>
                    {pos.status === 'in port' ? 'At' : 'Next'}: <b>{wpLabel(nextWp)}</b>
                    {#if pos.status === 'in port'}— ETD {fmtTimeShort(nextWp.etd, tz)}{:else}— ETA {fmtTimeShort(nextWp.eta, tz)}{/if}
                    · Final ETA {fmtTimeShort(track.end, tz)}
                </div>
            {/if}
            {#if devPos && devR}
                <div class="vt__devline">
                    <span class="vt__d">D</span> {formatLatLon(devPos)} · Co {fmtDeg(devPos.course)} · {devPos.speedKn.toFixed(1)} kn{devPos.status === 'in port' ? ' (stopped)' : ''} · ETA {fmtTimeShort(devR.devTrack.end, tz)}
                </div>
            {/if}
        {:else}
            <div class="vt__muted">{problems.length ? problems[0] : 'Enter a route to start.'}</div>
        {/if}
        <div class="vt__timeline">
            <button class="vt__b" on:click={() => track && goTo(track.start)} disabled={!track} title="Jump to departure">ETD</button>
            <button class="vt__b" on:click={() => goTo(Date.now())} title="Jump to the current time">Now</button>
            <button class="vt__b" on:click={() => track && goTo(track.end)} disabled={!track} title="Jump to arrival">ETA</button>
            <span class="vt__sep"></span>
            {#each [-24, -6, -3, 3, 6, 24] as h}
                <button class="vt__b" on:click={() => goTo(ts + h * HOUR)}>{h > 0 ? '+' : '−'}{Math.abs(h)}h</button>
            {/each}
        </div>
        <div class="vt__tzrow">
            <label class="vt__follow">
                <input type="checkbox" bind:checked={settings.followShip} on:change={() => followNow()} /> Follow ship
            </label>
            <label class="vt__follow" title="Waypoint numbers in small circles on the map (as in the Route list)">
                <input type="checkbox" checked={settings.wpNumbers !== false} on:change={e => (settings = { ...settings, wpNumbers: e.currentTarget.checked })} /> WP numbers
            </label>
            <label class="vt__follow" title="Weather bubble above the ship">
                <input type="checkbox" checked={settings.shipInfo !== false} on:change={e => (settings = { ...settings, shipInfo: e.currentTarget.checked })} /> Ship info
            </label>
            <span class="vt__tzsel" title="Clock used for every time shown or typed in the plugin. Calculations and saved data stay in UTC.">
                Time:
                <button class="vt__b" class:vt__b--on={tz === null} on:click={() => setTz(null)}>UTC</button>
                <button class="vt__b" class:vt__b--on={tz !== null} on:click={() => setTz(tz ?? settings.ltOffset ?? 0)}>LT</button>
                {#if tz !== null}
                    <select value={String(tz)} on:change={e => setTz(Number(e.currentTarget.value))}>
                        {#each LT_OFFSETS as o}<option value={String(o)}>{offsetOptionLabel(o)}</option>{/each}
                    </select>
                {/if}
            </span>
        </div>
        {#if phone}
            <div class="vt__maprow">
                <label class="vt__follow" title="−/Now/+ buttons over the map while this panel is hidden; hold − or + for 24 h">
                    <input type="checkbox" checked={settings.mapBar !== false} on:change={e => (settings = { ...settings, mapBar: e.currentTarget.checked })} /> Map buttons
                </label>
                <label class="vt__follow">
                    step
                    <select value={String(mapStep)} on:change={e => (settings = { ...settings, mapStepH: Number(e.currentTarget.value) })}>
                        {#each MAP_STEPS as h}<option value={String(h)}>{h} h</option>{/each}
                    </select>
                </label>
            </div>
        {/if}
        {#if timeNote}<div class="vt__note">{timeNote}</div>{/if}
        {#if horizonNote}<div class="vt__note">{horizonNote}</div>{/if}
    </div>

    {#if stripVisible && newer}
        <UpdateStrip
            latest={newer}
            phase={updPhase}
            copied={updCopied}
            needLogin={updNeedLogin}
            on:update={doUpdate}
            on:dismiss={() => setUpd({ dismissed: newer?.version })}
            on:plugins={openWindyPlugins}
            on:close={closeManual}
        />
    {/if}

    <!-- Tabs -->
    <div class="vt__tabs">
        {#each TABS as t}
            <button class="vt__tab" class:active={tab === t.id} class:vt__tab--dev={t.id === 'deviation' && !!voyage.deviation} on:click={() => setTab(t.id)}>{t.label}</button>
        {/each}
    </div>

    {#if message}<div class="vt__msg vt__msg--{message.kind}">{message.text}</div>{/if}
    {#if pending}
        {#key pending}
            <ImportPreview
                outcome={pending.outcome}
                source={pending.source}
                mode={pending.mode}
                canAppend={voyage.waypoints.length > 0}
                hasContent={hasContent(voyage)}
                hasReports={voyage.reports.length > 0}
                fmt={ms => `${fmtTime(ms, tz)} (${tzl})`}
                on:preview={e => layers?.previewRoute(e.detail)}
                on:apply={e => applyImport(e.detail)}
                on:cancel={cancelImport}
            />
        {/key}
    {/if}
    {#if pendingVoyage}
        {#if pendingVoyage.part?.junction}
            <VoyageChoice
                incoming={pendingVoyage.voyage}
                source={pendingVoyage.source}
                part={pendingVoyage.part}
                match={junctionMatches(voyage, pendingVoyage.voyage)}
                mismatch={partMismatch(pendingVoyage.part, voyage)}
                on:choose={e => chooseVoyage(e.detail)}
            />
        {:else}
            <VoyageChoice incoming={pendingVoyage.voyage} source={pendingVoyage.source} canAppend={voyage.waypoints.length > 0} on:choose={e => chooseVoyage(e.detail)} />
        {/if}
    {/if}

    {#if tab === 'route'}
        <div class="vt__grid">
            <label>Voyage <input bind:value={voyage.name} on:change={touch} placeholder="name" /></label>
            <label>Vessel <input bind:value={vessel} on:change={setVessel} placeholder="optional" /></label>
            <label>ETD date ({tzl}) <input type="date" value={dateInput(voyage.etd, tz)} on:change={e => setEtd(e.currentTarget.value, null)} /></label>
            <label>ETD time ({tzl}) <input type="time" value={timeInput(voyage.etd, tz)} on:change={e => setEtd(null, e.currentTarget.value)} /></label>
            <label>Default speed, kn
                <input type="number" min="0.1" max="99" step="0.1" value={voyage.defaultSpeedKn}
                    on:change={e => setDefaultSpeed(e.currentTarget.value)} />
            </label>
        </div>
        {#if track}
            <div class="vt__summary">
                {voyage.waypoints.length} waypoints · {fmtNm(track.totalNm)} NM{track.lastReport ? ` (plan ${fmtNm(track.planNm)} NM)` : ''} ·
                ETA ({tzl}) {fmtTime(track.end, tz)} · {fmtDuration(track.end - track.start)}
            </div>
            {#each track.warnings as w}<div class="vt__note">{w}</div>{/each}
        {:else}
            {#each problems as p}<div class="vt__note">{p}</div>{/each}
        {/if}

        <details class="vt__details" bind:open={textOpen}>
            <summary>Enter or paste waypoints as text</summary>
            <div class="vt__hint">
                One waypoint per line, name optional (before or after). Formats: <code>35.2083 139.7533</code>,
                <code>35 12.5 N 139 45.2 E</code>, <code>35°12.5'N 139°45.2'E</code>, <code>3512.5N 13945.2E</code>, D M S.
                Tables copied from Excel / Word / PDF, route files pasted as text and voyage JSON work too.
            </div>
            <textarea rows="7" bind:value={wpText} placeholder={'Rotterdam 51 58.8 N 004 03.0 E\n49 54 N 005 30 W Lizard\n...'}></textarea>
            <div class="vt__row">
                <button class="button button--variant-orange size-xs" on:click={() => applyText('replace')}>Replace waypoints</button>
                <button class="button size-xs" on:click={() => applyText('append')}>Append</button>
            </div>
        </details>

        <div class="vt__row">
            <button class="button size-xs" on:click={() => layers?.fit(voyage)} disabled={!voyage.waypoints.length}>Fit route on map</button>
        </div>
        <WaypointList
            waypoints={voyage.waypoints}
            schedule={track?.waypoints ?? null}
            defaultSpeed={voyage.defaultSpeedKn}
            {tz}
            on:update={e => updateWaypoint(e.detail.index, e.detail.patch)}
            on:delete={e => deleteWaypoint(e.detail)}
            on:insert={e => insertWaypoint(e.detail)}
        />
    {:else if tab === 'reports'}
        <div class="vt__hint">Daily position report: time ({tzl}), position, optionally a new speed for the rest of the voyage.</div>
        <div class="vt__grid">
            <label>Date ({tzl}) <input type="date" bind:value={repDate} /></label>
            <label>Time ({tzl}) <input type="time" bind:value={repTime} /></label>
            <label class="wide">Position <input bind:value={repPos} placeholder={"49 06.0 N 004 12.0 W"} /></label>
            <label>New speed, kn <input type="number" min="0.1" max="99" step="0.1" bind:value={repSpeed} placeholder="unchanged" /></label>
        </div>
        <div class="vt__row">
            <button class="button button--variant-orange size-xs" on:click={addReport}>Add report</button>
            {#if pos && pos.status !== 'before departure'}
                <button class="button size-xs" on:click={prefillFromShip} title="Use the predicted position at the date/time above">Prefill predicted position</button>
            {/if}
        </div>
        {#if repError}<div class="vt__err">{repError}</div>{/if}

        {#if voyage.reports.length}
            <table class="vt__table">
                <thead><tr><th>Time ({tzl})</th><th>Position</th><th>Speed</th><th></th></tr></thead>
                <tbody>
                    {#each voyage.reports as r, i (r.time + ':' + i)}
                        <tr>
                            <td class="nowrap">{fmtTime(r.time, tz)}</td>
                            <td class="mono nowrap">{formatLatLon(r)}</td>
                            <td>{r.speedKn ? `${r.speedKn} kn` : '—'}</td>
                            <td><button class="vt__b" on:click={() => deleteReport(i)} title="Delete report">✕</button></td>
                        </tr>
                    {/each}
                </tbody>
            </table>
            {#if track?.lastReport}
                <label class="vt__block">Next waypoint after the latest report
                    <select value={voyage.nextWaypoint == null ? '' : String(voyage.nextWaypoint)} on:change={e => setNextWp(e.currentTarget.value)}>
                        <option value="">Automatic — {wpLabel(track.waypoints[track.autoNextWaypoint])}</option>
                        {#each track.waypoints.slice(1) as w (w.index)}
                            <option value={String(w.index)}>{wpLabel(w)}</option>
                        {/each}
                    </select>
                </label>
                <div class="vt__hint">
                    Map: orange = actual track (reports), blue dashed = predicted, faint = original plan.
                </div>
            {/if}
        {:else}
            <div class="vt__muted">No reports yet.</div>
        {/if}
    {:else if tab === 'log'}
        <LogPanel
            recorder={logRecorder}
            {voyageId}
            keepDays={keepDaysOf(settings.logKeepDays)}
            {tz}
            selected={logPick ? logPick.key : null}
            on:keep={e => (settings = { ...settings, logKeepDays: e.detail })}
            on:pick={e => pickLog(e.detail)}
        />
    {:else if tab === 'deviation'}
        <DeviationPanel
            {voyage}
            {track}
            resolved={devR}
            cmp={devCmp}
            error={devError}
            {tz}
            {ts}
            {addMode}
            {moveIndex}
            selected={selectedPoint}
            canUndo={!!undoVoyage}
            {linkNote}
            defaultStep={settings.weatherStepHours}
            on:set={e => setDeviation(e.detail)}
            on:apply={applyDev}
            on:undo={undoApply}
            on:discard={discardDev}
            on:reanchor={() => (voyage = reanchorDeviation(voyage))}
            on:addMode={e => setAddMode(e.detail)}
            on:moveIndex={e => (moveIndex = e.detail)}
            on:select={e => (selectedPoint = e.detail)}
            on:fit={fitDeviation}
            on:export={e => exportDeviation(e.detail.format)}
            {fieldLoading}
            {fieldInfo}
            on:report={e => makeReport(e.detail)}
            on:cancelField={() => (fieldCancelled = true)}
        />
    {:else if tab === 'weather'}
        <WeatherPanel
            {track}
            {product}
            {tz}
            deviation={devR}
            stepHours={settings.weatherStepHours}
            on:step={e => setWeatherStep(e.detail)}
            on:select={e => selectRow(e.detail)}
        />
    {:else if tab === 'file'}
        <div class="vt__section">
            <div class="vt__h">Import</div>
            <div class="vt__row">
                <button class="button button--variant-orange size-xs" on:click={pasteVoyage}>Paste voyage</button>
                <label class="button size-xs vt__file">
                    Open file…
                    <input type="file" multiple on:change={onFile} />
                </label>
            </div>
            <div class="vt__hint">
                Voyage JSON (from this plugin or Easy Route Planner), a voyage link, or a route from an ECDIS or
                planning tool: RTZ / RTZP, GPX, KML / KMZ, GeoJSON, NMEA WPL/RTE, CSV / TXT route sheets, Excel
                .xlsx, or any text with positions. You can also drop a file on this pane. A preview is shown
                first: new voyage, amend this voyage or append to the route.
            </div>
            {#if pasteFallback}
                <div class="vt__hint">The browser did not allow reading the clipboard. Paste here (Ctrl+V / ⌘V) and press Import:</div>
                <textarea rows="5" bind:value={pasteText}></textarea>
                <div class="vt__row">
                    <button class="button button--variant-orange size-xs" on:click={() => startImport(pasteText, 'pasted text')}>Import</button>
                    <button class="button size-xs" on:click={() => ((pasteFallback = false), (pasteText = ''))}>Cancel</button>
                </div>
            {/if}
        </div>
        <div class="vt__section">
            <div class="vt__h">Export</div>
            <div class="vt__row">
                <button class="button size-xs" on:click={exportJson}>Save voyage JSON</button>
                <button class="button size-xs" on:click={copyJson}>Copy voyage JSON</button>
                <button class="button size-xs" on:click={copyLink} disabled={!track}>Copy voyage link</button>
                <button class="button size-xs" on:click={() => (qrOpen = !qrOpen)} disabled={!track}>{qrOpen ? 'Hide QR' : 'Show QR'}</button>
            </div>
            {#if qrOpen && track}
                <QrPanel {voyage} encode={linkFor} on:close={() => (qrOpen = false)} />
            {/if}
            <div class="vt__row">
                <button class="button size-xs" on:click={() => exportRoute('rtz')} disabled={voyage.waypoints.length < 2}>Save route as RTZ</button>
                <button class="button size-xs" on:click={() => exportRoute('gpx')} disabled={voyage.waypoints.length < 2}>Save route as GPX</button>
                <button class="button size-xs" on:click={copyCsv} disabled={!voyage.waypoints.length}>Copy route as CSV</button>
            </div>
            <div class="vt__hint">RTZ (version 1.1, IEC 61174) can be imported by type-approved ECDIS; check the route on the ECDIS before use.</div>
            {#if linkInfo}<div class="vt__hint">{linkInfo}</div>{/if}
        </div>
        <div class="vt__section">
            <div class="vt__h">Voyage</div>
            <button class="button size-xs" on:click={newVoyage}>New voyage</button>
        </div>
    {:else if tab === 'about'}
        <div class="vt__section">
            <div class="vt__abouthead">{title}</div>
            <div class="vt__hint">Version {config.version}{#if CHANNEL_TAG}<span class="vt__chan">{CHANNEL_TAG}</span>{/if}{BUILD_DATE ? ` · built ${BUILD_DATE}` : ''}</div>
            {#if IS_RELEASE}
            <div class="vt__updrow">
                {#if newer}
                    <b title={newer.notes ?? ''}>New version {newer.version}</b>
                    <button class="vt__b vt__b--upd" on:click={doUpdate} disabled={updPhase === 'updating'}>{updPhase === 'updating' ? 'Updating…' : 'Update'}</button>
                {:else if upd.checkedAt}
                    <span>Up to date · {dateInput(upd.checkedAt)}</span>
                {/if}
                <button class="vt__linkbtn" on:click={() => runCheck(true)} disabled={checking}>{checkLabel || 'Check now'}</button>
            </div>
            {/if}
            {#if newer?.notes}<div class="vt__hint">{newer.notes}</div>{/if}
            <div class="vt__hint">Free and open source (MIT)</div>
        </div>
        <div class="vt__section">
            <p class="vt__p">
                Load the passage plan from the ECDIS and see where the ship will be as you move the Windy forecast
                timeline. Update the voyage with noon reports, plan a weather deviation with both ships side by side,
                and export the route and a deviation report.
            </p>
            <ul class="vt__ul">
                <li>Route import from ECDIS and planning tools (RTZ, GPX, CSV, Excel, text)</li>
                <li>ETA and ETD at every waypoint, with port stays, in UTC or ship's time</li>
                <li>Ship position on the map following the forecast timeline</li>
                <li>Position reports: actual track and new ETAs</li>
                <li>Voyage log: position and weather every 3 h, kept for 1 or 2 months</li>
                <li>Weather along the route and weather deviation: plan vs deviation</li>
                <li>Export: RTZ / GPX / CSV route for the ECDIS, printable deviation report</li>
            </ul>
            <button class="button button--variant-orange vt__guide" on:click={openHelp}>How to use — illustrated guide</button>
        </div>
        {#if SUPPORT_QR_URL || SUPPORT_LINK_URL}
            <div class="vt__support">
                <div class="vt__h">{SUPPORT_LABEL}</div>
                <div class="vt__hint">Voyage Tracker is free and open source. If it helps you, you can support its development.</div>
                {#if SUPPORT_QR_PATH}
                    <svg class="vt__qr" viewBox="0 0 {SUPPORT_QR_SIZE} {SUPPORT_QR_SIZE}" width="150" height="150"
                        shape-rendering="crispEdges" role="img" aria-label="QR code for {SUPPORT_QR_URL}">
                        <rect width={SUPPORT_QR_SIZE} height={SUPPORT_QR_SIZE} rx="2" fill="#fff" />
                        <path d={SUPPORT_QR_PATH} fill="#000" />
                    </svg>
                    <div class="vt__hint">Scan with your phone</div>
                {/if}
                {#if SUPPORT_LINK_URL}
                    <a class="vt__link" href={SUPPORT_LINK_URL} target="_blank" rel="noopener noreferrer">{SUPPORT_LINK_URL.replace(/^https?:\/\//, '').replace(/[?#].*$/, '').replace(/\/$/, '')}</a>
                {/if}
                {#if SUPPORT_ON}<div class="vt__hint vt__supstate">Support prompt: {supportLine}</div>{/if}
            </div>
        {/if}
        {#if NEWS_URL}
            <div class="vt__section vt__news">
                News and updates: <a class="vt__link" href={NEWS_URL} target="_blank" rel="noopener noreferrer">{NEWS_URL.replace(/^https?:\/\//, '').replace(/\/$/, '')}</a>
            </div>
        {/if}
        <div class="vt__hint vt__about">
            Not for navigation — always use official charts and publications.<br />
            Forecast data © Windy.com and the model providers.<br />
            Distances on WGS84: RL = rhumb line, GC = great circle (geodesic). Times in UTC or the ship's clock selected above (stored in UTC).<br />
            {#if IS_RELEASE}Checks GitHub for a new version each time it opens.{/if}
            {#if USAGE_ON}<br />Sends an anonymous usage count once a day.{/if}
            {#if config.repository && !config.repository.includes('OWNER')}
                <br /><a class="vt__link" href={config.repository} target="_blank" rel="noopener noreferrer">{config.repository.replace(/^https?:\/\//, '')}</a>
            {/if}
        </div>
    {/if}
</section>

<script lang="ts">
    import bcast from '@windy/broadcast';
    import { onDestroy, onMount, tick } from 'svelte';

    import DeviationPanel from './components/DeviationPanel.svelte';
    import HelpModal from './components/HelpModal.svelte';
    import ImportPreview from './components/ImportPreview.svelte';
    import VoyageChoice from './components/VoyageChoice.svelte';
    import { appendRoute } from './core/append';
    import { amendRoute, amendVoyage, hasContent, logIdAfter, newVoyageFromRoute } from './core/importChoice';
    import type { ImportChoice } from './core/importChoice';
    import QrPanel from './components/QrPanel.svelte';
    import SupportCard from './components/SupportCard.svelte';
    import UpdateStrip from './components/UpdateStrip.svelte';
    import WaypointList from './components/WaypointList.svelte';
    import WeatherPanel from './components/WeatherPanel.svelte';
    import LogPanel from './components/LogPanel.svelte';
    import config from './pluginConfig';

    import { formatLatLon, parseLatLon } from './core/coords';
    import { isValidOffset, LT_OFFSETS, offsetLabel, offsetOptionLabel } from './core/time';
    import type { UtcOffset } from './core/time';
    import { decodeVoyageToken, encodeVoyageToken, encodeVoyageTokenPlain, MAX_LINK_LENGTH } from './core/deeplink';
    import type { PartMarker } from './core/deeplink';
    import { appendPart, junctionMatches, nextPartTail, partAppendedText, partMismatch } from './core/qrparts';
    import { applyDeviation, compareResolved, deviationExportVoyage, discardDeviation, reanchorDeviation, resolveDeviation } from './core/deviation';
    import type { DeviationComparison, ResolvedDeviation } from './core/deviation';
    import { buildDeviationReport } from './core/report';
    import { deviationExtent, reportData } from './core/report';
    import type { FrameLayer } from './core/report';
    import { AREA_MARGIN, chooseSquareGrid, squareExtent } from './core/field';
    import type { AreaMargin, PerPage } from './core/field';
    import type { FieldDetail, WeatherField } from './core/field';
    import { waveModelFor, windModelFor } from './core/weather';
    import { toExchange } from './core/exchange';
    import { normLon } from './core/geo';
    import { importRoute, toCsv, toGpx, toRtz } from './core/import';
    import type { ImportOutcome } from './core/import';
    import { buildTrack, positionAt } from './core/track';
    import type { ShipPosition, Track, WaypointTime } from './core/track';
    import { emptyVoyage, sortReports, voyageProblems } from './core/voyage';
    import type { Deviation, Voyage, Waypoint } from './core/voyage';
    import {
        dateInput,
        fmtDeg,
        fmtDuration,
        fmtNm,
        fmtTime,
        fmtTimeShort,
        parseUtc,
        timeInput,
    } from './lib/format';
    import { copyText, downloadText, loadState, MAP_STEPS, noShortcuts, patchStoredUpdate, saveState } from './lib/storage';
    import { availableUpdate, isNewer, showStrip } from './core/update';
    import type { UpdateState } from './core/update';
    import {
        accumulateNm,
        CARD_SECONDS,
        isVoyageCompleted,
        markAnswer,
        markDeferred,
        markShown,
        OPEN_DELAY_MS,
        promptReason,
        reportedRunNm,
        supportStatus,
        voyageKey,
    } from './core/support';
    import type { SupportAnswer, SupportState } from './core/support';
    import { fetchLatest } from './lib/update';
    import { USAGE_ON, usagePing } from './lib/usage';
    import { openWindyPlugins, startUpdate } from './windy/pluginInstall';
    import { NEWS_URL, SUPPORT_LABEL, SUPPORT_LINK_URL, SUPPORT_QR_URL } from './lib/support';
    import { BUILD_DATE } from './lib/build';
    import { CHANNEL_TAG, IS_RELEASE, LINK_BASE, STORAGE_KEY } from './lib/channel';
    import { SUPPORT_QR_PATH, SUPPORT_QR_SIZE } from './lib/supportQr.generated';
    import type { Settings } from './lib/storage';
    import { cancelWeather, weather } from './lib/weatherStore';
    import { get } from 'svelte/store';
    import { captureMapClicks, stopCapture } from './windy/mapClick';
    import { VoyageLayers } from './windy/mapLayers';
    import { attachPhoneLayout, closePlugin } from './windy/phoneLayout';
    import type { PhoneLayout } from './windy/phoneLayout';
    import { ShipInfo } from './windy/shipInfo';
    import { LogRecorder } from './windy/logRecorder';
    import { hasWx, keepDaysOf, newVoyageId } from './core/voyageLog';
    import type { LogRecord, ReportEntry } from './core/voyageLog';
    import { recordShip, recordWx } from './core/logView';
    import { countRequests, loadReportForecast } from './windy/fieldFetch';
    import { forecastHorizonSeen } from './windy/weatherFetch';
    import type { WxPoint } from './core/weather';
    import { forecastRange, getTimestamp, onProduct, onTimestamp, selectedProduct, setTimestamp } from './windy/timeline';

    const { title } = config;
    const HOUR = 3600_000;
    const TABS = [
        { id: 'route', label: 'Route' },
        { id: 'reports', label: 'Reports' },
        { id: 'log', label: 'Log' },
        { id: 'deviation', label: 'Deviation' },
        { id: 'weather', label: 'Weather' },
        { id: 'file', label: 'File' },
        { id: 'about', label: 'About' },
    ] as const;
    type TabId = (typeof TABS)[number]['id'];

    const initial = loadState();
    let voyage: Voyage = initial.voyage ?? emptyVoyage();
    /** Id of the voyage in the voyage log: kept while the voyage is edited, new when it is replaced as a whole */
    let voyageId: string = initial.voyageId ?? newVoyageId();
    let settings: Settings = initial.settings;
    let vessel = voyage.vessel ?? '';
    let tab: TabId = voyage.waypoints.length ? 'route' : 'route';
    let textOpen = voyage.waypoints.length === 0;
    let wpText = '';
    let message: { kind: 'ok' | 'err'; text: string } | null = null;
    let messageTimer: ReturnType<typeof setTimeout> | undefined;
    let timeNote = '';
    let horizonNote = '';
    let linkInfo = '';
    let qrOpen = false;
    /** Voyage link of this build (QR code), with the part marker of one of several codes */
    const linkFor = async (v: Voyage, part?: PartMarker) => LINK_BASE + (await encodeVoyageToken(v, true, part));
    let pasteFallback = false;
    let pasteText = '';
    let pending: { outcome: ImportOutcome; source: string; mode: 'replace' | 'append' } | null = null;
    /**
     * A whole voyage (JSON, link) waiting for New voyage / Amend this voyage / Append to route / Cancel;
     * with `part.junction`: one part of a voyage in several QR codes, waiting for Append to route / Cancel
     */
    let pendingVoyage: { voyage: Voyage; source: string; after?: () => void; part?: PartMarker } | null = null;
    let dragOver = false;
    let product = '';

    // The guide opens by itself the first time, then only if "Show this guide at start" is ticked
    let help: HelpModal | undefined;
    const helpAtStart = !initial.settings.helpSeen || !!initial.settings.helpAtStart;
    let addMode = false;
    let moveIndex = -1;
    let selectedPoint = -1;
    let undoVoyage: Voyage | null = null;
    let linkNote = '';

    let ts = Date.now();
    // phone drawer (windy/phoneLayout.ts) and the narrow layout (pane narrower than NARROW_PX)
    const NARROW_PX = 420;
    let contentEl: HTMLElement;
    let phone: PhoneLayout | null = null;
    let narrow = false;
    let narrowObs: ResizeObserver | undefined;
    let layers: VoyageLayers | undefined;
    let shipInfo: ShipInfo | undefined;
    let logRecorder: LogRecorder | undefined;
    /** Log tab: the record or position report shown on the map instead of the live ship (null = live) */
    let logPick: { key: string; entry: LogRecord | ReportEntry; course: number } | null = null;
    const unsubscribers: Array<() => void> = [];

    // Report form
    let repDate = dateInput(Date.now(), isValidOffset(voyage.utcOffsetMinutes) ? voyage.utcOffsetMinutes : null);
    let repTime = '12:00';
    let repPos = '';
    let repSpeed: number | null = null;
    let repError = '';

    $: problems = voyageProblems(voyage);
    $: track = computeTrack(voyage, problems);
    $: pos = track ? positionAt(track, ts) : null;
    $: nextWp = pos && track ? track.waypoints[pos.nextWaypoint] : undefined;
    $: devRes = voyage.deviation && track ? resolveDeviation(voyage) : null;
    $: devR = devRes && devRes.ok ? devRes.value : null;
    $: devError = devRes && !devRes.ok ? devRes.error : '';
    $: devCmp = devR ? safeCompare(voyage, devR) : null;
    $: devPos = devR && ts >= devR.departure.time ? positionAt(devR.devTrack, ts) : null;
    // map clicks are taken only while the Deviation tab is open and a deviation exists
    $: if (addMode && (tab !== 'deviation' || !voyage.deviation)) {
        setAddMode(false);
    }
    $: if (layers) {
        layers.setNumbers(settings.wpNumbers !== false);
        layers.draw(voyage, track, devR, selectedPoint);
    }
    // back to the live ship when the Log tab is left (the timeline moving does the same, see onMount)
    $: if (tab !== 'log' && logPick) {
        logPick = null;
    }
    $: logShip = logPick ? recordShip(logPick.entry, logPick.course) : null;
    $: if (layers) {
        updateShip(logShip ?? pos, logShip ? null : devPos);
    }
    $: layers?.setPin({
        pinned: !!settings.shipInfoPinned,
        places: settings.shipInfoPlace ?? {},
        onToggle: () => (settings = { ...settings, shipInfoPinned: !settings.shipInfoPinned }),
        onPlace: (l, p) => (settings = { ...settings, shipInfoPlace: { ...(settings.shipInfoPlace ?? {}), [l]: p } }),
        onTooBig: () => (settings = { ...settings, shipInfoOpen: false }),
    });
    // side picker in the block: the side chosen, remembered for this layout (phone portrait top / bottom, landscape left / right)
    $: layers?.setSides(settings.shipInfoSide ?? {}, (l, side) => (settings = { ...settings, shipInfoSide: { ...(settings.shipInfoSide ?? {}), [l]: side } }));
    $: shipInfo?.setOptions(settings.shipInfo !== false, !!settings.shipInfoOpen, toggleShipInfo);
    $: if (shipInfo) {
        const windModel = windModelFor(product || selectedProduct());
        shipInfo.update({
            ts,
            plan: logShip ? { pos: logShip, posAt: () => null, rows: [] } : pos && track ? { pos, posAt: shipAt(track), rows: $weather.plan } : null,
            dev: !logShip && devPos && devR ? { pos: devPos, posAt: shipAt(devR.devTrack), rows: $weather.dev } : null,
            logged: logPick ? { wx: hasWx(logPick.entry) ? recordWx(logPick.entry) : null, time: `${fmtTimeShort(logPick.entry.t, tz)} ${tzl}` } : null,
            stepHours: settings.weatherStepHours,
            windModel,
            waveModel: waveModelFor(windModel),
        });
    }
    $: if (logRecorder) {
        const windModel = windModelFor(product || selectedProduct());
        logRecorder.update({ track, voyageId, voyage, windModel, waveModel: waveModelFor(windModel), keepDays: keepDaysOf(settings.logKeepDays) });
    }
    $: tz = isValidOffset(voyage.utcOffsetMinutes) ? voyage.utcOffsetMinutes : null;
    $: mapStep = settings.mapStepH ?? 3;
    $: phone?.setTimeBar(mapStep, settings.mapBar !== false);
    $: tzl = offsetLabel(tz);
    $: horizonNote = computeHorizonNote(track, product, tz);
    $: scheduleSave(voyage, settings, voyageId);

    // ---------- new version (core/update.ts, lib/update.ts) ----------
    let updPhase: 'offer' | 'updating' | 'manual' = 'offer';
    let updCopied = false;
    let updNeedLogin = false;
    let checking = false;
    let checkLabel = '';
    let checkTimer: ReturnType<typeof setTimeout> | undefined;
    let destroyed = false;
    /** Saved and closing for the in-app update: onDestroy must not overwrite the stored update state */
    let closingForUpdate = false;
    $: upd = settings.update ?? {};
    $: newer = IS_RELEASE ? availableUpdate(upd, config.version) : null;
    $: stripVisible = !!newer && (updPhase !== 'offer' || showStrip(upd, config.version));

    function setUpd(patch: Partial<UpdateState>) {
        if (destroyed) {
            patchStoredUpdate(patch);
            return;
        }
        settings = { ...settings, update: { ...(settings.update ?? {}), ...patch } };
    }

    /**
     * One check every time the plugin opens (`force` = "Check now": the same request, with a label).
     * No waiting period: a version released an hour ago must be offered on the next opening.
     * Failures are silent.
     */
    async function runCheck(force: boolean) {
        const now = Date.now();
        if (checking) {
            return;
        }
        checking = true;
        clearTimeout(checkTimer);
        checkLabel = force ? 'Checking…' : '';
        setUpd({ triedAt: now });
        const r = await fetchLatest();
        checking = false;
        if (r.ok) {
            setUpd({ checkedAt: Date.now(), latest: r.latest });
        }
        if (force && !destroyed) {
            checkLabel = r.ok ? (isNewer(r.latest.version, config.version) ? '' : 'Up to date') : r.reason === 'offline' ? 'No connection' : 'Check failed';
            checkTimer = setTimeout(() => (checkLabel = ''), 5000);
        }
    }

    async function doUpdate() {
        const l = newer;
        if (!l || updPhase === 'updating') {
            return;
        }
        updPhase = 'updating';
        const r = await startUpdate(l, () => {
            // everything is saved now; the pane closes next (onDestroy does not save again)
            settings = { ...settings, update: { ...(settings.update ?? {}), pending: l.version, failed: undefined } };
            clearTimeout(saveTimer);
            saveState(voyage, settings, voyageId);
            closingForUpdate = true;
        });
        if (!r.started) {
            await showManual(r.reason === 'login');
        }
    }

    /** Manual steps: the link on the clipboard (or in a field), then Windy's plugin page. */
    async function showManual(needLogin: boolean) {
        updNeedLogin = needLogin;
        updCopied = newer ? await copyText(newer.installUrl) : false;
        updPhase = 'manual';
    }

    function closeManual() {
        updPhase = 'offer';
        if (newer) {
            setUpd({ dismissed: newer.version });
        }
    }

    /** After an in-app update: "Updated" once; after a failed one: the manual steps. */
    function afterAppUpdate() {
        const u = settings.update ?? {};
        if (u.pending) {
            if (u.pending === config.version) {
                flash('ok', `Updated to ${config.version}`);
            }
            setUpd({ pending: undefined });
        }
        if (u.failed) {
            setUpd({ failed: undefined });
            if (newer && u.failed === newer.version) {
                void showManual(false);
            }
        }
    }

    // ---------- "support the author" card (core/support.ts) ----------
    const openedAt = Date.now();
    /** The support card: release builds only (dev / beta builds never ask) */
    const SUPPORT_ON = IS_RELEASE && !!SUPPORT_LINK_URL;
    let supportCard: SupportCard | undefined;
    /** The state just before the card was shown (restored if the card is deferred) */
    let supportBefore: SupportState = {};
    $: supportKey = voyageKey(voyage);
    // another voyage (import, new voyage, other ETD or end points): a new baseline, no credit for its old reports
    $: if (supportKey && supportKey !== settings.support?.seen?.key) {
        setSupport(accumulateNm(settings.support ?? {}, supportKey, track?.lastReport?.time, reportedRunNm(track)));
    }
    /** Something else needs the screen: the card goes away without counting as shown. */
    $: if (supportCard && (pending || pendingVoyage || addMode || stripVisible || updPhase === 'updating')) {
        deferSupport();
    }
    // About tab, small print: the prompt's state (recomputed when the tab is shown)
    $: supportLine =
        tab === 'about'
            ? supportCard
                ? `shown ${dateInput(settings.support?.promptedAt ?? Date.now())}`
                : supportStatus(settings.support ?? {}, Date.now(), supportKey, isVoyageCompleted(track, Date.now()), ms => dateInput(ms))
            : '';
    let wxSeen = get(weather).loadedAt;
    $: if ($weather.loadedAt && $weather.loadedAt !== wxSeen) {
        wxSeen = $weather.loadedAt;
        void afterUseful();
    }

    function setSupport(s: SupportState) {
        settings = { ...settings, support: s };
        // also when called from a reactive statement (the save statement above has already run in that pass)
        scheduleSave(voyage, settings, voyageId);
    }

    /**
     * Called after a meaningful action that completed: counts the reported run and, when due,
     * shows the card — never in the first seconds after opening, never over the guide, the import preview,
     * "Add points on map" or an update (then the next action tries again).
     */
    async function afterUseful() {
        await tick();
        if (destroyed || !SUPPORT_ON) {
            return;
        }
        const now = Date.now();
        const key = voyageKey(voyage);
        let s = accumulateNm(settings.support ?? {}, key, track?.lastReport?.time, reportedRunNm(track));
        const completed = isVoyageCompleted(track, now);
        const busy = !!help || !!pending || !!pendingVoyage || addMode || stripVisible || updPhase === 'updating';
        if (!supportCard && !busy && now - openedAt >= OPEN_DELAY_MS && promptReason(s, now, key, completed)) {
            const card = new SupportCard({ target: document.body, props: { url: SUPPORT_LINK_URL, seconds: CARD_SECONDS } });
            if (card.isShown()) {
                // counted only once it is really on screen
                supportBefore = s;
                s = markShown(s, now, key, completed);
                supportCard = card;
                card.$on('answer', (e: CustomEvent<SupportAnswer>) => answerSupport(e.detail));
            } else {
                card.$destroy();
            }
        }
        setSupport(s);
    }

    function closeSupportCard() {
        supportCard?.$destroy();
        supportCard = undefined;
    }

    function answerSupport(a: SupportAnswer) {
        closeSupportCard();
        setSupport(markAnswer(settings.support ?? {}, a, Date.now()));
    }

    function deferSupport() {
        if (!supportCard) {
            return;
        }
        closeSupportCard();
        setSupport(markDeferred(settings.support ?? {}, supportBefore));
    }

    function computeTrack(v: Voyage, p: string[]): Track | null {
        if (p.length) {
            return null;
        }
        try {
            return buildTrack(v);
        } catch (e) {
            console.error(e);
            return null;
        }
    }

    function safeCompare(v: Voyage, r: ResolvedDeviation): DeviationComparison | null {
        try {
            return compareResolved(v, r);
        } catch (e) {
            console.error(e);
            return null;
        }
    }

    function updateShip(p: ShipPosition | null, d: ShipPosition | null) {
        layers?.updateShips(p, d);
        if (p && settings.followShip) {
            layers?.panTo(p.lat, p.lon);
        }
    }

    function pickLog(p: { key: string; entry: LogRecord | ReportEntry; course: number } | null) {
        logPick = p;
        if (p) {
            layers?.bringIntoView(p.entry.lat, p.entry.lon);
        }
    }

    function toggleShipInfo() {
        settings = { ...settings, shipInfoOpen: !settings.shipInfoOpen };
    }

    function shipAt(t: Track) {
        return (time: number) => {
            try {
                return positionAt(t, time);
            } catch {
                return null;
            }
        };
    }

    function followNow() {
        if (settings.followShip && pos) {
            layers?.panTo(pos.lat, pos.lon);
        }
    }

    function computeHorizonNote(t: Track | null, _product: string, off: UtcOffset): string {
        if (!t) {
            return '';
        }
        const r = forecastRange();
        if (r && t.end > r.end) {
            return `The voyage (ETA ${fmtTimeShort(t.end, off)} ${offsetLabel(off)}) extends beyond the forecast horizon of the selected model (${fmtTimeShort(r.end, off)} ${offsetLabel(off)}). The ship can only be shown up to that time.`;
        }
        return '';
    }

    let saveTimer: ReturnType<typeof setTimeout> | undefined;
    function scheduleSave(v: Voyage, s: Settings, id: string) {
        clearTimeout(saveTimer);
        saveTimer = setTimeout(() => saveState(v, s, id), 400);
    }

    function flash(kind: 'ok' | 'err', text: string, ms = 6000) {
        message = { kind, text };
        clearTimeout(messageTimer);
        messageTimer = setTimeout(() => (message = null), ms);
    }

    function goTo(t: number) {
        const r = setTimestamp(t);
        timeNote = r.refused
            ? 'Windy did not accept this time.'
            : r.clamped
              ? `Outside the forecast range — the timeline was set to the nearest available time (${fmtTimeShort(r.time, tz)} ${tzl}).`
              : '';
        ts = getTimestamp() ?? r.time;
    }

    function wpLabel(w: WaypointTime | undefined): string {
        if (!w) {
            return '—';
        }
        return `${w.index + 1}${w.name ? ` ${w.name}` : ''}${w.kind === 'port' ? ' (port)' : ''}`;
    }

    // ---------- voyage edits (always replace the object so derived values recompute) ----------
    function touch() {
        voyage = { ...voyage };
    }

    /** Selects the clock for display and entry; stored times are not touched. */
    function setTz(off: UtcOffset) {
        voyage = { ...voyage, utcOffsetMinutes: off === null ? undefined : off };
        if (off !== null) {
            settings = { ...settings, ltOffset: off };
        }
    }

    function setVessel() {
        voyage = { ...voyage, vessel: vessel.trim() || undefined };
    }

    function setEtd(date: string | null, time: string | null) {
        const t = parseUtc(date ?? dateInput(voyage.etd, tz), time ?? timeInput(voyage.etd, tz), tz);
        if (Number.isFinite(t)) {
            voyage = { ...voyage, etd: t };
        } else {
            flash('err', 'Invalid ETD.');
        }
    }

    function setDefaultSpeed(v: string) {
        const n = Number(v);
        if (n > 0 && n < 100) {
            voyage = { ...voyage, defaultSpeedKn: n };
        } else {
            flash('err', 'Speed must be between 0 and 100 kn.');
        }
    }

    function updateWaypoint(i: number, patch: Partial<Waypoint>) {
        const wps = voyage.waypoints.slice();
        const w: Waypoint = { ...wps[i], ...patch };
        for (const k of Object.keys(w) as Array<keyof Waypoint>) {
            if (w[k] === undefined) {
                delete w[k];
            }
        }
        wps[i] = w;
        voyage = { ...voyage, waypoints: wps };
    }

    function deleteWaypoint(i: number) {
        const wps = voyage.waypoints.slice();
        wps.splice(i, 1);
        voyage = { ...voyage, waypoints: wps, nextWaypoint: null };
    }

    function insertWaypoint(i: number) {
        const wps = voyage.waypoints.slice();
        const a = wps[i];
        const b = wps[i + 1];
        let w: Waypoint;
        if (b) {
            const dLon = ((((b.lon - a.lon) % 360) + 540) % 360) - 180;
            w = { lat: (a.lat + b.lat) / 2, lon: normLon(a.lon + dLon / 2) };
        } else {
            w = { lat: a.lat, lon: normLon(a.lon + 0.5) };
        }
        wps.splice(i + 1, 0, w);
        voyage = { ...voyage, waypoints: wps, nextWaypoint: null };
    }

    function applyText(mode: 'replace' | 'append') {
        void startImport(wpText, 'text box', mode);
    }

    // ---------- reports ----------
    function addReport() {
        repError = '';
        const time = parseUtc(repDate, repTime, tz);
        if (!Number.isFinite(time)) {
            repError = 'Invalid date/time.';
            return;
        }
        const p = parseLatLon(repPos);
        if (!p.ok) {
            repError = `Position: ${p.error}`;
            return;
        }
        const speed = repSpeed === null || (repSpeed as unknown) === '' ? undefined : Number(repSpeed);
        if (speed !== undefined && !(speed > 0 && speed < 100)) {
            repError = 'Speed must be between 0 and 100 kn.';
            return;
        }
        if (time <= voyage.etd) {
            repError = 'The report must be after ETD.';
            return;
        }
        if (voyage.reports.some(r => r.time === time)) {
            repError = 'There is already a report at this time.';
            return;
        }
        voyage = {
            ...voyage,
            reports: sortReports([...voyage.reports, { time, lat: p.value.lat, lon: p.value.lon, ...(speed ? { speedKn: speed } : {}) }]),
            nextWaypoint: null,
        };
        repPos = '';
        repSpeed = null;
        flash('ok', 'Report added.');
        void afterUseful();
    }

    function prefillFromShip() {
        const t = parseUtc(repDate, repTime, tz);
        if (!track || !Number.isFinite(t)) {
            return;
        }
        repPos = formatLatLon(positionAt(track, t), 1);
    }

    function deleteReport(i: number) {
        const reports = voyage.reports.slice();
        reports.splice(i, 1);
        voyage = { ...voyage, reports, nextWaypoint: null };
    }

    function setNextWp(v: string) {
        voyage = { ...voyage, nextWaypoint: v === '' ? null : Number(v) };
    }

    // ---------- weather ----------
    function setWeatherStep(h: number) {
        settings = { ...settings, weatherStepHours: h as Settings['weatherStepHours'] };
    }

    function selectRow(d: { time: number; lat: number; lon: number }) {
        goTo(d.time);
        layers?.panTo(d.lat, d.lon);
    }

    // ---------- help ----------
    function openHelp() {
        if (help) {
            return;
        }
        deferSupport();
        help = new HelpModal({ target: document.body, props: { showAtStart: !!settings.helpAtStart } });
        help.$on('close', closeHelp);
        help.$on('support', () => {
            closeHelp();
            setTab('about');
        });
        help.$on('showAtStart', (e: CustomEvent<boolean>) => (settings = { ...settings, helpAtStart: e.detail }));
        if (!settings.helpSeen) {
            settings = { ...settings, helpSeen: true };
        }
    }

    function closeHelp() {
        help?.$destroy();
        help = undefined;
    }

    // ---------- deviation ----------
    function setTab(id: TabId) {
        tab = id;
        if (id !== 'deviation') {
            setAddMode(false);
        }
    }

    function setDeviation(d: Deviation | undefined) {
        voyage = d ? { ...voyage, deviation: d } : discardDeviation(voyage);
    }

    function setAddMode(on: boolean) {
        addMode = on && !!voyage.deviation;
        if (addMode) {
            captureMapClicks(onMapClick);
        } else {
            stopCapture();
            moveIndex = -1;
        }
    }

    function onMapClick(p: { lat: number; lon: number }) {
        const d = voyage.deviation;
        if (!d) {
            return;
        }
        const pts = d.points.slice();
        const pt = { lat: p.lat, lon: normLon(p.lon) };
        if (moveIndex >= 0 && moveIndex < pts.length) {
            pts[moveIndex] = { ...pts[moveIndex], ...pt };
            moveIndex = -1;
        } else {
            const at = selectedPoint >= 0 && selectedPoint < pts.length ? selectedPoint + 1 : pts.length;
            pts.splice(at, 0, pt);
            if (selectedPoint >= 0) {
                selectedPoint = at;
            }
        }
        setDeviation({ ...d, points: pts });
    }

    function onDragPoint(i: number, lat: number, lon: number) {
        const d = voyage.deviation;
        if (!d || !d.points[i]) {
            return;
        }
        const pts = d.points.slice();
        pts[i] = { ...pts[i], lat, lon };
        setDeviation({ ...d, points: pts });
    }

    function fitDeviation() {
        if (!devR) {
            return;
        }
        const pts = [devR.departure, ...devR.voyage.waypoints.slice(0, devR.rejoinIndex + 1), ...voyage.waypoints.slice(devR.departure.next, devR.rejoin + 1)];
        layers?.fitPoints(pts);
    }

    function applyDev() {
        const r = applyDeviation(voyage);
        if (!r.ok) {
            flash('err', r.error, 10000);
            return;
        }
        setAddMode(false);
        undoVoyage = r.previous;
        voyage = r.voyage;
        selectedPoint = -1;
        flash('ok', 'The deviation is now the plan. "Undo apply" (Deviation tab) restores the previous plan.', 10000);
        void afterUseful();
    }

    function undoApply() {
        if (!undoVoyage) {
            return;
        }
        voyage = undoVoyage;
        undoVoyage = null;
        flash('ok', 'Previous plan and deviation restored.');
    }

    function discardDev() {
        if (!confirm('Discard the deviation? Its points will be lost (export it first if you need it).')) {
            return;
        }
        setAddMode(false);
        selectedPoint = -1;
        voyage = discardDeviation(voyage);
    }

    function exportDeviation(format: 'rtz' | 'gpx' | 'csv' | 'json') {
        const ev = deviationExportVoyage(voyage);
        if (!ev) {
            flash('err', 'The deviation is not complete.');
            return;
        }
        const base = (ev.name || 'deviation').replace(/[^\w.-]+/g, '_').slice(0, 80);
        if (format === 'rtz') {
            downloadText(`${base}.rtz`, toRtz(ev), 'application/xml');
        } else if (format === 'gpx') {
            downloadText(`${base}.gpx`, toGpx(ev), 'application/gpx+xml');
        } else if (format === 'csv') {
            const t = computeTrack(ev, voyageProblems(ev));
            downloadText(`${base}.csv`, toCsv(ev, t ? t.waypoints.map((w, i) => (i === 0 ? w.etd : w.eta)) : undefined, tz), 'text/csv');
        } else {
            downloadText(`${base}.voyage.json`, JSON.stringify(toExchange(ev), null, 2));
        }
        void afterUseful();
    }

    // ---------- forecast for the report (one button) ----------
    let field: WeatherField | null = null;
    let fieldLoading: { done: number; total: number } | null = null;
    let fieldCancelled = false;

    /** Estimated end of the forecast before loading: the selected model's calendar (the report then uses the data). */
    function estimatedHorizon(): number {
        return forecastRange()?.end ?? Date.now() + 10 * 86400000;
    }

    /** The square the weather pictures show: the deviation inside the forecast, plus the chosen margin. */
    const pictureSquare = (r: ResolvedDeviation, until: number, a: AreaMargin) => squareExtent(deviationExtent(r, until, 0), AREA_MARGIN[a]);
    $: fieldInfo = devR
        ? (() => {
              const out = {} as Record<AreaMargin, { normal: number; fine: number; normalNm: number; fineNm: number; autoFine: boolean }>;
              for (const a of ['normal', 'wide'] as const) {
                  const sq = pictureSquare(devR, estimatedHorizon(), a);
                  const n = chooseSquareGrid(sq, 'normal');
                  const f = chooseSquareGrid(sq, 'fine');
                  out[a] = { normal: n.grid.nx * n.grid.ny, fine: f.grid.nx * f.grid.ny, normalNm: Math.round(n.spacingNm), fineNm: Math.round(f.spacingNm), autoFine: n.autoFine };
              }
              return out;
          })()
        : null;

    const fmtDur = (s: number) => (s < 90 ? `${Math.max(5, Math.ceil(s / 5) * 5)} s` : `${Math.ceil(s / 60)} min`);

    async function makeReport(o: { reason: string; stepHours: number; fuelTPerDay?: number; preparedBy?: string; layers: FrameLayer[]; detail: FieldDetail; area: AreaMargin; frameSteps: number; perPage: PerPage }) {
        if (!devR || fieldLoading) {
            return;
        }
        if (!o.reason.trim() && !confirm('Reason for deviation is empty — it is the first thing the reader sees. Continue?')) {
            return;
        }
        // Open the window now, inside the click, so pop-up blockers allow it
        const w = window.open('', '_blank');
        if (w) {
            w.document.write('<p style="font:14px sans-serif">Preparing the deviation report… (keep this tab open)</p>');
        }
        const base = { stepHours: o.stepHours, reason: o.reason, preparedBy: o.preparedBy, fuelTPerDay: o.fuelTPerDay, tz };
        const notes: string[] = [];
        const wx = get(weather);
        let weatherOpt = wx.loadedAt ? { windModel: wx.windModel, waveModel: wx.waveModel, loadedAt: wx.loadedAt, plan: wx.plan as WxPoint[], dev: wx.dev as WxPoint[] } : undefined;
        let useField: WeatherField | null = null;
        const data = reportData(voyage, { ...base, generatedAt: Date.now() });
        if (typeof data !== 'string') {
            const H0 = estimatedHorizon();
            const start = forecastRange()?.start ?? Date.now() - 12 * HOUR;
            const inRange = (t: number) => t >= start && t <= H0;
            const rows = data.rows.filter(r => inRange(r.time));
            const square = pictureSquare(devR, H0, o.area);
            const choice = o.layers.length ? chooseSquareGrid(square, o.detail) : null;
            const windM = windModelFor(product || selectedProduct());
            const waveM = waveModelFor(windM);
            const lastT = rows.length ? rows[rows.length - 1].time : Date.now();
            const req = {
                windModel: windM,
                waveModel: waveM,
                days: Math.min(16, Math.max(1, Math.ceil((Math.max(lastT, H0) - Date.now()) / 86400000) + 1)),
                plan: rows.map(r => ({ time: r.time, lat: r.plan.lat, lon: r.plan.lon })),
                dev: rows.map(r => ({ time: r.time, lat: r.dev.lat, lon: r.dev.lon })),
                grid: choice?.grid,
            };
            const n = countRequests(req);
            const end = Math.max(devCmp?.plan.etaRejoin ?? 0, devCmp?.dev.etaRejoin ?? 0);
            const lines = [
                `Ship positions: ${n.points} forecast requests (both ships, every ${o.stepHours} h${end > H0 ? `, until the forecast ends ${fmtTimeShort(H0, tz)} ${tzl}` : ''}).`,
                choice
                    ? `Weather field: ${n.field} requests (${choice.grid.nx} × ${choice.grid.ny} points, about ${Math.round(choice.spacingNm)} NM apart${choice.autoFine ? '; Fine chosen because Normal would be coarser than 120 NM' : ''}).`
                    : 'No weather pictures (Wind / Waves not ticked).',
                choice?.coarse ? `The grid is coarse (${Math.round(choice.spacingNm)} NM): weather systems smaller than that will not show in the pictures.` : '',
                end > H0 ? 'The deviation continues after the end of the forecast: that part gets positions only.' : '',
                `Total ${n.total} requests, about ${fmtDur(n.total * 0.6)}. Positions loaded before are reused.`,
            ].filter(Boolean);
            const go = n.total === 0 || confirm(`Load the forecast for the deviation report?\n\n${lines.join('\n')}\n\nOK = load, then make the report. Cancel = make the report with what is already loaded.`);
            if (choice?.coarse) {
                notes.push(`Weather grid about ${Math.round(choice.spacingNm)} NM: smaller weather systems are not resolved.`);
            }
            if (go) {
                setAddMode(false);
                fieldCancelled = false;
                fieldLoading = { done: 0, total: req.plan.length + req.dev.length + (req.grid ? req.grid.nx * req.grid.ny : 0) };
                try {
                    const res = await loadReportForecast(req, (done, total) => (fieldLoading = { done, total }), () => fieldCancelled);
                    weatherOpt = { windModel: windM, waveModel: waveM, loadedAt: res.loadedAt, plan: res.plan, dev: res.dev };
                    if (res.field) {
                        field = { ...res.field, extent: square };
                    }
                    if (res.cancelled) {
                        notes.push('Loading the forecast was cancelled: the report uses what had been loaded.');
                    }
                    if (res.failed) {
                        notes.push(`${res.failed} forecast requests failed.`);
                    }
                } catch (e) {
                    console.error(e);
                    notes.push(`Loading the forecast failed: ${(e as Error).message}`);
                } finally {
                    fieldLoading = null;
                }
            }
            const same = (x: WeatherField) => choice && JSON.stringify(x.grid) === JSON.stringify(choice.grid) && JSON.stringify(x.extent) === JSON.stringify(square);
            useField = field && (same(field) || !choice) ? field : null;
        }
        const html = buildDeviationReport(voyage, {
            ...base,
            generatedAt: Date.now(),
            weather: weatherOpt,
            field: useField ?? undefined,
            frameLayers: useField ? o.layers : [],
            frameSteps: o.frameSteps,
            perPage: o.perPage,
            forecastUntil: forecastHorizonSeen() || undefined,
            loadNote: notes.join(' ') || undefined,
        });
        if (!w || w.closed) {
            downloadText(`${fileBase()}_deviation_report.html`, html, 'text/html');
            flash('ok', 'The browser blocked the new window (or it was closed) — the report was saved as an HTML file. Open it and print to PDF.', 12000);
            void afterUseful();
            return;
        }
        w.document.open();
        w.document.write(html);
        w.document.close();
        void afterUseful();
        setTimeout(() => {
            try {
                w.focus();
                w.print();
            } catch {
                /* the user can print from the window */
            }
        }, 800);
    }

    // ---------- import / export ----------
    /**
     * A whole voyage from a file, the clipboard or a link: loaded at once into an empty voyage; over a
     * voyage with content the card asks New voyage / Amend this voyage / Append to route / Cancel.
     * `after` runs when it was used. `part`: the marker of one of several QR codes — part 1 is a whole
     * voyage (the flash then asks for part 2); a part that begins with a junction gets the part card
     * (Append to route only where it continues this route).
     */
    function offerVoyage(v: Voyage, source: string, after?: () => void, part?: PartMarker) {
        if (part?.junction) {
            pending = null;
            pendingVoyage = { voyage: v, source, after, part };
            layers?.previewRoute(v.waypoints);
            return;
        }
        if (!hasContent(voyage)) {
            loadVoyage(v, source, 'new', nextPartTail(part));
            after?.();
            return;
        }
        pending = null;
        pendingVoyage = { voyage: v, source, after, part };
        layers?.previewRoute(v.waypoints);
    }

    function chooseVoyage(choice: ImportChoice | 'append' | 'cancel') {
        const p = pendingVoyage;
        pendingVoyage = null;
        layers?.clearPreview();
        if (!p) {
            return;
        }
        if (choice === 'cancel') {
            if (voyage.waypoints.length) {
                layers?.fit(voyage);
            }
            return;
        }
        if (p.part?.junction) {
            if (choice === 'append' && junctionMatches(voyage, p.voyage)) {
                voyage = appendPart(voyage, p.voyage);
                selectedPoint = -1;
                layers?.fit(voyage);
                flash('ok', partAppendedText(p.part, voyage.waypoints.length), 10000);
                tab = 'route';
                phone?.setOpen(false);
                p.after?.();
            } else if (voyage.waypoints.length) {
                layers?.fit(voyage);
            }
            return;
        }
        const tail = nextPartTail(p.part);
        if (choice === 'new' || choice === 'amend') {
            loadVoyage(p.voyage, p.source, choice, tail);
        } else {
            appendWaypoints(p.voyage.waypoints, p.source, 'voyage', tail);
        }
        p.after?.();
    }

    function appendWaypoints(wps: Waypoint[], source: string, format: string, tail = '') {
        const r = appendRoute(voyage, wps);
        voyage = r.voyage;
        selectedPoint = -1;
        layers?.fit(voyage);
        flash('ok', `${r.added} waypoints appended from ${source} (${format})${tail || '.'}`, tail ? 10000 : 6000);
        tab = 'route';
        phone?.setOpen(false);
    }

    /** A whole voyage: New voyage (new log id) or Amend this voyage (its content, the reports of both, the same log id). */
    function loadVoyage(incoming: Voyage, source: string, choice: ImportChoice, tail = '') {
        const v = choice === 'amend' ? amendVoyage(voyage, incoming) : incoming;
        voyage = v;
        voyageId = logIdAfter(choice, voyageId, () => newVoyageId());
        vessel = v.vessel ?? '';
        undoVoyage = null;
        selectedPoint = -1;
        layers?.fit(v);
        flash('ok', `${choice === 'amend' ? 'Voyage amended' : 'New voyage'} from ${source}: ${v.waypoints.length} waypoints, ${v.reports.length} reports${tail || '.'}`, tail ? 10000 : 6000);
        tab = 'route';
        // phone: show the voyage on the map (the drawer slides away; the 🚢 tab brings it back)
        phone?.setOpen(false);
    }

    function clearImportInputs() {
        pasteFallback = false;
        pasteText = '';
        wpText = '';
    }

    /** Every import (file, drop, clipboard, text box) goes through the core pipeline and the preview. */
    async function startImport(input: Uint8Array | string, source: string, mode: 'replace' | 'append' = 'replace', note = '') {
        let outcome: ImportOutcome;
        try {
            outcome = await importRoute(input, source);
        } catch (e) {
            console.error(e);
            flash('err', `Import failed: ${(e as Error).message}`, 12000);
            return;
        }
        if (!outcome.ok) {
            flash('err', `${source}: ${outcome.error ?? 'nothing recognised.'}`, 15000);
            return;
        }
        if (outcome.voyage) {
            offerVoyage(outcome.voyage, source, clearImportInputs);
            return;
        }
        if (outcome.linkToken) {
            const r = await decodeVoyageToken(outcome.linkToken);
            if (!r.ok) {
                flash('err', r.errors.join(' '), 12000);
                return;
            }
            offerVoyage(r.voyage, source, clearImportInputs, r.part);
            return;
        }
        if (note) {
            outcome.notes.unshift(note);
        }
        layers?.clearPreview();
        pendingVoyage = null;
        pending = { outcome, source, mode };
    }

    function cancelImport() {
        pending = null;
        layers?.clearPreview();
        if (voyage.waypoints.length) {
            layers?.fit(voyage);
        }
    }

    function applyImport(d: { mode: ImportChoice | 'append'; waypoints: Waypoint[]; etd?: number; name?: string }) {
        if (!pending) {
            return;
        }
        const { source, outcome } = pending;
        const mode = d.mode;
        let count = d.waypoints.length;
        const wasEmpty = !hasContent(voyage);
        if (mode === 'append') {
            const r = appendRoute(voyage, d.waypoints);
            voyage = r.voyage;
            count = r.added;
        } else if (mode === 'new') {
            voyage = newVoyageFromRoute(voyage, d);
            voyageId = newVoyageId();
            vessel = voyage.vessel ?? '';
            undoVoyage = null;
        } else {
            voyage = amendRoute(voyage, d);
            if (wasEmpty) {
                voyageId = newVoyageId(); // loaded into an empty voyage: a new voyage in the log
            }
        }
        selectedPoint = -1;
        pending = null;
        layers?.clearPreview();
        layers?.fit(voyage);
        if (source === 'text box' || source === 'pasted text') {
            clearImportInputs();
        }
        const what = mode === 'append' ? `${count} waypoints appended` : mode === 'new' ? `New voyage: ${count} waypoints` : wasEmpty ? `${count} waypoints imported` : `Voyage amended: ${count} waypoints`;
        flash('ok', `${what} from ${source} (${outcome.format}).`);
        tab = 'route';
        phone?.setOpen(false);
    }

    async function pasteVoyage() {
        let text: string;
        try {
            text = await navigator.clipboard.readText();
        } catch {
            pasteFallback = true;
            return;
        }
        await startImport(text, 'clipboard');
    }

    async function importFile(file: File, count: number) {
        if (file.size > 20_000_000) {
            flash('err', 'File too large.');
            return;
        }
        const bytes = new Uint8Array(await file.arrayBuffer());
        await startImport(bytes, file.name, 'replace', count > 1 ? `${count} files were selected; only the first, ${file.name}, is imported.` : '');
    }

    async function onFile(e: Event) {
        const input = e.currentTarget as HTMLInputElement;
        const files = input.files ? Array.from(input.files) : [];
        input.value = '';
        if (files.length) {
            await importFile(files[0], files.length);
        }
    }

    async function onDrop(e: DragEvent) {
        dragOver = false;
        const files = e.dataTransfer?.files ? Array.from(e.dataTransfer.files) : [];
        if (files.length) {
            await importFile(files[0], files.length);
            return;
        }
        const text = e.dataTransfer?.getData('text/plain') ?? '';
        if (text.trim()) {
            await startImport(text, 'dropped text');
        }
    }

    const fileBase = () => (voyage.name || 'voyage').replace(/[^\w.-]+/g, '_').slice(0, 60);

    function exportJson() {
        downloadText(`${fileBase()}.voyage.json`, JSON.stringify(toExchange(voyage), null, 2));
        void afterUseful();
    }

    async function copyJson() {
        const ok = await copyText(JSON.stringify(toExchange(voyage), null, 2));
        flash(ok ? 'ok' : 'err', ok ? 'Voyage JSON copied.' : 'Copy failed.');
    }

    function exportRoute(kind: 'rtz' | 'gpx') {
        if (kind === 'rtz') {
            downloadText(`${fileBase()}.rtz`, toRtz(voyage), 'application/xml');
        } else {
            downloadText(`${fileBase()}.gpx`, toGpx(voyage), 'application/gpx+xml');
        }
        void afterUseful();
    }

    async function copyCsv() {
        const ok = await copyText(toCsv(voyage, track ? track.waypoints.map((w, i) => (i === 0 ? w.etd : w.eta)) : undefined, tz));
        flash(ok ? 'ok' : 'err', ok ? 'Route copied as CSV.' : 'Copy failed.');
        if (ok) {
            void afterUseful();
        }
    }

    async function copyLink() {
        let token = await encodeVoyageToken(voyage, true);
        linkNote = '';
        if (voyage.deviation && LINK_BASE.length + token.length > MAX_LINK_LENGTH) {
            token = await encodeVoyageToken(discardDeviation(voyage), true);
            linkNote = 'The deviation made the link too long and was left out — share the voyage JSON to include it.';
        }
        const url = LINK_BASE + token;
        const ok = await copyText(url);
        linkInfo = `${linkNote ? `${linkNote} ` : ''}${ok ? 'Copied' : 'Copy failed'}: ${url.length} characters.${url.length > 7500 ? ' Too long: windy.com rejects request paths over about 8,100 characters (HTTP 414) — use the JSON file instead.' : ''} Opens the voyage in this plugin where it is installed.`;
    }

    function newVoyage() {
        if ((voyage.waypoints.length || voyage.reports.length) && !confirm('Start a new voyage? The current voyage will be cleared (export it first if you need it).')) {
            return;
        }
        setAddMode(false);
        undoVoyage = null;
        voyage = emptyVoyage();
        voyageId = newVoyageId(); // a new voyage: its own entries in the voyage log
        vessel = '';
        wpText = '';
        textOpen = true;
        tab = 'route';
    }

    /**
     * A voyage link opened in the address bar (windy.com/plugin/<router path>/<token>): offered as an
     * import — asks before replacing a voyage, as every import. Opening the same link again (a reload
     * keeps it in the address bar) asks nothing when that voyage is already loaded, and once declined
     * or loaded it is not offered again by reloads (File → Paste voyage loads it again).
     */
    async function handleLinkToken(token: string) {
        if (!token) {
            return;
        }
        const r = await decodeVoyageToken(token);
        if (!r.ok) {
            flash('err', `Voyage link: ${r.errors.join(' ')}`, 12000);
            return;
        }
        if (destroyed || encodeVoyageTokenPlain(r.voyage) === encodeVoyageTokenPlain(voyage)) {
            return;
        }
        if (token === settings.lastLinkToken) {
            flash('ok', 'Voyage link already used · File → Paste voyage to load it again', 10000);
            return;
        }
        settings = { ...settings, lastLinkToken: token };
        offerVoyage(r.voyage, 'the link', undefined, r.part);
    }

    /** Called by Windy when the plugin opens; `params.v` is the voyage token from the router path, if any. */
    export const onopen = (params: unknown) => {
        const v = params && typeof params === 'object' ? (params as Record<string, unknown>).v : undefined;
        if (typeof v === 'string' && v.length > 1) {
            void handleLinkToken(v);
        }
        usagePing();
    };

    onMount(() => {
        phone = attachPhoneLayout(contentEl, `${STORAGE_KEY}:drawer`, voyage.waypoints.length < 2, {
            step: (sign, hours) => goTo(ts + sign * hours * HOUR),
            now: () => goTo(Date.now()),
        });
        if (typeof ResizeObserver === 'function') {
            narrowObs = new ResizeObserver(() => (narrow = contentEl.clientWidth > 0 && contentEl.clientWidth < NARROW_PX));
            narrowObs.observe(contentEl);
        }
        layers = new VoyageLayers();
        layers.setHandlers({ onDragPoint, onClickPoint: i => (selectedPoint = selectedPoint === i ? -1 : i) });
        shipInfo = new ShipInfo(layers);
        logRecorder = new LogRecorder();
        ts = getTimestamp() ?? Date.now();
        product = selectedProduct() ?? '';
        unsubscribers.push(
            onTimestamp(t => {
                ts = t;
                logPick = null;
            }),
        );
        unsubscribers.push(onProduct(p => (product = p)));
        if (voyage.waypoints.length) {
            layers.fit(voyage);
        }
        if (helpAtStart) {
            openHelp();
        }
        afterAppUpdate();
        if (IS_RELEASE) {
            void runCheck(false);
        }
        // usage count: one check on open, then on any action in the pane (one delegated listener)
        if (USAGE_ON) {
            contentEl.addEventListener('click', usagePing, true);
            contentEl.addEventListener('change', usagePing, true);
            usagePing();
        }
    });

    onDestroy(() => {
        destroyed = true;
        contentEl?.removeEventListener('click', usagePing, true);
        contentEl?.removeEventListener('change', usagePing, true);
        clearTimeout(checkTimer);
        closeHelp();
        closeSupportCard();
        stopCapture();
        cancelWeather();
        unsubscribers.forEach(u => u());
        clearTimeout(messageTimer);
        clearTimeout(saveTimer);
        if (!closingForUpdate) {
            saveState(voyage, settings, voyageId);
        }
        shipInfo?.destroy();
        shipInfo = undefined;
        logRecorder?.destroy();
        logRecorder = undefined;
        layers?.destroy();
        layers = undefined;
        narrowObs?.disconnect();
        phone?.destroy();
        phone = null;
    });
</script>

<style lang="less">
    .vt {
        font-size: 13px;
        padding-bottom: 40px;
        input,
        select,
        textarea {
            font-size: 12px;
            padding: 3px 5px;
            background: rgba(0, 0, 0, 0.35);
            color: #fff;
            border: 1px solid rgba(255, 255, 255, 0.22);
            border-radius: 3px;
            box-sizing: border-box;
        }
        textarea {
            width: 100%;
            font-family: monospace;
        }
        code {
            font-size: 11px;
            opacity: 0.9;
        }
    }
    .vt__status {
        background: rgba(0, 0, 0, 0.3);
        border-radius: 4px;
        padding: 6px 8px;
        margin-bottom: 8px;
        line-height: 1.45;
        font-size: 12px;
    }
    .vt__statusline {
        display: flex;
        justify-content: space-between;
        align-items: center;
    }
    .tag {
        font-size: 11px;
        padding: 0 6px;
        border-radius: 8px;
        background: rgba(255, 255, 255, 0.15);
    }
    .tag--under-way {
        background: #2e7d32;
    }
    .tag--in-port {
        background: #c62828;
    }
    .tag--arrived {
        background: #1565c0;
    }
    .vt__timeline {
        display: flex;
        flex-wrap: wrap;
        gap: 3px;
        margin-top: 6px;
    }
    .vt__sep {
        width: 6px;
    }
    .vt__b {
        font-size: 11px;
        padding: 2px 6px;
        border: 0;
        border-radius: 3px;
        background: rgba(255, 255, 255, 0.15);
        color: inherit;
        cursor: pointer;
        &:hover {
            background: rgba(255, 255, 255, 0.28);
        }
        &:disabled {
            opacity: 0.4;
            cursor: default;
        }
    }
    .vt__follow {
        display: inline-flex;
        gap: 4px;
        align-items: center;
        margin-top: 5px;
    }
    .vt__tabs {
        display: flex;
        gap: 2px;
        margin-bottom: 8px;
        border-bottom: 1px solid rgba(255, 255, 255, 0.2);
    }
    .vt__tab {
        flex: 1 1 auto;
        min-width: 0;
        padding: 5px 2px;
        white-space: nowrap;
        background: none;
        border: 0;
        color: inherit;
        opacity: 0.7;
        cursor: pointer;
        font-size: 13px;
        &.active {
            opacity: 1;
            border-bottom: 2px solid #ffb02e;
            font-weight: bold;
        }
    }
    .vt__grid {
        display: grid;
        grid-template-columns: 1fr 1fr;
        gap: 6px 8px;
        margin-bottom: 8px;
        label {
            display: flex;
            flex-direction: column;
            font-size: 11px;
            opacity: 0.95;
            gap: 2px;
        }
        .wide {
            grid-column: span 2;
        }
    }
    .vt__row {
        display: flex;
        gap: 6px;
        flex-wrap: wrap;
        align-items: center;
        margin: 6px 0;
    }
    .vt__block {
        display: flex;
        flex-direction: column;
        gap: 3px;
        margin: 8px 0;
        font-size: 12px;
    }
    .vt__summary {
        font-size: 12px;
        margin: 4px 0 8px;
        padding: 4px 6px;
        background: rgba(255, 255, 255, 0.07);
        border-radius: 3px;
    }
    .vt__details {
        margin: 6px 0;
        summary {
            cursor: pointer;
            font-size: 12px;
            margin-bottom: 4px;
        }
    }
    .vt__hint,
    .vt__muted {
        font-size: 11px;
        opacity: 0.75;
        margin: 4px 0;
    }
    .vt__note {
        color: #ffd36b;
        font-size: 11px;
        margin: 3px 0;
    }
    .vt__err {
        color: #ff8a80;
        font-size: 11px;
        margin: 2px 0;
    }
    .vt__msg {
        padding: 5px 8px;
        border-radius: 3px;
        margin-bottom: 8px;
        font-size: 12px;
    }
    .vt__msg--ok {
        background: rgba(46, 125, 50, 0.6);
    }
    .vt__msg--err {
        background: rgba(198, 40, 40, 0.6);
    }
    .vt__table {
        width: 100%;
        border-collapse: collapse;
        font-size: 11px;
        margin: 6px 0;
        th,
        td {
            text-align: left;
            padding: 3px 4px;
            border-bottom: 1px solid rgba(255, 255, 255, 0.12);
        }
    }
    .vt__section {
        margin-bottom: 12px;
    }
    .vt__h {
        font-weight: bold;
        margin-bottom: 4px;
    }
    .vt__file {
        position: relative;
        overflow: hidden;
        input {
            position: absolute;
            inset: 0;
            opacity: 0;
            cursor: pointer;
        }
    }
    .vt--drop {
        outline: 2px dashed #ffb02e;
        outline-offset: -4px;
    }
    .vt__maprow {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 4px 12px;
        margin-top: 4px;
        select {
            margin-left: 4px;
        }
    }
    .vt__tzrow {
        display: flex;
        flex-wrap: wrap;
        justify-content: space-between;
        align-items: center;
        gap: 4px;
        margin-top: 5px;
        .vt__follow {
            margin-top: 0;
        }
    }
    .vt__tzsel {
        display: inline-flex;
        align-items: center;
        gap: 3px;
        font-size: 11px;
        select {
            font-size: 11px;
            padding: 1px 3px;
        }
    }
    .vt__b--on {
        background: #ffb02e !important;
        color: #000 !important;
    }
    .vt__tz {
        font-size: 11px;
        opacity: 0.8;
    }
    .vt__support {
        margin-top: 14px;
        padding-top: 8px;
        border-top: 1px solid rgba(255, 255, 255, 0.15);
        display: flex;
        flex-direction: column;
        align-items: flex-start;
        gap: 3px;
    }
    .vt__qr {
        display: block;
        margin-top: 4px;
    }
    .vt__supstate {
        margin-top: 4px;
        font-size: 11px;
        opacity: 0.7;
    }
    .vt__link {
        color: #ffb02e;
        font-size: 12px;
    }
    .vt__abouthead {
        font-size: 16px;
        font-weight: bold;
    }
    .vt__p {
        margin: 0 0 6px;
        line-height: 1.4;
    }
    .vt__ul {
        margin: 0 0 10px;
        padding-left: 18px;
        list-style: disc;
        li {
            margin: 2px 0;
            line-height: 1.35;
        }
    }
    .vt__guide {
        display: block;
        width: 100%;
        /* Windy's .button has a 0.5em side margin: with width 100% the button stuck out of the pane */
        margin: 6px 0;
        font-weight: bold;
    }
    .vt__news {
        margin-top: 10px;
        font-size: 12px;
    }
    .vt__tab--dev {
        color: #ff4fd8;
    }
    .vt__devline {
        margin-top: 2px;
    }
    .vt__d {
        background: #ff4fd8;
        color: #000;
        font-weight: bold;
        padding: 0 3px;
        border-radius: 2px;
    }
    .vt__about {
        margin-top: 16px;
    }
    .vt__updrow {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 4px 8px;
        font-size: 11px;
        margin: 2px 0 4px;
        > span {
            opacity: 0.75;
        }
    }
    .vt__b--upd {
        background: #ffb02e;
        color: #000;
        font-weight: bold;
        &:hover {
            background: #ffc35c;
        }
    }
    .vt__linkbtn {
        padding: 0;
        border: 0;
        background: none;
        color: #ffb02e;
        font-size: 11px;
        text-decoration: underline;
        cursor: pointer;
        &:disabled {
            opacity: 0.8;
            cursor: default;
            text-decoration: none;
        }
    }
    .mono {
        font-family: monospace;
    }
    .nowrap {
        white-space: nowrap;
    }

    .vt__chan {
        margin-left: 6px;
        padding: 0 5px;
        border-radius: 3px;
        background: #ff4fd8;
        color: #000;
        font-weight: bold;
        font-size: 10px;
        letter-spacing: 0.5px;
    }

    /* ---------- phone drawer header (windy/phoneLayout.ts) ---------- */
    .vt__mbar {
        position: sticky;
        top: 0;
        z-index: 5;
        display: flex;
        align-items: center;
        gap: 6px;
        margin: 0 -10px 8px;
        padding: 6px 6px 6px 12px;
        background: #2f2f2f;
        border-bottom: 1px solid rgba(255, 255, 255, 0.12);
    }
    .vt__mtitle {
        flex: 1 1 auto;
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        font-size: 15px;
        font-weight: bold;
    }
    .vt__mbtn {
        flex: 0 0 auto;
        width: 44px;
        height: 40px;
        border: 0;
        border-radius: 6px;
        background: rgba(255, 255, 255, 0.12);
        color: inherit;
        font-size: 20px;
        cursor: pointer;
    }

    /* ---------- narrow pane (phone drawer, phone bottom sheet): < 420 px ---------- */
    .vt--narrow {
        .vt__grid {
            grid-template-columns: 1fr;
            .wide {
                grid-column: auto;
            }
        }
        /* seven tabs in one row */
        .vt__tab {
            padding: 6px 1px;
            font-size: 12px;
        }
        .vt__table {
            td.nowrap {
                white-space: normal;
            }
        }
        .vt__statusline {
            flex-wrap: wrap;
            gap: 2px 6px;
        }
    }

    /* ---------- phone: touch targets ≥ 40 px, 16 px fields (no zoom on focus in iOS Safari) ---------- */
    .vt--phone {
        :global(button),
        :global(.button),
        :global(select) {
            min-height: 40px;
        }
        :global(.button) {
            display: inline-flex;
            align-items: center;
            justify-content: center;
        }
        :global(input:not([type='checkbox']):not([type='radio']):not([type='file'])),
        :global(select),
        :global(textarea) {
            font-size: 16px !important;
            min-height: 40px;
        }
        :global(input[type='checkbox']),
        :global(input[type='radio']) {
            width: 22px;
            height: 22px;
        }
        .vt__b {
            min-width: 40px;
            font-size: 13px;
        }
        .vt__tab {
            min-height: 40px;
            font-size: 14px;
        }
        /* seven tabs in one row of the phone drawer */
        &.vt--narrow .vt__tab {
            font-size: 13px;
        }
        .vt__follow {
            min-height: 40px;
            font-size: 13px;
        }
        .vt__timeline {
            gap: 5px;
        }
    }
</style>
