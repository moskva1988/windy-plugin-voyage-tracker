/**
 * Small, tolerant XML parser (no DOM needed, so the core runs in Node/vitest as well as in the
 * browser). Produces an element tree with namespace prefixes split off; enough for RTZ, GPX,
 * KML, SpreadsheetML and unknown route XML. Not validating: mismatched end tags close the open
 * elements up to the matching one, stray end tags are ignored.
 */

export interface XmlElement {
    /** Qualified name as written, e.g. "gx:Track" */
    qname: string;
    /** Local name without prefix, e.g. "Track" */
    name: string;
    attrs: Record<string, string>;
    children: XmlElement[];
    /** Concatenated text directly inside this element (entities decoded) */
    text: string;
    parent?: XmlElement;
}

export class XmlError extends Error {}

export function decodeEntities(s: string): string {
    if (s.indexOf('&') < 0) {
        return s;
    }
    return s.replace(/&(#x[0-9a-f]+|#\d+|lt|gt|quot|apos|amp);/gi, (m, e: string) => {
        const l = e.toLowerCase();
        if (l[0] === '#') {
            const cp = l[1] === 'x' ? parseInt(l.slice(2), 16) : parseInt(l.slice(1), 10);
            return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : m;
        }
        return { lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' }[l] ?? m;
    });
}

const localName = (q: string) => q.slice(q.indexOf(':') + 1);

const ATTR_RE = /([^\s=/>]+)\s*=\s*("([^"]*)"|'([^']*)')/g;

/** Parses an XML document and returns the root element. Throws XmlError if there is none. */
export function parseXml(xml: string): XmlElement {
    const root: XmlElement = { qname: '#document', name: '#document', attrs: {}, children: [], text: '' };
    const stack: XmlElement[] = [root];
    let i = 0;
    const n = xml.length;
    while (i < n) {
        const lt = xml.indexOf('<', i);
        const textEnd = lt < 0 ? n : lt;
        if (textEnd > i) {
            const t = xml.slice(i, textEnd);
            if (t.trim()) {
                stack[stack.length - 1].text += decodeEntities(t);
            }
        }
        if (lt < 0) {
            break;
        }
        if (xml.startsWith('<!--', lt)) {
            const e = xml.indexOf('-->', lt + 4);
            i = e < 0 ? n : e + 3;
            continue;
        }
        if (xml.startsWith('<![CDATA[', lt)) {
            const e = xml.indexOf(']]>', lt + 9);
            stack[stack.length - 1].text += xml.slice(lt + 9, e < 0 ? n : e);
            i = e < 0 ? n : e + 3;
            continue;
        }
        if (xml[lt + 1] === '?') {
            const e = xml.indexOf('?>', lt + 2);
            i = e < 0 ? n : e + 2;
            continue;
        }
        if (xml[lt + 1] === '!') {
            // DOCTYPE, possibly with an internal subset [...]
            let depth = 0;
            let j = lt + 2;
            for (; j < n; j++) {
                const c = xml[j];
                if (c === '[') {
                    depth++;
                } else if (c === ']') {
                    depth--;
                } else if (c === '>' && depth <= 0) {
                    break;
                }
            }
            i = j + 1;
            continue;
        }
        // Find the end of the tag, respecting quoted attribute values
        let j = lt + 1;
        let quote = '';
        for (; j < n; j++) {
            const c = xml[j];
            if (quote) {
                if (c === quote) {
                    quote = '';
                }
            } else if (c === '"' || c === "'") {
                quote = c;
            } else if (c === '>') {
                break;
            }
        }
        const tag = xml.slice(lt + 1, j);
        i = j + 1;
        if (tag[0] === '/') {
            const qname = tag.slice(1).trim();
            for (let k = stack.length - 1; k > 0; k--) {
                if (stack[k].qname === qname) {
                    stack.length = k;
                    break;
                }
            }
            continue;
        }
        const selfClosing = tag.endsWith('/');
        const body = selfClosing ? tag.slice(0, -1) : tag;
        const m = /^\s*([^\s/>]+)/.exec(body);
        if (!m) {
            continue;
        }
        const qname = m[1];
        const attrs: Record<string, string> = {};
        ATTR_RE.lastIndex = m[0].length;
        let a: RegExpExecArray | null;
        while ((a = ATTR_RE.exec(body))) {
            attrs[a[1]] = decodeEntities(a[3] ?? a[4] ?? '');
        }
        const parent = stack[stack.length - 1];
        const el: XmlElement = { qname, name: localName(qname), attrs, children: [], text: '', parent };
        parent.children.push(el);
        if (!selfClosing) {
            stack.push(el);
        }
    }
    const top = root.children[0];
    if (!top) {
        throw new XmlError('No XML element found.');
    }
    top.parent = undefined;
    return top;
}

/** Attribute by local name, case-insensitive (prefixes ignored). */
export function attr(el: XmlElement, name: string): string | undefined {
    const want = name.toLowerCase();
    for (const k of Object.keys(el.attrs)) {
        if (localName(k).toLowerCase() === want) {
            return el.attrs[k];
        }
    }
    return undefined;
}

/** Direct children with a local name (case-insensitive). */
export function children(el: XmlElement, name: string): XmlElement[] {
    const want = name.toLowerCase();
    return el.children.filter(c => c.name.toLowerCase() === want);
}

export function child(el: XmlElement, name: string): XmlElement | undefined {
    const want = name.toLowerCase();
    return el.children.find(c => c.name.toLowerCase() === want);
}

/** All descendants (document order) with a local name (case-insensitive). */
export function descendants(el: XmlElement, name: string, out: XmlElement[] = []): XmlElement[] {
    const want = name.toLowerCase();
    for (const c of el.children) {
        if (c.name.toLowerCase() === want) {
            out.push(c);
        }
        descendants(c, name, out);
    }
    return out;
}

/** Trimmed text of a direct child, or undefined when missing/empty. */
export function childText(el: XmlElement, name: string): string | undefined {
    const c = child(el, name);
    const t = c ? allText(c).trim() : '';
    return t || undefined;
}

/** All text inside an element, including descendants. */
export function allText(el: XmlElement): string {
    return el.text + el.children.map(allText).join('');
}

/** Every element in document order. */
export function walk(el: XmlElement, visit: (e: XmlElement) => void): void {
    visit(el);
    for (const c of el.children) {
        walk(c, visit);
    }
}

/** Default namespace URI declared on an element (or its prefix's namespace). */
export function namespaceOf(el: XmlElement): string {
    const prefix = el.qname.includes(':') ? el.qname.slice(0, el.qname.indexOf(':')) : '';
    for (let e: XmlElement | undefined = el; e; e = e.parent) {
        const v = e.attrs[prefix ? `xmlns:${prefix}` : 'xmlns'];
        if (v !== undefined) {
            return v;
        }
    }
    return '';
}

/** Escapes text for XML output. */
export function escapeXml(s: string): string {
    return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}
