import { describe, expect, it } from 'vitest';
import { beaufort, msToKn, nearestStep, relativeDirection, waveModelFor, windModelFor } from '../src/core/weather';

describe('weather helpers', () => {
    it('m/s to knots', () => {
        expect(msToKn(1852 / 3600)).toBeCloseTo(1, 12);
        expect(msToKn(10)).toBeCloseTo(19.438, 3);
    });
    it('Beaufort (WMO limits)', () => {
        expect(beaufort(0.1)).toBe(0);
        expect(beaufort(5.4)).toBe(3);
        expect(beaufort(5.5)).toBe(4);
        expect(beaufort(17.2)).toBe(8);
        expect(beaufort(33)).toBe(12);
    });
    it('relative direction to the ship', () => {
        expect(relativeDirection(90, 90)).toBe('head');
        expect(relativeDirection(270, 90)).toBe('following');
        expect(relativeDirection(130, 90)).toBe('bow S');
        expect(relativeDirection(50, 90)).toBe('bow P');
        expect(relativeDirection(180, 90)).toBe('beam S');
        expect(relativeDirection(0, 90)).toBe('beam P');
        expect(relativeDirection(225, 90)).toBe('quarter S');
        expect(relativeDirection(315, 90)).toBe('quarter P');
        expect(relativeDirection(10, 350)).toBe('head');
    });
    it('nearest forecast step within the step spacing', () => {
        const H = 3600_000;
        const ts = [0, 3 * H, 6 * H, 9 * H];
        expect(nearestStep(ts, 4 * H)).toBe(1);
        expect(nearestStep(ts, 5 * H)).toBe(2);
        expect(nearestStep(ts, 11 * H)).toBe(3);
        expect(nearestStep(ts, 13 * H)).toBe(-1);
        expect(nearestStep(ts, -4 * H)).toBe(-1);
        expect(nearestStep([], 0)).toBe(-1);
    });
    it('model choice', () => {
        expect(windModelFor('gfs')).toBe('gfs');
        expect(windModelFor('iconEu')).toBe('ecmwf');
        expect(windModelFor(undefined)).toBe('ecmwf');
        expect(waveModelFor('gfs')).toBe('gfsWaves');
        expect(waveModelFor('icon')).toBe('ecmwfWaves');
    });
});
