/** Weather field: grid sizing, interpolation (hand-computed), no data, colours, PNG, antimeridian. */
import { describe, expect, it } from 'vitest';
import { inflateSync } from 'node:zlib';
import {
    base64,
    FIELD_CAP,
    fieldMax,
    gridExtent,
    gridNodes,
    gridSpacingNm,
    interpolate,
    interpolateDir,
    makeGrid,
    palettePng,
    scaleColor,
    sliceAt,
    WIND_SCALE,
} from '../src/core/field';
import type { GridSpec, WeatherField } from '../src/core/field';

const H = 3600_000;

describe('grid', () => {
    it('about 70 / 150 nodes, never over 160, aspect from NM, 0.25° nodes', () => {
        const e = { west: -16, east: -2, south: 42, north: 50 };
        const n = makeGrid(e, 'normal');
        const f = makeGrid(e, 'fine');
        expect(n.nx * n.ny).toBeGreaterThanOrEqual(60);
        expect(n.nx * n.ny).toBeLessThanOrEqual(80);
        expect(f.nx * f.ny).toBeGreaterThanOrEqual(130);
        expect(f.nx * f.ny).toBeLessThanOrEqual(FIELD_CAP);
        // 14° of longitude at 46°N ≈ 583 NM, 8° of latitude = 480 NM → a bit wider than high
        expect(n.nx).toBeGreaterThan(n.ny);
        for (const g of [n, f]) {
            expect((g.dLat / 0.25) % 1).toBe(0);
            expect((g.dLon / 0.25) % 1).toBe(0);
            for (const p of gridNodes(g)) {
                expect((p.lat / 0.25) % 1).toBeCloseTo(0, 9);
                expect((p.lon / 0.25) % 1).toBeCloseTo(0, 9);
            }
            const x = gridExtent(g);
            expect(x.west).toBeLessThanOrEqual(e.west + 0.13);
            expect(x.east).toBeGreaterThanOrEqual(e.east - 0.13);
        }
        expect(gridSpacingNm(n).ns).toBe(n.dLat * 60);
    });
    it('a tiny area still gets at least 3 × 3', () => {
        const g = makeGrid({ west: 10, east: 10.1, south: 0, north: 0.1 });
        expect(g.nx).toBeGreaterThanOrEqual(3);
        expect(g.ny).toBeGreaterThanOrEqual(3);
        expect(g.nx * g.ny).toBeLessThanOrEqual(FIELD_CAP);
    });
    it('antimeridian: continuous extent, nodes normalised, interpolation across 180°', () => {
        const g = makeGrid({ west: 176, east: 186, south: 20, north: 26 });
        const nodes = gridNodes(g);
        expect(nodes.some(p => p.lon < 0)).toBe(true);
        expect(nodes.every(p => p.lon >= -180 && p.lon <= 180)).toBe(true);
        const vals = nodes.map(p => p.lat); // value = latitude
        expect(interpolate(vals, g, 23, -178)).toBeCloseTo(23, 9);
        expect(interpolate(vals, g, 23, 182)).toBeCloseTo(23, 9);
    });
});

describe('interpolation', () => {
    // 2 × 2 grid: (0,0)=0, (0,1)=10, (1,0)=20, (1,1)=30 (row j = latitude)
    const g: GridSpec = { lat0: 0, lon0: 0, dLat: 1, dLon: 1, nx: 2, ny: 2 };
    it('bilinear against hand values', () => {
        const v = [0, 10, 20, 30];
        expect(interpolate(v, g, 0.5, 0.5)).toBeCloseTo(15, 12);
        // f(x, y) = 10x + 20y → (0.25 lon, 0.75 lat) = 2.5 + 15
        expect(interpolate(v, g, 0.75, 0.25)).toBeCloseTo(17.5, 12);
        expect(interpolate(v, g, 1, 1)).toBe(30);
        expect(interpolate(v, g, 1.2, 0.5)).toBeUndefined();
    });
    it('missing corners: renormalised, or no value', () => {
        expect(interpolate([0, 10, 20, undefined], g, 0.5, 0.5)).toBeCloseTo(10, 12);
        // near the missing corner the remaining weight is < 0.25 → no value
        expect(interpolate([0, undefined, undefined, undefined], g, 0.9, 0.9)).toBeUndefined();
        expect(interpolate([undefined, undefined, undefined, undefined], g, 0.5, 0.5)).toBeUndefined();
    });
    it('directions as vectors: 350° and 10° average to 0°', () => {
        const d = interpolateDir([350, 10, 350, 10], [1, 1, 1, 1], g, 0.5, 0.5)!;
        expect(Math.min(d, 360 - d)).toBeCloseTo(0, 9);
    });
    it('time: nearest forecast step within the spacing, else no data', () => {
        const t0 = Date.UTC(2027, 0, 1);
        const ts = [t0, t0 + 3 * H, t0 + 6 * H];
        const node = { ts, wind: [5, 7, 9], windDir: [0, 90, 180], waves: [1, null, 3] };
        const f: WeatherField = { grid: g, nodes: [node, node, node, undefined], model: 'test', loadedAt: t0 };
        const s = sliceAt(f, t0 + 4 * H)!;
        expect(s.windMs.slice(0, 3)).toEqual([7, 7, 7]);
        expect(s.waveH[0]).toBeUndefined(); // land / null
        expect(s.windMs[3]).toBeUndefined(); // failed request
        expect(sliceAt(f, t0 + 20 * H)).toBeNull(); // beyond the forecast
        expect(fieldMax(sliceAt(f, t0 + 6 * H)!.windMs, g)).toEqual({ value: 9, lat: 0, lon: 0 });
    });
});

describe('colours and PNG', () => {
    it('own wind scale: ends and a linear middle', () => {
        expect(scaleColor(WIND_SCALE, -5)).toEqual([0xea, 0xf3, 0xfb]);
        expect(scaleColor(WIND_SCALE, 999)).toEqual([0x2a, 0x06, 0x38]);
        // half way between 34 kn #f28a2e and 41 kn #e2462c
        expect(scaleColor(WIND_SCALE, 37.5)).toEqual([Math.round((0xf2 + 0xe2) / 2), Math.round((0x8a + 0x46) / 2), Math.round((0x2e + 0x2c) / 2)]);
    });
    it('palette PNG is valid: signature, IHDR, indices survive zlib', () => {
        const idx = new Uint8Array([0, 1, 2, 1, 0, 2]);
        const url = palettePng(3, 2, idx, [[255, 0, 0], [0, 255, 0], [0, 0, 255]], 2);
        expect(url.startsWith('data:image/png;base64,')).toBe(true);
        const bin = Uint8Array.from(atob(url.split(',')[1]), c => c.charCodeAt(0));
        expect([...bin.slice(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
        expect(String.fromCharCode(...bin.slice(12, 16))).toBe('IHDR');
        expect((bin[16] << 24) | (bin[17] << 16) | (bin[18] << 8) | bin[19]).toBe(3);
        // find IDAT and inflate it
        let o = 8;
        let idat: Uint8Array | undefined;
        while (o < bin.length) {
            const len = (bin[o] << 24) | (bin[o + 1] << 16) | (bin[o + 2] << 8) | bin[o + 3];
            const type = String.fromCharCode(...bin.slice(o + 4, o + 8));
            if (type === 'IDAT') idat = bin.slice(o + 8, o + 8 + len);
            o += 12 + len;
        }
        expect([...inflateSync(idat!)]).toEqual([0, 0, 1, 2, 0, 1, 0, 2]);
    });
    it('base64 with padding', () => {
        expect(base64(new TextEncoder().encode('ab'))).toBe(btoa('ab'));
        expect(base64(new TextEncoder().encode('abcd'))).toBe(btoa('abcd'));
    });
});
