import { homedir } from 'node:os';
import { join } from 'node:path';

import {
  describe,
  expect,
  it,
} from 'vitest';

import { stateDir } from './stateDir';

describe('stateDir', () => {
  it('defaults to a dot directory in the user home, where the native host looks for it', () => {
    const directory = stateDir();
    const home = homedir();
    expect(directory).toBe(join(home, '.claude-code-browser-bridge'));
  });
});
