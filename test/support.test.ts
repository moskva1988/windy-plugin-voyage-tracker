/**
 * The generated support QR code (scripts/qr.mjs) decodes back to SUPPORT_QR_URL: the SVG path is
 * rasterised here and read with jsQR (Apache-2.0, devDependency) — fully offline. The error
 * correction level is read from the format information (ISO/IEC 18004 §7.9: 5 data bits BCH-coded
 * to 15 bits, XOR 101010000010010).
 */
import { describe, expect, it } from 'vitest';
import jsQR from 'jsqr';
import { SUPPORT_LINK_URL, SUPPORT_QR_URL } from '../src/lib/support';
import { SUPPORT_QR_DATA, SUPPORT_QR_PATH, SUPPORT_QR_SIZE } from '../src/lib/supportQr.generated';

function grid(path: string, size: number): boolean[][] {
    const g = Array.from({ length: size }, () => new Array<boolean>(size).fill(false));
    const re = /M(\d+) (\d+)h(\d+)v1h-\d+z/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(path))) {
        const [x, y, w] = [Number(m[1]), Number(m[2]), Number(m[3])];
        for (let k = 0; k < w; k++) {
            g[y][x + k] = true;
        }
    }
    return g;
}

function formatCodes(): Map<number, string> {
    const out = new Map<number, string>();
    const levels: Record<string, number> = { L: 1, M: 0, Q: 3, H: 2 };
    for (const [name, bits] of Object.entries(levels)) {
        for (let mask = 0; mask < 8; mask++) {
            const data = (bits << 3) | mask;
            let v = data << 10;
            for (let i = 14; i >= 10; i--) {
                if (v & (1 << i)) {
                    v ^= 0x537 << (i - 10);
                }
            }
            out.set(((data << 10) | v) ^ 0x5412, name);
        }
    }
    return out;
}

describe('support QR code', () => {
    it('config is consistent', () => {
        expect(SUPPORT_QR_DATA).toBe(SUPPORT_QR_URL);
        if (!SUPPORT_QR_URL) {
            expect(SUPPORT_QR_PATH).toBe('');
            return;
        }
        expect(SUPPORT_LINK_URL).toMatch(/^https?:\/\//);
    });
    it('decodes offline to exactly SUPPORT_QR_URL, level M, with quiet zone', () => {
        if (!SUPPORT_QR_URL) {
            return;
        }
        const g = grid(SUPPORT_QR_PATH, SUPPORT_QR_SIZE);
        // 4-module quiet zone: no dark module in the border
        for (let i = 0; i < SUPPORT_QR_SIZE; i++) {
            for (let k = 0; k < 4; k++) {
                expect(g[k][i] || g[SUPPORT_QR_SIZE - 1 - k][i] || g[i][k] || g[i][SUPPORT_QR_SIZE - 1 - k]).toBe(false);
            }
        }
        const scale = 6;
        const px = SUPPORT_QR_SIZE * scale;
        const rgba = new Uint8ClampedArray(px * px * 4);
        for (let y = 0; y < px; y++) {
            for (let x = 0; x < px; x++) {
                const v = g[Math.floor(y / scale)][Math.floor(x / scale)] ? 0 : 255;
                rgba.set([v, v, v, 255], (y * px + x) * 4);
            }
        }
        const res = jsQR(rgba, px, px);
        expect(res?.data).toBe(SUPPORT_QR_URL);
        // Format information next to the top-left finder pattern (quiet zone offset 4)
        const q = 4;
        const cells: Array<[number, number]> = [];
        for (let c = 0; c <= 8; c++) {
            if (c !== 6) {
                cells.push([8, c]);
            }
        }
        for (let r = 7; r >= 0; r--) {
            if (r !== 6) {
                cells.push([r, 8]);
            }
        }
        let bits = 0;
        cells.forEach(([r, c]) => (bits = (bits << 1) | (g[r + q][c + q] ? 1 : 0)));
        expect(formatCodes().get(bits)).toBe('M');
    });
});
