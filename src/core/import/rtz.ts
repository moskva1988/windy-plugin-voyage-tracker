/**
 * RTZ route exchange format, IEC 61174:2015 Annex S / IEC PAS 61174-1:2021 (schema versions
 * 1.0, 1.1 — STM Validation project — and 1.2; namespaces http://www.cirm.org/RTZ/1/0, /1/1, /1/2).
 *
 * What is read:
 *  - routeInfo@routeName → route name
 *  - waypoint@name, position@lat/@lon (decimal degrees)
 *  - leg@geometryType "Loxodrome" | "Orthodrome". PAS 61174-1 §4.1: "Each waypoint, except the
 *    first, contains information related to the leg from the previous waypoint", so the leg of
 *    waypoint i becomes the leg type of waypoint i-1 here (this plugin stores the leg FROM a
 *    waypoint). A missing geometryType falls back to defaultWaypoint/leg (§4.5.5).
 *  - schedules: the first schedule with a <manual> part, else the first with a <calculated>
 *    part. ETD = etd of the first waypoint's scheduleElement; leg speed = scheduleElement@speed
 *    (of the leg arriving at that waypoint); stay = scheduleElement@stay (xs:duration). When the
 *    chosen schedule has ETAs but no speeds, leg speeds are derived from distance / time.
 *  - leg@speedMin / @speedMax are limits, not the planned speed: not used.
 * Everything else (XTD, safety contour, radius, UKC, extensions) is ignored.
 */
import type { LegType } from '../geo';
import type { Waypoint } from '../voyage';
import { legDistanceNm } from './sanity';
import type { ImportOutcome, SkippedLine } from './types';
import { attr, child, children, namespaceOf } from './xml';
import type { XmlElement } from './xml';

const num = (s: string | undefined) => (s === undefined || s.trim() === '' ? NaN : Number(s.trim()));

function legType(geo: string | undefined): LegType | undefined {
    if (!geo) {
        return undefined;
    }
    return /^ortho/i.test(geo) ? 'GC' : /^loxo/i.test(geo) ? 'RL' : undefined;
}

/** xs:duration (PnDTnHnMnS) → hours */
export function durationHours(s: string | undefined): number {
    if (!s) {
        return NaN;
    }
    const m = /^P(?:(\d+(?:\.\d+)?)D)?(?:T(?:(\d+(?:\.\d+)?)H)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)S)?)?$/.exec(s.trim());
    if (!m || s.trim() === 'P' || s.trim() === 'PT') {
        return NaN;
    }
    return Number(m[1] ?? 0) * 24 + Number(m[2] ?? 0) + Number(m[3] ?? 0) / 60 + Number(m[4] ?? 0) / 3600;
}

function parseIsoTime(s: string | undefined): number {
    if (!s) {
        return NaN;
    }
    const t = s.trim();
    // xs:dateTime without a zone is local time of unknown zone; RTZ files in practice use Z
    return /(Z|[+-]\d{2}:?\d{2})$/.test(t) ? Date.parse(t) : Date.parse(`${t}Z`);
}

export function isRtz(root: XmlElement): boolean {
    return root.name.toLowerCase() === 'route' && (/cirm\.org\/RTZ/i.test(namespaceOf(root)) || !!child(root, 'waypoints'));
}

export function parseRtzTree(root: XmlElement): ImportOutcome {
    const ns = namespaceOf(root);
    const nsVer = /RTZ\/(\d+)\/(\d+)/i.exec(ns);
    const version = attr(root, 'version') ?? (nsVer ? `${nsVer[1]}.${nsVer[2]}` : '');
    const format = `RTZ${version ? ` ${version}` : ''}`;
    const skipped: SkippedLine[] = [];
    const notes: string[] = [];
    const info = child(root, 'routeInfo');
    const name = info ? attr(info, 'routeName')?.trim() : undefined;
    const wpsEl = child(root, 'waypoints');
    if (!wpsEl) {
        return {
            ok: false,
            format,
            basis: 'spec',
            routes: [],
            notes,
            skipped,
            error: 'This RTZ file has no <waypoints> element. Export the route again from the ECDIS.',
        };
    }
    const defLeg = child(child(wpsEl, 'defaultWaypoint') ?? wpsEl, 'leg');
    const defaultGeo = child(wpsEl, 'defaultWaypoint') && defLeg ? legType(attr(defLeg, 'geometryType')) : undefined;
    const waypoints: Waypoint[] = [];
    const ids: string[] = [];
    const arriving: Array<LegType | undefined> = [];
    children(wpsEl, 'waypoint').forEach((e, i) => {
        const pos = child(e, 'position');
        const lat = num(pos ? attr(pos, 'lat') : undefined);
        const lon = num(pos ? attr(pos, 'lon') : undefined);
        if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) {
            skipped.push({ line: i + 1, text: `waypoint id="${attr(e, 'id') ?? ''}"`, error: 'invalid or missing position' });
            return;
        }
        const wpName = attr(e, 'name')?.trim();
        const leg = child(e, 'leg');
        arriving.push(legType(leg ? attr(leg, 'geometryType') : undefined) ?? defaultGeo);
        ids.push(attr(e, 'id') ?? String(i));
        waypoints.push({ lat, lon, ...(wpName ? { name: wpName } : {}) });
    });
    if (!waypoints.length) {
        return {
            ok: false,
            format,
            basis: 'spec',
            routes: [],
            notes,
            skipped,
            error: 'No valid <waypoint> with a <position> was found in this RTZ file.',
        };
    }
    for (let i = 1; i < waypoints.length; i++) {
        const t = arriving[i];
        if (t === 'GC') {
            waypoints[i - 1].leg = 'GC';
        } else if (t === 'RL') {
            waypoints[i - 1].leg = 'RL';
        }
    }
    // Schedules
    let etd: number | undefined;
    let timingSource: string | undefined;
    const schedules = children(child(root, 'schedules') ?? root, 'schedule');
    const pick =
        schedules.find(s => child(s, 'manual')) ?? schedules.find(s => child(s, 'calculated'));
    if (pick) {
        const part = child(pick, 'manual') ?? child(pick, 'calculated');
        const partName = child(pick, 'manual') ? 'manual' : 'calculated';
        const els = part ? [...children(part, 'scheduleElement'), ...children(part, 'sheduleElement')] : [];
        const byId = new Map<string, XmlElement>();
        els.forEach(se => byId.set(attr(se, 'waypointId') ?? '', se));
        const first = byId.get(ids[0]);
        const t0 = parseIsoTime(first ? attr(first, 'etd') : undefined);
        if (Number.isFinite(t0)) {
            etd = t0;
        }
        let speeds = 0;
        let stays = 0;
        for (let i = 0; i < waypoints.length; i++) {
            const se = byId.get(ids[i]);
            if (!se) {
                continue;
            }
            const sp = num(attr(se, 'speed'));
            if (i > 0 && sp > 0 && sp < 100) {
                waypoints[i - 1].speedKn = sp;
                speeds++;
            }
            const st = durationHours(attr(se, 'stay'));
            if (i > 0 && i < waypoints.length - 1 && st > 0) {
                waypoints[i].stayHours = Math.round(st * 100) / 100;
                stays++;
            }
        }
        // Derive speeds from ETA/ETD when the schedule only has times
        if (!speeds) {
            let derived = 0;
            for (let i = 1; i < waypoints.length; i++) {
                const prev = byId.get(ids[i - 1]);
                const cur = byId.get(ids[i]);
                const dep = parseIsoTime(prev ? attr(prev, 'etd') ?? attr(prev, 'eta') : undefined);
                const arr = parseIsoTime(cur ? attr(cur, 'eta') : undefined);
                const stayPrev = i - 1 > 0 && prev && !attr(prev, 'etd') ? waypoints[i - 1].stayHours ?? 0 : 0;
                const hours = (arr - dep) / 3600_000 - stayPrev;
                if (hours > 0) {
                    const v = legDistanceNm(waypoints[i - 1], waypoints[i]) / hours;
                    if (v > 0.1 && v < 100) {
                        waypoints[i - 1].speedKn = Math.round(v * 10) / 10;
                        derived++;
                    }
                }
            }
            speeds = derived;
            if (derived) {
                notes.push(`Leg speeds were derived from the ETAs of the ${partName} schedule.`);
            }
        }
        const sName = attr(pick, 'name')?.trim();
        if (etd !== undefined || speeds || stays) {
            timingSource = `schedule ${sName ? `"${sName}"` : `id ${attr(pick, 'id') ?? '?'}`} (${partName})`;
        }
        if (schedules.length > 1) {
            notes.push(`The file has ${schedules.length} schedules; ${timingSource ?? 'none had usable times'} was used.`);
        }
    }
    return {
        ok: true,
        format,
        basis: 'spec',
        routes: [{ ...(name ? { name } : {}), waypoints, ...(etd !== undefined ? { etd } : {}), ...(timingSource ? { timingSource } : {}) }],
        notes,
        skipped,
    };
}
