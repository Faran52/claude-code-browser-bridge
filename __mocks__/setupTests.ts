// Global test setup, wired from `vitest.config.ts`. Every global mock belongs here.

import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';

import { afterAll, vi } from 'vitest';

const home = vi.hoisted(() => {
  const folder = { path: '' };
  return folder;
});

// The server keeps its files in the home folder, and a test must never touch the real one.
vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:os')>();
  const patched = {
    ...actual,
    default: actual,
    homedir: () => {
      return home.path;
    },
  };
  return patched;
});

const { tmpdir } = await vi.importActual<typeof import('node:os')>('node:os');
const draft = join(tmpdir(), 'bridge-home-');
home.path = mkdtempSync(draft);

afterAll(() => {
  rmSync(home.path, {
    force: true,
    recursive: true,
  });
});

// happy-dom leaves this undefined where a browser answers null for a page that is not in a frame.
if (typeof window !== 'undefined') {
  Object.defineProperty(window, 'frameElement', {
    configurable: true,
    value: null,
  });
}
