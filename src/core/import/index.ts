/** Route import pipeline and route export (see detect.ts for the detection order). */
export * from './types';
export { importRoute, importText } from './detect';
export { applyMapping, COLUMN_ROLES, hasCoordinates, inferMapping, parseAngleCell } from './table';
export { checkRoute, reverseWaypoints, routeDistanceNm, swapLatLon } from './sanity';
export { scanFreeText } from './freetext';
export { toCsv, toGpx, toRtz } from './export';
export { buildPreview, sampleRows } from './preview';
export type { PreviewResult, PreviewState } from './preview';
