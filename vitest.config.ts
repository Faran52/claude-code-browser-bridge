import { defineConfig } from 'vitest/config';

export default defineConfig({
  // Aliases come from tsconfig.json's `paths`, the same source vite.config.ts reads.
  resolve: { tsconfigPaths: true },
  test: {
    globals: true,
    // The accessibility tree walks real DOM, so the tests need a real-ish one.
    environment: 'happy-dom',
    include: ['src/**/*.test.ts'],
    restoreMocks: true,
    setupFiles: ['./__mocks__/setupTests.ts'],
    coverage: {
      provider: 'v8',
      reporter: [
        'text',
        'json-summary',
        'json',
      ],
      include: ['src/**/*.ts'],
      exclude: [
        'src/**/*.test.ts',
        // Barrels only re-export, so coverage would only prove their imports ran.
        'src/**/index.ts',
        // These entry points run module-scope effects through built artifacts and the real broker protocol.
        'src/native/broker.ts',
        'src/extension/options/options.ts',
      ],
      thresholds: {
        lines: 100,
        branches: 100,
        functions: 100,
        statements: 100,
      },
    },
  },
});
