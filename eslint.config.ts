import { linteljs } from '@linteljs/eslint-config';

const config = await linteljs({
  root: import.meta.dirname,
  framework: 'vite-crx',
  typescript: true,
  // The MCP SDK publishes its subpaths through a wildcard export that carries no `types` condition.
  resolver: { conditionNames: [
    'import',
    'require',
    'node',
    'default',
  ] },
  naming: {
    'src/**/*.styles.ts': '!([a-z]*[A-Z]*)',
    '**/utils/*.ts': '*Utils',
    'src/**/*.d.ts': '@(+([a-z0-9])*(-+([a-z0-9]))|+([a-z])*([a-zA-Z0-9]))',
    'src/components/**/!(*.d|*.test|*.spec).ts': 'PASCAL_CASE',
    'src/!(*.d|*.test|*.spec|*.styles).ts': 'CAMEL_CASE',
    'src/!(components)/**/!(*.d|*.test|*.spec|*.styles).ts': 'CAMEL_CASE',
  },
  folderNaming: {
    'src/**/': '@(+([a-z0-9])*(-+([a-z0-9]))|__tests__)',
  },
  ignores: [
    'dist/**',
    'dist-server/**',
    'coverage/**',
    '.claude/**',
    '.agents/**',
    'plugins/linteljs/**',
  ],
  html: true,
  testing: 'vitest',
}, {
  // execCommand is the only insertion a rich text editor treats as typing, and it has no successor.
  files: ['src/extension/content/typing.ts'],
  rules: { '@typescript-eslint/no-deprecated': 'off' },
});

export default config;
