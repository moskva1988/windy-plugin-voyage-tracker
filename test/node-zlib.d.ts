// Minimal typings for the two Node built-ins the tests use (the project has no @types/node).
declare module 'node:zlib' {
    export function deflateRawSync(data: Uint8Array): Uint8Array;
    export function crc32(data: Uint8Array | string, value?: number): number;
    export function inflateSync(data: Uint8Array): Uint8Array;
}
