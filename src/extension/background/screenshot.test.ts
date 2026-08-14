import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import { installBrowserFake, uninstallBrowserFake } from '../../../__mocks__/browserFake';

import { capture } from './screenshot';

import type { CommandFailure } from '@shared';
import type { Controls } from '../../../__mocks__/browserFake';
import type { IdentifiedTab } from './tabs';

let browserFake: Controls;
let drawnAt: number[];
let canvasSize: { height: number; width: number };
let context: { drawImage: ReturnType<typeof vi.fn> }
  | null;

const METRICS = {
  devicePixelRatio: 2,
  scrollHeight: 3000,
  scrollY: 450,
  viewportHeight: 1000,
  viewportWidth: 800,
};

/**
 * `OffscreenCanvas`, `createImageBitmap` and decoding a `data:` URL are worker APIs happy-dom does
 * not implement, so the stitching path can only be driven with them stubbed. Everything else here
 * is the real fake.
 */
const stubWorkerGraphics = (): void => {
  drawnAt = [];
  canvasSize = { height: 0, width: 0 };
  context = {
    drawImage: vi.fn((_bitmap: unknown, _x: number, y: number) => {
      drawnAt.push(y);
    }),
  };

  class FakeOffscreenCanvas {
    constructor(width: number, height: number) {
      canvasSize = { height, width };
    }

    convertToBlob = (): Promise<Blob> => {
      return Promise.resolve(new Blob([new Uint8Array([104, 105])]));
    };

    getContext = (): unknown => {
      return context;
    };
  }

  vi.stubGlobal('OffscreenCanvas', FakeOffscreenCanvas);
  vi.stubGlobal('createImageBitmap', vi.fn(() => {
    return Promise.resolve({ close: vi.fn() });
  }));
  vi.stubGlobal('fetch', vi.fn(() => {
    return Promise.resolve({
      blob: () => {
        return Promise.resolve(new Blob());
      },
    });
  }));
};

/** The page answers a scroll with where it actually landed, which is what the stitcher draws at. */
const scrollsLandWhereAsked = (): void => {
  browserFake.contentReplies.set('browser_scroll', (request: unknown) => {
    return { data: { scrollY: (request as { args: { y: number } }).args.y }, ok: true };
  });
};

const tabOf = (props: Partial<browser.tabs.Tab> = {}): IdentifiedTab => {
  return { active: true, id: 1, url: 'https://example.com/page', windowId: 10, ...props } as IdentifiedTab;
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

const scrollTargets = (): number[] => {
  return browserFake.sent
    .filter((entry) => {
      return (entry.message as { tool: string }).tool === 'browser_scroll';
    })
    .map((entry) => {
      return (entry.message as { args: { y: number } }).args.y;
    });
};

beforeEach(() => {
  browserFake = installBrowserFake();
  browserFake.granted.add('https://example.com/*');
  browserFake.local.set('originPolicy', { 'https://example.com': 'allow' });
  browserFake.contentReplies.set('browser_page_info', { data: { metrics: METRICS }, ok: true });
  scrollsLandWhereAsked();
  stubWorkerGraphics();
});

afterEach(() => {
  uninstallBrowserFake();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('viewport capture', () => {
  it('captures the visible tab', async () => {
    await expect(capture(tabOf(), false)).resolves.toEqual({ dataUrl: 'data:image/png;base64,AAAA' });
    expect(browser.tabs.captureVisibleTab).toHaveBeenCalledWith(10, { format: 'png' });
  });

  it('refuses a tab with no window, since captureVisibleTab is addressed by window', async () => {
    await expect(codeOf(capture(tabOf({ windowId: undefined }), false))).resolves.toBe('TAB_GONE');
  });

  it('foregrounds a background tab and puts the previous one back', async () => {
    browserFake.tabs = [
      { active: true, id: 1, url: 'https://example.com/a', windowId: 10 } as browser.tabs.Tab,
      { active: false, id: 2, url: 'https://example.com/b', windowId: 10 } as browser.tabs.Tab,
    ];

    await capture(tabOf({ active: false, id: 2 }), false);

    expect(vi.mocked(browser.tabs.update).mock.calls).toEqual([[2, { active: true }], [1, { active: true }]]);
  });

  it('looks for the tab to restore in the target window, not the last focused one', async () => {
    // The active tab of another window is none of this capture's business.
    browserFake.tabs = [
      { active: true, id: 1, url: 'https://example.com/a', windowId: 20 } as browser.tabs.Tab,
      { active: false, id: 2, url: 'https://example.com/b', windowId: 10 } as browser.tabs.Tab,
    ];

    await capture(tabOf({ active: false, id: 2 }), false);

    expect(vi.mocked(browser.tabs.update).mock.calls).toEqual([[2, { active: true }]]);
  });

  it('leaves focus alone when the target is already the active tab', async () => {
    await capture(tabOf(), false);

    expect(browser.tabs.update).not.toHaveBeenCalled();
  });

  it('restores the previous tab even when the capture fails', async () => {
    browserFake.tabs = [
      { active: true, id: 1, url: 'https://example.com/a', windowId: 10 } as browser.tabs.Tab,
      { active: false, id: 2, url: 'https://example.com/b', windowId: 10 } as browser.tabs.Tab,
    ];
    vi.mocked(browser.tabs.captureVisibleTab).mockRejectedValueOnce(new Error('no permission'));

    await expect(capture(tabOf({ active: false, id: 2 }), false)).rejects.toThrow('no permission');
    expect(vi.mocked(browser.tabs.update).mock.calls.at(-1)).toEqual([1, { active: true }]);
  });
});

describe('full-page stitching', () => {
  it('scrolls the page in viewport-sized strips and draws each where the page landed', async () => {
    const shot = await capture(tabOf(), true);

    expect(scrollTargets().slice(0, 3)).toEqual([0, 1000, 2000]);
    expect(drawnAt).toEqual([0, 2000, 4000]);
    expect(canvasSize).toEqual({ height: 6000, width: 1600 });
    expect(shot).toEqual({ dataUrl: 'data:image/png;base64,aGk=' });
  });

  it('draws where the page actually reached, not where it was asked to go', async () => {
    // The browser clamps the last scroll; drawing at the requested offset duplicates a band.
    browserFake.contentReplies.set('browser_scroll', (request: unknown) => {
      const asked = (request as { args: { y: number } }).args.y;
      return { data: { scrollY: Math.min(asked, 1500) }, ok: true };
    });

    await capture(tabOf(), true);

    expect(drawnAt).toEqual([0, 2000, 3000]);
  });

  it('falls back to the requested offset when the page reports no position', async () => {
    browserFake.contentReplies.set('browser_scroll', { data: {}, ok: true });

    await capture(tabOf(), true);

    expect(drawnAt).toEqual([0, 2000, 4000]);
  });

  it('puts the scroll position back where it found it', async () => {
    await capture(tabOf(), true);

    expect(scrollTargets().at(-1)).toBe(METRICS.scrollY);
  });

  it('puts the scroll position back even when a strip capture fails', async () => {
    vi.mocked(browser.tabs.captureVisibleTab).mockRejectedValueOnce(new Error('capture failed'));

    await expect(capture(tabOf(), true)).rejects.toThrow('capture failed');
    expect(scrollTargets().at(-1)).toBe(METRICS.scrollY);
  });

  it('does not mask the real failure when restoring the scroll fails too', async () => {
    vi.mocked(browser.tabs.captureVisibleTab).mockRejectedValueOnce(new Error('capture failed'));
    browserFake.contentReplies.set('browser_scroll', (request: unknown) => {
      const asked = (request as { args: { y: number } }).args.y;
      if (asked === METRICS.scrollY) {
        return { error: { code: 'SCRIPT_ERROR', message: 'page gone' }, ok: false };
      }
      return { data: { scrollY: asked }, ok: true };
    });

    await expect(capture(tabOf(), true)).rejects.toThrow('capture failed');
  });

  it('takes a single capture when the page fits in one viewport', async () => {
    browserFake.contentReplies.set('browser_page_info', {
      data: { metrics: { ...METRICS, scrollHeight: 900 } },
      ok: true,
    });

    await expect(capture(tabOf(), true)).resolves.toEqual({ dataUrl: 'data:image/png;base64,AAAA' });
    expect(context?.drawImage).not.toHaveBeenCalled();
  });

  it('stops at twenty strips and says so, rather than capturing an infinite scroller forever', async () => {
    browserFake.contentReplies.set('browser_page_info', {
      data: { metrics: { ...METRICS, scrollHeight: 1_000_000 } },
      ok: true,
    });

    const shot = await capture(tabOf(), true);

    expect(drawnAt).toHaveLength(20);
    expect(shot).toEqual({ dataUrl: 'data:image/png;base64,aGk=', truncated: true });
  });

  it('fails clearly when the page does not report scroll metrics', async () => {
    browserFake.contentReplies.set('browser_page_info', { data: {}, ok: true });

    await expect(codeOf(capture(tabOf(), true))).resolves.toBe('SCRIPT_ERROR');
  });

  it.each([
    ['height', { viewportHeight: 0 }],
    ['width', { viewportWidth: 0 }],
  ])('fails clearly on a zero viewport %s, which would ask for infinite strips', async (_label, override) => {
    browserFake.contentReplies.set('browser_page_info', {
      data: { metrics: { ...METRICS, ...override } },
      ok: true,
    });

    await expect(codeOf(capture(tabOf(), true))).resolves.toBe('SCRIPT_ERROR');
  });

  it('fails clearly when no 2d context is available', async () => {
    context = null;

    await expect(codeOf(capture(tabOf(), true))).resolves.toBe('SCRIPT_ERROR');
  });
});
