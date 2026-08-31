import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
} from 'vitest';

import { CommandFailure } from '@lib/protocol';

import {
  fakeTab,
  installBrowserFake,
  uninstallBrowserFake,
} from '@mocks/index';

import {
  resolveAllowedTab,
  resolveTab,
  sendToContent,
} from './tabs';

import type { ContentRequest } from '@lib/tools';
import type { Controls } from '@mocks/index';

let browserFake: Controls;

const SESSION = 'session-1';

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

const inGroup = (...ids: number[]): void => {
  browserFake.session.set('groupTabs', [{
    sessionId: SESSION,
    tabIds: ids,
  }]);
};

const codeOf = async <T>(run: Promise<T>): Promise<string> => {
  try {
    await run;
  }
  catch (error) {
    return error instanceof CommandFailure ? error.code : String(error);
  }
  throw new Error('expected a CommandFailure');
};

describe('resolveTab', () => {
  it('returns the active tab when no id is given', async () => {
    await expect(resolveTab()).resolves.toMatchObject({ id: 1 });
  });

  it('returns the named tab', async () => {
    browserFake.tabs.push(fakeTab({
      active: false,
      id: 2,
      url: 'https://other.test/',
      windowId: 10,
    }));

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

describe('resolveAllowedTab', () => {
  it('returns a tab only after both access gates pass', async () => {
    inGroup(1);
    allow('https://example.com');

    await expect(resolveAllowedTab(SESSION, 1)).resolves.toMatchObject({
      id: 1,
      url: 'https://example.com/page',
    });
  });
});

describe('sendToContent', () => {
  it('forwards to the tab and unwraps a successful reply', async () => {
    inGroup(1);
    allow('https://example.com');
    browserFake.contentReplies.set('read_page', {
      data: { pageContent: 'button' },
      ok: true,
    });

    const data = await sendToContent(SESSION, 1, {
      args: { tabId: 1 },
      kind: 'command',
      tool: 'read_page',
    });

    expect(data).toEqual({ pageContent: 'button' });
    expect(browserFake.sent).toHaveLength(1);
    expect(browserFake.sent[0]?.tabId).toBe(1);
  });

  it('refuses a tab that is not in this session\'s group, whatever its origin', async () => {
    allow('https://example.com');

    await expect(codeOf(sendToContent(SESSION, 1, {
      args: { tabId: 1 },
      kind: 'command',
      tool: 'read_page',
    })))
      .resolves.toBe('NOT_IN_GROUP');
    expect(browserFake.sent).toHaveLength(0);
  });

  it('refuses a tab whose origin was never approved, even inside the group', async () => {
    inGroup(1);

    await expect(codeOf(sendToContent(SESSION, 1, {
      args: { tabId: 1 },
      kind: 'command',
      tool: 'read_page',
    })))
      .resolves.toBe('PERMISSION_REQUIRED');
    expect(browserFake.sent).toHaveLength(0);
  });

  it('refuses when the policy allows but the host permission was revoked', async () => {
    inGroup(1);
    browserFake.local.set('originPolicy', { 'https://example.com': 'allow' });

    await expect(codeOf(sendToContent(SESSION, 1, {
      args: { tabId: 1 },
      kind: 'command',
      tool: 'read_page',
    })))
      .resolves.toBe('PERMISSION_REQUIRED');
    expect(browserFake.sent).toHaveLength(0);
  });

  it('propagates the error code a content script reports', async () => {
    inGroup(1);
    allow('https://example.com');
    browserFake.contentReplies.set('computer', {
      error: {
        code: 'STALE_REF',
        message: 'ref_12 is gone',
      },
      ok: false,
    });

    const click: ContentRequest = {
      args: {
        action: 'left_click',
        ref: 'ref_1',
        tabId: 1,
      },
      kind: 'command',
      tool: 'computer',
    };

    await expect(codeOf(sendToContent(SESSION, 1, click)))
      .resolves.toBe('STALE_REF');
  });

  it('reports SCRIPT_ERROR when no content script is listening', async () => {
    inGroup(1);
    allow('https://example.com');
    browserFake.contentThrows = true;

    await expect(codeOf(sendToContent(SESSION, 1, {
      args: { tabId: 1 },
      kind: 'command',
      tool: 'read_page',
    })))
      .resolves.toBe('SCRIPT_ERROR');
  });

  it('reports SCRIPT_ERROR when the content script answers with nothing', async () => {
    inGroup(1);
    allow('https://example.com');
    browserFake.contentReplies.set('read_page', undefined);

    await expect(codeOf(sendToContent(SESSION, 1, {
      args: { tabId: 1 },
      kind: 'command',
      tool: 'read_page',
    })))
      .resolves.toBe('SCRIPT_ERROR');
  });

  it('reports TAB_GONE for a tab with no URL, such as about:blank', async () => {
    browserFake.tabs = [fakeTab({ url: undefined })];
    inGroup(1);

    await expect(codeOf(sendToContent(SESSION, 1, {
      args: { tabId: 1 },
      kind: 'command',
      tool: 'read_page',
    })))
      .resolves.toBe('TAB_GONE');
  });
});

describe('a tab without an id', () => {
  it('is reported as gone rather than acted on', async () => {
    browserFake.tabs = [fakeTab({ id: undefined })];
    await expect(codeOf(resolveTab())).resolves.toBe('TAB_GONE');
  });
});
