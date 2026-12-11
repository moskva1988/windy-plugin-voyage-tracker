/** Free-text import: only short labels directly attached to a coordinate become waypoint names. */
import { describe, expect, it } from 'vitest';
import { attachedLabel, scanFreeText } from '../src/core/import/freetext';
import { importText } from '../src/core/import/detect';

describe('free-text names', () => {
    it('prose around the positions does not become a name', () => {
        const mail = `Good day Captain, pls proceed via WP1 12 30.0N 045 10.0E, then to 13 00.0N 046 00.0E
and finally PILOT STN 13 20.0N 046 30.0E. Best regards`;
        const r = scanFreeText(mail);
        expect(r.waypoints.map(w => w.name)).toEqual(['WP1', undefined, 'PILOT STN']);
    });
    it('labels at the start of a line are kept, sentences are not', () => {
        const r = scanFreeText(
            'WP1 Sea buoy  51°58.8\'N 004°03.0\'E\n' +
                'Please be advised that the vessel shall proceed to 49-54.0N 005-30.0W\n' +
                '2) Ushant TSS 48 30N 005 45W\n',
        );
        expect(r.waypoints.map(w => w.name)).toEqual(['WP1 Sea buoy', undefined, 'Ushant TSS']);
    });
    it('attachedLabel rules: ≤ 3 words, ≤ 24 characters, letters, no prose', () => {
        expect(attachedLabel('Good day Captain, pls proceed via WP1')).toBe('WP1');
        expect(attachedLabel(', then to')).toBeUndefined();
        expect(attachedLabel('and finally')).toBeUndefined();
        expect(attachedLabel('PILOT STN')).toBe('PILOT STN');
        expect(attachedLabel('Alpha Bravo Charlie Delta')).toBe('Bravo Charlie Delta');
        expect(attachedLabel('Extraordinarilylongbuoyname Pt')).toBeUndefined();
        expect(attachedLabel('12345')).toBeUndefined();
        expect(attachedLabel('1. Cape Town:')).toBe('Cape Town');
        expect(attachedLabel('')).toBeUndefined();
    });
    it('the e-mail sample of the import tests keeps only labels', () => {
        const mail = `Good morning Captain,
please find the agreed route below.
WP1 Sea buoy  51°58.8'N 004°03.0'E then proceed
WP2 49-54.0N 005-30.0W (Lizard), alter course to
3600.0N 00536.0W and finally N 35 50.0 W 005 45.0 arrive.`;
        const w = importText(mail).routes[0].waypoints;
        expect(w.map(x => x.name)).toEqual(['WP1 Sea buoy', 'WP2', undefined, undefined]);
    });
});
