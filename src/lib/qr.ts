/**
 * QR code of a text as an SVG path (qrcode-generator, MIT, by Kazuhiko Arase): one rectangle per
 * horizontal run of dark modules, in module units, quiet zone included — the same drawing as the
 * support code (scripts/qr.mjs). Draw it dark on white whatever the theme.
 */
import qrcode from 'qrcode-generator';

import { QR_QUIET } from '../core/qrlink';
import type { EcLevel } from '../core/qrlink';

export interface QrDrawing {
    /** Modules per side, quiet zone included */
    size: number;
    path: string;
    version: number;
}

export function qrDrawing(text: string, ec: EcLevel, version: number): QrDrawing {
    const qr = qrcode(version as Parameters<typeof qrcode>[0], ec);
    qr.addData(text, 'Byte');
    qr.make();
    const n = qr.getModuleCount();
    let d = '';
    for (let r = 0; r < n; r++) {
        for (let c = 0; c < n; ) {
            if (!qr.isDark(r, c)) {
                c++;
                continue;
            }
            let e = c;
            while (e < n && qr.isDark(r, e)) {
                e++;
            }
            d += `M${c + QR_QUIET} ${r + QR_QUIET}h${e - c}v1h-${e - c}z`;
            c = e;
        }
    }
    return { size: n + 2 * QR_QUIET, path: d, version: (n - 17) / 4 };
}
