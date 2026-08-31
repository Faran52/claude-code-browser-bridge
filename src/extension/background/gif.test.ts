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

import { captureFrame, gifCreator } from './gif';

import type { JsonValue } from '@lib/protocol';
import type { Controls } from '@mocks/index';

interface StoredSession {
  frames: JsonValue[];
  recording: boolean;
}

/**
 * The slice of a 2D context `gif.ts` actually touches. Named rather than left as `unknown`: this is the surface the
 * production code depends on, so a method it starts calling that the fake does not have becomes a type error here
 * instead of a runtime one inside a test. `| null` at each site because that is what the real `getContext` answers
 * when it cannot allocate, which one case below exercises.
 */
interface FakeContext2D {
  arc: (x: number, y: number, radius: number) => void;
  beginPath: () => void;
  clearRect: () => void;
  drawImage: () => void;
  fillRect: () => void;
  fillStyle: string;
  fillText: () => void;
  font: string;
  getImageData: () => { data: Uint8ClampedArray };
  lineWidth: number;
  measureText: () => { width: number };
  stroke: () => void;
  strokeStyle: string;
}

let browserFake: Controls;

const SESSION = 'session-1';

let painted: string[];
let arcs: number[][];
let canvasSizes: number[][];

const SIZE = 4;

const stubWorkerGraphics = (): void => {
  painted = [];
  arcs = [];
  canvasSizes = [];

  class FakeOffscreenCanvas {
    constructor(width: number, height: number) {
      canvasSizes.push([width, height]);
    }

    getContext = (): FakeContext2D | null => {
      return {
        arc: vi.fn((x: number, y: number, radius: number) => {
          painted.push('arc');
          arcs.push([x, y, radius]);
        }),
        beginPath: vi.fn(),
        clearRect: vi.fn(),
        drawImage: vi.fn(),
        fillRect: vi.fn(() => {
          painted.push('fillRect');
        }),
        fillStyle: '',
        fillText: vi.fn(() => {
          painted.push('fillText');
        }),
        font: '',
        getImageData: vi.fn(() => {
          return { data: new Uint8ClampedArray(SIZE * SIZE * 4).fill(120) };
        }),
        lineWidth: 0,
        measureText: vi.fn(() => {
          return { width: 40 };
        }),
        stroke: vi.fn(),
        strokeStyle: '',
      };
    };
  }

  vi.stubGlobal('OffscreenCanvas', FakeOffscreenCanvas);
  vi.stubGlobal('createImageBitmap', vi.fn(() => {
    return Promise.resolve({
      close: vi.fn(),
      height: SIZE,
      width: SIZE,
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

const isSession = (value: unknown): value is StoredSession => {
  return typeof value === 'object' && value !== null && Array.isArray(Reflect.get(value, 'frames'));
};

const session = (): StoredSession | undefined => {
  const stored = browserFake.session.get('gifSession');
  return isSession(stored) ? stored : undefined;
};

beforeEach(() => {
  browserFake = installBrowserFake();
  browserFake.session.set('groupTabs', [{
    sessionId: SESSION,
    tabIds: [1],
  }]);
  browserFake.granted.add('https://example.com/*');
  browserFake.local.set('originPolicy', { 'https://example.com': 'allow' });
  browserFake.captureResult = 'data:image/jpeg;base64,aGk=';
  stubWorkerGraphics();
});

afterEach(() => {
  uninstallBrowserFake();
  vi.unstubAllGlobals();
});

describe('recording control', () => {
  it('starts a recording with no frames', async () => {
    await gifCreator({ action: 'start_recording' });
    expect(session()).toEqual({
      frames: [],
      recording: true,
    });
  });

  it('stops and reports how many frames it holds', async () => {
    await gifCreator({ action: 'start_recording' });
    await captureFrame(SESSION, 1, 'left click');

    const result = await gifCreator({ action: 'stop_recording' });

    expect(result).toMatchObject({ frames: 1 });
    expect(session()?.recording).toBe(false);
  });

  it('discards frames on clear', async () => {
    await gifCreator({ action: 'start_recording' });
    await captureFrame(SESSION, 1, 'left click');
    await gifCreator({ action: 'clear' });

    expect(session()).toEqual({
      frames: [],
      recording: false,
    });
  });

  it('refuses to export with nothing recorded', async () => {
    await expect(gifCreator({ action: 'export' })).rejects.toThrow(CommandFailure);
  });

  it('drops a recording stored before frames carried a scale, rather than drawing one at NaN', async () => {
    browserFake.session.set('gifSession', {
      frames: [{
        dataUrl: 'x',
        label: 'old',
      }],
      recording: true,
    });

    await expect(gifCreator({ action: 'export' })).rejects.toThrow('Nothing recorded yet');
  });
});

describe('captureFrame', () => {
  it('records nothing until a recording has started', async () => {
    await captureFrame(SESSION, 1, 'left click');
    expect(session()).toBeUndefined();
  });

  it('records the label and the click point', async () => {
    await gifCreator({ action: 'start_recording' });
    await captureFrame(SESSION, 1, 'left click', [10, 20]);

    expect(session()?.frames[0]).toMatchObject({
      click: [10, 20],
      label: 'left click',
    });
  });

  it('hides the overlay while photographing, then puts it back', async () => {
    await gifCreator({ action: 'start_recording' });
    await captureFrame(SESSION, 1, 'left click');

    const visibility = browserFake.sent
      .filter((entry) => {
        return entry.message.tool === 'indicator';
      })
      .flatMap((entry) => {
        return 'visible' in entry.message.args ? [entry.message.args.visible] : [];
      });

    expect(visibility).toEqual([false, true]);
  });

  it('stops collecting once it is full rather than growing without bound', async () => {
    await gifCreator({ action: 'start_recording' });
    for (let i = 0; i < 45; i += 1) {
      await captureFrame(SESSION, 1, `action ${String(i)}`);
    }

    expect(session()?.frames).toHaveLength(40);
  });

  it('says nothing when the tab has gone, because a recording must never fail an action', async () => {
    await gifCreator({ action: 'start_recording' });
    await expect(captureFrame(SESSION, 404, 'left click')).resolves.toBeUndefined();
    expect(session()?.frames).toHaveLength(0);
  });

  it('says nothing when the tab has no window', async () => {
    browserFake.tabs = [fakeTab({ windowId: undefined })];
    await gifCreator({ action: 'start_recording' });

    await expect(captureFrame(SESSION, 1, 'left click')).resolves.toBeUndefined();
    expect(session()?.frames).toHaveLength(0);
  });

  it('skips a tab the user brought out of front during the overlay round trip', async () => {
    browserFake.contentReplies.set('indicator', () => {
      browserFake.tabs = [fakeTab({
        active: false,
        id: 1,
      })];
      return {
        data: null,
        ok: true,
      };
    });
    await gifCreator({ action: 'start_recording' });

    await captureFrame(SESSION, 1, 'left click');

    expect(session()?.frames).toHaveLength(0);
  });

  it('skips a tab that is not in front, because the capture would photograph whichever one is', async () => {
    browserFake.tabs = [fakeTab({
      active: false,
      id: 1,
    }), fakeTab({
      active: true,
      id: 2,
    })];
    await gifCreator({ action: 'start_recording' });

    await captureFrame(SESSION, 1, 'left click');
    expect(session()?.frames).toHaveLength(0);
  });

  it('says nothing when the page cannot answer the overlay command', async () => {
    browserFake.contentReplies.set('indicator', {
      error: {
        code: 'SCRIPT_ERROR',
        message: 'no',
      },
      ok: false,
    });
    await gifCreator({ action: 'start_recording' });

    await captureFrame(SESSION, 1, 'left click');
    expect(session()?.frames).toHaveLength(1);
  });
});

describe('export', () => {
  const record = async (frames: number, click?: number[]): Promise<void> => {
    await gifCreator({ action: 'start_recording' });
    for (let i = 0; i < frames; i += 1) {
      await captureFrame(SESSION, 1, `action ${String(i)}`, click);
    }
  };

  it('encodes the frames into something that starts like a GIF', async () => {
    await record(2);
    const result = await gifCreator({ action: 'export' });
    const bytes = 'base64' in result ? Buffer.from(result.base64, 'base64').toString('latin1') : '';

    expect(result).toMatchObject({ frames: 2 });
    expect(bytes.startsWith('GIF')).toBe(true);
  });

  it('draws a click indicator where the click was', async () => {
    await record(1, [5, 5]);
    await gifCreator({ action: 'export' });

    expect(arcs).toEqual([[5, 5, 22]]);
  });

  it('scales the indicator to the frame, which is device pixels while the click is css pixels', async () => {
    browserFake.contentReplies.set('page_info', {
      data: {
        metrics: {
          devicePixelRatio: 2,
          scrollHeight: 20,
          scrollY: 0,
          viewportHeight: 10,
          viewportWidth: 10,
        },
      },
      ok: true,
    });
    await record(1, [5, 5]);
    await gifCreator({ action: 'export' });

    expect(arcs).toEqual([[10, 10, 44]]);
  });

  it('draws the label and the progress bar by default', async () => {
    await record(1);
    await gifCreator({ action: 'export' });

    expect(painted).toContain('fillText');
    expect(painted).toContain('fillRect');
  });

  it('leaves out what it is told to leave out', async () => {
    await record(1, [5, 5]);
    await gifCreator({
      action: 'export',
      options: {
        showActionLabels: false,
        showClickIndicators: false,
        showProgressBar: false,
      },
    });

    expect(painted).toEqual([]);
  });

  it('shrinks a device-resolution frame to a size a gif can actually carry', async () => {
    vi.stubGlobal('createImageBitmap', vi.fn(() => {
      return Promise.resolve({
        close: vi.fn(),
        height: 800,
        width: 1600,
      });
    }));

    await record(1, [100, 50]);
    await gifCreator({ action: 'export' });

    expect(canvasSizes[0]).toEqual([800, 400]);
    expect(arcs).toEqual([[50, 25, 11]]);
  });

  it('reports a canvas it cannot draw on', async () => {
    await record(1);
    vi.stubGlobal('OffscreenCanvas', class {
      getContext = (): FakeContext2D | null => {
        return null;
      };
    });

    await expect(gifCreator({ action: 'export' })).rejects.toThrow('Could not get a 2d context');
  });
});
