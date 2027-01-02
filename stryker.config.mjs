import { globSync, statSync } from 'node:fs';

const shard = process.env.STRYKER_SHARD ?? '1/1';
const [index = 0, total = 0] = shard
  .split('/')
  .map(Number);

if (!(index >= 1 && index <= total)) {
  throw new Error(`STRYKER_SHARD "${shard}" is not a shard such as 2/8.`);
}

const sized = globSync('src/**/*.ts', {
  exclude: [
    '**/*.test.ts',
    '**/index.ts',
    'src/native/broker.ts',
    'src/extension/options/options.ts',
  ],
})
  .map((path) => {
    const file = {
      path: path.replaceAll('\\', '/'),
      size: statSync(path).size,
    };

    return file;
  })
  .sort((one, other) => {
    return other.size - one.size || one.path.localeCompare(other.path);
  });

const shards = Array.from({ length: total }, () => {
  const empty = {
    size: 0,
    paths: [],
  };

  return empty;
});

// The largest file left goes to the lightest shard, which keeps their run times close.
for (const { path, size } of sized) {
  const lightest = shards
    .reduce((light, candidate) => {
      return candidate.size < light.size ? candidate : light;
    });

  lightest.size += size;
  lightest.paths.push(path);
}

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
  mutate: shards[index - 1].paths,
  timeoutMS: 60_000,
};

export default config;
