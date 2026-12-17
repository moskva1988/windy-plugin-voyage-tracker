/**
 * Route thinning (core/thin.ts), QR sizing (core/qrlink.ts) and the drawn code (lib/qr.ts):
 * a 40-point and a 400-point route become QR codes that decode (jsQR, offline) to exactly the link.
 */
import { describe, expect, it } from 'vitest';
import jsQR from 'jsqr';
import qrcode from 'qrcode-generator';

import { decodeVoyageToken, DEEP_LINK_BASE, encodeVoyageToken } from '../src/core/deeplink';
import { distanceToLegNm, thinVoyage } from '../src/core/thin';
import { ecFor, fitQrLink, maxVersionForWidth, modulesOf, QR_BYTES, QR_MAX_VERSION, qrFacts, qrSpec, versionFor } from '../src/core/qrlink';
import type { Voyage, Waypoint } from '../src/core/voyage';
import { qrDrawing } from '../src/lib/qr';

const ETD = Date.UTC(2027, 7, 12, 6);
const encode = async (v: Voyage) => DEEP_LINK_BASE + (await encodeVoyageToken(v, true));

/** A smooth ocean track (Singapore → off Sri Lanka) with a point every ~step NM and sub-0.05 NM jitter. */
function oceanRoute(n: number): Waypoint[] {
    const out: Waypoint[] = [];
    for (let i = 0; i < n; i++) {
        const t = i / (n - 1);
        const lat = 1.25 + 4.5 * t + 1.2 * Math.sin(t * Math.PI * 2) + ((i * 7919) % 5) * 0.0001;
        const lon = 103.8 - 22 * t + 0.6 * Math.sin(t * Math.PI * 5);
        out.push({ lat: +lat.toFixed(5), lon: +lon.toFixed(5) });
    }
    out[0] = { ...out[0], name: 'Singapore', kind: 'port' };
    out[n - 1] = { ...out[n - 1], name: 'Arrival', kind: 'port' };
    return out;
}

const voyageOf = (wps: Waypoint[], extra: Partial<Voyage> = {}): Voyage => ({ name: 'QR test', etd: ETD, defaultSpeedKn: 13, waypoints: wps, reports: [], ...extra });

function decodeDrawing(path: string, size: number, scale = 4): string | null {
    const px = size * scale;
    const rgba = new Uint8ClampedArray(px * px * 4).fill(255);
    const re = /M(\d+) (\d+)h(\d+)v1h-\d+z/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(path))) {
        const [x, y, w] = [Number(m[1]), Number(m[2]), Number(m[3])];
        for (let yy = y * scale; yy < (y + 1) * scale; yy++) {
            for (let xx = x * scale; xx < (x + w) * scale; xx++) {
                rgba.set([0, 0, 0, 255], (yy * px + xx) * 4);
            }
        }
    }
    return jsQR(rgba, px, px)?.data ?? null;
}

describe('QR sizing', () => {
    it('capacity table matches qrcode-generator', () => {
        for (const ec of ['L', 'M'] as const) {
            for (const v of [1, 5, 10, 15, 20, 25, 30, 40]) {
                const cap = QR_BYTES[ec][v - 1];
                const fits = (len: number) => {
                    try {
                        const q = qrcode(v as Parameters<typeof qrcode>[0], ec);
                        q.addData('a'.repeat(len), 'Byte');
                        q.make();
                        return true;
                    } catch {
                        return false;
                    }
                };
                expect(fits(cap)).toBe(true);
                expect(fits(cap + 1)).toBe(false);
            }
        }
    });
    it('EC M for short links, L for long ones; never denser than the limit', () => {
        expect(ecFor(600)).toBe('M');
        expect(ecFor(601)).toBe('L');
        expect(qrSpec(401)).toEqual({ ec: 'M', version: 15 });
        expect(qrSpec(1273)).toEqual({ ec: 'L', version: 25 });
        expect(qrSpec(1274)).toBeNull();
        expect(qrSpec(700, 18)).toEqual({ ec: 'L', version: 18 });
        expect(qrSpec(719, 18)).toBeNull();
        expect(versionFor(5000, 'L')).toBe(0);
    });
    it('module size: at least 3 px with the quiet zone', () => {
        expect(maxVersionForWidth(300)).toBe(18); // 100 modules − 8 quiet = 92 ≥ 17 + 4·18
        expect(maxVersionForWidth(1000)).toBe(QR_MAX_VERSION);
        expect(maxVersionForWidth(60)).toBe(0);
        for (const w of [240, 300, 330, 400, 436]) {
            const v = maxVersionForWidth(w);
            expect((modulesOf(v) + 8) * 3).toBeLessThanOrEqual(w);
        }
    });
});

describe('route thinning', () => {
    it('distance to a leg', () => {
        // 1' of latitude off a meridian rhumb line = 1 NM
        expect(distanceToLegNm({ lat: 10, lon: 100 + 1 / 60 / Math.cos((10 * Math.PI) / 180) }, { lat: 9, lon: 100 }, { lat: 11, lon: 100 }, 'RL')).toBeCloseTo(1, 2);
        expect(distanceToLegNm({ lat: 0, lon: 0 }, { lat: 0, lon: -1 }, { lat: 0, lon: 1 }, 'GC')).toBeCloseTo(0, 5);
        // across the antimeridian
        expect(distanceToLegNm({ lat: 0.5 / 60, lon: 180 }, { lat: 0, lon: 179 }, { lat: 0, lon: -179 }, 'RL')).toBeCloseTo(0.5, 2);
    });
    it('keeps ends, ports, names, stays, leg and speed changes, referenced waypoints', () => {
        const w: Waypoint[] = Array.from({ length: 30 }, (_, i) => ({ lat: 0, lon: i * 0.1 }));
        w[5] = { ...w[5], name: 'Named' };
        w[9] = { ...w[9], stayHours: 2 };
        w[12] = { ...w[12], leg: 'GC' };
        w[13] = { ...w[13], leg: 'GC' };
        w[14] = { ...w[14] }; // leg back to RL here → kept
        w[18] = { ...w[18], speedKn: 9 };
        w[20] = { ...w[20], kind: 'port' };
        const v = voyageOf(w, { nextWaypoint: 23, deviation: { departure: { kind: 'waypoint', index: 25 }, points: [{ lat: 0.5, lon: 2.6 }], rejoin: 27 } });
        const t = thinVoyage(v, 0.5);
        expect(t.kept).toEqual([0, 5, 9, 12, 14, 18, 19, 20, 23, 25, 27, 29]);
        expect(t.voyage.nextWaypoint).toBe(8);
        expect(t.voyage.deviation?.departure).toEqual({ kind: 'waypoint', index: 9 });
        expect(t.voyage.deviation?.rejoin).toBe(10);
        expect(t.maxDevNm).toBeCloseTo(0, 6);
    });
    it('a bend over the tolerance stays, below it goes', () => {
        const w: Waypoint[] = [{ lat: 0, lon: 0 }, { lat: 0.3 / 60, lon: 0.5 }, { lat: 0, lon: 1 }];
        expect(thinVoyage(voyageOf(w), 0.5).kept).toEqual([0, 2]);
        expect(thinVoyage(voyageOf(w), 0.5).maxDevNm).toBeCloseTo(0.3, 2);
        expect(thinVoyage(voyageOf(w), 0.2).kept).toEqual([0, 1, 2]);
    });
    it('every removed point is within the tolerance of the thinned route', () => {
        const v = voyageOf(oceanRoute(400));
        const t = thinVoyage(v, 0.2);
        expect(t.voyage.waypoints.length).toBeLessThan(150);
        let worst = 0;
        let j = 0;
        v.waypoints.forEach((p, i) => {
            while (t.kept[j + 1] !== undefined && t.kept[j + 1] <= i) {
                j++;
            }
            if (t.kept[j] !== i) {
                worst = Math.max(worst, distanceToLegNm(p, v.waypoints[t.kept[j]], v.waypoints[t.kept[j + 1]], 'RL'));
            }
        });
        expect(worst).toBeLessThanOrEqual(0.2);
        expect(t.maxDevNm).toBeCloseTo(worst, 6);
    });
});

describe('voyage link as a QR code', () => {
    it('40 points: the full route, decodes to exactly the link', async () => {
        const v = voyageOf(oceanRoute(40), { reports: [{ time: ETD + 86400e3, lat: 3, lon: 99, speedKn: 12 }], utcOffsetMinutes: 480 });
        const r = await fitQrLink(v, encode);
        expect(r.ok).toBe(true);
        if (!r.ok) {
            return;
        }
        expect(r.qr.points).toBe(40);
        expect(r.qr.link).toBe(await encode(v));
        expect(qrFacts(r.qr)).toEqual(['40 points']);
        const d = qrDrawing(r.qr.link, r.qr.ec, r.qr.version);
        expect(d.version).toBe(r.qr.version);
        expect(decodeDrawing(d.path, d.size)).toBe(r.qr.link);
        const back = await decodeVoyageToken(r.qr.link.slice(DEEP_LINK_BASE.length));
        expect(back.ok && back.voyage.reports.length === 1 && back.voyage.utcOffsetMinutes === 480).toBe(true);
    });
    it('400 points: thinned within 0.5 NM until it fits, decodes to exactly the link', async () => {
        const v = voyageOf(oceanRoute(400));
        const full = await encode(v);
        expect(qrSpec(full.length)).toBeNull();
        const r = await fitQrLink(v, encode);
        expect(r.ok).toBe(true);
        if (!r.ok) {
            return;
        }
        expect(r.qr.points).toBeLessThan(400);
        expect(r.qr.maxDevNm).toBeLessThanOrEqual(0.5);
        expect(r.qr.version).toBeLessThanOrEqual(QR_MAX_VERSION);
        expect(qrFacts(r.qr)[0]).toBe(`400 → ${r.qr.points} points`);
        const d = qrDrawing(r.qr.link, r.qr.ec, r.qr.version);
        expect(decodeDrawing(d.path, d.size)).toBe(r.qr.link);
        const back = await decodeVoyageToken(r.qr.link.slice(DEEP_LINK_BASE.length));
        expect(back.ok && back.voyage.waypoints.length).toBe(r.qr.points);
    });
    it('a narrow screen allows a smaller code: thinned harder or refused', async () => {
        const v = voyageOf(oceanRoute(400));
        const wide = await fitQrLink(v, encode, maxVersionForWidth(436));
        const narrow = await fitQrLink(v, encode, maxVersionForWidth(300));
        expect(wide.ok).toBe(true);
        if (narrow.ok && wide.ok) {
            expect(narrow.qr.version).toBeLessThanOrEqual(18);
            expect(narrow.qr.points).toBeLessThanOrEqual(wide.qr.points);
        }
    });
    it('too long even at 0.5 NM → refused with the shortest length', async () => {
        // irregular zig-zag: every point is miles off the line, nothing can go
        const rnd = (i: number) => { const x = Math.sin(i * 12.9898) * 43758.5453; return x - Math.floor(x); };
        const w: Waypoint[] = Array.from({ length: 500 }, (_, i) => ({ lat: +(rnd(i) * 0.2).toFixed(5), lon: +(100 + i * 0.05 + rnd(i + 999) * 0.01).toFixed(5) }));
        const r = await fitQrLink(voyageOf(w), encode);
        expect(r.ok).toBe(false);
        if (!r.ok) {
            expect(r.reason).toBe('too-long');
            expect(r.minLength).toBeGreaterThan(1273);
        }
    });
    it('deviation is dropped only when it does not fit otherwise', async () => {
        const v = voyageOf(oceanRoute(40), { deviation: { departure: { kind: 'waypoint', index: 10 }, points: [{ lat: 4, lon: 96 }] } });
        const r = await fitQrLink(v, encode);
        expect(r.ok && !r.qr.deviationLeftOut).toBe(true);
        expect(await fitQrLink(voyageOf([{ lat: 0, lon: 0 }]), encode)).toEqual({ ok: false, reason: 'empty', minLength: 0 });
    });
});
