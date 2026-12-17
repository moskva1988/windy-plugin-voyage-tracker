/**
 * Route import pipeline: bytes or text in, an ImportOutcome out. The format is detected from the
 * content, never from the file extension (the extension is only used to word error messages).
 *
 * Detection order:
 *  1. ZIP signature → RTZP (the .rtz inside), KMZ (doc.kml / first .kml), XLSX (sheets)
 *  2. Known binary signatures / binary content → explanatory error
 *  3. Text decoding (BOM, UTF-8, UTF-16, Shift-JIS / Windows-1251 / Windows-1252 fallback)
 *  4. XML → by root element: RTZ <route>, GPX <gpx>, KML <kml>, Transas RT3 (<WayPoints>),
 *     else a generic scan for repeated elements with lat/lon
 *  5. JSON → voyage-tracker exchange (whole voyage), GeoJSON
 *  6. Voyage link / token
 *  7. NMEA 0183 WPL/RTE sentences
 *  8. Tables: delimited (tab ; | ,), then fixed-width / space-separated
 *  9. One waypoint per line (the plugin's text format)
 * 10. Free text: coordinate pairs with hemisphere letters anywhere in the text
 */
import { parseWaypointLine } from '../coords';
import { looksLikeExchange, parseExchangeText } from '../exchange';
import type { Waypoint } from '../voyage';
import { binarySignature, decodeBytes, isZip, looksBinary, normaliseText } from './bytes';
import { scanFreeText } from './freetext';
import { isGeoJson, parseGeoJson } from './geojson';
import { parseGpxTree } from './gpx';
import { parseKmlTree } from './kml';
import { looksLikeNmea, parseNmea } from './nmea';
import { isRtz, parseRtzTree } from './rtz';
import { applyMapping, describeDelimiter, splitDelimited, splitFixed, tableModel } from './table';
import type { ImportOutcome, SkippedLine, TableData } from './types';
import { readXlsx } from './xlsx';
import { parseXml, XmlError } from './xml';
import { isRt3, parseRt3Tree, scanXml } from './xmlscan';
import { findEntry, listZip, readZipEntry, ZipError } from './zip';

const RTZ_HINT =
    'Export the route from the ECDIS as RTZ (IEC 61174 route exchange — every ECDIS type-approved to IEC 61174:2015 can do this), or as GPX / CSV, and open that file.';

function fail(format: string, error: string, notes: string[] = []): ImportOutcome {
    return { ok: false, format, basis: 'heuristic', routes: [], notes, skipped: [], error };
}

const ext = (fileName?: string) => (fileName ?? '').toLowerCase().split('.').pop() ?? '';

function binaryHint(fileName: string | undefined): string {
    const e = ext(fileName);
    const known: Record<string, string> = {
        rt3: 'This is a binary Transas / Wärtsilä RT3 route (only the XML variant can be read).',
        rt4: 'This Transas RT4 file is binary.',
        xls: 'Old Excel .xls files cannot be read: save the sheet as .xlsx or CSV.',
        rou: 'MARIS ECDIS900 .rou routes are not publicly documented.',
        tot: 'Totem .tot routes are not publicly documented.',
        rta: 'This route file is in an undocumented binary format.',
        rtm: 'This route file is in an undocumented binary format.',
        rtn: 'This route file is in an undocumented binary format.',
        rte: 'This .rte route file is in an undocumented binary format.',
    };
    return known[e] ?? 'This file is binary and not a known route format.';
}

/** Main entry point. `fileName` is only used for messages. */
export async function importRoute(input: Uint8Array | string, fileName?: string): Promise<ImportOutcome> {
    if (typeof input === 'string') {
        return importText(input, fileName);
    }
    if (input.length === 0) {
        return fail('empty', 'The file is empty.');
    }
    if (isZip(input)) {
        return importZip(input, fileName);
    }
    const sig = binarySignature(input);
    if (sig) {
        const extra = /PDF/.test(sig)
            ? ' Open it in a PDF viewer, select the waypoint table, copy it and use "Paste voyage".'
            : /xls/.test(sig)
              ? ' Save the sheet as .xlsx or CSV and open that.'
              : ` ${RTZ_HINT}`;
        return fail('binary', `This is ${sig}, not a route file.${extra}`);
    }
    if (looksBinary(input)) {
        return fail('binary', `${binaryHint(fileName)} ${RTZ_HINT}`);
    }
    const { text, encoding } = decodeBytes(input);
    const out = importText(text, fileName);
    if (!/^UTF-8$/.test(encoding)) {
        out.notes.unshift(`Text encoding: ${encoding}.`);
    }
    return out;
}

async function importZip(bytes: Uint8Array, fileName?: string): Promise<ImportOutcome> {
    try {
        const entries = listZip(bytes);
        const rtz = findEntry(entries, n => n.endsWith('.rtz'));
        if (rtz) {
            const r = importText(decodeBytes(await readZipEntry(bytes, rtz)).text, rtz.name);
            r.format = `${r.format} in RTZP package`;
            const more = entries.filter(e => e.name.toLowerCase().endsWith('.rtz')).length;
            if (more > 1) {
                r.notes.push(`The package holds ${more} .rtz files; "${rtz.name}" was read.`);
            }
            return r;
        }
        const kml = findEntry(entries, n => n === 'doc.kml') ?? findEntry(entries, n => n.endsWith('.kml'));
        if (kml) {
            const r = importText(decodeBytes(await readZipEntry(bytes, kml)).text, kml.name);
            r.format = `${r.format} in KMZ`;
            return r;
        }
        if (findEntry(entries, n => n === 'xl/workbook.xml')) {
            return importSheets(bytes, entries);
        }
        if (findEntry(entries, n => n === 'content.xml') && findEntry(entries, n => n === 'mimetype')) {
            return fail('ODS', 'OpenDocument spreadsheets are not read: save the sheet as .xlsx or CSV.');
        }
        const inner = findEntry(entries, n => /\.(gpx|csv|txt|xml|json|geojson|tsv)$/.test(n));
        if (inner) {
            const r = importText(decodeBytes(await readZipEntry(bytes, inner)).text, inner.name);
            r.format = `${r.format} in ZIP (${inner.name})`;
            return r;
        }
        return fail('ZIP', `The archive${fileName ? ` ${fileName}` : ''} contains no .rtz, .kml, .gpx, .csv or Excel sheet.`);
    } catch (e) {
        if (e instanceof ZipError) {
            return fail('ZIP', `${e.message} ${RTZ_HINT}`);
        }
        throw e;
    }
}

async function importSheets(bytes: Uint8Array, entries: ReturnType<typeof listZip>): Promise<ImportOutcome> {
    const sheets = await readXlsx(bytes, entries);
    let best: { out: ImportOutcome; count: number } | null = null;
    for (const s of sheets) {
        const data: TableData = {
            rows: s.rows,
            delimiter: 'xlsx',
            decimalComma: false,
            headerRow: -1,
            columnCount: s.rows.reduce((m, r) => Math.max(m, r.length), 0),
        };
        const t = tableModel(data);
        if (!t) {
            continue;
        }
        const res = applyMapping(t.model.data, t.model.mapping);
        if (!best || res.waypoints.length > best.count) {
            best = {
                count: res.waypoints.length,
                out: {
                    ok: res.waypoints.length > 0,
                    format: `Excel sheet "${s.name}"`,
                    basis: 'heuristic',
                    routes: [{ waypoints: res.waypoints }],
                    notes: [...t.notes, ...(sheets.length > 1 ? [`The workbook has ${sheets.length} sheets; "${s.name}" had the most waypoints.`] : [])],
                    skipped: res.skipped,
                    table: t.model,
                },
            };
        }
    }
    return best && best.count > 0
        ? best.out
        : fail('Excel', 'No sheet in this workbook has recognisable latitude/longitude columns. Check that the positions are in their own columns.');
}

function extractToken(text: string): string | null {
    const t = text.trim();
    // release, dev and beta builds (windy.com/plugin/voyage-tracker[-dev|-beta]/<token>)
    const m = /\/plugin\/voyage-tracker(?:-dev|-beta)?\/([12][A-Za-z0-9_-]+)/.exec(t);
    if (m) {
        return m[1];
    }
    return /^[12][A-Za-z0-9_-]{16,}$/.test(t) ? t : null;
}

/** Text input (pasted or decoded). */
export function importText(raw: string, fileName?: string): ImportOutcome {
    const text = normaliseText(raw);
    const t = text.trim();
    if (!t) {
        return fail('empty', 'Nothing to import — the text is empty.');
    }
    // XML
    if (t.startsWith('<')) {
        let root;
        try {
            root = parseXml(t);
        } catch (e) {
            if (e instanceof XmlError) {
                return fail('XML', `The XML could not be read: ${e.message}`);
            }
            throw e;
        }
        const name = root.name.toLowerCase();
        if (isRtz(root)) {
            return parseRtzTree(root);
        }
        if (name === 'gpx') {
            return parseGpxTree(root);
        }
        if (name === 'kml' || (name === 'document' && /kml/i.test(JSON.stringify(root.attrs)))) {
            return parseKmlTree(root);
        }
        if (isRt3(root)) {
            return parseRt3Tree(root);
        }
        if (name === 'html') {
            return fail('HTML', 'This is a web page, not a route file. Save or export the route itself.');
        }
        return scanXml(root, `XML <${root.qname}>`);
    }
    // JSON
    if (t.startsWith('{') || t.startsWith('[')) {
        if (looksLikeExchange(t)) {
            const r = parseExchangeText(t);
            if (!r.ok) {
                return fail('Voyage JSON', `Cannot import the voyage: ${r.errors.slice(0, 3).join(' ')}`);
            }
            return { ok: true, format: 'Voyage JSON', basis: 'spec', routes: [], notes: r.warnings, skipped: [], voyage: r.voyage };
        }
        let data: unknown;
        try {
            data = JSON.parse(t);
        } catch (e) {
            return fail('JSON', `Not valid JSON: ${(e as Error).message}`);
        }
        if (isGeoJson(data)) {
            return parseGeoJson(data);
        }
        return fail('JSON', 'This JSON is neither a Voyage Tracker voyage nor GeoJSON.');
    }
    const token = extractToken(t);
    if (token) {
        return { ok: true, format: 'Voyage link', basis: 'spec', routes: [], notes: [], skipped: [], linkToken: token };
    }
    if (looksLikeNmea(t)) {
        return parseNmea(t);
    }
    return importPlainText(text, fileName);
}

function lineParse(text: string): { waypoints: Waypoint[]; skipped: SkippedLine[] } {
    const waypoints: Waypoint[] = [];
    const skipped: SkippedLine[] = [];
    text.split('\n').forEach((raw, i) => {
        const line = raw.trim();
        if (!line || line.startsWith('#') || line.startsWith('//')) {
            return;
        }
        const r = parseWaypointLine(line);
        if (r.ok) {
            waypoints.push({ lat: r.value.lat, lon: r.value.lon, ...(r.value.name ? { name: r.value.name } : {}) });
        } else {
            skipped.push({ line: i + 1, text: line, error: r.error });
        }
    });
    return { waypoints, skipped };
}

function tableOutcome(data: TableData): { out: ImportOutcome; count: number; confidence: number } | null {
    const t = tableModel(data);
    if (!t) {
        return null;
    }
    const res = applyMapping(t.model.data, t.model.mapping);
    const jrc = data.rows.slice(0, 5).some(r => /exported by JRC/i.test(r.join(' ')));
    return {
        count: res.waypoints.length,
        confidence: t.model.confidence,
        out: {
            ok: res.waypoints.length > 0,
            format: jrc ? 'JRC ECDIS route sheet (CSV)' : `Table (${describeDelimiter(data.delimiter, data.decimalComma)})`,
            basis: jrc ? 'open-source' : 'heuristic',
            routes: [{ waypoints: res.waypoints }],
            notes: t.notes,
            skipped: res.skipped,
            table: t.model,
        },
    };
}

function importPlainText(text: string, fileName?: string): ImportOutcome {
    const tables = [splitDelimited(text), splitFixed(text)]
        .filter((d): d is TableData => !!d)
        .map(tableOutcome)
        .filter((x): x is NonNullable<typeof x> => !!x && x.count >= 2);
    const good = tables.find(x => x.confidence >= 0.6);
    if (good) {
        return good.out;
    }
    const lines = lineParse(text);
    if (lines.waypoints.length >= 2 && lines.skipped.length <= lines.waypoints.length) {
        return {
            ok: true,
            format: 'Text (one waypoint per line)',
            basis: 'spec',
            routes: [{ waypoints: lines.waypoints }],
            notes: [],
            skipped: lines.skipped,
        };
    }
    if (tables.length) {
        const best = tables.sort((a, b) => b.count - a.count)[0];
        best.out.notes.push('The columns were hard to recognise — check the column assignment.');
        return best.out;
    }
    const free = scanFreeText(text);
    if (free.waypoints.length >= 1) {
        return {
            ok: true,
            format: 'Free text (coordinates found in the text)',
            basis: 'heuristic',
            routes: [{ waypoints: free.waypoints }],
            notes: ['Positions were picked out of free text in order of appearance. Check that none are missing or doubled.'],
            skipped: [],
        };
    }
    if (lines.waypoints.length === 1) {
        return { ok: true, format: 'Text (one waypoint per line)', basis: 'spec', routes: [{ waypoints: lines.waypoints }], notes: [], skipped: lines.skipped };
    }
    const e = ext(fileName);
    return fail(
        'unknown',
        `No waypoints found${fileName ? ` in ${fileName}` : ''}. Positions need a recognisable form, e.g. "35 12.5 N 139 45.2 E", "35°12.5'N", "3512.5N" or two columns with latitude and longitude.${e && !/^(txt|csv|tsv)$/.test(e) ? ` ${RTZ_HINT}` : ''}`,
    );
}
