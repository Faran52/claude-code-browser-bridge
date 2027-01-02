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

    expect(browserFake.contentScripts).toEqual([{
      allFrames: true,
      id: 'content',
      js: ['content.js'],
      matches: ['<all_urls>'],
      runAt: 'document_idle',
    }]);
  });

  it('is not put off by another script that is already registered', async () => {
    browserFake.contentScripts.push({
      id: 'other',
      js: ['other.js'],
    });

    await registerContentScript();

    const ids = browserFake.contentScripts
      .map(({ id }) => {
        return id;
      });

    expect(ids).toEqual(['other', 'content']);
  });
});
