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
  fakeTab,
  installBrowserFake,
  uninstallBrowserFake,
} from '@mocks/index';

import { capture } from './screenshot';
import { recall } from './viewportMap';

import type { Controls } from '@mocks/index';
import type { IdentifiedTab } from '../tabs';

/**
 * The slice of a 2D context `screenshot.ts` actually touches, and `| null` at every site because that is what the
 * real `getContext` answers when it cannot allocate, which two cases below exercise deliberately.
 */
interface FakeContext2D {
  drawImage: (bitmap: ImageBitmap, x: number, y: number, width: number, height: number) => void;
}

let browserFake: Controls;

const SESSION = 'session-1';

let drawn: {
  height: number;
  width: number;
  x: number;
  y: number;
}[];
let canvasSize: { height: number;
  width: number; };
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

    convertToBlob = (options?: { quality?: number }): Promise<Blob> => {
      qualities.push(options?.quality);
      return Promise.resolve(new Blob([new Uint8Array(blobBytes)]));
    };

    getContext = (): FakeContext2D | null => {
      return {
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
        return Promise.resolve(new Blob());
      },
    });
  }));
};

const tabOf = (props: Partial<browser.tabs.Tab> = {}): IdentifiedTab => {
  return {
    ...fakeTab({
      url: 'https://example.com/page',
      windowId: 10,
      ...props,
    }),
    id: 1,
  };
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

    expect(parts.map((part) => {
      return part.kind;
    })).toEqual(['text', 'image']);
  });

  it('encodes as jpeg, which is what a photograph of a page should be', async () => {
    expect(await capture(SESSION, tabOf())).toMatchObject([{ kind: 'text' }, { mimeType: 'image/jpeg' }]);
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

  it('steps the quality down until the bytes fit', async () => {
    blobBytes = 2_000_000;
    await capture(SESSION, tabOf());

    expect(qualities[0]).toBe(0.75);
    expect(qualities.length).toBeGreaterThan(1);
    expect(qualities.at(-1)).toBeLessThanOrEqual(0.1);
  });

  it('hides the automation overlay across the capture and puts it back', async () => {
    await capture(SESSION, tabOf());
    const visibility = browserFake.sent.flatMap((entry) => {
      return 'visible' in entry.message.args ? [entry.message.args.visible] : [];
    });

    expect(visibility).toEqual([false, true]);
  });

  it('puts the overlay back even when the capture failed', async () => {
    vi.stubGlobal('createImageBitmap', vi.fn(() => {
      return Promise.reject(new Error('decode failed'));
    }));

    await expect(capture(SESSION, tabOf())).rejects.toThrow();
    const restored = browserFake.sent.filter((entry) => {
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

    await expect(capture(SESSION, tabOf())).resolves.toMatchObject([{ kind: 'text' }, { kind: 'image' }]);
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
    await expect(codeOf(capture(SESSION, tabOf({ windowId: undefined })))).resolves.toBe('TAB_GONE');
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

    await expect(codeOf(capture(SESSION, tabOf()))).resolves.toBe('SCRIPT_ERROR');
  });

  it('reports a page that reports no metrics at all', async () => {
    browserFake.contentReplies.set('page_info', {
      data: {},
      ok: true,
    });

    await expect(codeOf(capture(SESSION, tabOf()))).resolves.toBe('SCRIPT_ERROR');
  });

  it('reports a page that answers with something other than an object', async () => {
    browserFake.contentReplies.set('page_info', {
      data: 'nothing measurable',
      ok: true,
    });

    await expect(codeOf(capture(SESSION, tabOf()))).resolves.toBe('SCRIPT_ERROR');
  });

  it('reports a canvas it cannot draw on', async () => {
    class NoContext {
      convertToBlob = (): Promise<Blob> => {
        return Promise.resolve(new Blob());
      };

      getContext = (): FakeContext2D | null => {
        return null;
      };
    }
    vi.stubGlobal('OffscreenCanvas', NoContext);

    await expect(codeOf(capture(SESSION, tabOf()))).resolves.toBe('SCRIPT_ERROR');
  });
});

describe('a region', () => {
  it('crops in device pixels from a region given in css pixels', async () => {
    await capture(SESSION, tabOf(), { region: [100, 50, 300, 250] });

    expect(drawn[0]).toMatchObject({
      height: 400,
      width: 400,
      x: 200,
      y: 100,
    });
  });

  it('holds a region that runs off the edge inside the picture, rather than drawing black past it', async () => {
    await capture(SESSION, tabOf(), { region: [-50, -50, 100_000, 100_000] });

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
    await capture(SESSION, tabOf(), { region: [0, 0, 100, 100] });
    expect(await recall(1)).toBeUndefined();
  });

  it('refuses a region with no area', async () => {
    await expect(codeOf(capture(SESSION, tabOf(), { region: [10, 10, 10, 40] }))).resolves.toBe('INVALID_ARGS');
  });
});

describe('a full page', () => {
  beforeEach(() => {
    browserFake.contentReplies.set('scroll_page', (request) => {
      return {
        data: { scrollY: 'y' in request.args ? request.args.y : 0 },
        ok: true,
      };
    });
  });

  it('stitches several strips into one tall canvas', async () => {
    await capture(SESSION, tabOf(), { fullPage: true });

    expect(browserFake.sent.filter((entry) => {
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
        return 'y' in entry.message.args ? [entry.message.args.y] : [];
      });

    expect(scrolls.at(-1)).toBe(METRICS.scrollY);
  });

  it('does not record a mapping for a stitched page', async () => {
    await capture(SESSION, tabOf(), { fullPage: true });
    expect(await recall(1)).toBeUndefined();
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

    expect(browserFake.sent.filter((entry) => {
      return entry.message.tool === 'scroll_page';
    })).toHaveLength(0);
  });

  it('carries on when restoring the scroll position fails', async () => {
    let calls = 0;
    browserFake.contentReplies.set('scroll_page', () => {
      calls += 1;
      if (calls > 3) {
        return {
          error: {
            code: 'SCRIPT_ERROR',
            message: 'gone',
          },
          ok: false,
        };
      }
      return {
        data: { scrollY: 0 },
        ok: true,
      };
    });

    await expect(capture(SESSION, tabOf(), { fullPage: true }))
      .resolves.toMatchObject([{ kind: 'text' }, { kind: 'image' }]);
  });

  it('falls back to the requested offset when the page does not say where it landed', async () => {
    browserFake.contentReplies.set('scroll_page', {
      data: {},
      ok: true,
    });

    await expect(capture(SESSION, tabOf(), { fullPage: true }))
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
        return Promise.resolve(new Blob());
      };

      getContext = (): FakeContext2D | null => {
        return null;
      };
    });

    await expect(codeOf(capture(SESSION, tabOf(), { fullPage: true }))).resolves.toBe('SCRIPT_ERROR');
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

    await expect(codeOf(capture(SESSION, tabOf(), { region: [0, 0, 100, 100] }))).resolves.toBe('SCRIPT_ERROR');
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

    await expect(capture(SESSION, tabOf(), { fullPage: true }))
      .resolves.toMatchObject([{ kind: 'text' }, { kind: 'image' }]);
    expect(await recall(1)).toBeUndefined();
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

    expect(JSON.stringify(text)).toContain('truncated');
  });
});
