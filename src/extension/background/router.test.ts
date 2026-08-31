import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import {
  fakeTab,
  installBrowserFake,
  uninstallBrowserFake,
} from '@mocks/index';

import type { JsonValue, Result } from '@lib/protocol';
import type { Controls } from '@mocks/index';

const captured = vi.fn();

vi.mock('./screenshot', async (original) => {
  return {
    ...await original<typeof import('./screenshot')>(),
    capture: captured,
  };
});

const { dispatch } = await import('./router');
const { recall, rememberViewport } = await import('./screenshot');

let browserFake: Controls;

const SESSION = 'session-1';

const run = (tool: string, args: JsonValue = {}): Promise<Result> => {
  return dispatch({
    args,
    id: 'c1',
    sessionId: SESSION,
    tool,
  });
};

// `null`, not `undefined`: the wire is JSON, so an absent argument object arrives as null.
const runBare = (tool: string): Promise<Result> => {
  return dispatch({
    args: null,
    id: 'c1',
    sessionId: SESSION,
    tool,
  });
};

const errorOf = async (result: Promise<Result>): Promise<string> => {
  const settled = await result;
  return settled.ok ? 'no error' : settled.error.code;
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
    await expect(errorOf(run('teleport'))).resolves.toBe('INVALID_ARGS');
  });

  it('refuses args that do not match the schema', async () => {
    await expect(errorOf(run('read_page', {
      depth: 'deep',
      tabId: 1,
    }))).resolves.toBe('INVALID_ARGS');
  });

  it('treats absent args as an empty object', async () => {
    await expect(errorOf(runBare('tabs_context_mcp'))).resolves.toBe('no error');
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
    expect(browserFake.sent[0]?.message).toMatchObject({ tool: 'read_page' });
  });

  it('turns an unexpected throw into SCRIPT_ERROR rather than dropping the command', async () => {
    vi.spyOn(browser.storage.session, 'get').mockRejectedValueOnce(new Error('boom'));

    await expect(errorOf(run('tabs_context_mcp'))).resolves.toBe('SCRIPT_ERROR');
  });

  it('stringifies a thrown non-Error', async () => {
    // Rejected, not thrown, and deliberately not an Error: this proves the router stringifies whatever it catches,
    // and a rejected promise is how an async storage call actually fails.
    vi.spyOn(browser.storage.session, 'get').mockRejectedValueOnce('a bare string');

    const result = await run('tabs_context_mcp');
    expect(result.ok ? '' : result.error.message).toBe('a bare string');
  });
});

describe('the two gates', () => {
  it('refuses a tab outside this session\'s group', async () => {
    inGroup(999);
    await expect(errorOf(run('read_page', { tabId: 1 }))).resolves.toBe('NOT_IN_GROUP');
  });

  it('refuses a tab whose origin was never approved', async () => {
    browserFake.local.set('originPolicy', {});
    browserFake.granted.clear();

    await expect(errorOf(run('read_page', { tabId: 1 }))).resolves.toBe('PERMISSION_REQUIRED');
  });

  it('refuses navigation to an unapproved destination even from an approved page', async () => {
    await expect(errorOf(run('navigate', {
      tabId: 1,
      url: 'https://elsewhere.test/',
    })))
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
    await expect(errorOf(run('computer', {
      action: 'zoom',
      tabId: 1,
    }))).resolves.toBe('INVALID_ARGS');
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
      region: [10, 10, 50, 50],
      tabId: 1,
    });
    expect(captured.mock.calls[0]?.[2]).toMatchObject({ region: [20, 20, 100, 100] });
  });

  it('leaves a zoom region alone when there is no mapping to apply', async () => {
    await run('computer', {
      action: 'zoom',
      region: [1, 2, 3, 4],
      tabId: 1,
    });
    expect(captured.mock.calls[0]?.[2]).toMatchObject({ region: [1, 2, 3, 4] });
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
    expect(browserFake.tabUpdatedListeners()).toBe(0);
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
    await expect(errorOf(run('navigate', { url: 'back' }))).resolves.toBe('INVALID_ARGS');
  });

  it('gives up waiting rather than hanging on a page that never finishes', async () => {
    vi.useFakeTimers();
    const pending = run('navigate', {
      tabId: 1,
      url: 'https://example.com/slow',
    });
    await vi.advanceTimersByTimeAsync(21_000);

    await expect(pending).resolves.toMatchObject({ ok: true });
    vi.useRealTimers();
  });
});

describe('reload', () => {
  it('reloads the tab and honours bypassCache', async () => {
    const reload = vi.spyOn(browser.tabs, 'reload');
    const pending = run('reload', {
      bypassCache: true,
      tabId: 1,
    });
    await whenListening();
    browserFake.fireTabUpdated(1, { status: 'complete' });
    await pending;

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

    await expect(errorOf(run('reload', { tabId: 1 }))).resolves.toBe('SCRIPT_ERROR');
    expect(browserFake.tabUpdatedListeners()).toBe(0);
  });

  it('reports one that failed with something that was never an Error', async () => {
    vi.spyOn(browser.tabs, 'reload').mockRejectedValue('tab is gone');

    await expect(errorOf(run('reload', { tabId: 1 }))).resolves.toBe('SCRIPT_ERROR');
  });

  it('hears a load that finished before the call that started it returned', async () => {
    vi.spyOn(browser.tabs, 'reload').mockImplementation(() => {
      browserFake.fireTabUpdated(1, { status: 'complete' });
      return Promise.resolve();
    });

    await expect(run('reload', { tabId: 1 })).resolves.toMatchObject({ ok: true });
    expect(browserFake.tabUpdatedListeners()).toBe(0);
  });

  it('reports TAB_GONE for a tab with no URL', async () => {
    browserFake.tabs = [fakeTab({ url: undefined })];
    await expect(errorOf(run('reload', { tabId: 1 }))).resolves.toBe('TAB_GONE');
  });
});

describe('resize_window', () => {
  it('resizes the window holding the tab', async () => {
    const update = vi.spyOn(browser.windows, 'update');
    await run('resize_window', {
      height: 900,
      tabId: 1,
      width: 1400,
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
    await expect(errorOf(run('resize_window', {
      height: 900,
      tabId: 1,
      width: 1400,
    }))).resolves.toBe('TAB_GONE');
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
    expect(JSON.stringify(result)).not.toContain('example.com');
  });

  it('opens a tab and adds it to the group', async () => {
    const result = await run('tabs_create_mcp');

    expect(result).toMatchObject({
      data: { tabId: 99 },
      ok: true,
    });
    expect(browserFake.session.get('groupTabs')).toContainEqual({
      sessionId: SESSION,
      tabIds: [1, 99],
    });
  });

  it('closes a tab in the group and forgets it', async () => {
    await run('tabs_close_mcp', { tabId: 1 });

    expect(browserFake.session.get('groupTabs')).toEqual([]);
  });

  it('refuses to close a tab that is not ours', async () => {
    browserFake.tabs.push(fakeTab({
      active: false,
      id: 5,
      url: 'https://example.com/',
      windowId: 10,
    }));

    await expect(errorOf(run('tabs_close_mcp', { tabId: 5 }))).resolves.toBe('NOT_IN_GROUP');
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
    expect(browserFake.session.get('gifSession')).toMatchObject({ recording: true });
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

    expect(browserFake.session.get('gifSession')).toMatchObject({ frames: [{ label: 'left click' }] });
  });

  it('records nothing when not recording', async () => {
    await run('computer', {
      action: 'left_click',
      coordinate: [5, 6],
      tabId: 1,
    });
    expect(browserFake.session.get('gifSession')).toBeUndefined();
  });
});

describe('the last few refusals', () => {
  it('reports a tab with no URL when asked to photograph it', async () => {
    browserFake.tabs = [fakeTab({ url: undefined })];
    await expect(errorOf(run('computer', {
      action: 'screenshot',
      tabId: 1,
    }))).resolves.toBe('TAB_GONE');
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

    expect(browserFake.session.get('gifSession')).toMatchObject({ frames: [{ label: 'type: hello world' }] });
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

  it('ignores a load report for a different tab', async () => {
    const pending = run('navigate', {
      tabId: 1,
      url: 'https://example.com/next',
    });
    await whenListening();

    browserFake.fireTabUpdated(999, { status: 'complete' });
    expect(browserFake.tabUpdatedListeners()).toBe(1);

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

    expect(await recall(1)).toBeUndefined();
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

    expect(await recall(1)).toBeUndefined();
  });

  it('is discarded when the tab closes', async () => {
    await rememberViewport(1, map);

    await run('tabs_close_mcp', { tabId: 1 });

    expect(await recall(1)).toBeUndefined();
  });
});
