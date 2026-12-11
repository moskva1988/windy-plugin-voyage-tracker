/**
 * Route export for the round trip back to an ECDIS or planning tool: RTZ 1.1, GPX 1.1, CSV.
 *
 * RTZ follows the RTZ 1.1 schema (namespace http://www.cirm.org/RTZ/1/1; IEC PAS 61174-1:2021
 * names 1.1 the STM Validation version; equipment must import 1.0 and 1.2 — 1.1 differs from 1.2
 * only by not allowing leg extensions, which are not written here). Structure:
 *   route@version="1.1" > routeInfo@routeName [@vesselName]
 *                       > waypoints > waypoint@id@name(@revision) > position@lat@lon, leg@geometryType
 *                       > schedules > schedule@id@name > manual > scheduleElement@waypointId
 *                                                                  (@etd on the first, @speed, @stay)
 * The leg of waypoint i is the leg FROM waypoint i-1 (PAS §4.1), so this plugin's leg/speed of
 * waypoint i-1 is written on waypoint i. The first waypoint gets no leg element.
 */
import { formatDateTime, offsetLabel } from '../time';
import type { UtcOffset } from '../time';
import type { Voyage } from '../voyage';
import { escapeXml } from './xml';

const iso = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
const fx = (v: number, d: number) => String(Number(v.toFixed(d)));

function hoursToDuration(h: number): string {
    const totalMin = Math.round(h * 60);
    const hh = Math.floor(totalMin / 60);
    const mm = totalMin % 60;
    return `PT${hh ? `${hh}H` : ''}${mm || !hh ? `${mm}M` : ''}`;
}

export function toRtz(v: Voyage): string {
    const name = (v.name || 'Route').trim();
    const wps = v.waypoints;
    const lines: string[] = [];
    lines.push('<?xml version="1.0" encoding="UTF-8"?>');
    lines.push('<route xmlns="http://www.cirm.org/RTZ/1/1" version="1.1">');
    lines.push(`  <routeInfo routeName="${escapeXml(name)}"${v.vessel ? ` vesselName="${escapeXml(v.vessel)}"` : ''}/>`);
    lines.push('  <waypoints>');
    wps.forEach((w, i) => {
        const wname = w.name || `WP${i + 1}`;
        lines.push(`    <waypoint id="${i + 1}" name="${escapeXml(wname)}" revision="0">`);
        lines.push(`      <position lat="${fx(w.lat, 7)}" lon="${fx(w.lon, 7)}"/>`);
        if (i > 0) {
            lines.push(`      <leg geometryType="${wps[i - 1].leg === 'GC' ? 'Orthodrome' : 'Loxodrome'}"/>`);
        }
        lines.push('    </waypoint>');
    });
    lines.push('  </waypoints>');
    lines.push('  <schedules>');
    lines.push('    <schedule id="1" name="Voyage Tracker">');
    lines.push('      <manual>');
    wps.forEach((w, i) => {
        const a: string[] = [`waypointId="${i + 1}"`];
        if (i === 0 && Number.isFinite(v.etd)) {
            a.push(`etd="${iso(v.etd)}"`);
        }
        if (i > 0) {
            a.push(`speed="${fx(wps[i - 1].speedKn ?? v.defaultSpeedKn, 2)}"`);
        }
        if (i > 0 && i < wps.length - 1 && w.stayHours) {
            a.push(`stay="${hoursToDuration(w.stayHours)}"`);
        }
        lines.push(`        <scheduleElement ${a.join(' ')}/>`);
    });
    lines.push('      </manual>');
    lines.push('    </schedule>');
    lines.push('  </schedules>');
    lines.push('</route>');
    return lines.join('\n') + '\n';
}

export function toGpx(v: Voyage): string {
    const name = (v.name || 'Route').trim();
    const lines: string[] = [];
    lines.push('<?xml version="1.0" encoding="UTF-8"?>');
    lines.push('<gpx version="1.1" creator="Voyage Tracker (Windy plugin)" xmlns="http://www.topografix.com/GPX/1/1">');
    lines.push(`  <rte>`);
    lines.push(`    <name>${escapeXml(name)}</name>`);
    v.waypoints.forEach((w, i) => {
        lines.push(`    <rtept lat="${fx(w.lat, 7)}" lon="${fx(w.lon, 7)}"><name>${escapeXml(w.name || `WP${i + 1}`)}</name></rtept>`);
    });
    lines.push('  </rte>');
    lines.push('</gpx>');
    return lines.join('\n') + '\n';
}

/**
 * Lat/lon in degrees-minutes for people, decimal degrees for programs; leg/speed of the leg FROM
 * each waypoint. With `etas` (per waypoint, UTC ms; the first entry may be the ETD) an ETA column
 * labelled with the clock, e.g. "ETA (UTC+4)", is added.
 */
export function toCsv(v: Voyage, etas?: Array<number | null>, off: UtcOffset = null): string {
    const dm = (val: number, isLat: boolean) => {
        const a = Math.abs(val);
        let d = Math.floor(a);
        let m = Number(((a - d) * 60).toFixed(3));
        if (m >= 60) {
            m = 0;
            d++;
        }
        return `${String(d).padStart(isLat ? 2 : 3, '0')} ${m.toFixed(3).padStart(6, '0')} ${isLat ? (val < 0 ? 'S' : 'N') : val < 0 ? 'W' : 'E'}`;
    };
    const q = (s: string) => (/[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
    const rows = [`No,Name,Latitude,Longitude,Lat DM,Lon DM,Leg,Speed kn,Stay h${etas ? `,ETD/ETA (${offsetLabel(off)})` : ''}`];
    const n = v.waypoints.length;
    v.waypoints.forEach((w, i) => {
        const last = i === n - 1;
        rows.push(
            [
                String(i + 1),
                q(w.name ?? ''),
                fx(w.lat, 6),
                fx(w.lon, 6),
                dm(w.lat, true),
                dm(w.lon, false),
                last ? '' : w.leg ?? 'RL',
                last ? '' : fx(w.speedKn ?? v.defaultSpeedKn, 2),
                w.stayHours ? String(w.stayHours) : '',
                ...(etas ? [etas[i] != null ? formatDateTime(etas[i], off) : ''] : []),
            ].join(','),
        );
    });
    return rows.join('\n') + '\n';
}
