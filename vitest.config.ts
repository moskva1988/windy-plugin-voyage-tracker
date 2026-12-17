// Keeps vitest from walking up to the parent folder's vite.config.ts (this plugin lives inside
// another project on the author's machine).
import { defineConfig } from 'vitest/config';

export default defineConfig({
    test: { include: ['test/**/*.test.ts'] },
});
