/** Windy timeline (`timestamp` store key) helpers with forecast range clamping. */
import products from '@windy/products';
import store from '@windy/store';

export interface Range {
    start: number;
    end: number;
}

/** Forecast range of the selected product, from its calendar; null if unknown. */
export function forecastRange(): Range | null {
    try {
        const product = store.get('product') as string;
        const cal = (products as unknown as Record<string, { calendar?: { start?: number; end?: number } }>)[product]
            ?.calendar;
        if (cal && Number.isFinite(cal.start) && Number.isFinite(cal.end) && cal.end! > cal.start!) {
            return { start: cal.start!, end: cal.end! };
        }
    } catch {
        /* products module not available */
    }
    return null;
}

export function getTimestamp(): number {
    return store.get('timestamp') as number;
}

export interface SetResult {
    /** Time actually requested from Windy */
    time: number;
    /** The requested time was outside the forecast range and was clamped */
    clamped: boolean;
    /** Windy refused the value */
    refused: boolean;
}

/** Sets the Windy timeline, clamped to the forecast range. */
export function setTimestamp(t: number): SetResult {
    const range = forecastRange();
    let time = Math.round(t);
    let clamped = false;
    if (range) {
        if (time < range.start) {
            time = range.start;
            clamped = true;
        } else if (time > range.end) {
            time = range.end;
            clamped = true;
        }
    }
    let refused = false;
    if (time !== getTimestamp()) {
        try {
            const r = store.set('timestamp', time);
            refused = r === undefined;
        } catch {
            refused = true;
        }
    }
    return { time, clamped, refused };
}

export function onTimestamp(cb: (t: number) => void): () => void {
    const handler = (t: number) => cb(t);
    const id = store.on('timestamp', handler);
    return () => {
        store.off(id as never);
    };
}

export function onProduct(cb: (p: string) => void): () => void {
    const id = store.on('product', (p: string) => cb(p));
    return () => {
        store.off(id as never);
    };
}

export function selectedProduct(): string {
    return store.get('product') as string;
}
