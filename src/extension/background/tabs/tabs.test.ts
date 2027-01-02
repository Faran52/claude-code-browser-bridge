import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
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

const readPage: ContentRequest = {
  args: { tabId: 1 },
  kind: 'command',
  tool: 'read_page',
};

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

const failureOf = async <T>(run: Promise<T>): Promise<string> => {
  try {
    await run;
  }
  catch (error) {
    return error instanceof CommandFailure ? `${error.code} ${error.message}` : String(error);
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

  it('asks for the active tab of the window in front', async () => {
    await resolveTab();

    expect(browser.tabs.query).toHaveBeenCalledWith({
      active: true,
      currentWindow: true,
    });
  });

  it('reports TAB_GONE for an id that no longer exists', async () => {
    const failure = failureOf(resolveTab(404));
    await expect(failure).resolves.toBe('TAB_GONE Tab 404 no longer exists.');
  });

  it('reports TAB_GONE when no window has an active tab', async () => {
    browserFake.tabs = [];

    const failure = failureOf(resolveTab());
    await expect(failure).resolves.toBe('TAB_GONE No active tab in the current window.');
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

    const data = await sendToContent(SESSION, 1, readPage);

    expect(data).toEqual({ pageContent: 'button' });
    expect(browserFake.sent).toHaveLength(1);
    expect(browserFake.sent[0]?.tabId).toBe(1);
  });

  it('refuses a tab that is not in this session\'s group, whatever its origin', async () => {
    allow('https://example.com');

    const failure = failureOf(sendToContent(SESSION, 1, readPage));

    await expect(failure)
      .resolves.toBe('NOT_IN_GROUP Tab 1 is not in this session\'s tab group. Must be a tab in the current group. '
        + 'Call tabs_context_mcp to see which tabs are.');

    expect(browserFake.sent).toHaveLength(0);
  });

  it('refuses a tab whose origin was never approved, even inside the group', async () => {
    inGroup(1);

    const failure = failureOf(sendToContent(SESSION, 1, readPage));

    await expect(failure)
      .resolves.toBe('PERMISSION_REQUIRED https://example.com/page has not been approved. '
        + 'The user can allow it from the extension, then retry.');

    expect(browserFake.sent).toHaveLength(0);
  });

  it('refuses when the policy allows but the host permission was revoked', async () => {
    inGroup(1);
    browserFake.local.set('originPolicy', { 'https://example.com': 'allow' });

    const failure = failureOf(sendToContent(SESSION, 1, readPage));

    await expect(failure)
      .resolves.toBe('PERMISSION_REQUIRED https://example.com/page has not been approved. '
        + 'The user can allow it from the extension, then retry.');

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

    const failure = failureOf(sendToContent(SESSION, 1, click));

    await expect(failure)
      .resolves.toBe('STALE_REF ref_12 is gone');
  });

  it('reports SCRIPT_ERROR when no content script is listening', async () => {
    inGroup(1);
    allow('https://example.com');
    browserFake.contentThrows = true;

    const failure = failureOf(sendToContent(SESSION, 1, readPage));

    await expect(failure)
      .resolves.toBe('SCRIPT_ERROR No content script in tab 1. Reload the page, or check the URL is not a '
        + 'restricted one such as about: or addons.mozilla.org.');
  });

  it('waits for a page whose content script starts just after it has loaded', async () => {
    inGroup(1);
    allow('https://example.com');
    browserFake.contentThrows = true;

    const answer = sendToContent(SESSION, 1, readPage);

    await vi.waitUntil(() => {
      return vi.mocked(browser.tabs.sendMessage).mock.calls.length === 1;
    });

    browserFake.contentThrows = false;

    await expect(answer).resolves.toBeNull();
    expect(browser.tabs.sendMessage).toHaveBeenCalledTimes(2);
  });

  it('stays with the tab it started on when another comes to the front while it waits', async () => {
    inGroup(1, 2);
    allow('https://example.com');
    browserFake.tabs = [fakeTab({ id: 1, active: true }), fakeTab({ id: 2, active: false })];
    browserFake.contentThrows = true;

    const answer = sendToContent(SESSION, undefined, readPage);

    await vi.waitUntil(() => {
      return vi.mocked(browser.tabs.sendMessage).mock.calls.length === 1;
    });

    browserFake.tabs = [fakeTab({ id: 1, active: false }), fakeTab({ id: 2, active: true })];
    browserFake.contentThrows = false;
    await answer;

    expect(browser.tabs.sendMessage).toHaveBeenLastCalledWith(1, readPage, { frameId: 0 });
  });

  it('gives up on a page that is still not listening after a second', async () => {
    vi.useFakeTimers();
    inGroup(1);
    allow('https://example.com');
    browserFake.contentThrows = true;

    const failure = failureOf(sendToContent(SESSION, 1, readPage));
    await vi.advanceTimersByTimeAsync(1000);

    await expect(failure).resolves.toContain('SCRIPT_ERROR No content script in tab 1.');
    expect(browser.tabs.sendMessage).toHaveBeenCalledTimes(21);
    vi.useRealTimers();
  });

  it('sends nothing to a site nobody approved that the tab moved to while it waited', async () => {
    inGroup(1);
    allow('https://example.com');
    browserFake.managed.set('blockedUrlPatterns', ['elsewhere.test']);
    browserFake.contentThrows = true;

    const failure = failureOf(sendToContent(SESSION, 1, readPage));

    await vi.waitUntil(() => {
      return vi.mocked(browser.tabs.sendMessage).mock.calls.length === 1;
    });

    browserFake.tabs = [fakeTab({ url: 'https://elsewhere.test/' })];

    await expect(failure).resolves.toContain('PERMISSION_REQUIRED');
    expect(browser.tabs.sendMessage).toHaveBeenCalledTimes(1);
  });

  it('never repeats a message the page may have received', async () => {
    inGroup(1);
    allow('https://example.com');
    vi.spyOn(browser.tabs, 'sendMessage').mockRejectedValue(new Error('The message port closed before a response'));

    const failure = failureOf(sendToContent(SESSION, 1, readPage));

    await expect(failure).resolves.toContain('SCRIPT_ERROR No content script in tab 1.');
    expect(browser.tabs.sendMessage).toHaveBeenCalledTimes(1);
  });

  it.each([
    undefined,
    null,
    'ok',
    { data: 1 },
  ])('reports SCRIPT_ERROR when what answers is %j', async (reply) => {
    inGroup(1);
    allow('https://example.com');
    vi.spyOn(browser.tabs, 'sendMessage').mockResolvedValueOnce(reply);

    const failure = failureOf(sendToContent(SESSION, 1, readPage));
    await expect(failure).resolves.toBe('SCRIPT_ERROR Content script returned nothing.');
  });

  it('speaks to the top frame only, and leaves no timer behind once it has answered', async () => {
    vi.useFakeTimers();
    inGroup(1);
    allow('https://example.com');

    await sendToContent(SESSION, 1, readPage);

    expect(browser.tabs.sendMessage).toHaveBeenCalledWith(1, readPage, { frameId: 0 });
    const waiting = vi.getTimerCount();
    expect(waiting).toBe(0);
    vi.useRealTimers();
  });

  it('reports TAB_GONE for a tab with no URL, such as about:blank', async () => {
    browserFake.tabs = [fakeTab({ url: undefined })];
    inGroup(1);

    const failure = failureOf(sendToContent(SESSION, 1, readPage));

    await expect(failure)
      .resolves.toBe('TAB_GONE Tab has no URL.');
  });
});

const hold: ContentRequest = {
  args: {
    seconds: 5,
    tabId: 1,
    target: 'ref_1',
  },
  kind: 'command',
  tool: 'browser_press_and_hold',
};

const wait: ContentRequest = {
  args: {
    action: 'wait',
    duration: 2,
    tabId: 1,
  },
  kind: 'command',
  tool: 'computer',
};

const waitFor: ContentRequest = {
  args: {
    tabId: 1,
    text: 'Done',
    timeoutMs: 3000,
  },
  kind: 'command',
  tool: 'wait_for',
};

describe('a page that never answers', () => {
  it.each([
    [readPage, 10_000],
    [hold, 15_000],
    [wait, 12_000],
    [waitFor, 13_000],
  ])('is reported as a likely dialog, once the command has had the time it asked for', async (request, allowance) => {
    vi.useFakeTimers();
    allow('https://example.com');
    inGroup(1);

    vi.spyOn(browser.tabs, 'sendMessage').mockReturnValueOnce(new Promise(() => {
      return undefined;
    }));

    let isSettled = false;
    const sent = (async () => {
      const failure = await failureOf(sendToContent(SESSION, 1, request));
      isSettled = true;
      return failure;
    })();

    await vi.advanceTimersByTimeAsync(allowance - 1);
    expect(isSettled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);

    await expect(sent)
      .resolves.toBe(
        'TIMEOUT The page did not answer. It may be showing a dialog that only the user can close in Firefox. '
        + 'The action may still have happened, so look at the page before repeating it.',
      );

    vi.useRealTimers();
  });
});

describe('a tab without an id', () => {
  it('is reported as gone rather than acted on', async () => {
    browserFake.tabs = [fakeTab({ id: undefined })];
    const failure = failureOf(resolveTab());
    await expect(failure).resolves.toBe('TAB_GONE Tab has no id.');
  });
});
