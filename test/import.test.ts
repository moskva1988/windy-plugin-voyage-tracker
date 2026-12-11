/**
 * Route import pipeline: one block per format, each with a clean file, a messy real-world
 * variant and a negative case. All fixtures are written here with our own coordinates; their
 * structure follows the documents cited per block. No third-party sample files are copied.
 */
import { describe, expect, it } from 'vitest';
import { importRoute, importText } from '../src/core/import/detect';
import { decodeBytes } from '../src/core/import/bytes';
import { listZip, readZipEntry } from '../src/core/import/zip';
import { parseXml } from '../src/core/import/xml';
import { durationHours } from '../src/core/import/rtz';
import { buildZip } from './zipBuilder';

const enc = (s: string) => new TextEncoder().encode(s);
const close = (a: number, b: number, eps = 1e-6) => Math.abs(a - b) < eps;

// ------------------------------------------------------------------ ZIP reader
describe('ZIP reader (PKWARE APPNOTE)', () => {
    it('lists and reads stored and deflated entries', async () => {
        const zip = buildZip([
            { name: 'a.txt', data: 'stored entry', method: 0 },
            { name: 'dir/b.txt', data: 'deflated entry '.repeat(50), method: 8 },
            { name: 'ü.txt', data: 'utf-8 name', method: 8 },
        ]);
        const entries = listZip(zip);
        expect(entries.map(e => e.name)).toEqual(['a.txt', 'dir/b.txt', 'ü.txt']);
        expect(new TextDecoder().decode(await readZipEntry(zip, entries[0]))).toBe('stored entry');
        expect(new TextDecoder().decode(await readZipEntry(zip, entries[1]))).toBe('deflated entry '.repeat(50));
        expect(entries[1].compressedSize).toBeLessThan(entries[1].size);
    });
    it('reports a truncated archive', async () => {
        const zip = buildZip([{ name: 'r.rtz', data: '<route/>' }]);
        const r = await importRoute(zip.subarray(0, zip.length - 10), 'r.rtzp');
        expect(r.ok).toBe(false);
        expect(r.error).toMatch(/damaged|incomplete/);
    });
});

// ------------------------------------------------------------------ text decoding
describe('text decoding', () => {
    it('handles BOMs, UTF-16 and legacy code pages', () => {
        expect(decodeBytes(new Uint8Array([0xef, 0xbb, 0xbf, 0x41])).text).toBe('A');
        const u16 = new Uint8Array([0xff, 0xfe, 0x41, 0, 0x42, 0]);
        expect(decodeBytes(u16).text).toBe('AB');
        // "Широта" in Windows-1251
        const cp1251 = new Uint8Array([0xd8, 0xe8, 0xf0, 0xee, 0xf2, 0xe0]);
        expect(decodeBytes(cp1251)).toEqual({ text: 'Широта', encoding: 'Windows-1251' });
        // "東京" in Shift-JIS
        expect(decodeBytes(new Uint8Array([0x93, 0x8c, 0x8b, 0x9e])).text).toBe('東京');
    });
});

// ------------------------------------------------------------------ RTZ
// Structure: IEC PAS 61174-1:2021 §4.5 and the CIRM RTZ schemas 1.0 / 1.1 / 1.2 (namespaces
// http://www.cirm.org/RTZ/1/0, /1/1, /1/2). §4.1: each waypoint except the first carries the leg
// FROM the previous waypoint. Schedules: Schedule > manual|calculated > scheduleElement
// (waypointId, etd, eta, speed, stay as xs:duration).
const RTZ11 = `<?xml version="1.0" encoding="UTF-8"?>
<route xmlns="http://www.cirm.org/RTZ/1/1" version="1.1">
  <routeInfo routeName="TEST-AB" vesselName="MV Test"/>
  <waypoints>
    <defaultWaypoint radius="0.5"><leg portsideXTD="0.1" starboardXTD="0.1" geometryType="Loxodrome"/></defaultWaypoint>
    <waypoint id="10" name="Alpha Pilot"><position lat="10.5" lon="20.25"/></waypoint>
    <waypoint id="11" name="Bravo"><position lat="11.0" lon="21.0"/><leg geometryType="Orthodrome" speedMax="15"/></waypoint>
    <waypoint id="12" name="Charlie"><position lat="12.0" lon="22.0"/></waypoint>
    <waypoint id="13" name="Delta Pilot"><position lat="12.5" lon="23.0"/><leg geometryType="Loxodrome"/></waypoint>
  </waypoints>
  <schedules>
    <schedule id="1" name="Optimised">
      <calculated>
        <scheduleElement waypointId="10" etd="2027-01-01T00:00:00Z"/>
        <scheduleElement waypointId="11" eta="2027-01-01T05:00:00Z"/>
      </calculated>
    </schedule>
    <schedule id="2" name="Plan">
      <manual>
        <scheduleElement waypointId="10" etd="2027-01-02T06:30:00Z"/>
        <scheduleElement waypointId="11" speed="12.5"/>
        <scheduleElement waypointId="12" speed="13" stay="PT2H30M"/>
        <scheduleElement waypointId="13" speed="11"/>
      </manual>
    </schedule>
  </schedules>
</route>`;

describe('RTZ', () => {
    it('1.1: names, leg types (arriving → previous), default leg, manual schedule', async () => {
        const r = await importRoute(enc(RTZ11), 'x.rtz');
        expect(r.ok).toBe(true);
        expect(r.format).toBe('RTZ 1.1');
        expect(r.basis).toBe('spec');
        const rt = r.routes[0];
        expect(rt.name).toBe('TEST-AB');
        expect(rt.etd).toBe(Date.parse('2027-01-02T06:30:00Z'));
        expect(rt.timingSource).toBe('schedule "Plan" (manual)');
        expect(rt.waypoints).toEqual([
            { lat: 10.5, lon: 20.25, name: 'Alpha Pilot', leg: 'GC', speedKn: 12.5 },
            // waypoint 12 has no leg element → defaultWaypoint geometryType Loxodrome
            { lat: 11, lon: 21, name: 'Bravo', leg: 'RL', speedKn: 13 },
            { lat: 12, lon: 22, name: 'Charlie', leg: 'RL', speedKn: 11, stayHours: 2.5 },
            { lat: 12.5, lon: 23, name: 'Delta Pilot' },
        ]);
        expect(r.notes.join(' ')).toMatch(/2 schedules/);
    });
    it('1.0 messy: BOM, CRLF, prefixed namespace, misspelt sheduleElement, calculated ETAs only', async () => {
        const xml =
            '﻿<?xml version="1.0"?>\r\n<rtz:route xmlns:rtz="http://www.cirm.org/RTZ/1/0" version="1.0">\r\n' +
            '<rtz:routeInfo routeName="Messy"/>\r\n<rtz:waypoints>\r\n' +
            '<rtz:waypoint id="1"><rtz:position lat="0" lon="0"/></rtz:waypoint>\r\n' +
            '<rtz:waypoint id="2" name="B"><rtz:position lat="0" lon="1"/><rtz:leg geometryType="Loxodrome"/></rtz:waypoint>\r\n' +
            '<rtz:waypoint id="3"><rtz:position lat="1" lon="1"/></rtz:waypoint>\r\n' +
            '</rtz:waypoints><rtz:schedules><rtz:schedule id="7"><rtz:calculated>' +
            '<rtz:sheduleElement waypointId="1" etd="2027-03-01T00:00:00Z"/>' +
            '<rtz:sheduleElement waypointId="2" eta="2027-03-01T06:00:00Z"/>' +
            '<rtz:sheduleElement waypointId="3" eta="2027-03-01T12:00:00Z"/>' +
            '</rtz:calculated></rtz:schedule></rtz:schedules></rtz:route>';
        const bytes = new Uint8Array([0xef, 0xbb, 0xbf, ...enc(xml.slice(1))]);
        const r = await importRoute(bytes, 'messy.rtz');
        expect(r.ok).toBe(true);
        expect(r.format).toBe('RTZ 1.0');
        const w = r.routes[0].waypoints;
        expect(w).toHaveLength(3);
        expect(w[0].name).toBeUndefined();
        expect(w[0].leg).toBe('RL');
        // 60.1 NM of equator in 6 h ≈ 10.0 kn, derived from the ETAs
        expect(w[0].speedKn).toBeCloseTo(10, 0);
        expect(w[1].speedKn).toBeGreaterThan(9);
        expect(r.routes[0].etd).toBe(Date.parse('2027-03-01T00:00:00Z'));
        expect(r.notes.join(' ')).toMatch(/derived from the ETAs/);
    });
    it('1.2 with leg extensions; RTZP package (deflated)', async () => {
        const xml = `<route xmlns="http://www.cirm.org/RTZ/1/2" version="1.2"><routeInfo routeName="P"/><waypoints>
<waypoint id="0"><position lat="-33.5" lon="151.5"/></waypoint>
<waypoint id="1"><position lat="-34" lon="152"/><leg geometryType="Orthodrome"><extensions><extension manufacturer="X" name="y" version="1"/></extensions></leg></waypoint>
</waypoints></route>`;
        const zip = buildZip([{ name: 'P.rtz', data: xml }, { name: 'attachments/readme.txt', data: 'x', method: 0 }]);
        const r = await importRoute(zip, 'P.rtzp');
        expect(r.ok).toBe(true);
        expect(r.format).toBe('RTZ 1.2 in RTZP package');
        expect(r.routes[0].waypoints[0]).toEqual({ lat: -33.5, lon: 151.5, leg: 'GC' });
    });
    it('negative: no waypoints element / invalid positions', async () => {
        const r = await importRoute(enc('<route xmlns="http://www.cirm.org/RTZ/1/0" version="1.0"><routeInfo routeName="x"/></route>'));
        expect(r.ok).toBe(false);
        expect(r.error).toMatch(/no <waypoints>/);
        const r2 = importText('<route xmlns="http://www.cirm.org/RTZ/1/0"><waypoints><waypoint id="1"><position lat="95" lon="0"/></waypoint></waypoints></route>');
        expect(r2.ok).toBe(false);
        expect(r2.skipped[0].error).toMatch(/invalid/);
    });
    it('xs:duration', () => {
        expect(durationHours('PT2H30M')).toBe(2.5);
        expect(durationHours('P1DT1H')).toBe(25);
        expect(durationHours('PT90S')).toBeCloseTo(0.025);
        expect(durationHours('bad')).toBeNaN();
    });
});

// ------------------------------------------------------------------ GPX
// GPX 1.1 schema https://www.topografix.com/GPX/1/1/ (rte/rtept, trk/trkseg/trkpt, wpt);
// GPX 1.0 https://www.topografix.com/gpx_manual.asp
describe('GPX', () => {
    it('several routes, a track and waypoints → one candidate each', async () => {
        const gpx = `<?xml version="1.0"?><gpx version="1.1" creator="t" xmlns="http://www.topografix.com/GPX/1/1">
<wpt lat="1" lon="1"><name>W1</name></wpt><wpt lat="2" lon="2"/>
<rte><name>Outbound</name><rtept lat="10" lon="10"><name>A</name></rtept><rtept lat="11" lon="11"/></rte>
<rte><name>Return</name><rtept lat="11" lon="11"/><rtept lat="10" lon="10"/><rtept lat="9" lon="9"/></rte>
<trk><name>Log</name><trkseg><trkpt lat="5" lon="5"/></trkseg><trkseg><trkpt lat="6" lon="6"/></trkseg></trk></gpx>`;
        const r = await importRoute(enc(gpx));
        expect(r.format).toBe('GPX 1.1');
        expect(r.routes.map(x => [x.name, x.waypoints.length])).toEqual([
            ['Outbound', 2],
            ['Return', 3],
            ['Log (track)', 2],
            ['Waypoints (wpt)', 2],
        ]);
        expect(r.routes[0].waypoints[0]).toEqual({ lat: 10, lon: 10, name: 'A' });
    });
    it('messy: GPX 1.0, UTF-16 with BOM, CRLF, prefixed elements, extensions', async () => {
        const gpx = '<?xml version="1.0" encoding="UTF-16"?>\r\n<g:gpx xmlns:g="http://www.topografix.com/GPX/1/0" version="1.0">\r\n<g:rte><g:rtept lat="-1.5" lon="-2.5"><g:name>Ä &amp; B</g:name><g:extensions><x:y xmlns:x="u">1</x:y></g:extensions></g:rtept>\r\n<g:rtept lat="-1.6" lon="-2.6"/></g:rte></g:gpx>';
        const u16 = new Uint8Array(2 + gpx.length * 2);
        u16[0] = 0xff;
        u16[1] = 0xfe;
        for (let i = 0; i < gpx.length; i++) {
            u16[2 + i * 2] = gpx.charCodeAt(i) & 0xff;
            u16[3 + i * 2] = gpx.charCodeAt(i) >> 8;
        }
        const r = await importRoute(u16, 'r.gpx');
        expect(r.ok).toBe(true);
        expect(r.format).toBe('GPX 1.0');
        expect(r.routes[0].waypoints[0]).toEqual({ lat: -1.5, lon: -2.5, name: 'Ä & B' });
        expect(r.notes[0]).toMatch(/UTF-16/);
    });
    it('negative: empty GPX', async () => {
        const r = await importRoute(enc('<gpx version="1.1"><metadata/></gpx>'));
        expect(r.ok).toBe(false);
        expect(r.error).toMatch(/no route/);
    });
});

// ------------------------------------------------------------------ KML / KMZ
// OGC KML 2.2 (07-147r2): Placemark > LineString/Point > coordinates "lon,lat[,alt]";
// gx:Track > gx:coord "lon lat alt" (Google KML extension reference).
describe('KML / KMZ', () => {
    const kml = `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2" xmlns:gx="http://www.google.com/kml/ext/2.2"><Document>
<Placemark><name>Passage</name><LineString><coordinates>
 4.05,51.98,0  -5.5,49.9,0
 -9.5,43.0
</coordinates></LineString></Placemark>
<Placemark><name>Pilot</name><Point><coordinates>4.0,52.0</coordinates></Point></Placemark>
<Placemark><name>Log</name><gx:Track><when>2027-01-01T00:00:00Z</when><gx:coord>1 2 0</gx:coord><gx:coord>1.5 2.5 0</gx:coord></gx:Track></Placemark>
</Document></kml>`;
    it('LineString, gx:Track and points', async () => {
        const r = await importRoute(enc(kml));
        expect(r.format).toBe('KML');
        expect(r.routes.map(x => [x.name, x.waypoints.length])).toEqual([
            ['Passage', 3],
            ['Log (track)', 2],
            ['Placemark points', 1],
        ]);
        expect(r.routes[0].waypoints[1]).toEqual({ lat: 49.9, lon: -5.5 });
        expect(r.routes[2].waypoints[0].name).toBe('Pilot');
    });
    it('KMZ (doc.kml inside a ZIP, stored)', async () => {
        const r = await importRoute(buildZip([{ name: 'doc.kml', data: kml, method: 0 }]), 'route.kmz');
        expect(r.format).toBe('KML in KMZ');
        expect(r.routes[0].waypoints).toHaveLength(3);
    });
    it('negative: KML without geometry', async () => {
        const r = await importRoute(enc('<kml xmlns="http://www.opengis.net/kml/2.2"><Document><name>x</name></Document></kml>'));
        expect(r.ok).toBe(false);
        expect(r.error).toMatch(/no LineString/);
    });
});

// ------------------------------------------------------------------ GeoJSON
// RFC 7946: positions are [longitude, latitude].
describe('GeoJSON', () => {
    it('LineString and MultiLineString features, Point features', async () => {
        const gj = {
            type: 'FeatureCollection',
            features: [
                { type: 'Feature', properties: { name: 'Leg A' }, geometry: { type: 'LineString', coordinates: [[4.05, 51.98], [-5.5, 49.9]] } },
                { type: 'Feature', properties: {}, geometry: { type: 'MultiLineString', coordinates: [[[0, 0], [1, 1]], [[2, 2], [3, 3]]] } },
                { type: 'Feature', properties: { name: 'P1' }, geometry: { type: 'Point', coordinates: [10, 20] } },
            ],
        };
        const r = await importRoute(enc(JSON.stringify(gj)));
        expect(r.format).toBe('GeoJSON');
        expect(r.routes.map(x => x.name)).toEqual(['Leg A', 'Line part 1', 'Line part 2', 'Point features']);
        expect(r.routes[0].waypoints[0]).toEqual({ lat: 51.98, lon: 4.05 });
    });
    it('messy: bare geometry with altitude, BOM', async () => {
        const r = importText('﻿{"type":"LineString","coordinates":[[100.5,1.25,0],[101,1.5,0],[999,0]]}');
        expect(r.routes[0].waypoints).toHaveLength(2);
        expect(r.skipped).toHaveLength(1);
    });
    it('negative: other JSON', () => {
        const r = importText('{"hello": 1}');
        expect(r.ok).toBe(false);
        expect(r.error).toMatch(/neither/);
    });
});

// ------------------------------------------------------------------ NMEA 0183
// Field layout per gpsd "NMEA Revealed" (https://gpsd.gitlab.io/gpsd/NMEA.html):
// $--WPL,llll.ll,a,yyyyy.yy,a,c--c*hh   $--RTE,total,num,mode,routeId,wpt,...*hh
function nmea(body: string): string {
    let x = 0;
    for (const ch of body) {
        x ^= ch.charCodeAt(0);
    }
    return `$${body}*${x.toString(16).toUpperCase().padStart(2, '0')}`;
}

describe('NMEA WPL/RTE', () => {
    it('route across two RTE sentences, WPL positions', async () => {
        const text = [
            nmea('ECWPL,5158.800,N,00403.000,E,RTM'),
            nmea('ECWPL,4954.000,N,00530.000,W,LIZ'),
            nmea('ECWPL,3600.000,N,00536.000,W,GIB'),
            nmea('ECRTE,2,1,c,R1,RTM,LIZ'),
            nmea('ECRTE,2,2,c,R1,GIB'),
            nmea('GPRMB,A,0.66,L,003,004,4917.24,N,12309.57,W,001.3,052.5,000.5,V'),
        ].join('\r\n');
        const r = await importRoute(enc(text));
        expect(r.format).toBe('NMEA 0183 (WPL/RTE)');
        expect(r.routes).toHaveLength(1);
        expect(r.routes[0].waypoints.map(w => w.name)).toEqual(['RTM', 'LIZ', 'GIB']);
        expect(close(r.routes[0].waypoints[1].lon, -5.5)).toBe(true);
        expect(r.notes).toEqual([]);
    });
    it('messy: no RTE, wrong checksum, missing checksum', () => {
        const r = importText('$GPWPL,0130.00,S,10330.00,E,A*00\n$GPWPL,0145.00,S,10345.00,E,B\n');
        expect(r.routes[0].waypoints).toHaveLength(2);
        expect(r.routes[0].waypoints[0].lat).toBeCloseTo(-1.5);
        expect(r.notes[0]).toMatch(/checksum/);
    });
    it('negative: only RMB/GGA sentences → not a route', () => {
        const r = importText(`${nmea('GPRTE,1,1,c,0')}\n${nmea('GPRMB,A,0.66,L,003,004,4917.24,N,12309.57,W,001.3,052.5,000.5,V')}`);
        expect(r.ok).toBe(false);
        expect(r.error).toMatch(/no WPL/);
    });
});

// ------------------------------------------------------------------ Transas RT3 (XML) and unknown XML
// RT3 structure as read by dma-enav/e-Navigation Rt3RouteParser.java (Apache-2.0):
// root@RtName, WayPoints/WayPoint@WPName@Lat@Lon (minutes)@LegType, Calculations/Calculation/WayPointEx@Speed
describe('XML without a published spec', () => {
    it('Transas RT3 (XML): positions in minutes, LegType, speeds from the calculation', async () => {
        const rt3 = `<?xml version="1.0"?><RouteTemplate RtName="TEST RT3"><WayPoints>
<WayPoint WPName="A" Lat="3000" Lon="-600" LegType="0"/>
<WayPoint WPName="B" Lat="3060" Lon="-540" LegType="1"/>
<WayPoint WPName="C" Lat="3120" Lon="-480"/></WayPoints>
<Calculations><Calculation CalcName="Plan"><WayPointExs><WayPointEx Speed="12"/><WayPointEx Speed="14"/><WayPointEx Speed="0"/></WayPointExs></Calculation></Calculations></RouteTemplate>`;
        const r = await importRoute(enc(rt3), 'x.rt3');
        expect(r.format).toBe('Transas RT3 (XML)');
        expect(r.routes[0].name).toBe('TEST RT3');
        expect(r.routes[0].waypoints).toEqual([
            { lat: 50, lon: -10, name: 'A', speedKn: 12 },
            { lat: 51, lon: -9, name: 'B', leg: 'GC', speedKn: 14 },
            { lat: 52, lon: -8, name: 'C' },
        ]);
    });
    it('unknown XML: repeated elements with lat/lon attributes or children', () => {
        const xml = `<Plan><Header><Pos lat="0" lon="0"/></Header><Points>
<Pt><Name>One</Name><Latitude>12.5</Latitude><Longitude>-45.25</Longitude></Pt>
<Pt><Name>Two</Name><Latitude>13 30.0 N</Latitude><Longitude>046 00.0 W</Longitude></Pt>
<Pt><Name>Three</Name><Latitude>14</Latitude><Longitude>-47</Longitude></Pt></Points></Plan>`;
        const r = importText(xml);
        expect(r.ok).toBe(true);
        expect(r.basis).toBe('heuristic');
        expect(r.routes[0].waypoints.map(w => [w.name, w.lat, w.lon])).toEqual([
            ['One', 12.5, -45.25],
            ['Two', 13.5, -46],
            ['Three', 14, -47],
        ]);
    });
    it('negative: XML without positions', () => {
        const r = importText('<config><a>1</a></config>');
        expect(r.ok).toBe(false);
        expect(r.error).toMatch(/not a known route format/);
    });
    it('parser tolerates comments, CDATA, DOCTYPE, entities', () => {
        const root = parseXml('<!DOCTYPE x [<!ENTITY a "b">]><!-- c --><x a="1 &amp; 2"><![CDATA[<raw>]]>&#65;</x>');
        expect(root.attrs.a).toBe('1 & 2');
        expect(root.text).toBe('<raw>A');
    });
});

// ------------------------------------------------------------------ XLSX
// ECMA-376 SpreadsheetML: xl/workbook.xml, xl/_rels/workbook.xml.rels, xl/sharedStrings.xml,
// xl/worksheets/sheetN.xml with <c r="A1" t="s|inlineStr|n"><v>…</v></c>
describe('XLSX', () => {
    const files = (sheet2: string) => [
        { name: '[Content_Types].xml', data: '<Types/>' },
        {
            name: 'xl/workbook.xml',
            data: '<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Cover" sheetId="1" r:id="rId1"/><sheet name="Passage plan" sheetId="2" r:id="rId2"/></sheets></workbook>',
        },
        {
            name: 'xl/_rels/workbook.xml.rels',
            data: '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Target="/xl/worksheets/sheet2.xml"/></Relationships>',
        },
        { name: 'xl/sharedStrings.xml', data: '<sst><si><t>WP</t></si><si><t>Lat</t></si><si><t>Lon</t></si><si><r><t>Pi</t></r><r><t>lot</t></r></si><si><t>Sea buoy</t></si><si><t>Vessel</t></si></sst>' },
        { name: 'xl/worksheets/sheet1.xml', data: '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>5</v></c></row></sheetData></worksheet>' },
        { name: 'xl/worksheets/sheet2.xml', data: sheet2 },
    ];
    it('reads the sheet with waypoints (shared, rich and inline strings, numbers)', async () => {
        const sheet = `<worksheet><sheetData>
<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="s"><v>2</v></c></row>
<row r="2"><c r="A2" t="s"><v>3</v></c><c r="B2"><v>51.98</v></c><c r="C2"><v>4.05</v></c></row>
<row r="4"><c r="A4" t="inlineStr"><is><t>Lizard</t></is></c><c r="B4"><v>49.9</v></c><c r="C4"><v>-5.5</v></c></row>
<row r="5"><c r="A5" t="s"><v>4</v></c><c r="B5" t="str"><v>36 00.0 N</v></c><c r="C5" t="str"><v>005 36.0 W</v></c></row>
</sheetData></worksheet>`;
        const r = await importRoute(buildZip(files(sheet)), 'plan.xlsx');
        expect(r.ok).toBe(true);
        expect(r.format).toBe('Excel sheet "Passage plan"');
        expect(r.routes[0].waypoints).toEqual([
            { lat: 51.98, lon: 4.05, name: 'Pilot' },
            { lat: 49.9, lon: -5.5, name: 'Lizard' },
            { lat: 36, lon: -5.6, name: 'Sea buoy' },
        ]);
        expect(r.table?.mapping.roles).toEqual(['name', 'lat', 'lon']);
    });
    it('negative: workbook without coordinate columns; old .xls; ODS', async () => {
        const r = await importRoute(buildZip(files('<worksheet><sheetData><row r="1"><c r="A1"><v>1</v></c></row></sheetData></worksheet>')));
        expect(r.ok).toBe(false);
        expect(r.error).toMatch(/No sheet/);
        const xls = await importRoute(new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0]), 'old.xls');
        expect(xls.error).toMatch(/xlsx or CSV/);
        const ods = await importRoute(buildZip([{ name: 'mimetype', data: 'x', method: 0 }, { name: 'content.xml', data: '<x/>' }]));
        expect(ods.error).toMatch(/OpenDocument/);
    });
});

// ------------------------------------------------------------------ free text, binary, exchange, links
describe('free text and other inputs', () => {
    it('passage plan copied from an e-mail / PDF', () => {
        const mail = `Good morning Captain,
please find the agreed route below.
WP1 Sea buoy  51°58.8'N 004°03.0'E then proceed
WP2 49-54.0N 005-30.0W (Lizard), alter course to
3600.0N 00536.0W and finally N 35 50.0 W 005 45.0 arrive.
Best regards, 2027-01-01 12:00`;
        const r = importText(mail);
        expect(r.format).toMatch(/Free text/);
        const w = r.routes[0].waypoints;
        expect(w).toHaveLength(4);
        expect(w[0]).toMatchObject({ lat: 51.98, lon: 4.05, name: 'WP1 Sea buoy' });
        expect(w[1].lat).toBeCloseTo(49.9);
        expect(w[1].lon).toBeCloseTo(-5.5);
        expect(w[2].lat).toBeCloseTo(36);
        expect(w[3].lon).toBeCloseTo(-5.75);
    });
    it('Russian hemisphere letters in text', () => {
        const r = importText('Точка 1: 59°52,0′ с.ш. 029°40,0′ в.д.\nТочка 2: 59°55,0′ с.ш. 028°30,0′ в.д.');
        expect(r.routes[0].waypoints.map(w => [Number(w.lat.toFixed(4)), Number(w.lon.toFixed(4))])).toEqual([
            [59.8667, 29.6667],
            [59.9167, 28.5],
        ]);
    });
    it('binary files get an actionable message', async () => {
        const pdf = await importRoute(enc('%PDF-1.7 ...'), 'plan.pdf');
        expect(pdf.error).toMatch(/PDF.*copy/);
        const rt3 = await importRoute(new Uint8Array([1, 0, 2, 0, 0, 0, 3, 4, 5, 6, 7, 8]), 'route.rt3');
        expect(rt3.error).toMatch(/binary Transas.*RTZ/);
    });
    it('voyage JSON and voyage links are passed to the caller', () => {
        const v = importText('{"format":"voyage-tracker","version":1,"etd":"2027-01-01T00:00:00Z","defaultSpeedKn":12,"waypoints":[{"lat":0,"lon":0},{"lat":1,"lon":1}]}');
        expect(v.voyage?.waypoints).toHaveLength(2);
        expect(importText('https://www.windy.com/plugin/voyage-tracker/1eyJ2IjoxfQabcdefghij').linkToken).toBe('1eyJ2IjoxfQabcdefghij');
    });
    it('negative: nothing recognisable', async () => {
        const r = await importRoute(enc('hello world\nno positions here'), 'notes.txt');
        expect(r.ok).toBe(false);
        expect(r.error).toMatch(/No waypoints found in notes.txt/);
        expect((await importRoute(new Uint8Array())).error).toMatch(/empty/);
    });
    it('plain lines keep working (the waypoint text box)', () => {
        const r = importText('Rotterdam 51 58.8 N 004 03.0 E\n49 54 N 005 30 W Lizard\n');
        expect(r.format).toBe('Text (one waypoint per line)');
        expect(r.routes[0].waypoints.map(w => w.name)).toEqual(['Rotterdam', 'Lizard']);
    });
});
