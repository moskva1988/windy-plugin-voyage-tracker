/**
 * XLSX (Office Open XML SpreadsheetML, ECMA-376 Part 1): reads cell values of every worksheet
 * into string rows — shared strings (xl/sharedStrings.xml), inline strings, numbers, booleans.
 * Formulas are read by their cached value <v>. Styles/number formats are not applied (a cell
 * formatted as 35°12.5' but stored as the number 35.2083 comes out as 35.2083).
 */
import { decodeBytes } from './bytes';
import { allText, attr, children, descendants, parseXml } from './xml';
import { findEntry, readZipEntry } from './zip';
import type { ZipEntry } from './zip';

export interface Sheet {
    name: string;
    rows: string[][];
}

function colIndex(ref: string): number {
    const m = /^([A-Z]+)/i.exec(ref);
    if (!m) {
        return -1;
    }
    let n = 0;
    for (const ch of m[1].toUpperCase()) {
        n = n * 26 + (ch.charCodeAt(0) - 64);
    }
    return n - 1;
}

async function text(zip: Uint8Array, e: ZipEntry | undefined): Promise<string> {
    return e ? decodeBytes(await readZipEntry(zip, e)).text : '';
}

export async function readXlsx(zip: Uint8Array, entries: ZipEntry[]): Promise<Sheet[]> {
    const shared: string[] = [];
    const ssXml = await text(zip, findEntry(entries, n => n === 'xl/sharedstrings.xml'));
    if (ssXml) {
        for (const si of children(parseXml(ssXml), 'si')) {
            // Rich text runs <r><t> are concatenated; phonetic runs <rPh> are skipped
            const parts = si.children.filter(c => c.name === 't' || c.name === 'r').map(c => (c.name === 't' ? c.text : descendants(c, 't').map(t => t.text).join('')));
            shared.push(parts.join(''));
        }
    }
    // Sheet names and order from workbook.xml + relationships
    const names = new Map<string, string>();
    const order: string[] = [];
    const wbXml = await text(zip, findEntry(entries, n => n === 'xl/workbook.xml'));
    const relXml = await text(zip, findEntry(entries, n => n === 'xl/_rels/workbook.xml.rels'));
    if (wbXml && relXml) {
        const rels = new Map<string, string>();
        for (const r of descendants(parseXml(relXml), 'Relationship')) {
            const target = (attr(r, 'Target') ?? '').replace(/^\/?(xl\/)?/, 'xl/').toLowerCase();
            rels.set(attr(r, 'Id') ?? '', target);
        }
        for (const s of descendants(parseXml(wbXml), 'sheet')) {
            const target = rels.get(attr(s, 'id') ?? '');
            if (target) {
                names.set(target, attr(s, 'name') ?? target);
                order.push(target);
            }
        }
    }
    if (!order.length) {
        entries
            .map(e => e.name.toLowerCase())
            .filter(n => /^xl\/worksheets\/sheet\d+\.xml$/.test(n))
            .sort((a, b) => Number(/\d+/.exec(a.slice(14))?.[0]) - Number(/\d+/.exec(b.slice(14))?.[0]))
            .forEach(n => order.push(n));
    }
    const sheets: Sheet[] = [];
    for (const path of order) {
        const xml = await text(zip, findEntry(entries, n => n === path));
        if (!xml) {
            continue;
        }
        const rows: string[][] = [];
        for (const row of descendants(parseXml(xml), 'row')) {
            const r: string[] = [];
            row.children
                .filter(c => c.name === 'c')
                .forEach((c, k) => {
                    const ref = attr(c, 'r');
                    const col = ref ? colIndex(ref) : k;
                    const t = attr(c, 't') ?? 'n';
                    const v = c.children.find(x => x.name === 'v');
                    let val = '';
                    if (t === 's') {
                        val = shared[Number(v?.text ?? -1)] ?? '';
                    } else if (t === 'inlineStr') {
                        const is = c.children.find(x => x.name === 'is');
                        val = is ? allText(is) : '';
                    } else if (t === 'b') {
                        val = v?.text === '1' ? 'TRUE' : 'FALSE';
                    } else {
                        val = v ? v.text : '';
                    }
                    while (r.length < col) {
                        r.push('');
                    }
                    r[col] = val.trim();
                });
            const rowNo = Number(attr(row, 'r'));
            while (Number.isFinite(rowNo) && rows.length < rowNo - 1) {
                rows.push([]);
            }
            rows.push(r);
        }
        sheets.push({ name: names.get(path) ?? path, rows });
    }
    return sheets;
}
