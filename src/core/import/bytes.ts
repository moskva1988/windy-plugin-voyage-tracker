/**
 * Turning file bytes into text: BOMs (UTF-8, UTF-16 LE/BE), strict UTF-8, then legacy code pages
 * that ECDIS and spreadsheet exports use (Shift-JIS from Japanese equipment, Windows-1251 from
 * Russian-language PCs, Windows-1252 / Latin-1 otherwise). Uses `TextDecoder` only (browser and
 * Node with full ICU).
 */

export interface DecodedText {
    text: string;
    encoding: string;
}

function tryDecode(bytes: Uint8Array, label: string, fatal: boolean): string | null {
    try {
        return new TextDecoder(label, { fatal }).decode(bytes);
    } catch {
        return null;
    }
}

/** UTF-16 without BOM: many zero bytes in every second position. */
function guessUtf16(bytes: Uint8Array): 'utf-16le' | 'utf-16be' | null {
    const n = Math.min(bytes.length, 4000) & ~1;
    if (n < 8) {
        return null;
    }
    let evenZero = 0;
    let oddZero = 0;
    for (let i = 0; i < n; i += 2) {
        if (bytes[i] === 0) {
            evenZero++;
        }
        if (bytes[i + 1] === 0) {
            oddZero++;
        }
    }
    const half = n / 2;
    if (oddZero > half * 0.4 && evenZero < half * 0.05) {
        return 'utf-16le';
    }
    if (evenZero > half * 0.4 && oddZero < half * 0.05) {
        return 'utf-16be';
    }
    return null;
}

function countMatches(s: string, re: RegExp): number {
    return (s.match(re) ?? []).length;
}

/** Decodes file bytes to text, choosing the most plausible encoding. */
export function decodeBytes(bytes: Uint8Array): DecodedText {
    if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
        return { text: new TextDecoder('utf-8').decode(bytes.subarray(3)), encoding: 'UTF-8 (BOM)' };
    }
    if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
        return { text: new TextDecoder('utf-16le').decode(bytes.subarray(2)), encoding: 'UTF-16 LE (BOM)' };
    }
    if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
        return { text: new TextDecoder('utf-16be').decode(bytes.subarray(2)), encoding: 'UTF-16 BE (BOM)' };
    }
    const u16 = guessUtf16(bytes);
    if (u16) {
        return { text: new TextDecoder(u16).decode(bytes), encoding: u16.toUpperCase() };
    }
    const utf8 = tryDecode(bytes, 'utf-8', true);
    if (utf8 !== null) {
        return { text: utf8, encoding: 'UTF-8' };
    }
    // Legacy code pages: score each candidate by the characters it produces.
    const candidates: Array<{ label: string; name: string; score: number; text: string }> = [];
    const sjis = tryDecode(bytes, 'shift_jis', true);
    if (sjis !== null) {
        const jp = countMatches(sjis, /[぀-ヿ一-鿿ｦ-ﾟ]/g);
        const odd = countMatches(sjis, /[｡-･]/g);
        candidates.push({ label: 'shift_jis', name: 'Shift-JIS', score: jp * 2 - odd * 3, text: sjis });
    }
    const cp1251 = tryDecode(bytes, 'windows-1251', false);
    if (cp1251 !== null) {
        const cyr = countMatches(cp1251, /[а-яё]/g) + countMatches(cp1251, /[А-ЯЁ]/g) * 0.5;
        const junk = countMatches(cp1251, /[ЂЃЉЊЌЋЏђѓљњќћџ]/g);
        candidates.push({ label: 'windows-1251', name: 'Windows-1251', score: cyr * 1.5 - junk * 4, text: cp1251 });
    }
    const latin = tryDecode(bytes, 'windows-1252', false) ?? '';
    candidates.push({ label: 'windows-1252', name: 'Windows-1252', score: 0.5, text: latin });
    candidates.sort((a, b) => b.score - a.score);
    return { text: candidates[0].text, encoding: candidates[0].name };
}

/** Normalises line ends and strips a leading BOM character left in pasted text. */
export function normaliseText(text: string): string {
    return text.replace(/^﻿/, '').replace(/\r\n?/g, '\n');
}

export function isZip(bytes: Uint8Array): boolean {
    return bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && (bytes[2] === 3 || bytes[2] === 5) && (bytes[3] === 4 || bytes[3] === 6);
}

/** Binary content: NUL bytes or many control characters in the first 4 kB (after BOM checks). */
export function looksBinary(bytes: Uint8Array): boolean {
    const n = Math.min(bytes.length, 4096);
    if (n === 0) {
        return false;
    }
    if (guessUtf16(bytes) || (bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff)) {
        return false;
    }
    let ctrl = 0;
    for (let i = 0; i < n; i++) {
        const b = bytes[i];
        if (b === 0) {
            return true;
        }
        if (b < 9 || (b > 13 && b < 32)) {
            ctrl++;
        }
    }
    return ctrl / n > 0.05;
}

/** Known signatures of binary formats that cannot be read, for a helpful message. */
export function binarySignature(bytes: Uint8Array): string | null {
    const h = Array.from(bytes.subarray(0, 8));
    if (h[0] === 0xd0 && h[1] === 0xcf && h[2] === 0x11 && h[3] === 0xe0) {
        return 'an old Microsoft Office file (.xls / .doc)';
    }
    if (h[0] === 0x25 && h[1] === 0x50 && h[2] === 0x44 && h[3] === 0x46) {
        return 'a PDF document';
    }
    if (h[0] === 0x1f && h[1] === 0x8b) {
        return 'a gzip archive';
    }
    if (h[0] === 0x52 && h[1] === 0x61 && h[2] === 0x72 && h[3] === 0x21) {
        return 'a RAR archive';
    }
    if (h[0] === 0x37 && h[1] === 0x7a && h[2] === 0xbc && h[3] === 0xaf) {
        return 'a 7-Zip archive';
    }
    if ((h[0] === 0x89 && h[1] === 0x50) || (h[0] === 0xff && h[1] === 0xd8)) {
        return 'an image';
    }
    return null;
}
