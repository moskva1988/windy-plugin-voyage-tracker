/**
 * Minimal ZIP reader for RTZP (IEC 61174 route package), KMZ and XLSX.
 *
 * Reads the central directory (PKWARE APPNOTE.TXT §4.3.12/§4.3.16), then each local header
 * (§4.3.7) to find the data. Supports method 0 (stored) and 8 (deflate, decompressed with
 * `DecompressionStream('deflate-raw')`). No ZIP64, no encryption, no multi-disk archives —
 * route packages are small (RTZP ≤ 10 MB per IEC PAS 61174-1:2021 §4.2).
 */

export interface ZipEntry {
    name: string;
    method: number;
    compressedSize: number;
    size: number;
    /** Offset of the local file header */
    offset: number;
    flags: number;
}

export class ZipError extends Error {}

const u16 = (b: Uint8Array, o: number) => b[o] | (b[o + 1] << 8);
const u32 = (b: Uint8Array, o: number) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;

function findEndOfCentralDirectory(b: Uint8Array): number {
    // EOCD is 22 bytes + up to 65535 bytes of comment, at the very end
    const min = Math.max(0, b.length - 22 - 0xffff);
    for (let i = b.length - 22; i >= min; i--) {
        if (b[i] === 0x50 && b[i + 1] === 0x4b && b[i + 2] === 5 && b[i + 3] === 6) {
            return i;
        }
    }
    return -1;
}

/** Lists the entries of a ZIP archive. Throws ZipError for archives it cannot read. */
export function listZip(b: Uint8Array): ZipEntry[] {
    const eocd = findEndOfCentralDirectory(b);
    if (eocd < 0) {
        throw new ZipError('ZIP archive is damaged or incomplete (no central directory).');
    }
    const count = u16(b, eocd + 10);
    let p = u32(b, eocd + 16);
    if (p === 0xffffffff || count === 0xffff) {
        throw new ZipError('ZIP64 archives are not supported.');
    }
    const decoder = new TextDecoder('utf-8');
    const latin = new TextDecoder('windows-1252');
    const out: ZipEntry[] = [];
    for (let i = 0; i < count; i++) {
        if (p + 46 > b.length || u32(b, p) !== 0x02014b50) {
            throw new ZipError('ZIP central directory is damaged.');
        }
        const flags = u16(b, p + 8);
        const method = u16(b, p + 10);
        const compressedSize = u32(b, p + 20);
        const size = u32(b, p + 24);
        const nameLen = u16(b, p + 28);
        const extraLen = u16(b, p + 30);
        const commentLen = u16(b, p + 32);
        const offset = u32(b, p + 42);
        const rawName = b.subarray(p + 46, p + 46 + nameLen);
        const name = (flags & 0x800 ? decoder : latin).decode(rawName);
        out.push({ name, method, compressedSize, size, offset, flags });
        p += 46 + nameLen + extraLen + commentLen;
    }
    return out;
}

async function inflateRaw(data: Uint8Array): Promise<Uint8Array> {
    if (typeof DecompressionStream === 'undefined') {
        throw new ZipError('This browser cannot decompress ZIP data (no DecompressionStream).');
    }
    const ds = new DecompressionStream('deflate-raw');
    const stream = new Blob([data as BlobPart]).stream().pipeThrough(ds);
    return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** Reads (and decompresses) one entry. */
export async function readZipEntry(b: Uint8Array, e: ZipEntry): Promise<Uint8Array> {
    if (e.flags & 1) {
        throw new ZipError(`"${e.name}" is encrypted.`);
    }
    const p = e.offset;
    if (p + 30 > b.length || u32(b, p) !== 0x04034b50) {
        throw new ZipError(`ZIP entry "${e.name}" is damaged.`);
    }
    const start = p + 30 + u16(b, p + 26) + u16(b, p + 28);
    const data = b.subarray(start, start + e.compressedSize);
    if (data.length < e.compressedSize) {
        throw new ZipError(`ZIP entry "${e.name}" is truncated.`);
    }
    if (e.method === 0) {
        return data;
    }
    if (e.method === 8) {
        return inflateRaw(data);
    }
    throw new ZipError(`ZIP entry "${e.name}" uses compression method ${e.method}, which is not supported.`);
}

/** Convenience: entry by name (case-insensitive, `/` or `\` separators). */
export function findEntry(entries: ZipEntry[], test: (name: string) => boolean): ZipEntry | undefined {
    return entries.find(e => !e.name.endsWith('/') && test(e.name.replace(/\\/g, '/').toLowerCase()));
}
