import { defineConfig } from '@linteljs/eslint-config/define-config';

const config = await defineConfig({
  typescript: true,
  vitest: true,
  html: true,
  ignores: [
    '**/dist/**',
    '**/dist-server/**',
    'coverage/**',
    'artifacts/**',
    '.claude/**',
  ],
  aliases: {
    '@mocks': './__mocks__/index.ts',
    '@protocol': './src/lib/protocol/index.ts',
    '@tools': './src/lib/tools/index.ts',
  },
  naming: {
    'src/components/**/!(*.d|*.test|*.spec).ts': 'PASCAL_CASE',
    'src/!(*.d|*.test|*.spec).ts': 'CAMEL_CASE',
    'src/!(components)/**/!(*.d|*.test|*.spec).ts': 'CAMEL_CASE',
    'src/**/*.d.ts': '@(+([a-z0-9])*(-+([a-z0-9]))|+([a-z])*([a-zA-Z0-9]))',
  },
  folderNaming: {
    'src/**/': '@(+([a-z0-9])*(-+([a-z0-9]))|__tests__)',
  },
});

export default [
  ...config,

  // The MCP SDK publishes subpaths through package exports, so the resolver must read them.
  {
    name: 'claude-firefox/import-resolver',
    settings: {
      'import-x/resolver': {
        typescript: {
          alwaysTryTypes: true,
          project: './tsconfig.json',
          conditionNames: ['import', 'require', 'node', 'default'],
        },
      },
    },
  },

  // Vitest `expect` accepts a second message argument, unlike the Jest default assumed by this rule.
  {
    name: 'claude-firefox/vitest-expect-message',
    files: ['**/*.test.ts'],
    rules: {
      'vitest/valid-expect': ['error', { maxArgs: 2 }],
    },
  },

  // The browser fake preserves APIs that are async by contract even when individual stubs do not await.
  {
    files: ['__mocks__/**/*.ts'],
    rules: {
      '@typescript-eslint/no-non-null-assertion': 'off',
      '@typescript-eslint/require-await': 'off',
      'sonarjs/no-nested-conditional': 'off',
    },
  },

  // React value tracking requires its prototype setter to be called with an explicit receiver.
  {
    files: ['src/extension/content/actions.ts'],
    rules: {
      '@typescript-eslint/unbound-method': 'off',
    },
  },

  // Intercepts console, and reattaches XMLHttpRequest.prototype.open via .call.
  {
    files: ['src/extension/page/pageObservers.ts'],
    rules: {
      '@typescript-eslint/unbound-method': 'off',
      'no-console': 'off',
    },
  },

  // Driving console output is what this test asserts.
  {
    files: ['src/extension/page/pageObservers.test.ts'],
    rules: {
      'no-console': 'off',
    },
  },

  // Throwing a non-Error is what this test asserts.
  {
    files: ['src/extension/background/router.test.ts'],
    rules: {
      '@typescript-eslint/only-throw-error': 'off',
    },
  },

  // A non-null assertion makes a missing fixture fail the test at its use site.
  {
    files: ['src/**/*.test.ts'],
    rules: {
      '@typescript-eslint/no-non-null-assertion': 'off',
    },
  },

];
