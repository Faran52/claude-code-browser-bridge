import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
} from 'vitest';

import { CommandFailure } from '@shared/protocol';

import { installBrowserFake, uninstallBrowserFake } from '../../../__mocks__/browserFake';

import { resolveTab, sendToContent } from './tabs';

import type { Controls } from '../../../__mocks__/browserFake';

let browserFake: Controls;

beforeEach(() => {
  browserFake = installBrowserFake();
});

afterEach(() => {
  uninstallBrowserFake();
});

const allow = (origin: string): void => {
  browserFake.granted.add(`${origin}/*`);
  browserFake.local.set('originPolicy', { [origin]: 'allow' });
};

const codeOf = async (run: Promise<unknown>): Promise<string> => {
  try {
    await run;
  }
  catch (error) {
    return (error as CommandFailure).code;
  }
  throw new Error('expected a CommandFailure');
};

describe('resolveTab', () => {
  it('returns the active tab when no id is given', async () => {
    await expect(resolveTab()).resolves.toMatchObject({ id: 1 });
  });

  it('returns the named tab', async () => {
    browserFake.tabs.push({ active: false, id: 2, url: 'https://other.test/', windowId: 10 } as browser.tabs.Tab);

    await expect(resolveTab(2)).resolves.toMatchObject({ id: 2 });
  });

  it('reports TAB_GONE for an id that no longer exists', async () => {
    await expect(codeOf(resolveTab(404))).resolves.toBe('TAB_GONE');
  });

  it('reports TAB_GONE when no window has an active tab', async () => {
    browserFake.tabs = [];

    await expect(codeOf(resolveTab())).resolves.toBe('TAB_GONE');
  });
});

describe('sendToContent', () => {
  it('forwards to the tab and unwraps a successful reply', async () => {
    allow('https://example.com');
    browserFake.contentReplies.set('browser_snapshot', { data: { snapshot: '- document' }, ok: true });

    const data = await sendToContent(1, { args: {}, kind: 'command', tool: 'browser_snapshot' });

    expect(data).toEqual({ snapshot: '- document' });
    expect(browserFake.sent).toHaveLength(1);
    expect(browserFake.sent[0]?.tabId).toBe(1);
  });

  it('refuses a tab whose origin was never approved', async () => {
    await expect(codeOf(sendToContent(1, { args: {}, kind: 'command', tool: 'browser_snapshot' })))
      .resolves.toBe('PERMISSION_REQUIRED');
    expect(browserFake.sent).toHaveLength(0);
  });

  it('refuses when the policy allows but the host permission was revoked', async () => {
    // Firefox 127+ lets a user revoke at any time, so a stored allow is intent, not access.
    browserFake.local.set('originPolicy', { 'https://example.com': 'allow' });

    await expect(codeOf(sendToContent(1, { args: {}, kind: 'command', tool: 'browser_snapshot' })))
      .resolves.toBe('PERMISSION_REQUIRED');
    expect(browserFake.sent).toHaveLength(0);
  });

  it('propagates the error code a content script reports', async () => {
    allow('https://example.com');
    browserFake.contentReplies.set('browser_click', {
      error: { code: 'STALE_REF', message: 'e12 is gone' },
      ok: false,
    });

    await expect(codeOf(sendToContent(1, { args: {}, kind: 'command', tool: 'browser_click' })))
      .resolves.toBe('STALE_REF');
  });

  it('reports SCRIPT_ERROR when no content script is listening', async () => {
    allow('https://example.com');
    browserFake.contentThrows = true;

    await expect(codeOf(sendToContent(1, { args: {}, kind: 'command', tool: 'browser_snapshot' })))
      .resolves.toBe('SCRIPT_ERROR');
  });

  it('reports SCRIPT_ERROR when the content script answers with nothing', async () => {
    allow('https://example.com');
    browserFake.contentReplies.set('browser_snapshot', undefined);

    await expect(codeOf(sendToContent(1, { args: {}, kind: 'command', tool: 'browser_snapshot' })))
      .resolves.toBe('SCRIPT_ERROR');
  });

  it('reports TAB_GONE for a tab with no URL, such as about:blank', async () => {
    browserFake.tabs = [{ active: true, id: 1, windowId: 10 } as browser.tabs.Tab];

    await expect(codeOf(sendToContent(1, { args: {}, kind: 'command', tool: 'browser_snapshot' })))
      .resolves.toBe('TAB_GONE');
  });
});
