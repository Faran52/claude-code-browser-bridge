const config = {
  packageManager: 'pnpm',
  testRunner: 'vitest',
  // pnpm's strict layout keeps the runner out of Stryker's own node_modules, so scanning misses it.
  plugins: ['@stryker-mutator/vitest-runner'],
  reporters: [
    'json',
    'clear-text',
    'progress',
  ],
  coverageAnalysis: 'perTest',
  ignorePatterns: [
    'dist',
    'dist-server',
    'web-ext-artifacts',
    'coverage',
  ],
  mutate: [
    'src/**/*.ts',
    '!src/**/*.test.ts',
    '!src/**/index.ts',
    '!src/native/broker.ts',
    '!src/extension/options/options.ts',
  ],
  timeoutMS: 60_000,
};

export default config;
