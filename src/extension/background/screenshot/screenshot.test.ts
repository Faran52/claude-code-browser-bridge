import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import { CommandFailure, type ContentResponse } from '@lib/protocol';

import {
  type Controls,
  fakeTab,
  installBrowserFake,
  uninstallBrowserFake,
} from '@mocks/index';

import { capture } from './screenshot';
import { recall } from './viewportMap';

import type { IdentifiedTab } from '../tabs';

interface FakeContext2D {
  drawImage: (bitmap: ImageBitmap, x: number, y: number, width: number, height: number) => void;
}

interface Drawn {
  height: number;
  width: number;
  x: number;
  y: number;
}

interface CanvasSize {
  height: number;
  width: number;
}

interface BlobOptions {
  quality?: number;
  type?: string;
}

let browserFake: Controls;

const SESSION = 'session-1';

let drawn: Drawn[];

let canvasSize: CanvasSize;
let qualities: (number | undefined)[];
let blobBytes: number;
let blobTypes: (string | undefined)[];
let closed: number;
let fetched: string[];

const MAX_ENCODES = 50;

const METRICS = {
  devicePixelRatio: 2,
  scrollHeight: 3000,
  scrollY: 450,
  viewportHeight: 1000,
  viewportWidth: 800,
};

const stubWorkerGraphics = (): void => {
  drawn = [];

  canvasSize = {
    height: 0,
    width: 0,
  };

  qualities = [];
  blobBytes = 10;
  blobTypes = [];
  closed = 0;
  fetched = [];

  class FakeOffscreenCanvas {
    constructor(width: number, height: number) {
      canvasSize = {
        height,
        width,
      };
    }

    convertToBlob = (options?: BlobOptions): Promise<Blob> => {
      qualities.push(options?.quality);
      blobTypes.push(options?.type);

      if (qualities.length > MAX_ENCODES) {
        throw new Error('The encoder never settled on a quality.');
      }

      const blob = new Blob([new Uint8Array(blobBytes)]);
      return Promise.resolve(blob);
    };

    getContext = (kind: string): FakeContext2D | null => {
      if (kind !== '2d') {
        return null;
      }

      const result: FakeContext2D | null = {
        drawImage: vi.fn((
          _bitmap: ImageBitmap,
          x: number,
          y: number,
          width: number,
          height: number,
        ) => {
          drawn.push({
            height,
            width,
            x,
            y,
          });
        }),
      };
      return result;
    };
  }

  vi.stubGlobal('OffscreenCanvas', FakeOffscreenCanvas);

  vi.stubGlobal('createImageBitmap', vi.fn(() => {
    return Promise.resolve({
      close: () => {
        closed += 1;
      },
      height: METRICS.viewportHeight * METRICS.devicePixelRatio,
      width: METRICS.viewportWidth * METRICS.devicePixelRatio,
    });
  }));

  vi.stubGlobal('fetch', vi.fn((url: string) => {
    fetched.push(url);

    return Promise.resolve({
      blob: () => {
        const blob = new Blob();
        return Promise.resolve(blob);
      },
    });
  }));
};

const tabOf = (props: Partial<browser.tabs.Tab> = {}): IdentifiedTab => {
  const identifiedTab: IdentifiedTab = {
    ...fakeTab({
      url: 'https://example.com/page',
      windowId: 10,
      ...props,
    }),
    id: 1,
  };
  return identifiedTab;
};

const problemOf = async <T>(run: Promise<T>): Promise<string> => {
  try {
    await run;
  }
  catch (error) {
    return error instanceof CommandFailure ? `${error.code} ${error.message}` : String(error);
  }

  return 'nothing thrown';
};

beforeEach(() => {
  browserFake = installBrowserFake();
  browserFake.granted.add('<all_urls>');

  browserFake.session.set('groupTabs', [{
    sessionId: SESSION,
    tabIds: [1],
  }]);

  browserFake.granted.add('https://example.com/*');
  browserFake.local.set('originPolicy', { 'https://example.com': 'allow' });
  browserFake.captureResult = 'data:image/png;base64,aGk=';

  browserFake.contentReplies.set('page_info', {
    data: { metrics: METRICS },
    ok: true,
  });

  stubWorkerGraphics();
});

afterEach(() => {
  uninstallBrowserFake();
  vi.unstubAllGlobals();
});

describe('capture', () => {
  it('returns a text part and an image part', async () => {
    const parts = await capture(SESSION, tabOf());

    const items = parts
      .map((part) => {
        return part.kind;
      });
    expect(items).toEqual(['text', 'image']);
    expect(fetched).toEqual(['data:image/png;base64,aGk=']);
    expect(closed).toBe(1);
  });

  it('says only the size when the picture is whole', async () => {
    const [text] = await capture(SESSION, tabOf());

    expect(text).toEqual({
      kind: 'text',
      text: `Screenshot ${String(canvasSize.width)}x${String(canvasSize.height)}`,
    });
  });

  it('asks the page itself for its measurements', async () => {
    await capture(SESSION, tabOf());

    expect(browserFake.sent[0]).toEqual({
      message: {
        args: { tabId: 1 },
        kind: 'command',
        tool: 'page_info',
      },
      tabId: 1,
    });
  });

  it('leaves the tabs alone when the one it wants is already in front', async () => {
    browserFake.tabs = [
      fakeTab({
        active: true,
        id: 1,
        url: 'https://example.com/page',
        windowId: 10,
      }),
    ];

    const update = vi.spyOn(browser.tabs, 'update');

    await capture(SESSION, tabOf({ active: true }));

    expect(update).not.toHaveBeenCalled();
  });

  it('has nothing to go back to when the window showed no tab', async () => {
    vi.spyOn(browser.tabs, 'query').mockResolvedValueOnce([]);
    const update = vi.spyOn(browser.tabs, 'update');

    await capture(SESSION, tabOf({ active: true }));

    expect(update).not.toHaveBeenCalled();
  });

  it('encodes as jpeg, which is what a photograph of a page should be', async () => {
    const nextCapture = await capture(SESSION, tabOf());
    expect(nextCapture).toMatchObject([{ kind: 'text' }, { mimeType: 'image/jpeg' }]);
  });

  it('shrinks the device-pixel capture to fit the budget', async () => {
    await capture(SESSION, tabOf());

    expect(canvasSize.width).toBeLessThan(1600);
    expect(canvasSize.height).toBeLessThan(2000);
  });

  it('asks for the ratio the page reported, rather than whatever the window would default to', async () => {
    const shot = vi.spyOn(browser.tabs, 'captureVisibleTab');

    await capture(SESSION, tabOf());

    expect(shot).toHaveBeenCalledWith(10, {
      format: 'png',
      scale: METRICS.devicePixelRatio,
    });
  });

  it('records the mapping from the picture back to the page', async () => {
    await capture(SESSION, tabOf());
    const map = await recall(1);

    expect(map).toMatchObject({
      viewportHeight: 1000,
      viewportWidth: 800,
    });

    expect(map?.screenshotWidth).toBe(canvasSize.width);
    expect(map?.screenshotHeight).toBe(canvasSize.height);
  });

  it('shrinks the picture on request and keeps clicks in the full-size frame', async () => {
    await capture(SESSION, tabOf());
    const full = { ...canvasSize };
    const fullMap = await recall(1);

    const parts = await capture(SESSION, tabOf(), { scale: 0.5 });
    const shrunkMap = await recall(1);

    expect(canvasSize).toEqual({
      height: Math.round(full.height / 2),
      width: Math.round(full.width / 2),
    });

    expect(shrunkMap).toEqual(fullMap);

    const size = `${String(canvasSize.width)}x${String(canvasSize.height)}`;
    const frame = `${String(full.width)}x${String(full.height)}`;

    expect(parts[0]).toEqual({
      kind: 'text',
      text: `Screenshot ${size}, shrunk: coordinates use the full ${frame} frame`,
    });
  });

  it('steps the quality down until the bytes fit', async () => {
    blobBytes = 1_048_576;
    await capture(SESSION, tabOf());

    expect(qualities).toEqual([
      0.75,
      0.7,
      0.65,
      0.6,
      0.55,
      0.5,
      0.45,
      0.4,
      0.35,
      0.3,
      0.25,
      0.2,
      0.15,
      0.1,
    ]);

    const types = new Set(blobTypes);
    expect([...types]).toEqual(['image/jpeg']);
  });

  it('keeps the first quality for a picture that only just fits', async () => {
    blobBytes = 1_048_575;
    await capture(SESSION, tabOf());
    expect(qualities).toEqual([0.75]);
  });

  it('hides the automation overlay across the capture and puts it back', async () => {
    await capture(SESSION, tabOf());
    const visibility = browserFake.sent
      .flatMap((entry) => {
        const value = 'visible' in entry.message.args ? [entry.message.args.visible] : [];
        return value;
      });

    expect(visibility).toEqual([false, true]);
  });

  it('puts the overlay back even when the capture failed', async () => {
    vi.stubGlobal('createImageBitmap', vi.fn(() => {
      const error = new Error('decode failed');
      return Promise.reject(error);
    }));

    const nextCapture = capture(SESSION, tabOf());
    await expect(nextCapture).rejects.toThrow();
    const restored = browserFake.sent
      .filter((entry) => {
        return 'visible' in entry.message.args && entry.message.args.visible;
      });
    expect(restored).toHaveLength(1);
  });

  it('carries on when the page cannot answer the overlay command', async () => {
    browserFake.contentReplies.set('indicator', {
      error: {
        code: 'SCRIPT_ERROR',
        message: 'no',
      },
      ok: false,
    });

    const nextCapture = capture(SESSION, tabOf());
    await expect(nextCapture).resolves.toMatchObject([{ kind: 'text' }, { kind: 'image' }]);
  });

  it('focuses the tab it is photographing, then restores the one that was active', async () => {
    browserFake.tabs = [
      fakeTab({
        active: true,
        id: 4,
        url: 'https://example.com/elsewhere',
        windowId: 99,
      }),
      fakeTab({
        active: false,
        id: 3,
        url: 'https://example.com/behind',
        windowId: 10,
      }),
      fakeTab({
        active: true,
        id: 2,
        url: 'https://example.com/other',
        windowId: 10,
      }),
      fakeTab({
        active: false,
        id: 1,
        url: 'https://example.com/page',
        windowId: 10,
      }),
    ];

    const update = vi.spyOn(browser.tabs, 'update');

    await capture(SESSION, tabOf({ active: false }));

    expect(update).toHaveBeenNthCalledWith(1, 1, { active: true });
    expect(update).toHaveBeenLastCalledWith(2, { active: true });
  });

  it.each([
    { active: false },
    { windowId: undefined },
  ])('takes no picture when the tab is no longer in front, as with %j', async (moved) => {
    const shutter = vi.spyOn(browser.tabs, 'captureVisibleTab');

    vi.spyOn(browser.tabs, 'get').mockResolvedValue(tabOf({
      active: true,
      ...moved,
    }));

    const tab = tabOf();
    const problem = problemOf(capture(SESSION, tab));

    await expect(problem).resolves.toBe(
      'TAB_GONE Another tab was brought to the front during the screenshot. Try again.',
    );

    expect(shutter).not.toHaveBeenCalled();
  });

  it('reports a tab with no window rather than guessing one', async () => {
    const tab = tabOf({ windowId: undefined });
    const problem = problemOf(capture(SESSION, tab));
    await expect(problem).resolves.toBe('TAB_GONE Tab has no window.');
  });

  it('reports a page that measures no viewport', async () => {
    browserFake.contentReplies.set('page_info', {
      data: {
        metrics: {
          ...METRICS,
          viewportWidth: 0,
        },
      },
      ok: true,
    });

    const tab = tabOf();
    const problem = problemOf(capture(SESSION, tab));
    await expect(problem).resolves.toBe('SCRIPT_ERROR Page reported no usable viewport to capture.');
  });

  it('reports a page that reports no metrics at all', async () => {
    browserFake.contentReplies.set('page_info', {
      data: {},
      ok: true,
    });

    const tab = tabOf();
    const problem = problemOf(capture(SESSION, tab));
    await expect(problem).resolves.toBe('SCRIPT_ERROR Page reported no usable viewport to capture.');
  });

  it('reports a page that leaves out any one measurement', async () => {
    const fields = [
      'devicePixelRatio',
      'scrollHeight',
      'scrollY',
      'viewportHeight',
      'viewportWidth',
    ];

    for (const field of fields) {
      browserFake.contentReplies.set('page_info', {
        data: {
          metrics: {
            ...METRICS,
            [field]: null,
          },
        },
        ok: true,
      });

      const tab = tabOf();
      const problem = problemOf(capture(SESSION, tab));
      await expect(problem).resolves.toBe('SCRIPT_ERROR Page reported no usable viewport to capture.');
    }
  });

  it('reports measurements that are not measurements', async () => {
    const answers = [null, 'tall'];

    for (const metrics of answers) {
      browserFake.contentReplies.set('page_info', {
        data: { metrics },
        ok: true,
      });

      const tab = tabOf();
      const problem = problemOf(capture(SESSION, tab));
      await expect(problem).resolves.toBe('SCRIPT_ERROR Page reported no usable viewport to capture.');
    }
  });

  it('reports a page with no height to show', async () => {
    browserFake.contentReplies.set('page_info', {
      data: {
        metrics: {
          ...METRICS,
          viewportHeight: 0,
        },
      },
      ok: true,
    });

    const tab = tabOf();
    const problem = problemOf(capture(SESSION, tab));
    await expect(problem).resolves.toBe('SCRIPT_ERROR Page reported no usable viewport to capture.');
  });

  it('reports a page that answers with something other than an object', async () => {
    browserFake.contentReplies.set('page_info', {
      data: 'nothing measurable',
      ok: true,
    });

    const tab = tabOf();
    const problem = problemOf(capture(SESSION, tab));
    await expect(problem).resolves.toBe('SCRIPT_ERROR Page reported no usable viewport to capture.');
  });

  it('reports a canvas it cannot draw on', async () => {
    class NoContext {
      convertToBlob = (): Promise<Blob> => {
        const blob = new Blob();
        return Promise.resolve(blob);
      };

      getContext = (): FakeContext2D | null => {
        return null;
      };
    }
    vi.stubGlobal('OffscreenCanvas', NoContext);

    const tab = tabOf();
    const problem = problemOf(capture(SESSION, tab));
    await expect(problem).resolves.toBe('SCRIPT_ERROR Could not get a 2d context to encode the screenshot.');
    expect(closed).toBe(1);
  });
});

describe('a region', () => {
  it('crops in device pixels from a region given in css pixels', async () => {
    await capture(SESSION, tabOf(), { region: [
      100,
      50,
      300,
      250,
    ] });

    expect(drawn[0]).toMatchObject({
      height: 400,
      width: 400,
      x: 200,
      y: 100,
    });
  });

  it('holds a region that runs off the edge inside the picture, rather than drawing black past it', async () => {
    await capture(SESSION, tabOf(), { region: [
      -50,
      -50,
      100_000,
      100_000,
    ] });

    const bitmapWidth = METRICS.viewportWidth * METRICS.devicePixelRatio;
    const bitmapHeight = METRICS.viewportHeight * METRICS.devicePixelRatio;

    expect(drawn[0]).toMatchObject({
      height: bitmapHeight,
      width: bitmapWidth,
      x: 0,
      y: 0,
    });
  });

  it('cuts off only the part of a region that hangs over the far edge', async () => {
    await capture(SESSION, tabOf(), { region: [
      700,
      900,
      900,
      1100,
    ] });

    expect(drawn[0]).toMatchObject({
      height: 200,
      width: 200,
      x: 1400,
      y: 1800,
    });
  });

  it('runs to the far edge from a region that names only its corner', async () => {
    await capture(SESSION, tabOf(), { region: [100, 50] });

    expect(drawn[0]).toMatchObject({
      height: 1900,
      width: 1400,
      x: 200,
      y: 100,
    });
  });

  it('says nothing about a clickable frame for a shrunk crop, which has none', async () => {
    const [text] = await capture(SESSION, tabOf(), {
      region: [
        0,
        0,
        100,
        100,
      ],
      scale: 0.5,
    });

    expect(text).toEqual({
      kind: 'text',
      text: 'Screenshot 100x100',
    });
  });

  it('does not record a mapping, since a crop is not what a click is measured against', async () => {
    await capture(SESSION, tabOf(), { region: [
      0,
      0,
      100,
      100,
    ] });

    const recalled = await recall(1);
    expect(recalled).toBeUndefined();
  });

  it('refuses a region with no area', async () => {
    const tab = tabOf();
    const problem = problemOf(capture(SESSION, tab, { region: [
      10,
      10,
      10,
      40,
    ] }));
    await expect(problem).resolves.toBe('INVALID_ARGS Region has no area.');

    const flat = problemOf(capture(SESSION, tab, { region: [
      10,
      10,
      40,
      10,
    ] }));
    await expect(flat).resolves.toBe('INVALID_ARGS Region has no area.');
    expect(closed).toBe(2);
  });
});

describe('a full page', () => {
  beforeEach(() => {
    browserFake.contentReplies
      .set('scroll_page', (request) => {
        const result: ContentResponse = {
          data: { scrollY: 'y' in request.args ? request.args.y : 0 },
          ok: true,
        };
        return result;
      });
  });

  it('stitches several strips into one tall canvas', async () => {
    await capture(SESSION, tabOf(), { fullPage: true });

    expect(browserFake.sent
      .filter((entry) => {
        return entry.message.tool === 'scroll_page';
      }).length).toBeGreaterThan(1);
  });

  it('draws each strip where the page landed, in device pixels, and lets go of it', async () => {
    browserFake.contentReplies
      .set('scroll_page', (request) => {
        const asked = 'y' in request.args ? request.args.y : 0;
        const furthest = 1900;

        const result: ContentResponse = {
          data: { scrollY: Math.min(asked, furthest) },
          ok: true,
        };
        return result;
      });

    await capture(SESSION, tabOf(), { fullPage: true });

    const tops = drawn
      .map((strip) => {
        return strip.y;
      });

    expect(tops).toEqual([
      0,
      2000,
      3800,
      0,
    ]);

    expect(closed).toBe(4);
    expect(blobTypes).toEqual(['image/png', 'image/jpeg']);
    const stitched = fetched.at(-1);
    expect(stitched).toBe('data:image/png;base64,AAAAAAAAAAAAAA==');
  });

  it('asks the page to scroll to each strip', async () => {
    await capture(SESSION, tabOf(), { fullPage: true });

    const scrolls = browserFake.sent
      .filter((entry) => {
        return entry.message.tool === 'scroll_page';
      });

    expect(scrolls[1]).toEqual({
      message: {
        args: {
          tabId: 1,
          y: 1000,
        },
        kind: 'command',
        tool: 'scroll_page',
      },
      tabId: 1,
    });
  });

  it('puts the page back where it found it', async () => {
    await capture(SESSION, tabOf(), { fullPage: true });

    const scrolls = browserFake.sent
      .filter((entry) => {
        return entry.message.tool === 'scroll_page';
      })
      .flatMap((entry) => {
        const value = 'y' in entry.message.args ? [entry.message.args.y] : [];
        return value;
      });

    const mouseInit = scrolls.at(-1);
    expect(mouseInit).toBe(METRICS.scrollY);
  });

  it('does not record a mapping for a stitched page', async () => {
    await capture(SESSION, tabOf(), { fullPage: true });
    const recalled = await recall(1);
    expect(recalled).toBeUndefined();
  });

  it('takes a single capture when the page fits in one screen', async () => {
    browserFake.contentReplies.set('page_info', {
      data: {
        metrics: {
          ...METRICS,
          scrollHeight: 900,
          scrollY: 0,
        },
      },
      ok: true,
    });

    await capture(SESSION, tabOf(), { fullPage: true });

    const matches = browserFake.sent
      .filter((entry) => {
        return entry.message.tool === 'scroll_page';
      });
    expect(matches).toHaveLength(0);
  });

  it('carries on when restoring the scroll position fails', async () => {
    let calls = 0;

    browserFake.contentReplies
      .set('scroll_page', () => {
        calls += 1;

        if (calls > 3) {
          const result: ContentResponse = {
            error: {
              code: 'SCRIPT_ERROR',
              message: 'gone',
            },
            ok: false,
          };
          return result;
        }

        const outcome: ContentResponse = {
          data: { scrollY: 0 },
          ok: true,
        };
        return outcome;
      });

    const nextCapture = capture(SESSION, tabOf(), { fullPage: true });

    await expect(nextCapture)
      .resolves.toMatchObject([{ kind: 'text' }, { kind: 'image' }]);
  });

  it('falls back to the requested offset when the page does not say where it landed', async () => {
    browserFake.contentReplies.set('scroll_page', {
      data: {},
      ok: true,
    });

    const nextCapture = capture(SESSION, tabOf(), { fullPage: true });

    await expect(nextCapture)
      .resolves.toMatchObject([{ kind: 'text' }, { kind: 'image' }]);

    const tops = drawn
      .map((strip) => {
        return strip.y;
      });

    expect(tops).toEqual([
      0,
      2000,
      4000,
      0,
    ]);
  });
});

describe('a canvas the stitcher cannot draw on', () => {
  it('is reported rather than producing a blank picture', async () => {
    browserFake.contentReplies.set('scroll_page', {
      data: { scrollY: 0 },
      ok: true,
    });

    vi.stubGlobal('OffscreenCanvas', class {
      convertToBlob = (): Promise<Blob> => {
        const blob = new Blob();
        return Promise.resolve(blob);
      };

      getContext = (): FakeContext2D | null => {
        return null;
      };
    });

    const tab = tabOf();
    const problem = problemOf(capture(SESSION, tab, { fullPage: true }));
    await expect(problem).resolves.toBe('SCRIPT_ERROR Could not get a 2d context to stitch the screenshot.');
  });
});

describe('a page that reports no pixel ratio', () => {
  it('is refused, because every size downstream is measured against that ratio', async () => {
    browserFake.contentReplies.set('page_info', {
      data: {
        metrics: {
          ...METRICS,
          devicePixelRatio: 0,
        },
      },
      ok: true,
    });

    const tab = tabOf();
    const problem = problemOf(capture(SESSION, tab, { region: [
      0,
      0,
      100,
      100,
    ] }));
    await expect(problem).resolves.toBe('SCRIPT_ERROR Page reported no usable viewport to capture.');
  });
});

describe('a page too tall to photograph in full', () => {
  it('is stitched as far as the plan allows and not mapped for clicking', async () => {
    browserFake.contentReplies.set('page_info', {
      data: {
        metrics: {
          ...METRICS,
          scrollHeight: 100_000,
          scrollY: 0,
        },
      },
      ok: true,
    });

    browserFake.contentReplies.set('scroll_page', {
      data: { scrollY: 0 },
      ok: true,
    });

    const nextCapture = capture(SESSION, tabOf(), { fullPage: true });

    await expect(nextCapture)
      .resolves.toMatchObject([{ kind: 'text' }, { kind: 'image' }]);

    const recalled = await recall(1);
    expect(recalled).toBeUndefined();
  });
});

describe('a page cropped by the strip limit', () => {
  it('says so, rather than reporting a partial capture as complete', async () => {
    browserFake.contentReplies.set('page_info', {
      data: {
        metrics: {
          ...METRICS,
          scrollHeight: 100_000,
          scrollY: 0,
        },
      },
      ok: true,
    });

    browserFake.contentReplies.set('scroll_page', {
      data: { scrollY: 0 },
      ok: true,
    });

    const [text] = await capture(SESSION, tabOf(), { fullPage: true });

    expect(text).toEqual({
      kind: 'text',
      text: `Screenshot ${String(canvasSize.width)}x${String(canvasSize.height)}`
        + ', truncated: the page is too tall for one picture',
    });
  });
});
