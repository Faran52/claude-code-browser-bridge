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
}

let browserFake: Controls;

const SESSION = 'session-1';

let drawn: Drawn[];

let canvasSize: CanvasSize;
let qualities: (number | undefined)[];
let blobBytes: number;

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

  class FakeOffscreenCanvas {
    constructor(width: number, height: number) {
      canvasSize = {
        height,
        width,
      };
    }

    convertToBlob = (options?: BlobOptions): Promise<Blob> => {
      qualities.push(options?.quality);
      const blob = new Blob([new Uint8Array(blobBytes)]);
      return Promise.resolve(blob);
    };

    getContext = (): FakeContext2D | null => {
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
      close: vi.fn(),
      height: METRICS.viewportHeight * METRICS.devicePixelRatio,
      width: METRICS.viewportWidth * METRICS.devicePixelRatio,
    });
  }));

  vi.stubGlobal('fetch', vi.fn(() => {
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

const codeOf = async <T>(run: Promise<T>): Promise<string> => {
  try {
    await run;
  }
  catch (error) {
    return error instanceof CommandFailure ? error.code : String(error);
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

    const frame = `${String(full.width)}x${String(full.height)} frame`;
    const text = JSON.stringify(parts[0]);
    expect(text).toContain(frame);
  });

  it('steps the quality down until the bytes fit', async () => {
    blobBytes = 2_000_000;
    await capture(SESSION, tabOf());

    expect(qualities[0]).toBe(0.75);
    expect(qualities.length).toBeGreaterThan(1);
    const mouseInit = qualities.at(-1);
    expect(mouseInit).toBeLessThanOrEqual(0.1);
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

  it('reports a tab with no window rather than guessing one', async () => {
    const tab = tabOf({ windowId: undefined });
    const captureCode = codeOf(capture(SESSION, tab));
    await expect(captureCode).resolves.toBe('TAB_GONE');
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
    const captureCode = codeOf(capture(SESSION, tab));
    await expect(captureCode).resolves.toBe('SCRIPT_ERROR');
  });

  it('reports a page that reports no metrics at all', async () => {
    browserFake.contentReplies.set('page_info', {
      data: {},
      ok: true,
    });

    const tab = tabOf();
    const captureCode = codeOf(capture(SESSION, tab));
    await expect(captureCode).resolves.toBe('SCRIPT_ERROR');
  });

  it('reports a page that answers with something other than an object', async () => {
    browserFake.contentReplies.set('page_info', {
      data: 'nothing measurable',
      ok: true,
    });

    const tab = tabOf();
    const captureCode = codeOf(capture(SESSION, tab));
    await expect(captureCode).resolves.toBe('SCRIPT_ERROR');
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
    const captureCode = codeOf(capture(SESSION, tab));
    await expect(captureCode).resolves.toBe('SCRIPT_ERROR');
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
    const captureCode = codeOf(capture(SESSION, tab, { region: [
      10,
      10,
      10,
      40,
    ] }));
    await expect(captureCode).resolves.toBe('INVALID_ARGS');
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
    const captureCode = codeOf(capture(SESSION, tab, { fullPage: true }));
    await expect(captureCode).resolves.toBe('SCRIPT_ERROR');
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
    const captureCode = codeOf(capture(SESSION, tab, { region: [
      0,
      0,
      100,
      100,
    ] }));
    await expect(captureCode).resolves.toBe('SCRIPT_ERROR');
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

    const json = JSON.stringify(text);
    expect(json).toContain('truncated');
  });
});
