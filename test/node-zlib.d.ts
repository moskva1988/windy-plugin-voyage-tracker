// Minimal typings for the Node built-ins the tests use. The project has no @types/node; a parent
// folder's copy can hide that locally, so a clean checkout (GitHub Actions) is the real check.
declare module 'node:zlib' {
    export function deflateRawSync(data: Uint8Array): Uint8Array;
    export function crc32(data: Uint8Array | string, value?: number): number;
    export function inflateSync(data: Uint8Array): Uint8Array;
}

declare module 'node:fs' {
    export function readFileSync(path: string | URL, encoding: 'utf8'): string;
}
