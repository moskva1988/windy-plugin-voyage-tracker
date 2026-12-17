/**
 * Free-text fallback: finds coordinate pairs written with hemisphere letters anywhere in a text
 * (a passage plan copied from a PDF or an e-mail), in order of appearance. Accepts
 * 35°12.5'N, 35 12.5 N, 35-12.5N, 3512.5N, N35 12.5, 35°12'30"N, 35.2083N and the Russian
 * с.ш./в.д. letters; the longitude must follow its latitude within a short distance.
 * Plain signed decimals are not scanned (too easily confused with other numbers in prose).
 */
import { normaliseHemispheres, parseLatLon } from '../coords';
import type { Waypoint } from '../voyage';

const NUM = String.raw`\d{1,3}(?:[.,]\d+)?`;
const SEP = String.raw`(?:\s*[°º˚]\s*|\s*-\s*|\s+|\s*['′’]\s*|\s*["″”]\s*)`;
// degrees [sep minutes [sep seconds]] [symbols] hemisphere  |  hemisphere degrees ...
// group 1 = the character before (instead of a look-behind, which Safari before 16.4 rejects), group 2 = the value
const SUFFIX = (h: string) => String.raw`(^|[^\w.])(\d{1,5}(?:[.,]\d+)?(?:${SEP}${NUM}){0,2}\s*[°º˚'′’"″”]*\s*${h})(?![A-Za-z])`;
const PREFIX = (h: string) => String.raw`(^|[^A-Za-z])(${h}\s*\d{1,5}(?:[.,]\d+)?(?:${SEP}${NUM}){0,2}\s*[°º˚'′’"″”]*)`;
const FORMS = [
    { lat: new RegExp(SUFFIX('[NS]'), 'g'), lon: new RegExp(SUFFIX('[EW]'), 'g') },
    { lat: new RegExp(PREFIX('[NS]'), 'g'), lon: new RegExp(PREFIX('[EW]'), 'g') },
];

interface Hit {
    start: number;
    end: number;
    text: string;
}

function hits(text: string, re: RegExp): Hit[] {
    const out: Hit[] = [];
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text))) {
        out.push({ start: m.index + m[1].length, end: m.index + m[0].length, text: m[2] });
    }
    return out;
}

interface Pair {
    start: number;
    end: number;
    lat: number;
    lon: number;
}

function pairs(text: string, latRe: RegExp, lonRe: RegExp): Pair[] {
    const lats = hits(text, latRe);
    const lons = hits(text, lonRe);
    const out: Pair[] = [];
    let j = 0;
    for (const la of lats) {
        while (j < lons.length && lons[j].start < la.end) {
            j++;
        }
        const lo = lons[j];
        if (!lo || lo.start - la.end > 40) {
            continue;
        }
        if (lats.some(o => o !== la && o.start >= la.end && o.start < lo.start)) {
            continue; // another latitude in between
        }
        const r = parseLatLon(`${la.text} ${lo.text}`);
        if (r.ok) {
            out.push({ start: la.start, end: lo.end, lat: r.value.lat, lon: r.value.lon });
            j++;
        }
    }
    return out;
}

/** Words of the surrounding prose that never belong to a waypoint label. */
const PROSE = new Set(
    (
        'a an and as at after before by from for in into of on or the to then than via with without until till towards toward ' +
        'pls please proceed proceeding proceeds alter altering alt course co steer steering next finally thereafter ' +
        'arrive arriving arrival reach reaching pass passing be is are will shall should must may can you we i ' +
        'dear captain master good morning day evening regards kindly route agreed below above following find'
    ).split(' '),
);

const MAX_LABEL_CHARS = 24;
const MAX_LABEL_WORDS = 3;

/**
 * The short label directly attached to a coordinate, taken from the text before it on the same
 * line: only the part after the last sentence punctuation, and of that only the trailing words up
 * to the first prose word ("pls proceed via WP1" → "WP1", ", then to" → none). At most 3 words /
 * 24 characters and at least one letter, else no name.
 */
export function attachedLabel(before: string): string | undefined {
    const cleaned = before.replace(/[\s,;:|(\-–—]+$/, '');
    const parts = cleaned.split(/[,;!?:()]|\.(?=\s|$)/);
    // leading list numbering such as "1. " or "2) " is not part of the label
    const tail = (parts[parts.length - 1] ?? '').replace(/^[\s\d.)(:-]+/, '').trim();
    const words = tail.split(/\s+/).filter(Boolean);
    const kept: string[] = [];
    for (let i = words.length - 1; i >= 0 && kept.length < MAX_LABEL_WORDS; i--) {
        if (PROSE.has(words[i].toLowerCase())) {
            break;
        }
        kept.unshift(words[i]);
    }
    const label = kept.join(' ').trim();
    if (!label || label.length > MAX_LABEL_CHARS || !/[A-Za-zА-Яа-яЁё]/.test(label) || /\d{3,}/.test(label)) {
        return undefined;
    }
    return label;
}

export interface FreeTextResult {
    waypoints: Waypoint[];
    pairs: number;
}

export function scanFreeText(input: string): FreeTextResult {
    const text = normaliseHemispheres(input).replace(/(\d),(\d)/g, '$1.$2');
    const all = FORMS.flatMap(f => pairs(text, f.lat, f.lon)).sort((a, b) => a.start - b.start || b.end - a.end);
    const chosen: Pair[] = [];
    for (const p of all) {
        const last = chosen[chosen.length - 1];
        if (!last || p.start >= last.end) {
            chosen.push(p);
        }
    }
    const waypoints: Waypoint[] = [];
    let prevEnd = 0;
    for (const p of chosen) {
        // Name: only a short label directly attached to the coordinate (same line, before it)
        const lineStart = Math.max(prevEnd, text.lastIndexOf('\n', p.start) + 1);
        const w: Waypoint = { lat: p.lat, lon: p.lon };
        const name = attachedLabel(text.slice(lineStart, p.start));
        if (name) {
            w.name = name;
        }
        waypoints.push(w);
        prevEnd = p.end;
    }
    return { waypoints, pairs: waypoints.length };
}
