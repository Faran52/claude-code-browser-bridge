import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
} from 'vitest';

import { CommandFailure } from '@lib/protocol';

import {
  type Controls,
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
    const tab = resolveTab();
    await expect(tab).resolves.toMatchObject({ id: 1 });
  });

  it('returns the named tab', async () => {
    browserFake.tabs.push(fakeTab({
      active: false,
      id: 2,
      url: 'https://other.test/',
      windowId: 10,
    }));

    const tab = resolveTab(2);
    await expect(tab).resolves.toMatchObject({ id: 2 });
  });

  it('reports TAB_GONE for an id that no longer exists', async () => {
    const tabCode = codeOf(resolveTab(404));
    await expect(tabCode).resolves.toBe('TAB_GONE');
  });

  it('reports TAB_GONE when no window has an active tab', async () => {
    browserFake.tabs = [];

    const tabCode = codeOf(resolveTab());
    await expect(tabCode).resolves.toBe('TAB_GONE');
  });
});

describe('resolveAllowedTab', () => {
  it('returns a tab only after both access gates pass', async () => {
    inGroup(1);
    allow('https://example.com');

    const allowedTab = resolveAllowedTab(SESSION, 1);

    await expect(allowedTab).resolves.toMatchObject({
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

    const contentCode = codeOf(sendToContent(SESSION, 1, {
      args: { tabId: 1 },
      kind: 'command',
      tool: 'read_page',
    }));

    await expect(contentCode)
      .resolves.toBe('NOT_IN_GROUP');

    expect(browserFake.sent).toHaveLength(0);
  });

  it('refuses a tab whose origin was never approved, even inside the group', async () => {
    inGroup(1);

    const contentCode = codeOf(sendToContent(SESSION, 1, {
      args: { tabId: 1 },
      kind: 'command',
      tool: 'read_page',
    }));

    await expect(contentCode)
      .resolves.toBe('PERMISSION_REQUIRED');

    expect(browserFake.sent).toHaveLength(0);
  });

  it('refuses when the policy allows but the host permission was revoked', async () => {
    inGroup(1);
    browserFake.local.set('originPolicy', { 'https://example.com': 'allow' });

    const contentCode = codeOf(sendToContent(SESSION, 1, {
      args: { tabId: 1 },
      kind: 'command',
      tool: 'read_page',
    }));

    await expect(contentCode)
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

    const contentCode = codeOf(sendToContent(SESSION, 1, click));

    await expect(contentCode)
      .resolves.toBe('STALE_REF');
  });

  it('reports SCRIPT_ERROR when no content script is listening', async () => {
    inGroup(1);
    allow('https://example.com');
    browserFake.contentThrows = true;

    const contentCode = codeOf(sendToContent(SESSION, 1, {
      args: { tabId: 1 },
      kind: 'command',
      tool: 'read_page',
    }));

    await expect(contentCode)
      .resolves.toBe('SCRIPT_ERROR');
  });

  it('reports SCRIPT_ERROR when the content script answers with nothing', async () => {
    inGroup(1);
    allow('https://example.com');
    browserFake.contentReplies.set('read_page', undefined);

    const contentCode = codeOf(sendToContent(SESSION, 1, {
      args: { tabId: 1 },
      kind: 'command',
      tool: 'read_page',
    }));

    await expect(contentCode)
      .resolves.toBe('SCRIPT_ERROR');
  });

  it('reports TAB_GONE for a tab with no URL, such as about:blank', async () => {
    browserFake.tabs = [fakeTab({ url: undefined })];
    inGroup(1);

    const contentCode = codeOf(sendToContent(SESSION, 1, {
      args: { tabId: 1 },
      kind: 'command',
      tool: 'read_page',
    }));

    await expect(contentCode)
      .resolves.toBe('TAB_GONE');
  });
});

describe('a page that never answers', () => {
  it('is reported as a likely dialog, once the time the command asked for has passed too', async () => {
    vi.useFakeTimers();
    allow('https://example.com');
    inGroup(1);

    vi.spyOn(browser.tabs, 'sendMessage').mockReturnValueOnce(new Promise(() => {
      return undefined;
    }));

    let isSettled = false;
    const sent = (async () => {
      const code = await codeOf(sendToContent(SESSION, 1, {
        args: {
          seconds: 5,
          tabId: 1,
          target: 'ref_1',
        },
        kind: 'command',
        tool: 'browser_press_and_hold',
      }));
      isSettled = true;
      return code;
    })();

    await vi.advanceTimersByTimeAsync(14_000);
    expect(isSettled).toBe(false);
    await vi.advanceTimersByTimeAsync(1000);
    await expect(sent).resolves.toBe('TIMEOUT');
    vi.useRealTimers();
  });
});

describe('a tab without an id', () => {
  it('is reported as gone rather than acted on', async () => {
    browserFake.tabs = [fakeTab({ id: undefined })];
    const tabCode = codeOf(resolveTab());
    await expect(tabCode).resolves.toBe('TAB_GONE');
  });
});
