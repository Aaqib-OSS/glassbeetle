import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';
import tsconfigPaths from 'vite-tsconfig-paths';

export default defineConfig({
  plugins: [
    tsconfigPaths(),
    // See vitest.config.ts — Nest's constructor injection needs SWC's
    // decorator metadata, which esbuild does not emit.
    swc.vite({
      module: { type: 'es6' },
      jsc: {
        target: 'es2023',
        parser: { syntax: 'typescript', decorators: true },
        transform: { legacyDecorator: true, decoratorMetadata: true },
      },
    }),
  ],
  test: {
    globals: true,
    root: './',
    include: ['**/*.e2e-spec.ts'],
    setupFiles: ['./test/harness/e2e-setup.ts'],
    // On Windows runners, parallel fork workers each booting NestJS +
    // better-sqlite3 intermittently exit unexpectedly. Run E2E files
    // sequentially on Windows while keeping full parallelism elsewhere.
    fileParallelism: process.platform !== 'win32',
    ...(process.platform === 'win32' ? { maxWorkers: 1 } : {}),
  },
});
