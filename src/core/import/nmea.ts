/**
 * NMEA 0183 route sentences, as logged from an ECDIS/GPS output or saved by planning tools:
 *   $--WPL,llll.ll,a,yyyyy.yy,a,c--c*hh          waypoint location (lat, N/S, lon, E/W, name)
 *   $--RTE,x.x,x.x,a,c--c,c--c,...,c--c*hh       route: total sentences, sentence no., mode
 *                                                 (c = complete / w = working), route id, wpt ids
 * Field layout as documented in the gpsd project's "NMEA Revealed"
 * (https://gpsd.gitlab.io/gpsd/NMEA.html); the NMEA standard itself is not public.
 * The checksum (XOR of the characters between $ and *) is checked but a mismatch is only a note.
 * Other sentences (RMB, BWC, GGA, …) are not routes and are ignored.
 */
import type { Waypoint } from '../voyage';
import type { ImportedRoute, ImportOutcome, SkippedLine } from './types';

const SENTENCE = /[$!]([A-Z]{2})(WPL|RTE),([^*\r\n]*)(?:\*([0-9A-Fa-f]{2}))?/;

export function looksLikeNmea(text: string): boolean {
    return /^\s*[$!][A-Z]{2}(WPL|RTE),/m.test(text);
}

function checksumOk(body: string, cs: string | undefined): boolean {
    if (!cs) {
        return true;
    }
    let x = 0;
    for (let i = 0; i < body.length; i++) {
        x ^= body.charCodeAt(i);
    }
    return x === parseInt(cs, 16);
}

/** ddmm.mmm + hemisphere → degrees */
function nmeaAngle(v: string, hemi: string, isLat: boolean): number {
    if (!/^\d+(\.\d+)?$/.test(v) || !/^[NSEW]$/i.test(hemi)) {
        return NaN;
    }
    const x = Number(v);
    const deg = Math.floor(x / 100);
    const min = x - deg * 100;
    if (min >= 60) {
        return NaN;
    }
    const d = (deg + min / 60) * (/^[SW]$/i.test(hemi) ? -1 : 1);
    return Math.abs(d) <= (isLat ? 90 : 180) ? d : NaN;
}

export function parseNmea(text: string): ImportOutcome {
    const skipped: SkippedLine[] = [];
    const notes: string[] = [];
    const wpl = new Map<string, Waypoint>();
    const wplOrder: Waypoint[] = [];
    const rte = new Map<string, string[]>();
    let badCs = 0;
    text.split('\n').forEach((raw, i) => {
        const m = SENTENCE.exec(raw);
        if (!m) {
            return;
        }
        const body = `${m[1]}${m[2]},${m[3]}`;
        if (!checksumOk(body, m[4])) {
            badCs++;
        }
        const f = m[3].split(',');
        if (m[2] === 'WPL') {
            const lat = nmeaAngle(f[0] ?? '', f[1] ?? '', true);
            const lon = nmeaAngle(f[2] ?? '', f[3] ?? '', false);
            const name = (f[4] ?? '').trim();
            if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
                skipped.push({ line: i + 1, text: raw.trim(), error: 'invalid WPL position' });
                return;
            }
            const w: Waypoint = { lat, lon, ...(name ? { name } : {}) };
            wplOrder.push(w);
            if (name) {
                wpl.set(name, w);
            }
        } else {
            const num = Number(f[1]);
            const id = (f[3] ?? '').trim() || '1';
            const ids = f.slice(4).map(s => s.trim()).filter(Boolean);
            if (num === 1 || !rte.has(id)) {
                rte.set(id, []);
            }
            rte.get(id)!.push(...ids);
        }
    });
    if (badCs) {
        notes.push(`${badCs} NMEA sentence${badCs > 1 ? 's have' : ' has'} a wrong checksum; read anyway — check the positions.`);
    }
    const routes: ImportedRoute[] = [];
    for (const [id, ids] of rte) {
        const w: Waypoint[] = [];
        const missing: string[] = [];
        for (const wid of ids) {
            const p = wpl.get(wid);
            if (p) {
                w.push({ ...p });
            } else {
                missing.push(wid);
            }
        }
        if (missing.length) {
            notes.push(`Route ${id}: no WPL sentence for ${missing.slice(0, 5).join(', ')}${missing.length > 5 ? ' …' : ''}.`);
        }
        if (w.length) {
            routes.push({ name: `Route ${id}`, waypoints: w });
        }
    }
    if (!routes.length && wplOrder.length) {
        routes.push({ name: 'WPL waypoints', waypoints: wplOrder });
        if (rte.size) {
            notes.push('The RTE sentences did not match the WPL names; the waypoints are used in file order.');
        }
    }
    if (!routes.length) {
        return {
            ok: false,
            format: 'NMEA 0183',
            basis: 'open-source',
            routes,
            notes,
            skipped,
            error: 'NMEA data found, but no WPL (waypoint) sentences with valid positions. RMB/BWC/GGA sentences are not routes.',
        };
    }
    return { ok: true, format: 'NMEA 0183 (WPL/RTE)', basis: 'open-source', routes, notes, skipped };
}
