import { defineConfig } from 'vitest/config';

// Kept out of `pnpm check`: it needs an installed Firefox that is free to load an unsigned add-on.
export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: {
    environment: 'node',
    include: ['e2e/**/*.test.ts'],
    // One browser runs through every step in order, so a failed step would only fail the rest.
    bail: 1,
    testTimeout: 60_000,
  },
});
