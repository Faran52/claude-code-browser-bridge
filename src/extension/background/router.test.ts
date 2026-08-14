import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import { TOOL_NAMES, TOOL_TARGET } from '@shared';

import { installBrowserFake, uninstallBrowserFake } from '../../../__mocks__/browserFake';

import { dispatch } from './router';

import type { Result, ToolName } from '@shared';
import type { Controls } from '../../../__mocks__/browserFake';

let browserFake: Controls;

beforeEach(() => {
  browserFake = installBrowserFake();
});

afterEach(() => {
  uninstallBrowserFake();
  vi.useRealTimers();
});

const codeOf = (result: Result): string | null => {
  return result.ok ? null : result.error.code;
};

const dataOf = (result: Result): unknown => {
  return result.ok ? result.data : null;
};

/** Resolves once `waitForLoad` has attached, so the update it is waiting on cannot be fired early. */
const listening = async (): Promise<void> => {
  await vi.waitFor(() => {
    expect(browserFake.tabUpdatedListeners()).toBe(1);
  });
};

const allow = (origin: string): void => {
  browserFake.granted.add(`${origin}/*`);
  browserFake.local.set('originPolicy', { [origin]: 'allow' });
};

/** Args that satisfy each tool's schema, so a rejection can only come from the permission gate. */
const VALID_ARGS: Record<ToolName, Record<string, unknown>> = {
  browser_click: {},
  browser_console: {},
  browser_evaluate: { script: '1' },
  browser_hover: {},
  browser_navigate: { url: 'https://example.com/next' },
  browser_network: {},
  browser_page_info: {},
  browser_press_key: { key: 'a' },
  browser_reload: {},
  browser_screenshot: {},
  browser_scroll: {},
  browser_select_option: { values: ['a'] },
  browser_set_value: { value: 'x' },
  browser_snapshot: {},
  browser_tab_close: { tabId: 1 },
  browser_tab_new: { url: 'https://example.com/new' },
  browser_tab_select: { tabId: 1 },
  browser_tabs: {},
  browser_type: { text: 'x' },
  browser_wait_for: {},
};

/**
 * Which tools reach a page, and therefore must not run before `assertAllowed` has.
 *
 * `browser_tab_close` and `browser_tab_select` address a tab by id and read nothing out of it, so
 * they are deliberately outside the gate. `browser_tabs` is *not* deliberate — see the test below.
 */
const GATED: Record<ToolName, boolean> = {
  browser_click: true,
  browser_console: true,
  browser_evaluate: true,
  browser_hover: true,
  browser_navigate: true,
  browser_network: true,
  browser_page_info: true,
  browser_press_key: true,
  browser_reload: true,
  browser_screenshot: true,
  browser_scroll: true,
  browser_select_option: true,
  browser_set_value: true,
  browser_snapshot: true,
  browser_tab_close: false,
  browser_tab_new: true,
  browser_tab_select: false,
  browser_tabs: false,
  browser_type: true,
  browser_wait_for: true,
};

describe('permission gating', () => {
  it.each(TOOL_NAMES.filter((tool) => {
    return GATED[tool];
  }))('%s refuses to run against an origin that was never approved', async (tool) => {
    const result = await dispatch({ args: VALID_ARGS[tool], id: 'p1', tool });

    expect(codeOf(result)).toBe('PERMISSION_REQUIRED');
    expect(browserFake.sent).toHaveLength(0);
  });

  it('gates every tool that reaches a page, so the table above is exhaustive', () => {
    // A new tool added to TOOL_SCHEMAS without a row here fails the type check, not this assertion;
    // this one catches a tool being quietly moved out of the gate.
    const ungated = TOOL_NAMES.filter((tool) => {
      return !GATED[tool];
    });
    expect(ungated).toEqual(['browser_tab_close', 'browser_tab_select', 'browser_tabs']);
  });

  it('checks the permission of the tab it is about to act on, not the active one', async () => {
    allow('https://example.com');
    browserFake.tabs.push({ active: false, id: 2, url: 'https://secret.test/', windowId: 10 } as browser.tabs.Tab);

    const result = await dispatch({ args: { tabId: 2 }, id: 'p2', tool: 'browser_snapshot' });

    expect(codeOf(result)).toBe('PERMISSION_REQUIRED');
    expect(browserFake.sent).toHaveLength(0);
  });

  it('refuses navigation to an unapproved destination even from an approved page', async () => {
    allow('https://example.com');

    const result = await dispatch({ args: { url: 'https://elsewhere.test/' }, id: 'p3', tool: 'browser_navigate' });

    expect(codeOf(result)).toBe('PERMISSION_REQUIRED');
    expect(browser.tabs.update).not.toHaveBeenCalled();
  });

  it('refuses a new tab pointed at an unapproved URL', async () => {
    const result = await dispatch({ args: { url: 'https://elsewhere.test/' }, id: 'p4', tool: 'browser_tab_new' });

    expect(codeOf(result)).toBe('PERMISSION_REQUIRED');
    expect(browser.tabs.create).not.toHaveBeenCalled();
  });

  it('reports the administrator block distinctly from a missing approval', async () => {
    browserFake.managed.set('blockedUrlPatterns', ['example.com']);
    browserFake.granted.add('https://example.com/*');
    browserFake.local.set('originPolicy', { 'https://example.com': 'allow' });

    const result = await dispatch({ args: {}, id: 'p5', tool: 'browser_snapshot' });

    expect(result.ok).toBe(false);
    expect(result.ok ? '' : result.error.message).toContain('administrator policy');
  });

  // browser_tabs is the one page-reading tool that never went through assertAllowed, so a model
  // granted no origins could still read the whole browsing surface. These pin the gate.
  it('withholds url and title for a tab whose origin was never approved', async () => {
    browserFake.tabs = [
      { active: true, id: 1, title: 'Statement', url: 'https://bank.test/account', windowId: 10 } as browser.tabs.Tab,
    ];

    const result = await dispatch({ args: {}, id: 'p6', tool: 'browser_tabs' });

    expect(JSON.stringify(dataOf(result))).not.toContain('bank.test');
    expect(dataOf(result)).toEqual([{ active: true, id: 1, windowId: 10, withheld: true }]);
  });

  it('lists url and title once the origin is approved', async () => {
    browserFake.tabs = [
      { active: true, id: 1, title: 'Statement', url: 'https://bank.test/account', windowId: 10 } as browser.tabs.Tab,
    ];
    browserFake.local.set('originPolicy', { 'https://bank.test': 'allow' });

    const result = await dispatch({ args: {}, id: 'p7', tool: 'browser_tabs' });

    expect(dataOf(result)).toEqual([
      { active: true, id: 1, title: 'Statement', url: 'https://bank.test/account', windowId: 10 },
    ]);
  });

  it('keeps ids visible so a withheld tab can still be selected', async () => {
    browserFake.tabs = [
      { active: false, id: 7, title: 'Secret', url: 'https://private.test/x', windowId: 10 } as browser.tabs.Tab,
    ];

    const result = await dispatch({ args: {}, id: 'p8', tool: 'browser_tabs' });

    expect(dataOf(result)).toEqual([{ active: false, id: 7, windowId: 10, withheld: true }]);
  });
});

describe('dispatch', () => {
  it('rejects a tool name that does not exist', async () => {
    const result = await dispatch({ args: {}, id: 'd1', tool: 'browser_teleport' });

    expect(codeOf(result)).toBe('INVALID_ARGS');
    expect(result.ok ? '' : result.error.message).toContain('browser_teleport');
  });

  it('rejects args that fail the tool schema', async () => {
    const result = await dispatch({ args: { url: 'not a url' }, id: 'd2', tool: 'browser_navigate' });

    expect(codeOf(result)).toBe('INVALID_ARGS');
  });

  it('treats absent args as an empty object', async () => {
    allow('https://example.com');

    const result = await dispatch({ args: undefined, id: 'd3', tool: 'browser_snapshot' });

    expect(result.ok).toBe(true);
  });

  it('forwards a content tool to the page and unwraps its reply', async () => {
    allow('https://example.com');
    browserFake.contentReplies.set('browser_snapshot', { data: { snapshot: '- document' }, ok: true });

    const result = await dispatch({ args: {}, id: 'd4', tool: 'browser_snapshot' });

    expect(dataOf(result)).toEqual({ snapshot: '- document' });
    expect(browserFake.sent[0]?.message).toEqual({ args: {}, kind: 'command', tool: 'browser_snapshot' });
  });

  it('turns an unexpected throw into SCRIPT_ERROR rather than dropping the command', async () => {
    allow('https://example.com');
    vi.mocked(browser.tabs.query).mockRejectedValueOnce(new Error('browser exploded'));

    const result = await dispatch({ args: {}, id: 'd5', tool: 'browser_tabs' });

    expect(codeOf(result)).toBe('SCRIPT_ERROR');
    expect(result.ok ? '' : result.error.message).toBe('browser exploded');
  });

  it('stringifies a thrown non-Error', async () => {
    vi.mocked(browser.tabs.query).mockImplementationOnce(() => {
      // eslint-disable-next-line @typescript-eslint/only-throw-error -- a rejected non-Error is the case.
      throw 'nope';
    });

    const result = await dispatch({ args: {}, id: 'd6', tool: 'browser_tabs' });

    expect(codeOf(result)).toBe('SCRIPT_ERROR');
    expect(result.ok ? '' : result.error.message).toBe('nope');
  });

  it('refuses a content tool that was routed to the background', async () => {
    // Only reachable by mis-wiring TOOL_TARGET, which is exactly what this arm exists to catch.
    const original = TOOL_TARGET.browser_click;
    TOOL_TARGET.browser_click = 'background';
    try {
      const result = await dispatch({ args: {}, id: 'd7', tool: 'browser_click' });

      expect(codeOf(result)).toBe('INVALID_ARGS');
      expect(result.ok ? '' : result.error.message).toContain('not a background tool');
    }
    finally {
      TOOL_TARGET.browser_click = original;
    }
  });
});

describe('browser_navigate', () => {
  beforeEach(() => {
    allow('https://example.com');
  });

  it('navigates and resolves once the tab reports complete', async () => {
    const pending = dispatch({ args: { url: 'https://example.com/next' }, id: 'n1', tool: 'browser_navigate' });
    await listening();

    // A different tab finishing loading must not settle this wait.
    browserFake.fireTabUpdated(2, { status: 'complete' });
    browserFake.fireTabUpdated(1, { status: 'loading' });
    browserFake.fireTabUpdated(1, { status: 'complete' });

    await expect(pending).resolves.toMatchObject({ data: { tabId: 1, url: 'https://example.com/next' }, ok: true });
    // Settling must detach: a listener left behind would fire for every later navigation.
    expect(browserFake.tabUpdatedListeners()).toBe(0);
  });

  it('settles on the first status tick when waitUntil is interactive', async () => {
    const pending = dispatch({
      args: { url: 'https://example.com/next', waitUntil: 'interactive' },
      id: 'n2',
      tool: 'browser_navigate',
    });
    await listening();
    browserFake.fireTabUpdated(1, { status: 'loading' });

    await expect(pending).resolves.toMatchObject({ ok: true });
  });

  it('gives up waiting after 20s rather than hanging the command', async () => {
    vi.useFakeTimers();
    const pending = dispatch({ args: { url: 'https://example.com/next' }, id: 'n3', tool: 'browser_navigate' });
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(20_000);

    await expect(pending).resolves.toMatchObject({ ok: true });
  });

  it('reports TAB_GONE for a tab with no id', async () => {
    browserFake.tabs = [{ active: true, url: 'https://example.com/page', windowId: 10 } as browser.tabs.Tab];

    const result = await dispatch({ args: { url: 'https://example.com/next' }, id: 'n4', tool: 'browser_navigate' });

    expect(codeOf(result)).toBe('TAB_GONE');
  });
});

describe('browser_reload', () => {
  it('reloads the tab and honours bypassCache', async () => {
    allow('https://example.com');
    const pending = dispatch({ args: { bypassCache: true }, id: 'r1', tool: 'browser_reload' });
    await listening();
    browserFake.fireTabUpdated(1, { status: 'complete' });

    await expect(pending).resolves.toMatchObject({ data: { reloaded: 1 }, ok: true });
    expect(browser.tabs.reload).toHaveBeenCalledWith(1, { bypassCache: true });
  });

  it('defaults bypassCache to false', async () => {
    allow('https://example.com');
    const pending = dispatch({ args: {}, id: 'r2', tool: 'browser_reload' });
    await listening();
    browserFake.fireTabUpdated(1, { status: 'complete' });
    await pending;

    expect(browser.tabs.reload).toHaveBeenCalledWith(1, { bypassCache: false });
  });

  it('reports TAB_GONE for a tab with no URL', async () => {
    browserFake.tabs = [{ active: true, id: 1, windowId: 10 } as browser.tabs.Tab];

    expect(codeOf(await dispatch({ args: {}, id: 'r3', tool: 'browser_reload' }))).toBe('TAB_GONE');
  });
});

describe('browser_screenshot', () => {
  it('captures the visible tab', async () => {
    allow('https://example.com');

    const result = await dispatch({ args: {}, id: 's1', tool: 'browser_screenshot' });

    expect(dataOf(result)).toEqual({ dataUrl: 'data:image/png;base64,AAAA' });
  });

  it('reports TAB_GONE for a tab with no URL', async () => {
    browserFake.tabs = [{ active: true, id: 1, windowId: 10 } as browser.tabs.Tab];

    expect(codeOf(await dispatch({ args: {}, id: 's2', tool: 'browser_screenshot' }))).toBe('TAB_GONE');
  });
});

describe('tab tools', () => {
  it('opens a blank tab when no url is given', async () => {
    const result = await dispatch({ args: { active: false }, id: 't1', tool: 'browser_tab_new' });

    expect(browser.tabs.create).toHaveBeenCalledWith({ active: false });
    expect(dataOf(result)).toEqual({ id: 99, url: undefined });
  });

  it('opens an approved url and defaults active to true', async () => {
    allow('https://example.com');

    const result = await dispatch({ args: { url: 'https://example.com/new' }, id: 't2', tool: 'browser_tab_new' });

    expect(browser.tabs.create).toHaveBeenCalledWith({ active: true, url: 'https://example.com/new' });
    expect(dataOf(result)).toMatchObject({ id: 99 });
  });

  it('closes a tab', async () => {
    const result = await dispatch({ args: { tabId: 1 }, id: 't3', tool: 'browser_tab_close' });

    expect(browser.tabs.remove).toHaveBeenCalledWith(1);
    expect(dataOf(result)).toEqual({ closed: 1 });
  });

  it('focuses a tab and its window', async () => {
    const result = await dispatch({ args: { tabId: 1 }, id: 't4', tool: 'browser_tab_select' });

    expect(browser.windows.update).toHaveBeenCalledWith(10, { focused: true });
    expect(dataOf(result)).toEqual({ focused: 1 });
  });

  it('falls back to the current window when the tab reports none', async () => {
    browserFake.tabs = [{ active: true, id: 1, url: 'https://example.com/page' } as browser.tabs.Tab];

    await dispatch({ args: { tabId: 1 }, id: 't5', tool: 'browser_tab_select' });

    expect(browser.windows.update).toHaveBeenCalledWith(browser.windows.WINDOW_ID_CURRENT, { focused: true });
  });

  it('lists open tabs', async () => {
    const result = await dispatch({ args: {}, id: 't6', tool: 'browser_tabs' });

    expect(dataOf(result)).toMatchObject([{ active: true, id: 1 }]);
  });
});
