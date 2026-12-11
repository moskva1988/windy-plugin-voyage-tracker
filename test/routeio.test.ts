import { describe, expect, it } from 'vitest';
import { importRouteFile, parseCsv, parseGpx, parseLines, parseRtz } from '../src/core/routeio';

describe('GPX', () => {
    it('prefers route points', () => {
        const gpx = `<?xml version="1.0"?><gpx version="1.1" xmlns="http://www.topografix.com/GPX/1/1">
<wpt lat="1" lon="1"><name>ignored</name></wpt>
<rte><name>R</name><rtept lat="51.98" lon="4.05"><name>Rotterdam &amp; Co</name></rtept><rtept lat='49.9' lon='-5.5'/></rte>
<trk><trkseg><trkpt lat="0" lon="0"/></trkseg></trk></gpx>`;
        const r = parseGpx(gpx);
        expect(r.format).toBe('GPX (rtept)');
        expect(r.waypoints).toEqual([{ lat: 51.98, lon: 4.05, name: 'Rotterdam & Co' }, { lat: 49.9, lon: -5.5 }]);
    });
    it('falls back to track points, then waypoints', () => {
        expect(parseGpx('<gpx><trk><trkseg><trkpt lat="1" lon="2"></trkpt><trkpt lat="3" lon="4"/></trkseg></trk><wpt lat="9" lon="9"/></gpx>').waypoints.length).toBe(2);
        expect(parseGpx('<gpx><wpt lat="9" lon="9"><name>W</name></wpt></gpx>').waypoints[0].name).toBe('W');
    });
});

describe('RTZ', () => {
    it('reads waypoints and leg geometry (arriving leg → previous waypoint)', () => {
        const rtz = `<?xml version="1.0" encoding="UTF-8"?>
<route xmlns="http://www.cirm.org/RTZ/1/0" version="1.0">
  <routeInfo routeName="Test"/>
  <waypoints>
    <waypoint id="1" name="Pilot">
      <position lat="51.9800" lon="4.0500"/>
    </waypoint>
    <waypoint id="2" name="Ushant">
      <position lat="48.5" lon="-5.5"/>
      <leg geometryType="Orthodrome" speedMax="14"/>
    </waypoint>
    <waypoint id="3">
      <position lat="36.0" lon="-6.0"/>
      <leg geometryType="Loxodrome"/>
    </waypoint>
  </waypoints>
</route>`;
        const r = importRouteFile('route.rtz', rtz);
        expect(r.format).toBe('RTZ');
        expect(r.waypoints).toEqual([
            { lat: 51.98, lon: 4.05, name: 'Pilot', leg: 'GC' },
            { lat: 48.5, lon: -5.5, name: 'Ushant', leg: 'RL' },
            { lat: 36, lon: -6 },
        ]);
        expect(parseRtz('<route/>').errors.length).toBe(1);
    });
});

describe('CSV and text', () => {
    it('CSV with header', () => {
        const r = parseCsv('name;lat;lon;speed;leg;stay;kind\nRotterdam;51.98;4.05;12;RL;0;port\nGib;"36 0.0 N";"5 36.0 W";;GC;12;\n');
        expect(r.waypoints).toEqual([
            { lat: 51.98, lon: 4.05, name: 'Rotterdam', speedKn: 12, leg: 'RL', kind: 'port' },
            { lat: 36, lon: -5.6, name: 'Gib', leg: 'GC', stayHours: 12 },
        ]);
    });
    it('CSV without header falls back to line parsing', () => {
        const r = parseCsv('Rotterdam,51.98,4.05\nLizard,49.9,-5.5\n');
        expect(r.waypoints.length).toBe(2);
        expect(r.waypoints[0].name).toBe('Rotterdam');
    });
    it('text lines with per-line errors', () => {
        const r = parseLines('# comment\n35 12.5 N 139 45.2 E Uraga\n\nnonsense line\n3512.5N 13945.2E\n');
        expect(r.waypoints.length).toBe(2);
        expect(r.errors).toHaveLength(1);
        expect(r.errors[0].line).toBe(4);
    });
});
