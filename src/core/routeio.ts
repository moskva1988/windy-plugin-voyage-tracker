/**
 * Route file import: GPX, RTZ (IEC 61174 route exchange), CSV and plain text lines.
 * XML is read with small regular expressions so the module runs without a DOM.
 */
import { parseLatLon, parseWaypointLine } from './coords';
import type { LegType } from './geo';
import type { Waypoint } from './voyage';

export interface LineError {
    line: number;
    text: string;
    error: string;
}

export interface ImportResult {
    waypoints: Waypoint[];
    errors: LineError[];
    format: string;
}

function decodeEntities(s: string): string {
    return s
        .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
        .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
        .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&apos;/g, "'")
        .replace(/&amp;/g, '&');
}

function attr(tag: string, name: string): string | undefined {
    const m = new RegExp(`(?:^|\\s)${name}\\s*=\\s*("([^"]*)"|'([^']*)')`, 'i').exec(tag);
    return m ? decodeEntities(m[2] ?? m[3] ?? '') : undefined;
}

/** Elements `<name ...>…</name>` or `<name .../>`, ignoring XML namespace prefixes. */
function elements(xml: string, name: string): Array<{ attrs: string; body: string }> {
    const re = new RegExp(`<(?:[\\w-]+:)?${name}\\b([^>]*?)(/>|>([\\s\\S]*?)</(?:[\\w-]+:)?${name}\\s*>)`, 'gi');
    const out: Array<{ attrs: string; body: string }> = [];
    let m: RegExpExecArray | null;
    while ((m = re.exec(xml))) {
        out.push({ attrs: m[1], body: m[3] ?? '' });
    }
    return out;
}

function childText(body: string, name: string): string | undefined {
    const m = new RegExp(`<(?:[\\w-]+:)?${name}\\b[^>]*>([\\s\\S]*?)</(?:[\\w-]+:)?${name}\\s*>`, 'i').exec(body);
    const t = m ? decodeEntities(m[1]).trim() : undefined;
    return t || undefined;
}

function num(s: string | undefined): number {
    return s === undefined ? NaN : Number(s.trim());
}

function validLatLon(lat: number, lon: number): boolean {
    return Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180;
}

/** GPX: route points (rte/rtept), else track points (trk/trkpt), else waypoints (wpt). */
export function parseGpx(xml: string): ImportResult {
    const errors: LineError[] = [];
    for (const tag of ['rtept', 'trkpt', 'wpt']) {
        const els = elements(xml, tag);
        if (!els.length) {
            continue;
        }
        const waypoints: Waypoint[] = [];
        els.forEach((e, i) => {
            const lat = num(attr(e.attrs, 'lat'));
            const lon = num(attr(e.attrs, 'lon'));
            if (!validLatLon(lat, lon)) {
                errors.push({ line: i + 1, text: `<${tag}${e.attrs}>`, error: 'invalid lat/lon' });
                return;
            }
            const name = childText(e.body, 'name');
            waypoints.push({ lat, lon, ...(name ? { name } : {}) });
        });
        return { waypoints, errors, format: `GPX (${tag})` };
    }
    return { waypoints: [], errors: [{ line: 0, text: '', error: 'no rtept, trkpt or wpt found' }], format: 'GPX' };
}

/**
 * RTZ: `<waypoint name="…"><position lat lon/><leg geometryType="Loxodromic|Orthodromic" …/></waypoint>`.
 * In RTZ the leg element describes the leg arriving at that waypoint; here it becomes the
 * leg type of the previous waypoint. Port names are not marked in RTZ, so all points are 'wp'.
 */
export function parseRtz(xml: string): ImportResult {
    const errors: LineError[] = [];
    const waypoints: Waypoint[] = [];
    const legTypes: Array<LegType | undefined> = [];
    elements(xml, 'waypoint').forEach((e, i) => {
        const pos = elements(e.body, 'position')[0];
        const lat = num(pos ? attr(pos.attrs, 'lat') : undefined);
        const lon = num(pos ? attr(pos.attrs, 'lon') : undefined);
        if (!validLatLon(lat, lon)) {
            errors.push({ line: i + 1, text: `<waypoint${e.attrs}>`, error: 'invalid or missing position' });
            return;
        }
        const name = attr(e.attrs, 'name')?.trim();
        const leg = elements(e.body, 'leg')[0];
        const geo = leg ? attr(leg.attrs, 'geometryType') ?? '' : '';
        legTypes.push(/^ortho/i.test(geo) ? 'GC' : /^loxo/i.test(geo) ? 'RL' : undefined);
        waypoints.push({ lat, lon, ...(name ? { name } : {}) });
    });
    for (let i = 1; i < waypoints.length; i++) {
        const t = legTypes[i];
        if (t) {
            waypoints[i - 1].leg = t;
        }
    }
    if (!waypoints.length && !errors.length) {
        errors.push({ line: 0, text: '', error: 'no <waypoint> elements found' });
    }
    return { waypoints, errors, format: 'RTZ' };
}

/** Plain text: one waypoint per line, optional name; blank lines and lines starting with # are skipped. */
export function parseLines(text: string): ImportResult {
    const waypoints: Waypoint[] = [];
    const errors: LineError[] = [];
    text.split(/\r?\n/).forEach((raw, i) => {
        const line = raw.trim();
        if (!line || line.startsWith('#') || line.startsWith('//')) {
            return;
        }
        const r = parseWaypointLine(line);
        if (r.ok) {
            waypoints.push({ lat: r.value.lat, lon: r.value.lon, ...(r.value.name ? { name: r.value.name } : {}) });
        } else {
            errors.push({ line: i + 1, text: line, error: r.error });
        }
    });
    return { waypoints, errors, format: 'text' };
}

function splitCsvLine(line: string, delim: string): string[] {
    const out: string[] = [];
    let cur = '';
    let q = false;
    for (let i = 0; i < line.length; i++) {
        const c = line[i];
        if (q) {
            if (c === '"' && line[i + 1] === '"') {
                cur += '"';
                i++;
            } else if (c === '"') {
                q = false;
            } else {
                cur += c;
            }
        } else if (c === '"') {
            q = true;
        } else if (c === delim) {
            out.push(cur);
            cur = '';
        } else {
            cur += c;
        }
    }
    out.push(cur);
    return out.map(s => s.trim());
}

function parseAngle(cell: string, isLat: boolean): number {
    const s = cell.trim();
    if (/^[+-]?\d+(\.\d+)?$/.test(s)) {
        const v = Number(s);
        return Math.abs(v) <= (isLat ? 90 : 180) ? v : NaN;
    }
    // Reuse the pair parser with a dummy partner
    const r = isLat ? parseLatLon(`${s} 0 0 E`) : parseLatLon(`0 0 N ${s}`);
    if (!r.ok && !/[NSEW]/i.test(s)) {
        const r2 = isLat ? parseLatLon(`${s} 0`) : parseLatLon(`0 ${s}`);
        return r2.ok ? (isLat ? r2.value.lat : r2.value.lon) : NaN;
    }
    return r.ok ? (isLat ? r.value.lat : r.value.lon) : NaN;
}

/**
 * CSV with a header row naming columns (lat/latitude, lon/long/longitude, name, speed,
 * leg/sailing, stay, kind) — delimiter `,` `;` or tab. Without a recognised header each line is
 * read like a text line.
 */
export function parseCsv(text: string): ImportResult {
    const lines = text.split(/\r?\n/);
    const firstIdx = lines.findIndex(l => l.trim() !== '');
    if (firstIdx < 0) {
        return { waypoints: [], errors: [], format: 'CSV' };
    }
    const first = lines[firstIdx];
    const delim = first.includes('\t') ? '\t' : first.split(';').length > first.split(',').length ? ';' : ',';
    const header = splitCsvLine(first, delim).map(h => h.toLowerCase().replace(/[^a-z]/g, ''));
    const col = (...names: string[]) => header.findIndex(h => names.includes(h));
    const iLat = col('lat', 'latitude');
    const iLon = col('lon', 'long', 'lng', 'longitude');
    if (iLat < 0 || iLon < 0) {
        const r = parseLines(lines.map(l => splitCsvLine(l, delim).join(' ')).join('\n'));
        return { ...r, format: 'CSV (no header)' };
    }
    const iName = col('name', 'waypoint', 'wp', 'wpname');
    const iSpeed = col('speed', 'speedkn', 'sog', 'kn', 'knots');
    const iLeg = col('leg', 'sailing', 'legtype', 'type');
    const iStay = col('stay', 'stayhours', 'stayh');
    const iKind = col('kind');
    const waypoints: Waypoint[] = [];
    const errors: LineError[] = [];
    for (let i = firstIdx + 1; i < lines.length; i++) {
        const line = lines[i];
        if (!line.trim()) {
            continue;
        }
        const c = splitCsvLine(line, delim);
        const lat = parseAngle(c[iLat] ?? '', true);
        const lon = parseAngle(c[iLon] ?? '', false);
        if (!validLatLon(lat, lon)) {
            errors.push({ line: i + 1, text: line, error: 'invalid lat/lon' });
            continue;
        }
        const w: Waypoint = { lat, lon };
        const name = iName >= 0 ? c[iName] : '';
        if (name) {
            w.name = name;
        }
        const sp = iSpeed >= 0 ? Number(c[iSpeed]) : NaN;
        if (sp > 0) {
            w.speedKn = sp;
        }
        const leg = iLeg >= 0 ? (c[iLeg] ?? '').toUpperCase() : '';
        if (leg === 'GC' || leg === 'RL') {
            w.leg = leg;
        }
        const stay = iStay >= 0 ? Number(c[iStay]) : NaN;
        if (stay > 0) {
            w.stayHours = stay;
        }
        if (iKind >= 0 && (c[iKind] ?? '').toLowerCase() === 'port') {
            w.kind = 'port';
        }
        waypoints.push(w);
    }
    return { waypoints, errors, format: 'CSV' };
}

/** Detects the format from the file name and content. */
export function importRouteFile(fileName: string, text: string): ImportResult {
    const ext = fileName.toLowerCase().split('.').pop() ?? '';
    const head = text.slice(0, 2000);
    if (ext === 'rtz' || /<route\b[^>]*>[\s\S]*<waypoints/i.test(head) || /cirm\.org\/RTZ/i.test(head)) {
        return parseRtz(text);
    }
    if (ext === 'gpx' || /<gpx\b/i.test(head)) {
        return parseGpx(text);
    }
    if (ext === 'csv' || ext === 'tsv') {
        return parseCsv(text);
    }
    return parseLines(text);
}
