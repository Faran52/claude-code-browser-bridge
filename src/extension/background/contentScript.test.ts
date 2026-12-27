import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
} from 'vitest';

import {
  type Controls,
  installBrowserFake,
  uninstallBrowserFake,
} from '@mocks/index';

import { registerContentScript } from './contentScript';

let browserFake: Controls;

beforeEach(() => {
  browserFake = installBrowserFake();
});

afterEach(() => {
  uninstallBrowserFake();
});

describe('registerContentScript', () => {
  it('registers the page script once, however often the background wakes', async () => {
    await registerContentScript();
    await registerContentScript();

    expect(browserFake.contentScripts).toHaveLength(1);

    expect(browserFake.contentScripts[0]).toMatchObject({
      allFrames: true,
      js: ['content.js'],
    });
  });
});
