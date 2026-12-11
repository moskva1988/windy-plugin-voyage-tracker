/**
 * Table inference: delimiter / decimal separator / header / column-role detection on the
 * layouts officers actually paste or export. Fixtures are our own; layouts follow:
 *  - JRC route sheet CSV: header lines "// ROUTE SHEET exported by JRC ECDIS." and
 *    "// WPT No.,LAT,,,LON,,,PORT[NM],STBD[NM],Arr. Rad[NM],Speed[kn],Sail(RL/GC),ROT[deg/min],
 *    Turn Rad[NM],Time Zone,,Name", degrees / minutes / hemisphere in separate cells, "***" in the
 *    first row's leg fields (as written by MBAdv/multibeam_tools ecdis_converter.py, LGPL — layout
 *    only, and the JRC JAN-7201/9201 manual's "B.10.4 Route File" heading as indexed by search).
 *  - Spreadsheet passage plans (Excel → tab-separated clipboard, ";" + decimal comma in
 *    European locales, Russian headers).
 */
import { describe, expect, it } from 'vitest';
import { importText } from '../src/core/import/detect';
import { applyMapping, inferMapping, parseAngleCell, splitDelimited, splitFixed } from '../src/core/import/table';
import type { ImportOutcome } from '../src/core/import/types';

const pts = (r: ImportOutcome) => r.routes[0]?.waypoints.map(w => [Number(w.lat.toFixed(5)), Number(w.lon.toFixed(5))]) ?? [];

describe('cells', () => {
    it('angle notations', () => {
        expect(parseAngleCell('51.98', true)).toBe(51.98);
        expect(parseAngleCell('51,98', true, true)).toBe(51.98);
        expect(parseAngleCell('5158.80', true)).toBeCloseTo(51.98);
        expect(parseAngleCell('00403.00', false)).toBeCloseTo(4.05);
        expect(parseAngleCell('0035.2', true)).toBeCloseTo(35.2 / 60); // packed, not decimal
        expect(parseAngleCell("51°58.8'N", true)).toBeCloseTo(51.98);
        expect(parseAngleCell('51-58.8N', true)).toBeCloseTo(51.98);
        expect(parseAngleCell('N51 58.8', true)).toBeCloseTo(51.98);
        expect(parseAngleCell('005 30.0 W', false)).toBeCloseTo(-5.5);
        expect(parseAngleCell('51 58,8 с.ш.', true, true)).toBeCloseTo(51.98);
        expect(parseAngleCell('95', true)).toBeNaN();
    });
    it('delimiter and decimal comma detection', () => {
        const d = splitDelimited('Name;Lat;Lon\nA;51,98;4,05\nB;49,9;-5,5\n')!;
        expect(d.delimiter).toBe(';');
        expect(d.decimalComma).toBe(true);
        const t = splitDelimited('a\tb\tc\n1\t2\t3\n4\t5\t6')!;
        expect(t.delimiter).toBe('\t');
        expect(splitDelimited('"x, y",1,2\n"z",3,4')!.rows[0]).toEqual(['x, y', '1', '2']);
    });
});

describe('table layouts', () => {
    it('1. ";" with decimal commas and a header', () => {
        const r = importText('Name;Lat;Lon;Speed\nRotterdam;51,98;4,05;12,5\nLizard;49,9;-5,5;13\n');
        expect(r.format).toBe('Table (semicolon-separated, decimal comma)');
        expect(pts(r)).toEqual([[51.98, 4.05], [49.9, -5.5]]);
        expect(r.routes[0].waypoints[0]).toMatchObject({ name: 'Rotterdam', speedKn: 12.5 });
    });
    it('2. JRC route sheet: split deg/min/hemisphere, "//" comments, arriving-leg fields', () => {
        const csv = [
            '// ROUTE SHEET exported by JRC ECDIS.',
            '// << NOTE >> This strings // indicate comment column/cells. You can edit freely.',
            '// 2027-01-01 00:00:00<Normal>,TESTROUTE',
            '// WPT No.,LAT,,,LON,,,PORT[NM],STBD[NM],Arr. Rad[NM],Speed[kn],Sail(RL/GC),ROT[deg/min],Turn Rad[NM],Time Zone,,Name',
            '0,10,30.000,N,20,15.000,E,***,***,***,***,***,***,***,+09:00,,START',
            '1,11,0.000,N,21,0.000,E,0.10,0.10,0.50,12.0,GC,30.0,0.50,+09:00,,MID',
            '2,12,0.000,S,22,0.000,W,0.10,0.10,0.50,14.0,RL,30.0,0.50,+09:00,,END',
        ].join('\r\n');
        const r = importText(csv);
        expect(r.format).toBe('JRC ECDIS route sheet (CSV)');
        expect(pts(r)).toEqual([[10.5, 20.25], [11, 21], [-12, -22]]);
        expect(r.routes[0].waypoints).toEqual([
            { lat: 10.5, lon: 20.25, name: 'START', speedKn: 12, leg: 'GC' },
            { lat: 11, lon: 21, name: 'MID', speedKn: 14, leg: 'RL' },
            { lat: -12, lon: -22, name: 'END' },
        ]);
        expect(r.table?.mapping.legOf).toBe('to');
    });
    it('3. header-less signed decimals with names', () => {
        const r = importText('Rotterdam,51.98,4.05\nLizard,49.9,-5.5\nFinisterre,43.0,-9.5\n');
        expect(pts(r)).toEqual([[51.98, 4.05], [49.9, -5.5], [43, -9.5]]);
        expect(r.routes[0].waypoints[2].name).toBe('Finisterre');
        expect(r.notes.join(' ')).toMatch(/no labels/);
    });
    it('4. Russian headers, ";" and hemisphere letters С/В', () => {
        const r = importText('№;Название;Широта;Долгота;Скорость, уз\n1;Кронштадт;59 59,0 С;029 46,0 В;10\n2;Гогланд;60 05,0 С;027 00,0 В;12\n');
        expect(pts(r)).toEqual([[59.98333, 29.76667], [60.08333, 27]]);
        expect(r.routes[0].waypoints[0]).toMatchObject({ name: 'Кронштадт', speedKn: 10 });
    });
    it('5. fixed-width text', () => {
        const txt = [
            'PASSAGE PLAN  MV TEST',
            'WP  NAME          LAT          LON         SPD',
            ' 1  PILOT         51 58.80 N   004 03.00 E  12.0',
            ' 2  NORTH HINDER  51 41.00 N   002 35.00 E  13.5',
            ' 3  DOVER STRAIT  51 00.00 N   001 30.00 E  13.5',
        ].join('\n');
        const r = importText(txt);
        expect(r.format).toMatch(/fixed-width|space/);
        expect(pts(r)).toEqual([[51.98, 4.05], [51.68333, 2.58333], [51, 1.5]]);
    });
    it('6. tab-separated from Excel, header WPT/Latitude/Longitude/RL-GC', () => {
        const r = importText('WPT\tLatitude\tLongitude\tRL/GC\tSpeed\n1\t36°00.0\'N\t005°36.0\'W\tRL\t12\n2\t37°00.0\'N\t010°00.0\'W\tGC\t13\n3\t38°42.0\'N\t009°20.0\'W\t\t\n');
        expect(pts(r)).toEqual([[36, -5.6], [37, -10], [38.7, -9.33333]]);
        expect(r.routes[0].waypoints[0]).toMatchObject({ leg: 'RL', speedKn: 12 });
        expect(r.routes[0].waypoints[1]).toMatchObject({ leg: 'GC', speedKn: 13 });
        expect(r.table?.mapping.legOf).toBe('from');
    });
    it('7. title lines, units row and a totals row are ignored', () => {
        const csv = 'Passage plan Rotterdam - Lisbon\n,\nNo,Name,Lat,Lon,Dist\n,,deg,deg,NM\n1,A,51.98,4.05,\n2,B,49.9,-5.5,250.1\n3,C,38.7,-9.3,700\nTotal,,,,950.1\n';
        const r = importText(csv);
        expect(pts(r)).toEqual([[51.98, 4.05], [49.9, -5.5], [38.7, -9.3]]);
        expect(r.skipped).toEqual([]);
    });
    it('8. packed DDMM.mmm with hemisphere columns', () => {
        const r = importText('5158.800,N,00403.000,E\n4954.000,N,00530.000,W\n');
        expect(pts(r)).toEqual([[51.98, 4.05], [49.9, -5.5]]);
    });
    it('9. hemisphere prefix inside the cells', () => {
        const r = importText('Pt;Lat;Lon\nA;N51 58.8;E004 03.0\nB;N49 54.0;W005 30.0\n');
        expect(pts(r)).toEqual([[51.98, 4.05], [49.9, -5.5]]);
    });
    it('10. DD-MM.mmm notation', () => {
        const r = importText('A,51-58.8N,004-03.0E\nB,49-54.0N,005-30.0W\n');
        expect(pts(r)).toEqual([[51.98, 4.05], [49.9, -5.5]]);
    });
    it('11. degrees / minutes / seconds / hemisphere in separate columns', () => {
        const r = importText('Lat d;m;s;NS;Lon d;m;s;EW\n51;58;48;N;4;3;0;E\n49;54;0;N;5;30;0;W\n');
        expect(pts(r)).toEqual([[51.98, 4.05], [49.9, -5.5]]);
    });
    it('12. hemisphere column before the numbers', () => {
        const r = importText('N,51,58.8,E,4,3.0\nS,33,51.6,E,151,12.6\n');
        expect(pts(r)).toEqual([[51.98, 4.05], [-33.86, 151.21]]);
    });
    it('13. one "Position" column holding lat and lon', () => {
        const r = importText('WP;Position;Remarks\nA;51 58.8 N 004 03.0 E;pilot\nB;49 54.0 N 005 30.0 W;\n');
        expect(pts(r)).toEqual([[51.98, 4.05], [49.9, -5.5]]);
        expect(r.table?.mapping.roles.slice(0, 2)).toEqual(['name', 'latlon']);
    });
    it('14. header-less signed degrees and minutes in four columns', () => {
        const r = importText('51,58.8,-5,30.0\n50,10.5,-6,0.0\n');
        expect(pts(r)).toEqual([[51.98, -5.5], [50.175, -6]]);
    });
    it('15. space-separated numbers', () => {
        const r = importText('1 51.98 4.05\n2 49.90 -5.50\n3 43.00 -9.50\n');
        expect(pts(r)).toEqual([[51.98, 4.05], [49.9, -5.5], [43, -9.5]]);
    });
    it('16. latitude/longitude headers swapped in the file → corrected with a note', () => {
        const r = importText('Lat,Lon\n139.75,35.2\n140.1,35.5\n');
        expect(pts(r)).toEqual([[35.2, 139.75], [35.5, 140.1]]);
        expect(r.notes.join(' ')).toMatch(/swapped/);
    });
    it('17. Excel copy with decimal comma, tab, missing optional fields, blank lines', () => {
        const r = importText('Name\tLat\tLon\tSpeed\n\nA\t-33,86\t151,21\t\nB\t-34,5\t152\t14,5\n\n');
        expect(pts(r)).toEqual([[-33.86, 151.21], [-34.5, 152]]);
        expect(r.routes[0].waypoints[1].speedKn).toBe(14.5);
        expect(r.routes[0].waypoints[0].speedKn).toBeUndefined();
    });
    it('18. a bad row is reported, the others imported', () => {
        const r = importText('Name,Lat,Lon\nA,51.98,4.05\nB,99.0,4.0\nC,49.9,-5.5\n');
        expect(pts(r)).toEqual([[51.98, 4.05], [49.9, -5.5]]);
        expect(r.skipped).toHaveLength(1);
        expect(r.skipped[0].line).toBe(3);
    });
    it('negative: a table without coordinates', () => {
        const r = importText('Name,Value\nfoo,1\nbar,2\n');
        expect(r.ok).toBe(false);
    });
});

describe('editable mapping', () => {
    it('re-applies a changed mapping (live re-parse)', () => {
        const data = splitDelimited('a,51.98,4.05\nb,49.9,-5.5\n')!;
        const inf = inferMapping(data);
        expect(inf.mapping.roles).toEqual(['name', 'lat', 'lon']);
        const swapped = applyMapping({ ...data, headerRow: inf.headerRow }, { roles: ['name', 'lon', 'lat'], legOf: 'from' });
        expect(swapped.waypoints[0]).toMatchObject({ lat: 4.05, lon: 51.98 });
        expect(applyMapping(data, { roles: ['ignore', 'ignore', 'ignore'], legOf: 'from' }).waypoints).toEqual([]);
    });
    it('splitFixed column boundaries', () => {
        const d = splitFixed('A    1.5   2.5\nBB   3.5  10.5\n')!;
        expect(d.rows[1]).toEqual(['BB', '3.5', '10.5']);
    });
});
