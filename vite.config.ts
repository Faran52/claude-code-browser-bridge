import { fileURLToPath } from 'node:url';

import { defineConfig } from 'vite';

// Four targets, one config, selected by --mode. They cannot share a build because Firefox refuses
// ES modules in content scripts, and rollup refuses iife for a code-splitting build — so each
// classic-script bundle needs its own single-entry pass.
//
//   background - iife, one file, loaded via background.scripts
//   content    - iife, one file, injected into every frame
//   options    - html entry, ordinary module script on an extension page
//   server     - node ssr build, deps left external
const root = fileURLToPath(new URL('.', import.meta.url));

const shared = {
  resolve: {
    alias: [
      { find: /^@shared$/, replacement: `${root}src/shared/index.ts` },
      { find: /^@shared\//, replacement: `${root}src/shared/` },
    ],
  },
} as const;

export default defineConfig(({ mode }) => {
  if (mode === 'server' || mode === 'broker') {
    const isBroker = mode === 'broker';

    return {
      ...shared,
      // public/ holds the extension manifest and managed schema; the server has no use for either.
      publicDir: false,
      build: {
        outDir: 'dist-server',
        // The server build owns the wipe; the broker lands beside it.
        emptyOutDir: !isBroker,
        ssr: true,
        target: 'node24',
        rollupOptions: {
          input: isBroker ? 'src/native/broker.ts' : 'src/server/index.ts',
          output: { entryFileNames: isBroker ? 'broker.js' : 'index.js', format: 'esm' },
        },
      },
    };
  }

  if (mode === 'options') {
    return {
      ...shared,
      // root at the page's own folder so the html emits as dist/options.html rather than
      // mirroring its source path — the manifest references it at the archive root.
      root: `${root}src/extension/options`,
      publicDir: false,
      // The options page loads from moz-extension://<uuid>/, so asset URLs must stay relative.
      base: './',
      build: {
        outDir: `${root}dist`,
        emptyOutDir: false,
        modulePreload: false,
        rollupOptions: {
          input: `${root}src/extension/options/options.html`,
          output: {
            entryFileNames: 'assets/[name].js',
            chunkFileNames: 'assets/[name].js',
            assetFileNames: 'assets/[name][extname]',
          },
        },
      },
    };
  }

  const entry = mode === 'content'
    ? 'src/extension/content/index.ts'
    : 'src/extension/background/index.ts';

  return {
    ...shared,
    build: {
      outDir: 'dist',
      // background runs first and owns the wipe; the rest append to it.
      emptyOutDir: mode === 'background',
      rollupOptions: {
        input: entry,
        output: {
          format: 'iife',
          inlineDynamicImports: true,
          entryFileNames: `${mode}.js`,
        },
      },
    },
  };
});
