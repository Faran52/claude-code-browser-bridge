import { fileURLToPath } from 'node:url';

import { defineConfig } from 'vitest/config';

const root = fileURLToPath(new URL('.', import.meta.url));

export default defineConfig({
  resolve: {
    alias: [
      { find: /^@shared$/, replacement: `${root}src/shared/index.ts` },
      { find: /^@shared\//, replacement: `${root}src/shared/` },
    ],
  },
  test: {
    globals: true,
    // The accessibility tree walks real DOM, so the tests need a real-ish one.
    environment: 'happy-dom',
    include: ['src/**/*.test.ts'],
    restoreMocks: true,
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json-summary', 'json'],
      include: ['src/**/*.ts'],
      exclude: [
        'src/**/*.test.ts',
        // Entry points: side effects at module scope, exercised through the built artefacts by
        // the MCP integration test and by driving the broker over its real protocol.
        'src/server/index.ts',
        'src/native/broker.ts',
        'src/extension/background/index.ts',
        'src/extension/content/index.ts',
        'src/extension/options/options.ts',
      ],
    },
  },
});
