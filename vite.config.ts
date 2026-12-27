import { fileURLToPath } from 'node:url';

import { defineConfig, type UserConfig } from 'vite';

// Firefox content scripts need IIFE bundles, and Rollup requires one entry when IIFE code splits.
const root = fileURLToPath(new URL('.', import.meta.url));

const scriptEntry = (mode: string): string => {
  if (mode === 'content') {
    return 'src/extension/content/index.ts';
  }

  if (mode === 'page') {
    return 'src/extension/page/index.ts';
  }

  return 'src/extension/background/index.ts';
};

// Reading tsconfig paths keeps the build, test runner, and type checker aligned.
const shared = {
  resolve: { tsconfigPaths: true },
} as const;

export default defineConfig(({ mode }): UserConfig => {
  if (mode === 'server' || mode === 'broker') {
    const isBroker = mode === 'broker';

    const nodeConfig: UserConfig = {
      ...shared,
      // public/ holds the extension manifest and managed schema; the server has no use for either.
      publicDir: false,
      build: {
        outDir: 'dist-server',
        // The server build owns the wipe; the broker lands beside it.
        emptyOutDir: !isBroker,
        ssr: true,
        target: 'node24',
        rolldownOptions: {
          input: isBroker ? 'src/native/broker.ts' : 'src/server/index.ts',
          output: {
            // npm links `bin` straight at this file, so without a shebang the shell reads ESM as sh.
            banner: '#!/usr/bin/env node',
            entryFileNames: isBroker ? 'broker.js' : 'index.js',
            format: 'esm',
          },
        },
      },
    };
    return nodeConfig;
  }

  if (mode === 'options') {
    const optionsConfig: UserConfig = {
      ...shared,
      // The manifest references options.html at the archive root.
      root: `${root}src/extension/options`,
      publicDir: false,
      // The options page loads from moz-extension://<uuid>/, so asset URLs must stay relative.
      base: './',
      build: {
        outDir: `${root}dist`,
        emptyOutDir: false,
        modulePreload: false,
        rolldownOptions: {
          input: `${root}src/extension/options/options.html`,
          output: {
            entryFileNames: 'assets/[name].js',
            chunkFileNames: 'assets/[name].js',
            assetFileNames: 'assets/[name][extname]',
          },
        },
      },
    };
    return optionsConfig;
  }

  const scriptConfig: UserConfig = {
    ...shared,
    build: {
      outDir: 'dist',
      // background runs first and owns the wipe; the rest append to it.
      emptyOutDir: mode === 'background',
      rolldownOptions: {
        input: scriptEntry(mode),
        output: {
          format: 'iife',
          codeSplitting: false,
          entryFileNames: `${mode}.js`,
        },
      },
    },
  };
  return scriptConfig;
});
