import stylistic from '@stylistic/eslint-plugin';
import checkFile from 'eslint-plugin-check-file';
import importX from 'eslint-plugin-import-x';
import simpleImportSort from 'eslint-plugin-simple-import-sort';
import sonarjs from 'eslint-plugin-sonarjs';
import tidy from 'eslint-plugin-tidy';
import unusedImports from 'eslint-plugin-unused-imports';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  {
    ignores: [
      '**/dist/**',
      '**/dist-server/**',
      'coverage/**',
      'artifacts/**',
      '.claude/**',
    ],
  },

  ...tseslint.configs.strictTypeChecked,
  ...tseslint.configs.stylisticTypeChecked,
  {
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },

  sonarjs.configs.recommended,
  stylistic.configs.recommended,
  tidy.configs['flat/recommended'],

  {
    plugins: {
      '@stylistic': stylistic,
      'check-file': checkFile,
      'import-x': importX,
      'simple-import-sort': simpleImportSort,
      'unused-imports': unusedImports,
    },

    settings: {
      'import-x/resolver': {
        // The MCP SDK publishes its subpaths through package `exports`, so the resolver has to
        // read those rather than walk the directory tree.
        typescript: {
          alwaysTryTypes: true,
          project: './tsconfig.json',
          conditionNames: ['import', 'require', 'node', 'default'],
        },
      },
    },

    rules: {
      // Stylistic. max-len 120 matches the bank config.
      '@stylistic/max-len': ['error', { code: 120, ignoreUrls: true, ignoreTemplateLiterals: true }],
      '@stylistic/semi': ['error', 'always'],
      // allowSingleLine off: a one-line arrow body reads as an expression arrow at a glance, and
      // this codebase always uses an explicit return. stroustrup to match the existing } catch {.
      '@stylistic/brace-style': ['error', 'stroustrup', { allowSingleLine: false }],
      // Braces always. A braceless if reads fine until someone adds a second statement under it.
      'curly': ['error', 'all'],
      // The stylistic preset ships semi: never and member-delimiter-style: none as a matched pair.
      // Overriding only semi left statements ending in a semicolon and interface members not.
      '@stylistic/member-delimiter-style': ['error', {
        multiline: { delimiter: 'semi', requireLast: true },
        singleline: { delimiter: 'semi', requireLast: false },
      }],
      '@stylistic/quotes': ['error', 'single', { avoidEscape: true }],
      '@stylistic/comma-dangle': ['error', 'always-multiline'],

      // Local rules with no upstream equivalent: import and export shape, destructuring and union
      // layout, and interface member order.
      'tidy/union-newline': 'error',
      'tidy/interface-order': 'error',

      // Imports.
      'import-x/no-unresolved': 'error',
      'import-x/no-duplicates': 'error',
      'import-x/first': 'error',
      'import-x/newline-after-import': 'error',
      'import-x/no-cycle': 'error',

      // Grafted from compatlens, with its React-shaped buckets dropped. The shape it cares about
      // is kept exactly, in particular that type imports get their own group near the end and
      // that style imports are always last.
      'simple-import-sort/imports': ['error', {
        groups: [
          // Node.js built-ins
          ['^node:', '^fs$', '^path$'],
          // Everything else from node_modules
          [String.raw`^@?\w`],
          // Internal alias
          ['^@shared'],
          // Parent imports
          [String.raw`^\.\.(?!/?$)`, String.raw`^\.\./?$`],
          // Same-folder relative imports
          [String.raw`^\./`],
          // Type imports, excluding css and json. simple-import-sort appends a NUL to the
          // source of a `import type` statement, which is what these two match on.
          [String.raw`^(?!.*[.](?:css|json)$)[^.].*\u0000$`, String.raw`^[.].*\u0000$`],
          // Styles, always last
          [String.raw`^.+\.s?css$`],
        ],
      }],
      'simple-import-sort/exports': 'error',

      // Unused. unused-imports owns this, so the base and TS rules must stand down.
      'no-unused-vars': 'off',
      '@typescript-eslint/no-unused-vars': 'off',
      'unused-imports/no-unused-imports': 'error',
      'unused-imports/no-unused-vars': ['warn', {
        vars: 'all',
        varsIgnorePattern: '^_',
        args: 'after-used',
        argsIgnorePattern: '^_',
      }],

      // Arrow functions everywhere.
      'func-style': ['error', 'expression'],
      'prefer-arrow-callback': 'error',

      // Complexity.
      'sonarjs/cognitive-complexity': ['error', 15],

      'no-console': ['error', { allow: ['warn', 'error'] }],
    },
  },

  {
    files: ['src/**/*.ts'],
    rules: {
      'check-file/filename-naming-convention': ['error', {
        'src/**/*.ts': 'CAMEL_CASE',
      }, { ignoreMiddleExtensions: true }],
      'check-file/folder-naming-convention': ['error', {
        'src/**/': 'KEBAB_CASE',
      }],
    },
  },

  // The browser fake mimics APIs that are async by contract, so its stubs are async whether or
  // not they await anything. Contorting them to satisfy the rule would make the fake less like
  // the thing it stands in for.
  {
    files: ['__mocks__/**/*.ts'],
    rules: {
      '@typescript-eslint/no-non-null-assertion': 'off',
      '@typescript-eslint/require-await': 'off',
      'sonarjs/no-nested-conditional': 'off',
    },
  },

  // Bypassing React's value tracker means reaching for the prototype's setter and supplying the
  // receiver by hand. The rule guards against losing `this` by accident; here it is the point.
  {
    files: ['src/extension/content/actions.ts'],
    rules: {
      '@typescript-eslint/unbound-method': 'off',
    },
  },

  // In a test, `document.querySelector('button')!` is the assertion: if the fixture is wrong the
  // test throws, which is exactly the desired outcome. Threading optional chaining through every
  // fixture lookup would hide that failure behind a less obvious one.
  {
    files: ['src/**/*.test.ts'],
    rules: {
      '@typescript-eslint/no-non-null-assertion': 'off',
    },
  },

  // The server is a Node process, not an extension page: stdout is reserved for the MCP stdio
  // transport, so it logs to stderr deliberately and console.error is the only channel it has.
  {
    files: ['src/server/**/*.ts'],
    rules: {
      'no-console': ['error', { allow: ['error'] }],
    },
  },

  // Config and tooling files sit outside the typed program.
  {
    files: ['**/*.config.ts', 'eslint.config.ts'],
    extends: [tseslint.configs.disableTypeChecked],
  },
);
