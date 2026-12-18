/**
 * Device kind for the usage count, from Windy's own detection (`rootScope.device`:
 * 'mobile' | 'tablet' | 'desktop'; the `isMobile` / `isTablet` flags as a fallback).
 */
import * as rootScope from '@windy/rootScope';

import { deviceKind } from '../core/usage';
import type { DeviceKind } from '../core/usage';

export function windyDeviceKind(): DeviceKind {
    try {
        return deviceKind(rootScope?.device, { isMobile: rootScope?.isMobile, isTablet: rootScope?.isTablet });
    } catch {
        return 'desktop';
    }
}
