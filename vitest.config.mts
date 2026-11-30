import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globalSetup: ['./test/global-setup.ts'],
    include: ['src/**/*.test.ts', 'scripts/**/*.test.mjs'],
    hookTimeout: 120_000,
    testTimeout: 120_000,
  },
  // esbuild (Vite's default) drops decorator metadata, and Nest DI needs it.
  plugins: [swc.vite({ module: { type: 'es6' } })],
});
