/**
 * A voyage in several QR codes and route sections (core/qrparts.ts, core/qrlink.ts fitQr): split and
 * put back together through real tokens, junction checks, From ship keeps the calculated positions.
 */
import { describe, expect, it } from 'vitest';

import { decodeVoyageToken, DEEP_LINK_BASE, encodeVoyageToken, fromCompact, toCompact } from '../src/core/deeplink';
import type { LinkResult, PartMarker } from '../src/core/deeplink';
import { fitQr, maxVersionForWidth, QR_MAX_VERSION, qrFacts, qrSpec } from '../src/core/qrlink';
import type { QrSet } from '../src/core/qrlink';
import {
    appendPart,
    clampSection,
    fromShipVoyage,
    junctionMatches,
    nextPartTail,
    partAppendedText,
    partMismatch,
    partRange,
    partTitle,
    sectionSource,
    shipSource,
    wholeSource,
} from '../src/core/qrparts';
import { buildTrack, positionAt } from '../src/core/track';
import type { Voyage, Waypoint } from '../src/core/voyage';

const H = 3600_000;
const ETD = Date.UTC(2027, 7, 12, 6);
const encode = async (v: Voyage, part?: PartMarker) => DEEP_LINK_BASE + (await encodeVoyageToken(v, true, part));
const decode = (link: string) => decodeVoyageToken(link.slice(DEEP_LINK_BASE.length));
const e5 = (x: number) => Math.round(x * 1e5) / 1e5;

/** A long named route: turning points every ~20 NM, ports, GC legs, leg speeds, stays. */
function bigRoute(n: number): Waypoint[] {
    const out: Waypoint[] = [];
    for (let i = 0; i < n; i++) {
        const lat = 1 + i * 0.05 + 0.3 * Math.sin(i * 1.7);
        const lon = 100 + i * 0.25 + 0.2 * Math.cos(i * 2.3);
        const w: Waypoint = { lat: +lat.toFixed(5), lon: +lon.toFixed(5), name: `WP-${String(i + 1).padStart(3, '0')} Alpha` };
        if (i % 37 === 0) {
            w.kind = 'port';
        }
        if (i % 11 === 3) {
            w.leg = 'GC';
        }
        if (i % 13 === 5) {
            w.speedKn = 9 + (i % 5);
        }
        if (i % 29 === 7) {
            w.stayHours = 1 + (i % 3);
        }
        out.push(w);
    }
    return out;
}

const big = (n = 230): Voyage => ({
    name: 'Long voyage',
    vessel: 'MV Example',
    etd: ETD,
    defaultSpeedKn: 13,
    utcOffsetMinutes: 480,
    waypoints: bigRoute(n),
    reports: [
        { time: ETD + 10 * H, lat: 1.5, lon: 101.6, speedKn: 12.5 },
        { time: ETD + 30 * H, lat: 2.2, lon: 105.9 },
    ],
    nextWaypoint: null,
});

const sameRoute = (a: Waypoint[], b: Waypoint[]) => {
    expect(a.length).toBe(b.length);
    a.forEach((w, i) => {
        expect({ ...w, lat: e5(w.lat), lon: e5(w.lon) }).toEqual({ ...b[i], lat: e5(b[i].lat), lon: e5(b[i].lon) });
    });
};

async function decoded(q: QrSet): Promise<Array<Extract<LinkResult, { ok: true }>>> {
    const out = [];
    for (const p of q.parts) {
        const r = await decode(p.link);
        if (!r.ok) {
            throw new Error(r.errors.join(' '));
        }
        out.push(r);
    }
    return out;
}

describe('whole voyage in several codes', () => {
    it('a 230-point named voyage: 3+ parts, each fits, back together it is the same route and reports', async () => {
        const v = big();
        const r = await fitQr(wholeSource(v), encode);
        expect(r.ok).toBe(true);
        if (!r.ok) {
            return;
        }
        const q = r.qr;
        expect(q.parts.length).toBeGreaterThanOrEqual(3);
        expect(q.parts[0].first).toBe(1);
        expect(q.parts[q.parts.length - 1].last).toBe(230);
        q.parts.forEach((p, i) => {
            expect(qrSpec(p.link.length, QR_MAX_VERSION)).not.toBeNull();
            if (i > 0) {
                expect(p.first).toBe(q.parts[i - 1].last + 1);
            }
        });
        expect(qrFacts(q, 1)).toEqual([`WP ${q.parts[1].first}–${q.parts[1].last} · ${q.parts[1].last - q.parts[1].first + 1} points`]);
        const ds = await decoded(q);
        // part 1: the voyage header and the reports, no junction
        expect(ds[0].part).toMatchObject({ part: 1, total: q.parts.length, first: 1, junction: false });
        expect(ds[0].voyage.name).toBe('Long voyage');
        expect(ds[0].voyage.vessel).toBe('MV Example');
        expect(ds[0].voyage.utcOffsetMinutes).toBe(480);
        expect(nextPartTail(ds[0].part)).toBe(` — scan part 2 of ${q.parts.length}`);
        let device = ds[0].voyage;
        for (const d of ds.slice(1)) {
            expect(d.part?.junction).toBe(true);
            expect(d.voyage.reports).toEqual([]);
            expect(junctionMatches(device, d.voyage)).toBe(true);
            device = appendPart(device, d.voyage);
        }
        sameRoute(device.waypoints, v.waypoints);
        expect(device.reports).toEqual(v.reports);
        expect(device.etd).toBe(v.etd);
        expect(device.defaultSpeedKn).toBe(13);
        const last = ds[ds.length - 1].part!;
        expect(partAppendedText(last, device.waypoints.length)).toBe(`Part ${last.total} of ${last.total} appended: 230 points in the route`);
        expect(partAppendedText(ds[1].part!, 0)).toBe(`Part 2 of ${last.total} appended: ${ds[1].part!.last - ds[1].part!.first + 1} points — scan part 3`);
    });

    it('wrong order and a double scan are refused', async () => {
        const v = big();
        const r = await fitQr(wholeSource(v), encode);
        if (!r.ok) {
            throw new Error('no fit');
        }
        const ds = await decoded(r.qr);
        const device = ds[0].voyage;
        // part 3 straight after part 1
        expect(junctionMatches(device, ds[2].voyage)).toBe(false);
        expect(partMismatch(ds[2].part!, device)).toBe(`Starts at WP ${ds[2].part!.first}. Route here ends at WP ${ds[0].part!.last}.`);
        // part 2 twice
        const after2 = appendPart(device, ds[1].voyage);
        expect(junctionMatches(after2, ds[1].voyage)).toBe(false);
        // nothing on this device
        const empty: Voyage = { ...device, waypoints: [] };
        expect(junctionMatches(empty, ds[1].voyage)).toBe(false);
        expect(partMismatch(ds[1].part!, empty)).toBe(`Starts at WP ${ds[1].part!.first}. No route here yet.`);
    });

    it('the junction keeps the sender attributes; no duplicate at the joint', () => {
        const device: Voyage = { etd: ETD, defaultSpeedKn: 12, reports: [], waypoints: [{ lat: 0, lon: 100 }, { lat: 1, lon: 101, name: 'old' }] };
        const part: Voyage = { etd: 0, defaultSpeedKn: 5, reports: [], waypoints: [{ lat: 1.000004, lon: 101.00001, name: 'J', leg: 'GC', speedKn: 9, stayHours: 2, kind: 'port' }, { lat: 2, lon: 102 }] };
        expect(junctionMatches(device, part)).toBe(true);
        const out = appendPart(device, part);
        expect(out.waypoints).toEqual([{ lat: 0, lon: 100 }, part.waypoints[0], { lat: 2, lon: 102 }]);
        expect(out.etd).toBe(ETD);
        expect(out.defaultSpeedKn).toBe(12);
        expect(junctionMatches(device, { ...part, waypoints: [{ lat: 1.00004, lon: 101 }, { lat: 2, lon: 102 }] })).toBe(false);
        // across the antimeridian
        const am: Voyage = { ...device, waypoints: [{ lat: 0, lon: 179 }, { lat: 0, lon: 180 }] };
        expect(junctionMatches(am, { ...part, waypoints: [{ lat: 0, lon: -180 }, { lat: 0, lon: -179 }] })).toBe(true);
    });

    it('a single-code voyage gives exactly today\'s token (no marker), deviation included', async () => {
        const v = big(40);
        v.deviation = { departure: { kind: 'waypoint', index: 10 }, points: [{ lat: 2, lon: 103 }] };
        const r = await fitQr(wholeSource(v), encode);
        expect(r.ok).toBe(true);
        if (!r.ok) {
            return;
        }
        expect(r.qr.parts.length).toBe(1);
        expect(r.qr.parts[0].link).toBe(await encode(v));
        expect(r.qr.deviationLeftOut).toBe(false);
        expect(qrFacts(r.qr)).toEqual(['40 points']);
        const d = await decode(r.qr.parts[0].link);
        expect(d.ok && d.part).toBe(undefined);
    });

    it('several codes: the deviation is left out', async () => {
        const v = big();
        v.deviation = { departure: { kind: 'waypoint', index: 10 }, points: [{ lat: 2, lon: 103 }] };
        const r = await fitQr(wholeSource(v), encode);
        expect(r.ok && r.qr.deviationLeftOut && r.qr.parts.length > 1).toBe(true);
        if (r.ok) {
            expect(qrFacts(r.qr)).toContain('deviation left out');
            const ds = await decoded(r.qr);
            expect(ds.every(d => !d.voyage.deviation)).toBe(true);
        }
    });

    it('a narrow screen: more, smaller codes', async () => {
        const v = big();
        const wide = await fitQr(wholeSource(v), encode, maxVersionForWidth(436));
        const narrow = await fitQr(wholeSource(v), encode, maxVersionForWidth(300));
        expect(wide.ok && narrow.ok).toBe(true);
        if (wide.ok && narrow.ok) {
            expect(narrow.qr.parts.length).toBeGreaterThan(wide.qr.parts.length);
            expect(narrow.qr.parts.every(p => p.version <= 18)).toBe(true);
        }
    });

    it('too many reports for even the smallest part → too long', async () => {
        const v = big(10);
        v.reports = Array.from({ length: 300 }, (_, i) => ({ time: ETD + (i + 1) * 600e3, lat: 1 + i * 0.001, lon: 100 + i * 0.003, speedKn: 10 + (i % 7) * 0.1 }));
        const r = await fitQr(wholeSource(v), encode);
        expect(r.ok).toBe(false);
        if (!r.ok) {
            expect(r.reason).toBe('too-long');
        }
        expect(await fitQr(wholeSource({ ...v, waypoints: [{ lat: 0, lon: 0 }] }), encode)).toEqual({ ok: false, reason: 'empty', minLength: 0 });
    });
});

describe('part marker in the token', () => {
    it('written as "q", read back, checked against the route', () => {
        const v = big(5);
        expect(toCompact(v).q).toBeUndefined();
        const c = toCompact(v, { part: 2, total: 3, first: 7, last: 10, junction: true, offset: 0 });
        expect(c.q).toEqual([2, 3, 7, 10, 1]);
        const r = fromCompact(JSON.parse(JSON.stringify(c)));
        expect(r.ok && r.part).toEqual({ part: 2, total: 3, first: 7, last: 10, junction: true, offset: 0 });
        expect(toCompact(v, { part: 1, total: 2, first: 4, last: 8, junction: false, offset: 3 }).q).toEqual([1, 2, 4, 8, 0, 3]);
        for (const q of [[2, 3, 7, 11, 1], [4, 3, 7, 10, 1], [1, 1, 1, 4, 1], 'x', [1, 1, 1, 5, 2]]) {
            const bad = fromCompact({ ...c, q });
            expect(bad.ok, JSON.stringify(q)).toBe(false);
        }
        expect(fromCompact({ ...c, q: [1, 1, 1, 5, 0] }).ok).toBe(true);
    });
});

describe('route section', () => {
    it('numbers are clamped, from < to', () => {
        expect(clampSection(10, 3, 7)).toEqual({ from: 3, to: 7 });
        expect(clampSection(10, 0, 99)).toEqual({ from: 1, to: 10 });
        expect(clampSection(10, 9, 9)).toEqual({ from: 8, to: 9 }); // 'to' wins; the panel moves the other field
        expect(clampSection(10, 12, 4)).toEqual({ from: 3, to: 4 });
        expect(clampSection(10, NaN, NaN)).toEqual({ from: 1, to: 10 });
    });

    it('a section in one code continues a route that ends at the waypoint before it', async () => {
        const v = big();
        const r = await fitQr(sectionSource(v, 50, 90), encode);
        expect(r.ok && r.qr.parts.length).toBe(1);
        if (!r.ok) {
            return;
        }
        expect(qrFacts(r.qr)).toEqual(['WP 50–90 · 41 points']);
        const [d] = await decoded(r.qr);
        expect(d.part).toEqual({ part: 1, total: 1, first: 50, last: 90, junction: true, offset: 0 });
        expect(partTitle(d.part!)).toBe('Route section');
        expect(partRange(d.part!)).toBe('WP 50–90 · 41 points');
        expect(d.voyage.waypoints.length).toBe(42);
        const device: Voyage = { ...v, waypoints: v.waypoints.slice(0, 49) };
        expect(junctionMatches(device, d.voyage)).toBe(true);
        const out = appendPart(device, d.voyage);
        sameRoute(out.waypoints, v.waypoints.slice(0, 90));
        expect(partAppendedText(d.part!, out.waypoints.length)).toBe('Section appended: WP 50–90');
        // a route that ends elsewhere
        expect(junctionMatches({ ...v, waypoints: v.waypoints.slice(0, 60) }, d.voyage)).toBe(false);
    });

    it('a long section in several codes, and a section from WP 1 has no junction', async () => {
        const v = big();
        const r = await fitQr(sectionSource(v, 20, 230), encode);
        if (!r.ok) {
            throw new Error('no fit');
        }
        expect(r.qr.parts.length).toBeGreaterThan(1);
        const ds = await decoded(r.qr);
        let device: Voyage = { ...v, waypoints: v.waypoints.slice(0, 19) };
        for (const d of ds) {
            expect(d.part?.junction).toBe(true);
            expect(partTitle(d.part!)).toBe(`Route part ${d.part!.part} of ${ds.length}`);
            expect(junctionMatches(device, d.voyage)).toBe(true);
            device = appendPart(device, d.voyage);
        }
        sameRoute(device.waypoints, v.waypoints);
        const one = await fitQr(sectionSource(v, 1, 30), encode);
        if (!one.ok) {
            throw new Error('no fit');
        }
        const [d1] = await decoded(one.qr);
        expect(d1.part).toMatchObject({ first: 1, last: 30, junction: false });
        expect(d1.voyage.reports).toEqual([]);
        sameRoute(d1.voyage.waypoints, v.waypoints.slice(0, 30));
    });
});

describe('From ship', () => {
    /** A short voyage: legs of a few hours, stays, a GC leg, leg speeds. */
    const small = (): Voyage => ({
        name: 'Ship test',
        etd: ETD,
        defaultSpeedKn: 12,
        waypoints: [
            { lat: 0, lon: 100, name: 'A', kind: 'port' },
            { lat: 0.5, lon: 100.6, name: 'B', speedKn: 10 },
            { lat: 1.1, lon: 101.0, name: 'C', stayHours: 3, leg: 'GC' },
            { lat: 1.4, lon: 101.8, name: 'D' },
            { lat: 2.0, lon: 102.3, name: 'E', speedKn: 14, stayHours: 1 },
            { lat: 2.6, lon: 103.1, name: 'F' },
            { lat: 3.0, lon: 104.0, name: 'G', kind: 'port' },
        ],
        reports: [],
        nextWaypoint: null,
    });

    /** Positions of `a` and `b` agree within `tol` degrees at many times from `from` to past the end. */
    function samePositions(a: Voyage, b: Voyage, from: number, tol: number) {
        const ta = buildTrack(a);
        const tb = buildTrack(b);
        expect(Math.abs(ta.end - tb.end)).toBeLessThan(1000);
        for (let i = 0; i <= 60; i++) {
            const t = from + ((ta.end - from + 2 * H) * i) / 60;
            const pa = positionAt(ta, t);
            const pb = positionAt(tb, t);
            expect(Math.abs(pa.lat - pb.lat), `lat at +${((t - from) / H).toFixed(2)} h`).toBeLessThanOrEqual(tol);
            expect(Math.abs(pa.lon - pb.lon), `lon at +${((t - from) / H).toFixed(2)} h`).toBeLessThanOrEqual(tol);
        }
    }

    async function check(v: Voyage, now: number, expectCut: number) {
        const r = fromShipVoyage(v, now);
        expect(r.ok).toBe(true);
        if (!r.ok) {
            return;
        }
        expect(r.cut).toBe(expectCut);
        expect(r.voyage.waypoints[0]).toEqual(v.waypoints[expectCut]);
        samePositions(v, r.voyage, now, 1e-9);
        // through a real token (ETD to whole seconds, points to 1e-5°)
        const f = await fitQr(shipSource(v, now)!, encode);
        expect(f.ok && f.qr.parts.length).toBe(1);
        if (!f.ok) {
            return;
        }
        expect(f.qr.parts[0].link).toBe(await encode(r.voyage));
        expect(qrFacts(f.qr)).toEqual([`WP ${expectCut + 1}–${v.waypoints.length} · ${v.waypoints.length - expectCut} points`]);
        const d = await decode(f.qr.parts[0].link);
        expect(d.ok).toBe(true);
        if (d.ok) {
            expect(d.part).toBeUndefined();
            samePositions(v, d.voyage, now, 1e-4);
        }
        return r.voyage;
    }

    it('no reports: cut at the last waypoint reached now (under way, and during a stay)', async () => {
        const v = small();
        const t = buildTrack(v);
        const etaD = t.waypoints[3].eta!;
        await check(v, etaD + 0.5 * H, 3);
        // in port at C (3 h stay): cut at C, ETD = end of the stay
        const etaC = t.waypoints[2].eta!;
        const cut = await check(v, etaC + 1 * H, 2);
        expect(cut?.etd).toBe(t.waypoints[2].etd);
        // still on the first leg: the whole route
        await check(v, ETD + 0.2 * H, 0);
    });

    it('a report that changes speed, given before the cut: the speed travels with the later report', async () => {
        const v = small();
        // R1 on leg B→C with a new speed, R2 (no speed) on leg D→E
        v.reports = [
            { time: ETD + 5 * H, lat: 0.8, lon: 100.8, speedKn: 8 },
            { time: ETD + 15 * H, lat: 1.7, lon: 102.05 },
        ];
        const t = buildTrack(v);
        expect(t.nextWaypoint).toBe(4);
        const cut = await check(v, ETD + 16 * H, 3);
        expect(cut?.reports).toEqual([{ ...v.reports[1], speedKn: 8 }]);
    });

    it('a report after the last passed waypoint, with its own speed; two reports on the same leg', async () => {
        const v = small();
        v.reports = [{ time: ETD + 12 * H, lat: 1.3, lon: 101.5, speedKn: 11 }];
        expect(buildTrack(v).nextWaypoint).toBe(3);
        const cut = await check(v, ETD + 13 * H, 2);
        expect(cut?.reports).toEqual(v.reports);
        v.reports = [
            { time: ETD + 3 * H, lat: 0.3, lon: 100.3 },
            { time: ETD + 11 * H, lat: 1.2, lon: 101.3 },
            { time: ETD + 12.5 * H, lat: 1.3, lon: 101.55 },
        ];
        const cut2 = await check(v, ETD + 14 * H, 2);
        expect(cut2?.reports.length).toBe(2);
    });

    it('a report exactly at a waypoint travels too (cut one waypoint earlier)', async () => {
        const v = small();
        v.reports = [{ time: ETD + 12 * H, lat: 1.4, lon: 101.8, speedKn: 9 }];
        const r = fromShipVoyage(v, ETD + 13 * H);
        expect(r.ok && r.voyage.reports.length).toBe(1);
        if (r.ok) {
            samePositions(v, r.voyage, ETD + 13 * H, 1e-9);
        }
    });

    it('not offered before departure, after arrival, with a deviation, with the next waypoint set by hand', () => {
        const v = small();
        expect(fromShipVoyage(v, ETD - H)).toEqual({ ok: false, why: 'Voyage not started' });
        expect(fromShipVoyage(v, buildTrack(v).end + 1)).toEqual({ ok: false, why: 'Voyage ended' });
        expect(fromShipVoyage({ ...v, deviation: { departure: { kind: 'waypoint', index: 2 }, points: [{ lat: 1, lon: 102 }] } }, ETD + H)).toEqual({ ok: false, why: 'Not with a weather deviation' });
        const r = { ...v, reports: [{ time: ETD + 12 * H, lat: 1.3, lon: 101.5 }], nextWaypoint: 5 };
        expect(fromShipVoyage(r, ETD + 13 * H)).toEqual({ ok: false, why: 'Next waypoint set by hand' });
        expect(shipSource(v, ETD - H)).toBeNull();
    });

    it('From ship of a long voyage in several codes: part 1 has the header and reports, numbers in the sender route', async () => {
        const v = big();
        v.reports = [{ time: ETD + 20 * H, lat: 1.9, lon: 104.6, speedKn: 12 }];
        const t = buildTrack(v);
        const c = t.nextWaypoint - 1;
        const r = await fitQr(shipSource(v, ETD + 21 * H)!, encode);
        if (!r.ok) {
            throw new Error('no fit');
        }
        expect(r.qr.parts.length).toBeGreaterThan(1);
        expect(r.qr.parts[0].first).toBe(c + 1);
        const ds = await decoded(r.qr);
        expect(ds[0].part).toMatchObject({ part: 1, junction: false, first: c + 1, offset: c });
        expect(ds[0].voyage.reports.length).toBe(1);
        let device = ds[0].voyage;
        for (const d of ds.slice(1)) {
            expect(junctionMatches(device, d.voyage)).toBe(true);
            device = appendPart(device, d.voyage);
        }
        sameRoute(device.waypoints, v.waypoints.slice(c));
        samePositions(v, device, ETD + 21 * H, 1e-4);
        // a wrong part says the numbers of the sender's route
        expect(partMismatch(ds[2].part!, ds[0].voyage)).toBe(`Starts at WP ${ds[2].part!.first}. Route here ends at WP ${ds[0].part!.last}.`);
    });
});
