/**
 * Coordinate parsing and formatting in the notations seafarers use.
 *
 * Accepted (examples):
 *   35.2083 139.7533          -33.86, 151.21          (decimal degrees, signed)
 *   35 12.5 N 139 45.2 E      35°12.5'N 139°45.2'E    (degrees + decimal minutes)
 *   3512.5N 13945.2E          (packed DDMM.m / DDDMM.m)
 *   35 12 30 N 139 45 12 E    35°12'30"N 139°45'12"E  (degrees minutes seconds)
 *   N35 12.5 E139 45.2        35.2083N 139.7533E      (prefix or suffix hemisphere)
 *   -33 51.6 151 12.6         (signed degrees + minutes, no letters)
 */
import type { LatLon } from './geo';

export type ParseResult<T> = { ok: true; value: T } | { ok: false; error: string };

const SYMBOLS = /[°º˚]|[′’‘'`]|[″”"]|\bdeg\b/gi;

interface Group {
    nums: string[];
    hemi?: string;
}

function numsToDegrees(nums: string[], isLat: boolean): number | string {
    const max = isLat ? 90 : 180;
    if (nums.length === 0) {
        return 'missing number';
    }
    if (nums.length > 3) {
        return 'too many numbers';
    }
    for (const n of nums) {
        if (!/^[+-]?\d+(\.\d+)?$/.test(n) && !/^[+-]?\.\d+$/.test(n)) {
            return `not a number: "${n}"`;
        }
    }
    const sign = nums[0].startsWith('-') ? -1 : 1;
    const first = nums[0].replace(/^[+-]/, '');
    let deg: number;
    let min = 0;
    let sec = 0;
    if (nums.length === 1) {
        const intPart = first.split('.')[0];
        // Packed DDMM.m (lat) / DDDMM.m (lon)
        if (intPart.length >= (isLat ? 4 : 5)) {
            const v = Number(first);
            deg = Math.floor(v / 100);
            min = v - deg * 100;
        } else {
            deg = Number(first);
        }
    } else {
        if (nums.slice(1).some(n => n.startsWith('-') || n.startsWith('+'))) {
            return 'only the degrees may carry a sign';
        }
        deg = Number(first);
        min = Number(nums[1]);
        if (nums.length === 3) {
            sec = Number(nums[2]);
            if (!Number.isInteger(deg) || !Number.isInteger(min)) {
                return 'degrees and minutes must be whole numbers when seconds are given';
            }
        } else if (!Number.isInteger(deg)) {
            return 'degrees must be whole when minutes are given';
        }
    }
    if (min >= 60 || sec >= 60) {
        return 'minutes and seconds must be below 60';
    }
    const value = sign * (deg + min / 60 + sec / 3600);
    if (!Number.isFinite(value) || Math.abs(value) > max) {
        return `${isLat ? 'latitude' : 'longitude'} out of range`;
    }
    return value;
}

const CYR_HEMI: Record<string, string> = { с: 'N', ю: 'S', в: 'E', з: 'W' };

/**
 * Russian hemisphere notation → Latin letters: "с.ш." / "ю.ш." / "в.д." / "з.д." and single
 * letters С Ю В З standing next to a number.
 */
export function normaliseHemispheres(s: string): string {
    return s
        .replace(/([сюСЮ])\.?\s*[шШ]\.?/g, (_, h: string) => ` ${CYR_HEMI[h.toLowerCase()]} `)
        .replace(/([взВЗ])\.?\s*[дД]\.?/g, (_, h: string) => ` ${CYR_HEMI[h.toLowerCase()]} `)
        // (no look-behind: Safari before 16.4 rejects it, and a regex literal would stop the whole bundle loading)
        .replace(/(^|[\s\d°º'’′"”″])([СсЮюВвЗз])\.?(?=$|[\s\d,;])/g, (_, pre: string, h: string) => `${pre} ${CYR_HEMI[h.toLowerCase()]} `);
}

/** Parses a coordinate pair. */
export function parseLatLon(input: string): ParseResult<LatLon> {
    const text = normaliseHemispheres(input)
        // DD-MM.mmm: a hyphen between two digits separates degrees and minutes (never a sign)
        .replace(/(\d)-(?=\d)/g, '$1 ')
        .replace(SYMBOLS, ' ')
        .replace(/,/g, ' ')
        .replace(/;/g, ' ')
        .replace(/([NSEWnsew])/g, ' $1 ')
        .trim();
    if (!text) {
        return { ok: false, error: 'empty' };
    }
    if (/[a-df-mo-rt-vx-zA-DF-MO-RT-VX-Z]/.test(text)) {
        return { ok: false, error: 'unexpected letters' };
    }
    const tokens = text.split(/\s+/).filter(Boolean);
    const isHemi = (t: string) => /^[NSEWnsew]$/.test(t);
    const hemis = tokens.filter(isHemi).map(t => t.toUpperCase());

    let lat: number | string;
    let lon: number | string;

    if (hemis.length === 0) {
        const n = tokens.length;
        if (n !== 2 && n !== 4 && n !== 6) {
            return { ok: false, error: 'expected "lat lon" with 2, 4 or 6 numbers, or hemisphere letters' };
        }
        lat = numsToDegrees(tokens.slice(0, n / 2), true);
        lon = numsToDegrees(tokens.slice(n / 2), false);
    } else {
        if (hemis.length !== 2) {
            return { ok: false, error: 'need one N/S and one E/W letter' };
        }
        const groups: Group[] = [];
        if (isHemi(tokens[0])) {
            // Prefix: N 35 12.5 E 139 45.2
            for (const t of tokens) {
                if (isHemi(t)) {
                    groups.push({ nums: [], hemi: t.toUpperCase() });
                } else {
                    groups[groups.length - 1].nums.push(t);
                }
            }
        } else {
            // Suffix: 35 12.5 N 139 45.2 E
            let cur: string[] = [];
            for (const t of tokens) {
                if (isHemi(t)) {
                    groups.push({ nums: cur, hemi: t.toUpperCase() });
                    cur = [];
                } else {
                    cur.push(t);
                }
            }
            if (cur.length) {
                return { ok: false, error: 'numbers after the last hemisphere letter' };
            }
        }
        if (groups.length !== 2) {
            return { ok: false, error: 'could not split latitude and longitude' };
        }
        const latG = groups.find(g => g.hemi === 'N' || g.hemi === 'S');
        const lonG = groups.find(g => g.hemi === 'E' || g.hemi === 'W');
        if (!latG || !lonG) {
            return { ok: false, error: 'need one N/S and one E/W letter' };
        }
        if ([...latG.nums, ...lonG.nums].some(n => n.startsWith('-'))) {
            return { ok: false, error: 'do not combine a minus sign with a hemisphere letter' };
        }
        lat = numsToDegrees(latG.nums, true);
        lon = numsToDegrees(lonG.nums, false);
        if (typeof lat === 'number' && latG.hemi === 'S') {
            lat = -lat;
        }
        if (typeof lon === 'number' && lonG.hemi === 'W') {
            lon = -lon;
        }
    }
    if (typeof lat === 'string') {
        return { ok: false, error: `latitude: ${lat}` };
    }
    if (typeof lon === 'string') {
        return { ok: false, error: `longitude: ${lon}` };
    }
    return { ok: true, value: { lat, lon: lon === -180 ? 180 : lon } };
}

export interface ParsedWaypointLine {
    lat: number;
    lon: number;
    name?: string;
}

/**
 * Parses one waypoint line: a coordinate pair with an optional name before or after it.
 * The longest run of tokens at the start or end of the line that parses as a coordinate wins.
 */
export function parseWaypointLine(line: string): ParseResult<ParsedWaypointLine> {
    const tokens = line
        .replace(/[\t,;]/g, ' ')
        .trim()
        .split(/\s+/)
        .filter(Boolean);
    if (tokens.length === 0) {
        return { ok: false, error: 'empty line' };
    }
    let best: { start: number; end: number; value: LatLon } | undefined;
    let firstError = '';
    for (let len = tokens.length; len >= 2 && !best; len--) {
        const candidates: Array<[number, number]> = [[0, len]];
        if (len < tokens.length) {
            candidates.push([tokens.length - len, tokens.length]);
        }
        for (const [start, end] of candidates) {
            const r = parseLatLon(tokens.slice(start, end).join(' '));
            if (r.ok) {
                best = { start, end, value: r.value };
                break;
            } else if (!firstError) {
                firstError = r.error;
            }
        }
    }
    if (!best) {
        return { ok: false, error: firstError || 'no coordinates found' };
    }
    const name = [...tokens.slice(0, best.start), ...tokens.slice(best.end)].join(' ').trim();
    return { ok: true, value: { ...best.value, ...(name ? { name } : {}) } };
}

function degMin(value: number, degDigits: number, pos: string, neg: string, decimals: number): string {
    const hemi = value < 0 ? neg : pos;
    const abs = Math.abs(value);
    let deg = Math.floor(abs);
    let min = Number(((abs - deg) * 60).toFixed(decimals));
    if (min >= 60) {
        min = 0;
        deg += 1;
    }
    return `${String(deg).padStart(degDigits, '0')}°${min.toFixed(decimals).padStart(decimals + 3, '0')}'${hemi}`;
}

/** 35°12.50'N */
export function formatLat(lat: number, decimals = 2): string {
    return degMin(lat, 2, 'N', 'S', decimals);
}

/** 139°45.20'E */
export function formatLon(lon: number, decimals = 2): string {
    return degMin(lon, 3, 'E', 'W', decimals);
}

export function formatLatLon(p: LatLon, decimals = 2): string {
    return `${formatLat(p.lat, decimals)} ${formatLon(p.lon, decimals)}`;
}
