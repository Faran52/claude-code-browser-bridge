import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import {
  type Controls,
  fakeTab,
  installBrowserFake,
  uninstallBrowserFake,
} from '@mocks/index';

import type { JsonValue, Result } from '@lib/protocol';

const captured = vi.fn();

vi.mock('./screenshot', async (original) => {
  const originalResult = await original<typeof import('./screenshot')>();
  const result = {
    ...originalResult,
    capture: captured,
  };
  return result;
});

const { dispatch } = await import('./router');
const { recall, rememberViewport } = await import('./screenshot');

let browserFake: Controls;

const SESSION = 'session-1';

const run = (tool: string, args: JsonValue = {}): Promise<Result> => {
  return dispatch({
    args,
    expiresAt: 0,
    id: 'c1',
    sessionId: SESSION,
    tool,
  });
};

const runBare = (tool: string): Promise<Result> => {
  return dispatch({
    args: null,
    expiresAt: 0,
    id: 'c1',
    sessionId: SESSION,
    tool,
  });
};

const errorOf = async (result: Promise<Result>): Promise<string> => {
  const settled = await result;
  return settled.ok ? 'no error' : settled.error.code;
};

const problemOf = async (result: Promise<Result>): Promise<string> => {
  const settled = await result;
  return settled.ok ? 'no error' : `${settled.error.code} ${settled.error.message}`;
};

const load = async (tool: string, args: JsonValue): Promise<Result> => {
  const pending = run(tool, args);
  await whenListening();
  browserFake.fireTabUpdated(1, { status: 'complete' });
  return await pending;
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

const whenListening = async (): Promise<void> => {
  for (let tick = 0; tick < 200 && browserFake.tabUpdatedListeners() === 0; tick += 1) {
    await Promise.resolve();
  }
};

beforeEach(() => {
  browserFake = installBrowserFake();
  captured.mockReset();

  captured.mockResolvedValue([{
    base64: 'aaa',
    kind: 'image',
    mimeType: 'image/jpeg',
  }]);

  allow('https://example.com');
  inGroup(1);
});

afterEach(() => {
  uninstallBrowserFake();
});

describe('dispatch', () => {
  it('refuses a tool it does not know', async () => {
    const failure = errorOf(run('teleport'));
    await expect(failure).resolves.toBe('INVALID_ARGS');
  });

  it('refuses args that do not match the schema', async () => {
    const failure = errorOf(run('read_page', {
      depth: 'deep',
      tabId: 1,
    }));
    await expect(failure).resolves.toBe('INVALID_ARGS');
  });

  it('treats absent args as an empty object', async () => {
    const runBareResultError = errorOf(runBare('tabs_context_mcp'));
    await expect(runBareResultError).resolves.toBe('no error');
  });

  it('forwards a content tool to the page and unwraps its reply', async () => {
    browserFake.contentReplies.set('read_page', {
      data: { pageContent: 'button' },
      ok: true,
    });

    const result = await run('read_page', { tabId: 1 });

    expect(result).toMatchObject({
      data: { pageContent: 'button' },
      ok: true,
    });

    expect(browserFake.sent[0]?.message).toEqual({
      args: { tabId: 1 },
      kind: 'command',
      tool: 'read_page',
    });
  });

  it('turns an unexpected throw into SCRIPT_ERROR rather than dropping the command', async () => {
    vi.spyOn(browser.storage.session, 'get').mockRejectedValueOnce(new Error('boom'));

    const failure = errorOf(run('tabs_context_mcp'));
    await expect(failure).resolves.toBe('SCRIPT_ERROR');
  });

  it('stringifies a thrown non-Error', async () => {
    vi.spyOn(browser.storage.session, 'get').mockRejectedValueOnce('a bare string');

    const result = await run('tabs_context_mcp');
    expect(result.ok ? '' : result.error.message).toBe('a bare string');
  });
});

describe('the two gates', () => {
  it('refuses a tab outside this session\'s group', async () => {
    inGroup(999);
    const failure = errorOf(run('read_page', { tabId: 1 }));
    await expect(failure).resolves.toBe('NOT_IN_GROUP');
  });

  it('refuses a tab whose origin was never approved', async () => {
    browserFake.local.set('originPolicy', {});
    browserFake.granted.clear();

    const failure = errorOf(run('read_page', { tabId: 1 }));
    await expect(failure).resolves.toBe('PERMISSION_REQUIRED');
  });

  it('refuses navigation to an unapproved destination even from an approved page', async () => {
    const failure = errorOf(run('navigate', {
      tabId: 1,
      url: 'https://elsewhere.test/',
    }));

    await expect(failure)
      .resolves.toBe('PERMISSION_REQUIRED');
  });
});

describe('computer', () => {
  it('sends a click to the page', async () => {
    await run('computer', {
      action: 'left_click',
      coordinate: [10, 20],
      tabId: 1,
    });

    expect(browserFake.sent[0]?.message).toMatchObject({
      args: {
        action: 'left_click',
        coordinate: [10, 20],
      },
      kind: 'command',
      tool: 'computer',
    });
  });

  it('maps a coordinate out of screenshot space before the page sees it', async () => {
    await rememberViewport(1, {
      screenshotHeight: 400,
      screenshotWidth: 600,
      viewportHeight: 800,
      viewportWidth: 1200,
    });

    await run('computer', {
      action: 'left_click',
      coordinate: [100, 50],
      tabId: 1,
    });

    expect(browserFake.sent[0]?.message).toMatchObject({ args: { coordinate: [200, 100] } });
  });

  it('maps both ends of a drag', async () => {
    await rememberViewport(1, {
      screenshotHeight: 400,
      screenshotWidth: 600,
      viewportHeight: 800,
      viewportWidth: 1200,
    });

    await run('computer', {
      action: 'left_click_drag',
      coordinate: [50, 50],
      start_coordinate: [10, 10],
      tabId: 1,
    });

    expect(browserFake.sent[0]?.message).toMatchObject({
      args: {
        coordinate: [100, 100],
        start_coordinate: [20, 20],
      },
    });
  });

  it('passes a coordinate through untouched when no screenshot has been taken', async () => {
    await run('computer', {
      action: 'left_click',
      coordinate: [10, 20],
      tabId: 1,
    });

    expect(browserFake.sent[0]?.message).toMatchObject({ args: { coordinate: [10, 20] } });
  });

  it('leaves a ref-addressed action alone, since it never came from a picture', async () => {
    await rememberViewport(1, {
      screenshotHeight: 400,
      screenshotWidth: 600,
      viewportHeight: 800,
      viewportWidth: 1200,
    });

    await run('computer', {
      action: 'left_click',
      ref: 'ref_3',
      tabId: 1,
    });

    expect(browserFake.sent[0]?.message).toMatchObject({ args: { ref: 'ref_3' } });
  });

  it('takes a whole screenshot whatever the last one was mapped to', async () => {
    await rememberViewport(1, {
      screenshotHeight: 400,
      screenshotWidth: 600,
      viewportHeight: 800,
      viewportWidth: 1200,
    });

    const result = await run('computer', {
      action: 'screenshot',
      tabId: 1,
    });

    expect(result.ok).toBe(true);
    expect(captured.mock.lastCall?.[2]).toMatchObject({ region: undefined });
  });

  it('takes a screenshot in the background, not the page', async () => {
    const result = await run('computer', {
      action: 'screenshot',
      tabId: 1,
    });

    expect(captured).toHaveBeenCalled();
    expect(result).toMatchObject({ ok: true });
    expect(browserFake.sent).toHaveLength(0);
  });

  it('passes full_page through to the capture', async () => {
    await run('computer', {
      action: 'screenshot',
      full_page: true,
      tabId: 1,
    });

    expect(captured.mock.calls[0]?.[2]).toMatchObject({ fullPage: true });
  });

  it('requires a region for a zoom', async () => {
    const failure = problemOf(run('computer', {
      action: 'zoom',
      tabId: 1,
    }));

    await expect(failure).resolves.toBe(
      'INVALID_ARGS Region parameter is required for zoom action and must be [x0, y0, x1, y1]',
    );
  });

  it('maps a zoom region out of screenshot space too', async () => {
    await rememberViewport(1, {
      screenshotHeight: 400,
      screenshotWidth: 600,
      viewportHeight: 800,
      viewportWidth: 1200,
    });

    await run('computer', {
      action: 'zoom',
      region: [
        10,
        10,
        50,
        50,
      ],
      tabId: 1,
    });

    expect(captured.mock.calls[0]?.[2]).toMatchObject({ region: [
      20,
      20,
      100,
      100,
    ] });
  });

  it('leaves a zoom region alone when there is no mapping to apply', async () => {
    await run('computer', {
      action: 'zoom',
      region: [
        1,
        2,
        3,
        4,
      ],
      tabId: 1,
    });

    expect(captured.mock.calls[0]?.[2]).toMatchObject({ region: [
      1,
      2,
      3,
      4,
    ] });
  });
});

describe('navigate', () => {
  it('navigates and resolves once the tab reports complete', async () => {
    allow('https://example.com');
    const pending = run('navigate', {
      tabId: 1,
      url: 'https://example.com/next',
    });
    await whenListening();
    browserFake.fireTabUpdated(1, { status: 'complete' });

    await expect(pending).resolves.toMatchObject({
      data: { url: 'https://example.com/next' },
      ok: true,
    });

    const listeners = browserFake.tabUpdatedListeners();
    expect(listeners).toBe(0);
  });

  it('fills in a missing scheme rather than refusing a bare host', async () => {
    const pending = run('navigate', {
      tabId: 1,
      url: 'example.com/page',
    });
    await whenListening();
    browserFake.fireTabUpdated(1, { status: 'complete' });

    await expect(pending).resolves.toMatchObject({ data: { url: 'https://example.com/page' } });
  });

  it('reaches a local server over http, port and all', async () => {
    browserFake.granted.add('http://localhost/*');
    browserFake.local.set('originPolicy', { 'http://localhost:3000': 'allow' });

    const pending = run('navigate', {
      tabId: 1,
      url: 'localhost:3000/app',
    });
    await whenListening();
    browserFake.fireTabUpdated(1, { status: 'complete' });

    await expect(pending).resolves.toMatchObject({ data: { url: 'http://localhost:3000/app' } });
  });

  it('reads a bare local host as http, with or without a port', async () => {
    browserFake.granted.add('http://localhost/*');

    browserFake.local.set('originPolicy', {
      'http://localhost': 'allow',
      'http://localhost:3000': 'allow',
      'http://localhost:8': 'allow',
    });

    const addresses = [
      'localhost',
      'localhost:3000',
      'localhost:8/app',
    ];

    for (const address of addresses) {
      const result = await load('navigate', {
        tabId: 1,
        url: address,
      });
      expect(result).toMatchObject({ data: { url: `http://${address}` } });
    }
  });

  it('goes by how an address starts, not by what it mentions later', async () => {
    const addresses = ['example.com/?next=https://other.test/', 'example.com/localhost'];

    for (const address of addresses) {
      const result = await load('navigate', {
        tabId: 1,
        url: address,
      });
      expect(result).toMatchObject({ data: { url: `https://${address}` } });
    }
  });

  it('goes back through history', async () => {
    const back = vi.spyOn(browser.tabs, 'goBack');
    const pending = run('navigate', {
      tabId: 1,
      url: 'back',
    });
    await whenListening();
    browserFake.fireTabUpdated(1, { status: 'complete' });
    await pending;

    expect(back).toHaveBeenCalledWith(1);
  });

  it('withholds the url history landed on when nobody approved that origin', async () => {
    browserFake.tabs = [fakeTab({ url: 'https://mail.internal/thread/9182?share=ab12cd' })];
    const pending = run('navigate', {
      tabId: 1,
      url: 'back',
    });
    await whenListening();
    browserFake.fireTabUpdated(1, { status: 'complete' });

    await expect(pending).resolves.toMatchObject({
      data: { withheld: true },
      ok: true,
    });
  });

  it('withholds where history landed when the tab shows no address', async () => {
    browserFake.tabs = [fakeTab({ url: undefined })];
    const result = await load('navigate', {
      tabId: 1,
      url: 'back',
    });

    expect(result).toMatchObject({
      data: {
        tabId: 1,
        withheld: true,
      },
      ok: true,
    });
  });

  it('reports the url history landed on once that origin is approved', async () => {
    allow('https://example.com');
    const pending = run('navigate', {
      tabId: 1,
      url: 'back',
    });
    await whenListening();
    browserFake.fireTabUpdated(1, { status: 'complete' });

    await expect(pending).resolves.toMatchObject({
      data: { url: 'https://example.com/page' },
      ok: true,
    });
  });

  it('goes forward through history', async () => {
    const forward = vi.spyOn(browser.tabs, 'goForward');
    const pending = run('navigate', {
      tabId: 1,
      url: 'forward',
    });
    await whenListening();
    browserFake.fireTabUpdated(1, { status: 'complete' });
    await pending;

    expect(forward).toHaveBeenCalledWith(1);
  });

  it('refuses to move through history without being told which tab', async () => {
    const failure = problemOf(run('navigate', { url: 'back' }));
    await expect(failure).resolves.toBe('INVALID_ARGS tabId is required for url:"back"/"forward".');
  });

  it('gives up waiting rather than hanging on a page that never finishes', async () => {
    vi.useFakeTimers();
    const pending = run('navigate', {
      tabId: 1,
      url: 'https://example.com/slow',
    });
    await vi.advanceTimersByTimeAsync(21_000);

    await expect(pending).resolves.toMatchObject({ ok: true });
    const listeners = browserFake.tabUpdatedListeners();
    expect(listeners).toBe(0);
    vi.useRealTimers();
  });

  it('stops its clock once the page has loaded', async () => {
    vi.useFakeTimers();

    await load('navigate', {
      tabId: 1,
      url: 'https://example.com/next',
    });

    const timers = vi.getTimerCount();
    expect(timers).toBe(0);
    vi.useRealTimers();
  });
});

describe('a page that holds on to its tab', () => {
  const HELD = 'https://example.com/page';

  const settle = async (args: JsonValue): Promise<Result> => {
    vi.useFakeTimers();
    vi.spyOn(browser.tabs, 'update').mockResolvedValue(fakeTab({ url: HELD }));
    const pending = run('navigate', args);
    await vi.advanceTimersByTimeAsync(21_000);
    vi.useRealTimers();
    return await pending;
  };

  const toolsSent = (): string[] => {
    return browserFake.sent
      .map((entry) => {
        return entry.message.tool;
      });
  };

  const land = async (args: JsonValue): Promise<Result> => {
    const pending = run('navigate', args);
    await whenListening();
    browserFake.fireTabUpdated(1, { status: 'complete' });
    return await pending;
  };

  it('is reported as not moved, and names the way past it', async () => {
    const result = await settle({
      tabId: 1,
      url: 'https://example.com/next',
    });

    expect(result).toMatchObject({
      error: {
        code: 'TIMEOUT',
        message: 'The tab is still on its old page. The site may be slow, or the page may be asking about unsaved '
          + 'changes. Pass force:true to discard them.',
      },
      ok: false,
    });
  });

  it('is not reported once the tab is on any other page, as after a slow redirect', async () => {
    vi.useFakeTimers();

    vi.spyOn(browser.tabs, 'update')
      .mockImplementation(() => {
        const moved = fakeTab({ url: 'https://example.com/welcome' });
        browserFake.tabs = [moved];
        return Promise.resolve(moved);
      });

    const pending = run('navigate', {
      tabId: 1,
      url: 'https://example.com/next',
    });

    await vi.advanceTimersByTimeAsync(21_000);
    vi.useRealTimers();
    await expect(pending).resolves.toMatchObject({ ok: true });
  });

  it('is not reported when the load finished, as a download does without leaving', async () => {
    vi.spyOn(browser.tabs, 'update').mockResolvedValue(fakeTab({ url: HELD }));

    const result = await land({
      tabId: 1,
      url: 'https://example.com/report.pdf',
    });

    expect(result.ok).toBe(true);
  });

  it('is not reported when the address asked for is the one it is on', async () => {
    const result = await settle({
      tabId: 1,
      url: HELD,
    });

    expect(result.ok).toBe(true);
  });

  it('is told to drop unsaved changes only when forced', async () => {
    await land({
      tabId: 1,
      url: 'https://example.com/next',
    });

    const unforced = toolsSent();
    expect(unforced).not.toContain('discard_changes');

    await land({
      force: true,
      tabId: 1,
      url: 'https://example.com/other',
    });

    const last = browserFake.sent.at(-1);

    expect(last).toEqual({
      message: {
        args: { tabId: 1 },
        kind: 'command',
        tool: 'discard_changes',
      },
      tabId: 1,
    });
  });

  it('is told the same before a forced step through history, and only then', async () => {
    await land({
      tabId: 1,
      url: 'back',
    });

    const unforced = toolsSent();
    expect(unforced).not.toContain('discard_changes');

    await land({
      force: true,
      tabId: 1,
      url: 'back',
    });

    const sentTools = toolsSent();
    expect(sentTools).toContain('discard_changes');
  });

  it('is left alone when nobody approved the page being left', async () => {
    browserFake.tabs = [fakeTab({ url: 'https://mail.internal/draft' })];
    const asked = vi.spyOn(browser.windows, 'create');

    const result = await land({
      force: true,
      tabId: 1,
      url: 'https://example.com/next',
    });

    expect(result.ok).toBe(true);
    const sentTools = toolsSent();
    expect(sentTools).not.toContain('discard_changes');
    expect(asked).not.toHaveBeenCalled();
  });

  it('is left alone when the tab shows no address', async () => {
    browserFake.tabs = [fakeTab({ url: undefined })];

    const result = await land({
      force: true,
      tabId: 1,
      url: 'https://example.com/next',
    });

    expect(result.ok).toBe(true);
    const sentTools = toolsSent();
    expect(sentTools).not.toContain('discard_changes');
  });

  it('is still navigated away from when it cannot be reached', async () => {
    vi.spyOn(browser.tabs, 'sendMessage').mockRejectedValue(new Error('no receiver'));

    const result = await land({
      force: true,
      tabId: 1,
      url: 'https://example.com/next',
    });

    expect(result.ok).toBe(true);
  });
});

describe('points outside the computer tool', () => {
  const mapped = {
    screenshotHeight: 200,
    screenshotWidth: 200,
    viewportHeight: 100,
    viewportWidth: 100,
  };

  it('maps a drop out of screenshot space before the page sees it', async () => {
    await rememberViewport(1, mapped);

    await run('file_upload', {
      coordinate: [40, 60],
      files: [{
        base64: 'AAAA',
        mimeType: 'image/png',
        name: 'a.png',
      }],
      tabId: 1,
    });

    expect(browserFake.sent[0]?.message).toMatchObject({ args: { coordinate: [20, 30] } });
  });

  it('maps a held press the same way', async () => {
    await rememberViewport(1, mapped);

    await run('browser_press_and_hold', {
      coordinate: [40, 60],
      seconds: 1,
      tabId: 1,
      target: 'the button',
    });

    expect(browserFake.sent[0]?.message).toMatchObject({ args: { coordinate: [20, 30] } });
  });

  it('hands each one to the page as the tool that was asked for', async () => {
    const upload = {
      coordinate: [40, 60],
      files: [{
        base64: 'AAAA',
        mimeType: 'image/png',
        name: 'a.png',
      }],
      tabId: 1,
    };

    const press = {
      coordinate: [40, 60],
      seconds: 1,
      tabId: 1,
      target: 'the button',
    };

    await run('file_upload', upload);
    await run('browser_press_and_hold', press);

    const messages = browserFake.sent
      .map((entry) => {
        return entry.message;
      });

    expect(messages).toEqual([
      {
        args: upload,
        kind: 'command',
        tool: 'file_upload',
      },
      {
        args: press,
        kind: 'command',
        tool: 'browser_press_and_hold',
      },
    ]);
  });

  it('leaves a ref-addressed press without a point', async () => {
    await rememberViewport(1, mapped);

    await run('browser_press_and_hold', {
      seconds: 1,
      tabId: 1,
      target: 'ref_1',
    });

    const message = JSON.stringify(browserFake.sent[0]?.message);
    expect(message).not.toContain('coordinate');
  });
});

describe('reload', () => {
  it('reloads the tab and honours bypassCache', async () => {
    const reload = vi.spyOn(browser.tabs, 'reload');
    const result = await load('reload', {
      bypassCache: true,
      tabId: 1,
    });

    expect(result).toMatchObject({ data: { reloaded: 1 } });

    expect(reload).toHaveBeenCalledWith(1, { bypassCache: true });
  });

  it('defaults bypassCache to false', async () => {
    const reload = vi.spyOn(browser.tabs, 'reload');
    const pending = run('reload', { tabId: 1 });
    await whenListening();
    browserFake.fireTabUpdated(1, { status: 'complete' });
    await pending;

    expect(reload).toHaveBeenCalledWith(1, { bypassCache: false });
  });

  it('reports a navigation that never started, and lets go of the load listener', async () => {
    vi.spyOn(browser.tabs, 'reload').mockRejectedValue(new Error('tab is gone'));

    const failure = problemOf(run('reload', { tabId: 1 }));
    await expect(failure).resolves.toBe('SCRIPT_ERROR tab is gone');
    const listeners = browserFake.tabUpdatedListeners();
    expect(listeners).toBe(0);
  });

  it('reports one that failed with something that was never an Error', async () => {
    vi.spyOn(browser.tabs, 'reload').mockRejectedValue('tab is gone');

    const failure = problemOf(run('reload', { tabId: 1 }));
    await expect(failure).resolves.toBe('SCRIPT_ERROR tab is gone');
  });

  it('hears a load that finished before the call that started it returned', async () => {
    vi.spyOn(browser.tabs, 'reload')
      .mockImplementation(() => {
        browserFake.fireTabUpdated(1, { status: 'complete' });
        return Promise.resolve();
      });

    const results = run('reload', { tabId: 1 });
    await expect(results).resolves.toMatchObject({ ok: true });
    const listeners = browserFake.tabUpdatedListeners();
    expect(listeners).toBe(0);
  });

  it('reports TAB_GONE for a tab with no URL', async () => {
    browserFake.tabs = [fakeTab({ url: undefined })];
    const failure = errorOf(run('reload', { tabId: 1 }));
    await expect(failure).resolves.toBe('TAB_GONE');
  });
});

describe('resize_window', () => {
  it('resizes the window holding the tab', async () => {
    const update = vi.spyOn(browser.windows, 'update');

    const result = await run('resize_window', {
      height: 900,
      tabId: 1,
      width: 1400,
    });

    expect(result).toMatchObject({
      data: {
        height: 900,
        width: 1400,
      },
    });

    expect(update).toHaveBeenCalledWith(10, {
      height: 900,
      width: 1400,
    });
  });

  it('reports TAB_GONE for a tab with no window', async () => {
    browserFake.tabs = [fakeTab({
      active: true,
      id: 1,
      url: 'https://example.com/',
      windowId: undefined,
    })];

    const failure = problemOf(run('resize_window', {
      height: 900,
      tabId: 1,
      width: 1400,
    }));
    await expect(failure).resolves.toBe('TAB_GONE Tab has no window.');
  });
});

describe('the tab group', () => {
  it('reports the tabs already in the group', async () => {
    const result = await run('tabs_context_mcp');

    expect(result).toMatchObject({
      data: {
        created: false,
        tabIds: [1],
      },
      ok: true,
    });
  });

  it('opens a tab for an empty group only when asked to', async () => {
    browserFake.session.set('groupTabs', []);

    const looked = await run('tabs_context_mcp');

    expect(looked).toMatchObject({
      data: {
        created: false,
        tabIds: [],
      },
    });

    const opened = await run('tabs_context_mcp', { createIfEmpty: true });
    expect(opened).toMatchObject({ data: { created: true } });
  });

  it('lists url and title for an approved origin', async () => {
    const result = await run('tabs_context_mcp');

    expect(result).toMatchObject({
      data: {
        tabs: [{
          id: 1,
          url: 'https://example.com/page',
        }],
      },
      ok: true,
    });
  });

  it('withholds url and title for an origin that was never approved', async () => {
    browserFake.local.set('originPolicy', {});
    browserFake.granted.clear();

    const result = await run('tabs_context_mcp');

    expect(result).toMatchObject({
      data: {
        tabs: [{
          id: 1,
          withheld: true,
        }],
      },
      ok: true,
    });

    const json = JSON.stringify(result);
    expect(json).not.toContain('example.com');
  });

  it('withholds the title of a tab that shows no address', async () => {
    browserFake.tabs = [fakeTab({
      title: 'Payroll 2026',
      url: undefined,
    })];

    const result = await run('tabs_context_mcp');

    expect(result).toMatchObject({
      data: {
        tabs: [{
          id: 1,
          withheld: true,
        }],
      },
      ok: true,
    });

    const json = JSON.stringify(result);
    expect(json).not.toContain('Payroll');
  });

  it('opens a tab and adds it to the group', async () => {
    const result = await run('tabs_create_mcp');

    expect(result).toMatchObject({
      data: { tabId: 99 },
      ok: true,
    });

    const found = browserFake.session.get('groupTabs');

    expect(found).toContainEqual({
      sessionId: SESSION,
      tabIds: [1, 99],
    });
  });

  it('closes a tab in the group and forgets it', async () => {
    const result = await run('tabs_close_mcp', { tabId: 1 });
    expect(result).toMatchObject({ data: { closed: 1 } });

    const found = browserFake.session.get('groupTabs');
    expect(found).toEqual([]);
  });

  it('refuses to close a tab that is not ours', async () => {
    browserFake.tabs.push(fakeTab({
      active: false,
      id: 5,
      url: 'https://example.com/',
      windowId: 10,
    }));

    const failure = errorOf(run('tabs_close_mcp', { tabId: 5 }));
    await expect(failure).resolves.toBe('NOT_IN_GROUP');
    expect(browserFake.tabs).toHaveLength(2);
  });
});

describe('gif_creator', () => {
  it('runs in the background, where the frames are', async () => {
    const result = await run('gif_creator', {
      action: 'start_recording',
      tabId: 1,
    });

    expect(result).toMatchObject({ ok: true });
    const found = browserFake.session.get('gif:session-1');
    expect(found).toMatchObject({ recording: true });
  });

  it('records a frame after an action while recording', async () => {
    await run('gif_creator', {
      action: 'start_recording',
      tabId: 1,
    });

    await run('computer', {
      action: 'left_click',
      coordinate: [5, 6],
      tabId: 1,
    });

    const found = browserFake.session.get('gif:session-1');
    expect(found).toMatchObject({ frames: [{ label: 'left click' }] });
  });

  it('captions a held press and a navigation by what they were', async () => {
    await run('gif_creator', {
      action: 'start_recording',
      tabId: 1,
    });

    await run('browser_press_and_hold', {
      coordinate: [5, 6],
      seconds: 1,
      tabId: 1,
      target: 'the button',
    });

    await load('navigate', {
      tabId: 1,
      url: 'https://example.com/next',
    });

    const found = browserFake.session.get('gif:session-1');
    expect(found).toMatchObject({ frames: [{ label: 'press and hold' }, { label: 'navigate' }] });
  });

  it('cuts a long caption short', async () => {
    await run('gif_creator', {
      action: 'start_recording',
      tabId: 1,
    });

    const text = 'x'.repeat(60);

    await run('computer', {
      action: 'type',
      tabId: 1,
      text,
    });

    const found = browserFake.session.get('gif:session-1');
    const shown = text.slice(0, 40);
    expect(found).toMatchObject({ frames: [{ label: `type: ${shown}` }] });
  });

  it('records nothing when not recording', async () => {
    await run('computer', {
      action: 'left_click',
      coordinate: [5, 6],
      tabId: 1,
    });

    const found = browserFake.session.get('gif:session-1');
    expect(found).toBeUndefined();
  });
});

describe('the last few refusals', () => {
  it('reports a tab with no URL when asked to photograph it', async () => {
    browserFake.tabs = [fakeTab({ url: undefined })];

    const failure = errorOf(run('computer', {
      action: 'screenshot',
      tabId: 1,
    }));
    await expect(failure).resolves.toBe('TAB_GONE');
  });
});

describe('the last of the branches', () => {
  it('captions a recorded frame with the text that was typed', async () => {
    await run('gif_creator', {
      action: 'start_recording',
      tabId: 1,
    });

    await run('computer', {
      action: 'type',
      tabId: 1,
      text: 'hello world',
    });

    const found = browserFake.session.get('gif:session-1');
    expect(found).toMatchObject({ frames: [{ label: 'type: hello world' }] });
  });

  it('maps a drag that names only where it started', async () => {
    await rememberViewport(1, {
      screenshotHeight: 400,
      screenshotWidth: 600,
      viewportHeight: 800,
      viewportWidth: 1200,
    });

    await run('computer', {
      action: 'left_click_drag',
      start_coordinate: [10, 10],
      tabId: 1,
    });

    expect(browserFake.sent[0]?.message).toMatchObject({ args: { start_coordinate: [20, 20] } });
  });

  it('ignores a load report for a different tab, or one that has only begun', async () => {
    const pending = run('navigate', {
      tabId: 1,
      url: 'https://example.com/next',
    });
    await whenListening();

    browserFake.fireTabUpdated(999, { status: 'complete' });
    browserFake.fireTabUpdated(1, { status: 'loading' });
    const listeners = browserFake.tabUpdatedListeners();
    expect(listeners).toBe(1);

    browserFake.fireTabUpdated(1, { status: 'complete' });
    await expect(pending).resolves.toMatchObject({ ok: true });
  });
});

describe('the coordinate mapping lifetime', () => {
  const map = {
    screenshotHeight: 400,
    screenshotWidth: 600,
    viewportHeight: 800,
    viewportWidth: 1200,
  };

  it('is discarded when the window is resized, since the viewport it described is gone', async () => {
    await rememberViewport(1, map);

    await run('resize_window', {
      height: 900,
      tabId: 1,
      width: 1400,
    });

    const recalled = await recall(1);
    expect(recalled).toBeUndefined();
  });

  it('is discarded when the tab navigates', async () => {
    await rememberViewport(1, map);

    const pending = run('navigate', {
      tabId: 1,
      url: 'https://example.com/next',
    });
    await whenListening();
    browserFake.fireTabUpdated(1, { status: 'complete' });
    await pending;

    const recalled = await recall(1);
    expect(recalled).toBeUndefined();
  });

  it('is discarded when the tab closes', async () => {
    await rememberViewport(1, map);

    await run('tabs_close_mcp', { tabId: 1 });

    const recalled = await recall(1);
    expect(recalled).toBeUndefined();
  });
});
