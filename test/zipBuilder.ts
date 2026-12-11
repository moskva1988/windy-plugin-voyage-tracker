/**
 * Test helper: builds ZIP archives in memory (PKWARE APPNOTE.TXT 4.3.7 local header,
 * 4.3.12 central directory header, 4.3.16 end of central directory) with stored (0) or
 * deflated (8) entries, so the reader is tested without third-party sample files.
 */
import { crc32, deflateRawSync } from 'node:zlib';

export interface ZipInput {
    name: string;
    data: string | Uint8Array;
    method?: 0 | 8;
}

export function buildZip(files: ZipInput[]): Uint8Array {
    const enc = new TextEncoder();
    const locals: Uint8Array[] = [];
    const centrals: Uint8Array[] = [];
    let offset = 0;
    for (const f of files) {
        const raw = typeof f.data === 'string' ? enc.encode(f.data) : f.data;
        const method = f.method ?? 8;
        const body = method === 8 ? new Uint8Array(deflateRawSync(raw)) : raw;
        const name = enc.encode(f.name);
        const crc = crc32(raw) >>> 0;
        const lh = new DataView(new ArrayBuffer(30));
        lh.setUint32(0, 0x04034b50, true);
        lh.setUint16(4, 20, true);
        lh.setUint16(6, 0x800, true); // UTF-8 names
        lh.setUint16(8, method, true);
        lh.setUint32(14, crc, true);
        lh.setUint32(18, body.length, true);
        lh.setUint32(22, raw.length, true);
        lh.setUint16(26, name.length, true);
        const local = concat([new Uint8Array(lh.buffer), name, body]);
        const ch = new DataView(new ArrayBuffer(46));
        ch.setUint32(0, 0x02014b50, true);
        ch.setUint16(4, 20, true);
        ch.setUint16(6, 20, true);
        ch.setUint16(8, 0x800, true);
        ch.setUint16(10, method, true);
        ch.setUint32(16, crc, true);
        ch.setUint32(20, body.length, true);
        ch.setUint32(24, raw.length, true);
        ch.setUint16(28, name.length, true);
        ch.setUint32(42, offset, true);
        centrals.push(concat([new Uint8Array(ch.buffer), name]));
        locals.push(local);
        offset += local.length;
    }
    const cd = concat(centrals);
    const eocd = new DataView(new ArrayBuffer(22));
    eocd.setUint32(0, 0x06054b50, true);
    eocd.setUint16(8, files.length, true);
    eocd.setUint16(10, files.length, true);
    eocd.setUint32(12, cd.length, true);
    eocd.setUint32(16, offset, true);
    return concat([...locals, cd, new Uint8Array(eocd.buffer)]);
}

export function concat(parts: Uint8Array[]): Uint8Array {
    const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let o = 0;
    for (const p of parts) {
        out.set(p, o);
        o += p.length;
    }
    return out;
}
