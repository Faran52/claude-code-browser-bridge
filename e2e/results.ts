// What a failed run leaves behind, kept by the workflow as an artefact.
import {
  mkdirSync,
  openSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';

import type { Marionette } from './marionette';

const FOLDER = 'test-results';

export const recordLog = (name: string): number => {
  mkdirSync(FOLDER, { recursive: true });
  const path = join(FOLDER, name);
  return openSync(path, 'w');
};

export const photographFailure = async (driver: Marionette, test: string): Promise<void> => {
  const pictures = await driver.photographs();
  const name = test.replaceAll(/[^a-z0-9]+/gi, '-');

  for (const [index, picture] of pictures.entries()) {
    const path = join(FOLDER, `${name}-${String(index + 1)}.png`);
    writeFileSync(path, picture);
  }
};
