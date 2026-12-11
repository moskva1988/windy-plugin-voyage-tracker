/**
 * Tables of waypoints: CSV / TSV / semicolon files, fixed-width text, rows pasted from Excel,
 * Word or PDF, and XLSX sheets. This is the catch-all reader for ECDIS "route sheet" exports
 * (JRC CSV, Furuno CSV/ASCII, Transas ASCII, planning spreadsheets) whose exact layouts are
 * either undocumented or vary by software version.
 *
 * Steps: split into cells (delimiter + decimal separator detection, quotes, or fixed-width
 * columns) → find the header row (keywords in several languages) → score every column on its
 * content (number ranges, hemisphere letters, composite coordinates, sequential numbers, leg
 * codes) → a ColumnMapping with a confidence → waypoints. The mapping can be edited in the UI and
 * re-applied with `applyMapping`.
 */
import { normaliseHemispheres, parseLatLon } from '../coords';
import type { LegType } from '../geo';
import type { Waypoint } from '../voyage';
import type { ColumnMapping, ColumnRole, SkippedLine, TableData, TableModel } from './types';

export const COLUMN_ROLES: Array<{ role: ColumnRole; label: string }> = [
    { role: 'ignore', label: '— ignore' },
    { role: 'no', label: 'No.' },
    { role: 'name', label: 'Name' },
    { role: 'latlon', label: 'Lat + Lon' },
    { role: 'lat', label: 'Lat' },
    { role: 'lon', label: 'Lon' },
    { role: 'latDeg', label: 'Lat deg' },
    { role: 'latMin', label: 'Lat min' },
    { role: 'latSec', label: 'Lat sec' },
    { role: 'latHemi', label: 'Lat N/S' },
    { role: 'lonDeg', label: 'Lon deg' },
    { role: 'lonMin', label: 'Lon min' },
    { role: 'lonSec', label: 'Lon sec' },
    { role: 'lonHemi', label: 'Lon E/W' },
    { role: 'speed', label: 'Speed' },
    { role: 'leg', label: 'Leg RL/GC' },
    { role: 'stay', label: 'Stay h' },
];

// ---------------------------------------------------------------- splitting

function splitLine(line: string, delim: string): string[] {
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
        } else if (c === '"' && cur.trim() === '') {
            q = true;
            cur = '';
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

function modal(counts: number[]): { value: number; freq: number } {
    const m = new Map<number, number>();
    counts.forEach(c => m.set(c, (m.get(c) ?? 0) + 1));
    let value = 0;
    let freq = 0;
    for (const [v, f] of m) {
        if (f > freq || (f === freq && v > value)) {
            value = v;
            freq = f;
        }
    }
    return { value, freq };
}

const DECIMAL_COMMA_CELL = /^[+-]?\d+,\d+$/;

function detectDecimalComma(rows: string[][], delim: string): boolean {
    if (delim === ',') {
        return false;
    }
    let comma = 0;
    let dot = 0;
    for (const r of rows) {
        for (const c of r) {
            if (DECIMAL_COMMA_CELL.test(c) || /\d+°?\s*\d+,\d+/.test(c)) {
                comma++;
            } else if (/^[+-]?\d+\.\d+$/.test(c)) {
                dot++;
            }
        }
    }
    return comma > dot;
}

function finish(rows: string[][], delimiter: string): TableData {
    const columnCount = rows.reduce((m, r) => Math.max(m, r.length), 0);
    return { rows, delimiter, decimalComma: detectDecimalComma(rows, delimiter), headerRow: -1, columnCount };
}

/** Delimited text (`\t` `;` `,` `|`). Null when no delimiter splits the lines consistently. */
export function splitDelimited(text: string): TableData | null {
    const lines = text.split('\n');
    const nonBlank = lines.filter(l => l.trim());
    if (nonBlank.length < 2) {
        return null;
    }
    let best: { delim: string; score: number } | null = null;
    for (const delim of ['\t', ';', '|', ',']) {
        const counts = nonBlank.map(l => splitLine(l, delim).length);
        const { value, freq } = modal(counts.filter(c => c >= 2));
        if (value < 2 || freq < 2) {
            continue;
        }
        // Lines with the modal count, weighted by the count (more columns = more structure).
        // Comma last and only if clearly better: commas are also decimal separators.
        const score = freq * (delim === ',' ? 0.9 : 1) + Math.min(value, 6) * 0.01;
        if (!best || score > best.score) {
            best = { delim, score };
        }
    }
    if (!best) {
        return null;
    }
    return finish(
        lines.filter(l => l.trim()).map(l => splitLine(l, best!.delim)),
        best.delim,
    );
}

const DATA_LINE = /\d+[.,]?\d*\D+\d/;

/**
 * Fixed-width text: columns are separated by character positions that are blank in every
 * data line. Falls back to splitting on runs of whitespace when every data line has the same
 * number of tokens.
 */
export function splitFixed(text: string): TableData | null {
    const lines = text.split('\n').filter(l => l.trim());
    const data = lines.filter(l => DATA_LINE.test(l));
    if (data.length < 2) {
        return null;
    }
    const width = data.reduce((m, l) => Math.max(m, l.length), 0);
    const blank: boolean[] = new Array(width).fill(true);
    for (const l of data) {
        for (let i = 0; i < l.length; i++) {
            if (l[i] !== ' ') {
                blank[i] = false;
            }
        }
    }
    const ranges: Array<[number, number]> = [];
    let start = -1;
    for (let i = 0; i <= width; i++) {
        const b = i === width || blank[i];
        if (!b && start < 0) {
            start = i;
        } else if (b && start >= 0) {
            ranges.push([start, i]);
            start = -1;
        }
    }
    if (ranges.length >= 3 && !data.some(l => l.includes('\t'))) {
        const rows = lines.map(l => ranges.map(([a, b], k) => l.slice(a, k === ranges.length - 1 ? undefined : b).trim()));
        return finish(rows, 'fixed');
    }
    const tok = data.map(l => l.trim().split(/\s+/).length);
    if (tok.every(n => n === tok[0]) && tok[0] >= 2) {
        return finish(lines.map(l => l.trim().split(/\s+/)), 'space');
    }
    return null;
}

// ---------------------------------------------------------------- cell classification

const normNum = (s: string, dc: boolean) => (dc ? s.replace(',', '.') : s).replace(/^\+/, '');

export function cellNumber(s: string, dc = false): number {
    const t = normNum(s.trim(), dc);
    return /^-?\d+(\.\d+)?$/.test(t) || /^-?\.\d+$/.test(t) ? Number(t) : NaN;
}

function hemiOf(s: string): 'N' | 'S' | 'E' | 'W' | null {
    const t = normaliseHemispheres(s).replace(/\./g, '').trim().toUpperCase();
    return /^[NSEW]$/.test(t) ? (t as 'N' | 'S' | 'E' | 'W') : null;
}

/** A latitude or longitude written in one cell (decimal, packed, D M, D M S, with or without hemisphere). */
export function parseAngleCell(cell: string, isLat: boolean, dc = false): number {
    let s = cell.trim();
    if (!s) {
        return NaN;
    }
    if (dc) {
        s = s.replace(/(\d),(\d)/g, '$1.$2');
    }
    const t = s.replace(/^\+/, '');
    if (/^-?\d+(\.\d+)?$/.test(t)) {
        const intPart = t.replace('-', '').split('.')[0];
        if (intPart.length >= (isLat ? 4 : 5)) {
            const v = Math.abs(Number(t));
            const deg = Math.floor(v / 100);
            const min = v - deg * 100;
            const d = (deg + min / 60) * (t.startsWith('-') ? -1 : 1);
            return min < 60 && Math.abs(d) <= (isLat ? 90 : 180) ? d : NaN;
        }
        const v = Number(t);
        return Math.abs(v) <= (isLat ? 90 : 180) ? v : NaN;
    }
    const prefixed = /^[NSEW]/i.test(normaliseHemispheres(s).trim());
    const r = prefixed
        ? isLat ? parseLatLon(`${s} E 0`) : parseLatLon(`N 0 ${s}`)
        : isLat ? parseLatLon(`${s} 0 0 E`) : parseLatLon(`0 0 N ${s}`);
    if (r.ok) {
        return isLat ? r.value.lat : r.value.lon;
    }
    if (!/[NSEWnsew]/.test(normaliseHemispheres(s))) {
        const r2 = isLat ? parseLatLon(`${s} 0`) : parseLatLon(`0 ${s}`);
        if (r2.ok) {
            return isLat ? r2.value.lat : r2.value.lon;
        }
    }
    return NaN;
}

export function parseLegCell(s: string): LegType | undefined {
    const t = s.trim().toUpperCase().replace(/[^A-ZА-Я]/g, '');
    if (/^(GC|G|GREATCIRCLE|ORTHO|ORTHODROME|ORTHODROMIC|ОРТ|ОРТОДРОМИЯ|ДБК)$/.test(t)) {
        return 'GC';
    }
    if (/^(RL|R|RHUMB|RHUMBLINE|LOX|LOXO|LOXODROME|LOXODROMIC|ЛОКС|ЛОКСОДРОМИЯ|ЛОКСОДРОМИЯ)$/.test(t)) {
        return 'RL';
    }
    return undefined;
}

type CellClass = 'empty' | 'num' | 'latlon' | 'latC' | 'lonC' | 'hemiLat' | 'hemiLon' | 'leg' | 'text';

function classify(cell: string, dc: boolean): CellClass {
    const s = cell.trim();
    if (!s || /^[*\-–—]+$/.test(s)) {
        return 'empty';
    }
    if (Number.isFinite(cellNumber(s, dc))) {
        return 'num';
    }
    const h = hemiOf(s);
    if (h) {
        return h === 'N' || h === 'S' ? 'hemiLat' : 'hemiLon';
    }
    if (parseLegCell(s)) {
        return 'leg';
    }
    const hs = normaliseHemispheres(s);
    if (/\d/.test(s)) {
        const hasNS = /[NSns](?![a-z])/.test(hs.replace(/[EWew]/g, ' '));
        const hasEW = /[EWew](?![a-z])/.test(hs.replace(/[NSns]/g, ' '));
        if (hasNS && hasEW && parseLatLon(dc ? s.replace(/(\d),(\d)/g, '$1.$2') : s).ok) {
            return 'latlon';
        }
        if (hasNS && !hasEW && Number.isFinite(parseAngleCell(s, true, dc))) {
            return 'latC';
        }
        if (hasEW && !hasNS && Number.isFinite(parseAngleCell(s, false, dc))) {
            return 'lonC';
        }
        // "35°12.5'" without hemisphere
        if (/^[+-]?\d{1,3}\s*[°º˚\s-]\s*\d{1,2}([.,]\d+)?\s*['′’]?$/.test(s)) {
            return 'num';
        }
    }
    return 'text';
}

// ---------------------------------------------------------------- header keywords

type HeaderHint = ColumnRole | 'wp' | null;

export function headerHint(cell: string): HeaderHint {
    const t = cell
        .toLowerCase()
        .replace(/\[.*?\]|\(.*?\)/g, m => (/rl|gc/.test(m) ? m : ''))
        .replace(/[\s._\-:/\\]+/g, '')
        .trim();
    if (!t) {
        return null;
    }
    if (/^(course|crs|cog|dist|distance|eta|etd|ata|atd|time|date|xtd|xte|xtl|cl|port|stbd|stb|starboard|arr|arrad|arrrad|turn|rot|radius|rad|zone|timezone|tz|remark|remarks|note|notes|comment|draft|draught|ukc|depth|chart|bearing|brg|hdg|heading|total|ttg|dtg|курс|расст|время|дата|глуб|прим)/.test(t)) {
        return t.startsWith('total') ? 'ignore' : 'ignore';
    }
    if (/^(position|pos|coord|coordinates|координ|местопол)/.test(t)) {
        return 'latlon';
    }
    if (/^(lat|latitude|latit|шир|широта|breite|latitud|φ)/.test(t)) {
        return 'lat';
    }
    if (/^(lon|long|lng|longitude|долг|долгота|länge|lange|laenge|longitud|λ)/.test(t)) {
        return 'lon';
    }
    if (/^(speed|spd|sog|stw|knots|kts|kn|plannedspeed|planspeed|plnspd|vel|скор|узл|v)/.test(t)) {
        return 'speed';
    }
    if (/^(sail|sailing|leg|legtype|rlgc|rl\/gc|method|navmethod|type|плав|тип)/.test(t)) {
        return 'leg';
    }
    if (/^(stay|stayh|stayhours|стоян)/.test(t)) {
        return 'stay';
    }
    if (/(name|название|наимен|имя|назв)/.test(t)) {
        return 'name';
    }
    if (/^(no|nr|num|number|#|№|n|seq|wpno|wptno|wpnr|п\/п|пп|номер)$/.test(t)) {
        return 'no';
    }
    if (/^(wp|wpt|waypoint|waypoints|point|pt|точка|тчк|тп|ип)$/.test(t)) {
        return 'wp';
    }
    return null;
}

// ---------------------------------------------------------------- inference

interface ColStats {
    nonEmpty: number;
    classes: Record<CellClass, number>;
    nums: number[];
    ints: number;
    sequential: boolean;
    distinctText: number;
}

function stats(rows: string[][], col: number, dc: boolean): ColStats {
    const classes: Record<CellClass, number> = { empty: 0, num: 0, latlon: 0, latC: 0, lonC: 0, hemiLat: 0, hemiLon: 0, leg: 0, text: 0 };
    const nums: number[] = [];
    const texts = new Set<string>();
    let ints = 0;
    for (const r of rows) {
        const c = r[col] ?? '';
        const k = classify(c, dc);
        classes[k]++;
        if (k === 'num') {
            const v = cellNumber(c, dc);
            if (Number.isFinite(v)) {
                nums.push(v);
                if (Number.isInteger(v) && !/[.,]/.test(c)) {
                    ints++;
                }
            } else {
                nums.push(NaN);
            }
        } else if (k === 'text') {
            texts.add(c.trim());
        }
    }
    const finite = nums.filter(Number.isFinite);
    const sequential =
        finite.length >= 2 &&
        finite.length === ints &&
        finite.every((v, i) => i === 0 || v === finite[i - 1] + 1);
    return { nonEmpty: rows.length - classes.empty, classes, nums: finite, ints, sequential, distinctText: texts.size };
}

const major = (s: ColStats, k: CellClass, share = 0.7) => s.nonEmpty > 0 && s.classes[k] >= share * s.nonEmpty;
const within = (s: ColStats, max: number) => s.nums.length > 0 && s.nums.every(v => Math.abs(v) <= max);

/** Rows that look like data: at least two cells with digits. */
function candidateRows(data: TableData, from: number): number[] {
    const out: number[] = [];
    for (let i = from; i < data.rows.length; i++) {
        const r = data.rows[i];
        if ((r.join(' ').match(/\d+/g) ?? []).length >= 2 && !/^\s*\/\//.test(r[0] ?? '')) {
            out.push(i);
        }
    }
    return out;
}

function findHeader(data: TableData): number {
    const limit = Math.min(data.rows.length, 40);
    for (let i = 0; i < limit; i++) {
        const r = data.rows[i].map(c => c.replace(/^\/\/\s*/, ''));
        const hints = r.map(headerHint);
        const coord = hints.filter(h => h === 'lat' || h === 'lon' || h === 'latlon').length;
        const known = hints.filter(h => h && h !== 'ignore').length;
        const numeric = r.filter(c => Number.isFinite(cellNumber(c, data.decimalComma))).length;
        if ((coord >= 1 || known >= 2) && numeric <= 1) {
            return i;
        }
    }
    return -1;
}

export interface Inference {
    mapping: ColumnMapping;
    headerRow: number;
    confidence: number;
    notes: string[];
}

/** Infers the column mapping of a table. */
export function inferMapping(data: TableData): Inference {
    const dc = data.decimalComma;
    const headerRow = findHeader(data);
    const header = headerRow >= 0 ? data.rows[headerRow].map(c => c.replace(/^\/\/\s*/, '')) : [];
    const rowsIdx = candidateRows(data, headerRow + 1);
    const rows = rowsIdx.map(i => data.rows[i]);
    const n = data.columnCount;
    const roles: Array<ColumnRole | null> = new Array(n).fill(null);
    const st: ColStats[] = [];
    for (let c = 0; c < n; c++) {
        st.push(stats(rows, c, dc));
    }
    const hint: HeaderHint[] = new Array(n).fill(null).map((_, c) => (header[c] !== undefined ? headerHint(header[c]) : null));
    const notes: string[] = [];
    const free = (c: number) => c >= 0 && c < n && roles[c] === null;

    // 1. Non-coordinate columns named in the header, when the content agrees
    for (let c = 0; c < n; c++) {
        const h = hint[c];
        const s = st[c];
        if (h === 'ignore') {
            roles[c] = 'ignore';
        } else if (h === 'speed' && (s.nonEmpty === 0 || major(s, 'num')) && within(s, 99)) {
            roles[c] = 'speed';
        } else if (h === 'leg' && (s.nonEmpty === 0 || major(s, 'leg'))) {
            roles[c] = 'leg';
        } else if (h === 'stay' && (s.nonEmpty === 0 || major(s, 'num'))) {
            roles[c] = 'stay';
        } else if (h === 'no' && (s.nonEmpty === 0 || s.ints === s.nonEmpty)) {
            roles[c] = 'no';
        } else if ((h === 'name' || h === 'wp') && s.classes.text + s.classes.num > 0 && !major(s, 'num', 0.99)) {
            roles[c] = 'name';
        } else if (h === 'wp' && s.ints === s.nonEmpty) {
            roles[c] = 'no';
        }
    }
    // Sequential integer column = row numbers
    for (let c = 0; c < n; c++) {
        if (free(c) && st[c].sequential && hint[c] !== 'lat' && hint[c] !== 'lon') {
            roles[c] = 'no';
        }
    }

    // 2. Coordinates
    let guessedOrder = false;
    const isInt = (c: number) => st[c].ints === st[c].nums.length;
    const validSplit = (cols: number[], max: number, isLat: boolean): boolean => {
        if (cols.length === 1) {
            const c = cols[0];
            return rows.every(r => !(r[c] ?? '').trim() || Number.isFinite(parseAngleCell(r[c], isLat, dc)));
        }
        const [d, m, s] = cols;
        if (!isInt(d) || !within(st[d], max) || !within(st[m], 59.9999)) {
            return false;
        }
        return s === undefined || (isInt(m) && within(st[s], 59.9999));
    };
    const numericRun = (start: number, step: -1 | 1, max: number, isLat: boolean): number[] => {
        const got: number[] = [];
        for (let c = start; free(c) && got.length < 3; c += step) {
            if (!major(st[c], 'num', 0.9)) {
                break;
            }
            got.push(c);
        }
        const ordered = step === -1 ? got.slice().reverse() : got;
        // Longest valid run that touches the hemisphere column
        for (let len = ordered.length; len >= 1; len--) {
            const cols = step === -1 ? ordered.slice(ordered.length - len) : ordered.slice(0, len);
            if (validSplit(cols, max, isLat)) {
                return cols;
            }
        }
        return [];
    };
    const assignSplit = (cols: number[], prefix: 'lat' | 'lon') => {
        if (cols.length === 1) {
            roles[cols[0]] = prefix;
        } else {
            const names = ['Deg', 'Min', 'Sec'] as const;
            cols.forEach((c, k) => (roles[c] = `${prefix}${names[k]}` as ColumnRole));
        }
    };
    const latlonCol = st.findIndex((s, c) => free(c) && major(s, 'latlon'));
    if (latlonCol >= 0) {
        roles[latlonCol] = 'latlon';
    } else {
        const latC = st.findIndex((s, c) => free(c) && major(s, 'latC'));
        const lonC = st.findIndex((s, c) => free(c) && major(s, 'lonC'));
        if (latC >= 0) {
            roles[latC] = 'lat';
        }
        if (lonC >= 0) {
            roles[lonC] = 'lon';
        }
        for (const [kind, prefix, max] of [['hemiLat', 'lat', 90], ['hemiLon', 'lon', 180]] as const) {
            if (roles.includes(prefix)) {
                continue;
            }
            const h = st.findIndex((s, c) => free(c) && major(s, kind, 0.9));
            if (h < 0) {
                continue;
            }
            roles[h] = prefix === 'lat' ? 'latHemi' : 'lonHemi';
            let run = numericRun(h - 1, -1, max, prefix === 'lat');
            if (!run.length) {
                run = numericRun(h + 1, 1, max, prefix === 'lat'); // hemisphere before the numbers
            }
            if (run.length) {
                assignSplit(run, prefix);
            }
        }
        // Signed numbers without hemisphere columns
        if (!roles.some(r => r === 'lat' || r === 'latDeg') || !roles.some(r => r === 'lon' || r === 'lonDeg')) {
            const numCols = st.map((s, c) => c).filter(c => free(c) && major(st[c], 'num', 0.9) && st[c].nums.length);
            const allAngles = (c: number, isLat: boolean, share = 0.6) => {
                const cells = rows.map(r => (r[c] ?? '').trim()).filter(Boolean);
                const ok = cells.filter(x => Number.isFinite(parseAngleCell(x, isLat, dc))).length;
                return cells.length > 0 && ok >= share * cells.length && (ok >= 2 || ok === cells.length);
            };
            const hintLat = st.map((_, c) => c).find(c => free(c) && hint[c] === 'lat');
            const hintLon = st.map((_, c) => c).find(c => free(c) && hint[c] === 'lon');
            // Header says lat/lon but the values only fit the other way round
            if (hintLat !== undefined && hintLon !== undefined && allAngles(hintLat, false, 1) && allAngles(hintLon, true, 1) && st[hintLat].nums.filter(v => Math.abs(v) > 90).length >= st[hintLat].nums.length / 2) {
                roles[hintLon] = 'lat';
                roles[hintLat] = 'lon';
                notes.push('The column labelled latitude holds values above 90°: latitude and longitude were swapped.');
            }
            const hLat = hintLat !== undefined && free(hintLat) && allAngles(hintLat, true) ? hintLat : undefined;
            const hLon = hintLon !== undefined && free(hintLon) && allAngles(hintLon, false) ? hintLon : undefined;
            const latDone = roles.some(r => r === 'lat' || r === 'latDeg');
            const lonDone = roles.some(r => r === 'lon' || r === 'lonDeg');
            const splitAfter = (c: number, max: number): number[] => {
                // header "LAT" over a degree column followed by unlabeled minute (/second) columns
                const out = [c];
                for (let k = c + 1; k < n && out.length < 3; k++) {
                    if (!free(k) || (hint[k] && hint[k] !== null) || !major(st[k], 'num', 0.9) || !within(st[k], 59.9999)) {
                        break;
                    }
                    out.push(k);
                }
                if (out.length > 1 && (st[c].ints < st[c].nonEmpty || !within(st[c], max))) {
                    return [c];
                }
                return out;
            };
            if (hLat !== undefined && !latDone) {
                assignSplit(splitAfter(hLat, 90), 'lat');
            }
            if (hLon !== undefined && !lonDone) {
                assignSplit(splitAfter(hLon, 180), 'lon');
            }
            if (!roles.some(r => r === 'lat' || r === 'latDeg') || !roles.some(r => r === 'lon' || r === 'lonDeg')) {
                const fr = numCols.filter(c => free(c));
                // d m d m (whole degrees, minutes < 60), signed degrees
                let done = false;
                for (let k = 0; k + 3 < fr.length && !done; k++) {
                    const [a, b, c2, d] = fr.slice(k, k + 4);
                    if (
                        b === a + 1 && c2 === b + 1 && d === c2 + 1 &&
                        isInt(a) && within(st[a], 90) &&
                        within(st[b], 59.9999) &&
                        isInt(c2) && within(st[c2], 180) &&
                        within(st[d], 59.9999)
                    ) {
                        roles[a] = 'latDeg';
                        roles[b] = 'latMin';
                        roles[c2] = 'lonDeg';
                        roles[d] = 'lonMin';
                        done = true;
                    }
                }
                // Adjacent pair: first within ±90 (or packed), second within ±180 (or packed)
                for (let k = 0; k + 1 < fr.length && !done; k++) {
                    const [a, b] = [fr[k], fr[k + 1]];
                    const okLat = st[a].nums.length && allAngles(a, true, 0.9);
                    const okLon = st[b].nums.length && allAngles(b, false, 0.9);
                    if (okLat && okLon) {
                        roles[a] = 'lat';
                        roles[b] = 'lon';
                        done = true;
                        if (hint[a] !== 'lat' && hint[b] !== 'lon') {
                            guessedOrder = true;
                            notes.push('The coordinate columns have no labels: the first was taken as latitude. If the track looks wrong, use "Swap lat/lon".');
                        }
                    }
                }
            }
        }
    }

    // 3. Name, leg by content
    if (!roles.includes('name')) {
        const c = st.findIndex((s, k) => free(k) && major(s, 'text', 0.6) && s.distinctText >= Math.min(2, s.nonEmpty));
        if (c >= 0) {
            roles[c] = 'name';
        }
    }
    if (!roles.includes('leg')) {
        const c = st.findIndex((s, k) => free(k) && major(s, 'leg', 0.9) && s.nonEmpty > 0);
        if (c >= 0) {
            roles[c] = 'leg';
        }
    }
    const finalRoles: ColumnRole[] = roles.map(r => r ?? 'ignore');

    // Per-row leg data: arriving (first row empty, last filled — RTZ/JRC style) or departing
    let legOf: 'from' | 'to' = 'from';
    const legCols = finalRoles.map((r, c) => (r === 'speed' || r === 'leg' ? c : -1)).filter(c => c >= 0);
    if (legCols.length && rows.length >= 2) {
        const filled = (r: string[]) => legCols.some(c => classify(r[c] ?? '', dc) !== 'empty');
        if (rows.length >= 3 && !filled(rows[0]) && rows.slice(1).every(filled)) {
            legOf = 'to';
        }
    }
    if (data.rows.slice(0, 5).some(r => /exported by JRC/i.test(r.join(' ')))) {
        legOf = 'to';
    }
    const mapping: ColumnMapping = { roles: finalRoles, legOf };
    const res = applyMapping({ ...data, headerRow }, mapping);
    const tried = res.waypoints.length + res.skipped.length;
    let confidence = tried ? res.waypoints.length / tried : 0;
    if (headerRow < 0) {
        confidence *= 0.9;
    }
    if (guessedOrder) {
        confidence *= 0.85;
    }
    return { mapping, headerRow, confidence, notes };
}

export function hasCoordinates(roles: ColumnRole[]): boolean {
    const has = (...r: ColumnRole[]) => r.some(x => roles.includes(x));
    return has('latlon') || (has('lat', 'latDeg') && has('lon', 'lonDeg'));
}

export interface MappedRows {
    waypoints: Waypoint[];
    skipped: SkippedLine[];
    /** For each waypoint, the row index in data.rows */
    rowOf: number[];
}

function joinParts(r: string[], roles: ColumnRole[], prefix: 'lat' | 'lon', dc: boolean): number {
    const isLat = prefix === 'lat';
    const get = (role: ColumnRole) => {
        const c = roles.indexOf(role);
        return c >= 0 ? (r[c] ?? '').trim() : '';
    };
    const hemiCell = get(`${prefix}Hemi` as ColumnRole);
    const hemi = hemiCell ? hemiOf(hemiCell) : null;
    if (hemiCell && !hemi) {
        return NaN;
    }
    const sign = hemi === 'S' || hemi === 'W' ? -1 : 1;
    const single = get(prefix);
    if (roles.includes(prefix)) {
        if (!single) {
            return NaN;
        }
        const v = parseAngleCell(single, isLat, dc);
        if (!Number.isFinite(v)) {
            return NaN;
        }
        if (hemi && v < 0) {
            return NaN;
        }
        return v * sign;
    }
    const strip = (s: string) => s.replace(/[°º˚'′’"″”]/g, '').trim();
    const d = strip(get(`${prefix}Deg` as ColumnRole));
    const m = strip(get(`${prefix}Min` as ColumnRole));
    const s = strip(get(`${prefix}Sec` as ColumnRole));
    if (!d) {
        return NaN;
    }
    const deg = cellNumber(d, dc);
    const min = m ? cellNumber(m, dc) : 0;
    const sec = s ? cellNumber(s, dc) : 0;
    if (![deg, min, sec].every(Number.isFinite) || min < 0 || min >= 60 || sec < 0 || sec >= 60) {
        return NaN;
    }
    const neg = d.startsWith('-');
    const v = (Math.abs(deg) + min / 60 + sec / 3600) * (neg ? -1 : 1) * sign;
    return Math.abs(v) <= (isLat ? 90 : 180) && !(neg && hemi) ? v : NaN;
}

/** Applies a column mapping to the table rows. Rows without any coordinate digits are skipped silently. */
export function applyMapping(data: TableData, mapping: ColumnMapping): MappedRows {
    const { roles } = mapping;
    const dc = data.decimalComma;
    const waypoints: Waypoint[] = [];
    const skipped: SkippedLine[] = [];
    const rowOf: number[] = [];
    const speeds: Array<number | undefined> = [];
    const legs: Array<LegType | undefined> = [];
    if (!hasCoordinates(roles)) {
        return { waypoints, skipped, rowOf };
    }
    const coordCols = roles.map((r, c) => (/^(lat|lon)/.test(r) ? c : -1)).filter(c => c >= 0);
    const idx = (role: ColumnRole) => roles.indexOf(role);
    for (let i = data.headerRow + 1; i < data.rows.length; i++) {
        const r = data.rows[i];
        if (/^\s*\/\//.test(r[0] ?? '')) {
            continue; // comment row (JRC "//")
        }
        if (!coordCols.some(c => /\d/.test(r[c] ?? ''))) {
            continue; // title, units, totals or blank row
        }
        let lat: number;
        let lon: number;
        if (roles.includes('latlon')) {
            const cell = r[idx('latlon')] ?? '';
            const p = parseLatLon(dc ? cell.replace(/(\d),(\d)/g, '$1.$2') : cell);
            lat = p.ok ? p.value.lat : NaN;
            lon = p.ok ? p.value.lon : NaN;
        } else {
            lat = joinParts(r, roles, 'lat', dc);
            lon = joinParts(r, roles, 'lon', dc);
        }
        if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
            skipped.push({
                line: i + 1,
                text: r.join(data.delimiter === '\t' || data.delimiter === 'fixed' || data.delimiter === 'xlsx' || data.delimiter === 'space' ? ' | ' : data.delimiter),
                error: !Number.isFinite(lat) ? 'latitude not recognised' : 'longitude not recognised',
            });
            continue;
        }
        const w: Waypoint = { lat, lon: lon === -180 ? 180 : lon };
        const nameC = idx('name');
        const name = nameC >= 0 ? (r[nameC] ?? '').trim() : '';
        if (name && !/^[*\-–—]+$/.test(name)) {
            w.name = name;
        }
        const spC = idx('speed');
        const sp = spC >= 0 ? cellNumber(r[spC] ?? '', dc) : NaN;
        speeds.push(sp > 0 && sp < 100 ? sp : undefined);
        const legC = idx('leg');
        legs.push(legC >= 0 ? parseLegCell(r[legC] ?? '') : undefined);
        const stC = idx('stay');
        const st = stC >= 0 ? cellNumber(r[stC] ?? '', dc) : NaN;
        if (st > 0) {
            w.stayHours = st;
        }
        waypoints.push(w);
        rowOf.push(i);
    }
    const shift = mapping.legOf === 'to' ? 1 : 0;
    for (let k = 0; k < waypoints.length; k++) {
        const sp = speeds[k + shift];
        const lg = legs[k + shift];
        if (k + shift < waypoints.length) {
            if (sp !== undefined) {
                waypoints[k].speedKn = sp;
            }
            if (lg) {
                waypoints[k].leg = lg;
            }
        }
    }
    return { waypoints, skipped, rowOf };
}

/** Builds a table model from rows; null when no coordinate columns can be inferred. */
export function tableModel(data: TableData): { model: TableModel; notes: string[] } | null {
    const inf = inferMapping(data);
    if (!hasCoordinates(inf.mapping.roles)) {
        return null;
    }
    return {
        model: { data: { ...data, headerRow: inf.headerRow }, mapping: inf.mapping, confidence: inf.confidence },
        notes: inf.notes,
    };
}

export function describeDelimiter(d: string, decimalComma: boolean): string {
    const name = { '\t': 'tab-separated', ';': 'semicolon-separated', ',': 'comma-separated', '|': 'bar-separated', fixed: 'fixed-width', space: 'space-separated', xlsx: 'Excel sheet' }[d] ?? d;
    return `${name}${decimalComma ? ', decimal comma' : ''}`;
}
