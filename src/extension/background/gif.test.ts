import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import {
  CommandFailure,
  type ContentResponse,
  type JsonValue,
} from '@lib/protocol';

import {
  type Controls,
  fakeTab,
  installBrowserFake,
  uninstallBrowserFake,
} from '@mocks/index';

import { captureFrame, gifCreator } from './gif';

interface StoredSession {
  frames: JsonValue[];
  recording: boolean;
}

interface FakeImageData {
  data: Uint8ClampedArray;
}

interface FakeTextMetrics {
  width: number;
}

interface FakeContext2D {
  arc: (x: number, y: number, radius: number) => void;
  beginPath: () => void;
  clearRect: () => void;
  drawImage: () => void;
  fillRect: () => void;
  fillStyle: string;
  fillText: () => void;
  font: string;
  getImageData: () => FakeImageData;
  lineTo: (x: number, y: number) => void;
  lineWidth: number;
  measureText: () => FakeTextMetrics;
  moveTo: (x: number, y: number) => void;
  stroke: () => void;
  strokeStyle: string;
}

let browserFake: Controls;

const SESSION = 'session-1';

let painted: string[];
let arcs: number[][];
let lines: number[][];
let canvasSizes: number[][];

const SIZE = 4;

const stubWorkerGraphics = (): void => {
  painted = [];
  arcs = [];
  lines = [];
  canvasSizes = [];

  class FakeOffscreenCanvas {
    constructor(width: number, height: number) {
      canvasSizes.push([width, height]);
    }

    getContext = (): FakeContext2D | null => {
      const result: FakeContext2D | null = {
        arc: vi.fn((x: number, y: number, radius: number) => {
          painted.push('arc');

          arcs.push([
            x,
            y,
            radius,
          ]);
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
          const outcome = { data: new Uint8ClampedArray(SIZE * SIZE * 4).fill(120) };
          return outcome;
        }),
        lineTo: vi.fn((x: number, y: number) => {
          lines.push([x, y]);
        }),
        lineWidth: 0,
        measureText: vi.fn(() => {
          const outcome = { width: 40 };
          return outcome;
        }),
        moveTo: vi.fn((x: number, y: number) => {
          lines.push([x, y]);
        }),
        stroke: vi.fn(),
        strokeStyle: '',
      };
      return result;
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
        const blob = new Blob();
        return Promise.resolve(blob);
      },
    });
  }));
};

const isSession = (value: unknown): value is StoredSession => {
  const isValid = typeof value === 'object' && value !== null && Array.isArray(Reflect.get(value, 'frames'));
  return isValid;
};

const session = (): StoredSession | undefined => {
  const stored = browserFake.session.get('gif:session-1');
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
    await gifCreator(SESSION, { action: 'start_recording' });

    const nextSession = session();

    expect(nextSession).toEqual({
      frames: [],
      recording: true,
    });
  });

  it('stops and reports how many frames it holds', async () => {
    await gifCreator(SESSION, { action: 'start_recording' });
    await captureFrame(SESSION, 1, 'left click');

    const result = await gifCreator(SESSION, { action: 'stop_recording' });

    expect(result).toMatchObject({ frames: 1 });
    expect(session()?.recording).toBe(false);
  });

  it('discards frames on clear', async () => {
    await gifCreator(SESSION, { action: 'start_recording' });
    await captureFrame(SESSION, 1, 'left click');
    await gifCreator(SESSION, { action: 'clear' });

    const nextSession = session();

    expect(nextSession).toEqual({
      frames: [],
      recording: false,
    });
  });

  it('refuses to export with nothing recorded', async () => {
    const gifReply = gifCreator(SESSION, { action: 'export' });
    await expect(gifReply).rejects.toThrow(CommandFailure);
  });

  it('drops a stored recording whose frames are not objects', async () => {
    browserFake.session.set('gif:session-1', {
      frames: [null],
      recording: true,
    });

    const gifReply = gifCreator(SESSION, { action: 'export' });
    await expect(gifReply).rejects.toThrow('Nothing recorded yet');
  });

  it('drops a recording stored before frames carried a scale, rather than drawing one at NaN', async () => {
    browserFake.session.set('gif:session-1', {
      frames: [{
        dataUrl: 'x',
        label: 'old',
      }],
      recording: true,
    });

    const gifReply = gifCreator(SESSION, { action: 'export' });
    await expect(gifReply).rejects.toThrow('Nothing recorded yet');
  });
});

describe('captureFrame', () => {
  it('records nothing until a recording has started', async () => {
    await captureFrame(SESSION, 1, 'left click');
    const nextSession = session();
    expect(nextSession).toBeUndefined();
  });

  it('records the label and the click point', async () => {
    await gifCreator(SESSION, { action: 'start_recording' });
    await captureFrame(SESSION, 1, 'left click', [10, 20]);

    expect(session()?.frames[0]).toMatchObject({
      click: [10, 20],
      label: 'left click',
    });
  });

  it('hides the overlay while photographing, then puts it back', async () => {
    await gifCreator(SESSION, { action: 'start_recording' });
    await captureFrame(SESSION, 1, 'left click');

    const visibility = browserFake.sent
      .filter((entry) => {
        return entry.message.tool === 'indicator';
      })
      .flatMap((entry) => {
        const value = 'visible' in entry.message.args ? [entry.message.args.visible] : [];
        return value;
      });

    expect(visibility).toEqual([false, true]);
  });

  it('stops collecting once it is full rather than growing without bound', async () => {
    await gifCreator(SESSION, { action: 'start_recording' });

    for (let i = 0; i < 45; i += 1) {
      await captureFrame(SESSION, 1, `action ${String(i)}`);
    }

    expect(session()?.frames).toHaveLength(40);
  });

  it('says nothing when the tab has gone, because a recording must never fail an action', async () => {
    await gifCreator(SESSION, { action: 'start_recording' });
    const frame = captureFrame(SESSION, 404, 'left click');
    await expect(frame).resolves.toBeUndefined();
    expect(session()?.frames).toHaveLength(0);
  });

  it('says nothing when the tab has no window', async () => {
    browserFake.tabs = [fakeTab({ windowId: undefined })];
    await gifCreator(SESSION, { action: 'start_recording' });

    const frame = captureFrame(SESSION, 1, 'left click');
    await expect(frame).resolves.toBeUndefined();
    expect(session()?.frames).toHaveLength(0);
  });

  it('skips a tab the user brought out of front during the overlay round trip', async () => {
    browserFake.contentReplies
      .set('indicator', () => {
        browserFake.tabs = [fakeTab({
          active: false,
          id: 1,
        })];

        const result: ContentResponse = {
          data: null,
          ok: true,
        };
        return result;
      });

    await gifCreator(SESSION, { action: 'start_recording' });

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

    await gifCreator(SESSION, { action: 'start_recording' });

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

    await gifCreator(SESSION, { action: 'start_recording' });

    await captureFrame(SESSION, 1, 'left click');
    expect(session()?.frames).toHaveLength(1);
  });
});

describe('export', () => {
  const record = async (frames: number, click?: number[]): Promise<void> => {
    await gifCreator(SESSION, { action: 'start_recording' });

    for (let i = 0; i < frames; i += 1) {
      await captureFrame(SESSION, 1, `action ${String(i)}`, click);
    }
  };

  it('encodes the frames into something that starts like a GIF', async () => {
    await record(2);
    const result = await gifCreator(SESSION, { action: 'export' });
    const encoded = 'base64' in result && typeof result.base64 === 'string' ? result.base64 : '';
    const bytes = Buffer.from(encoded, 'base64').toString('latin1');

    expect(result).toMatchObject({ frames: 2 });
    const startsWithResult = bytes.startsWith('GIF');
    expect(startsWithResult).toBe(true);
  });

  it('draws a click indicator where the click was', async () => {
    await record(1, [5, 5]);
    await gifCreator(SESSION, { action: 'export' });

    expect(arcs).toEqual([[
      5,
      5,
      22,
    ]]);
  });

  it('scales the indicator to the frame, which is captured no larger than the gif', async () => {
    browserFake.contentReplies.set('page_info', {
      data: {
        metrics: {
          devicePixelRatio: 2,
          scrollHeight: 20,
          scrollY: 0,
          viewportHeight: 1000,
          viewportWidth: 1600,
        },
      },
      ok: true,
    });

    await record(1, [5, 5]);
    await gifCreator(SESSION, { action: 'export' });

    expect(arcs).toEqual([[
      2.5,
      2.5,
      11,
    ]]);
  });

  it('draws a dragged path from where it began to where it ended', async () => {
    await gifCreator(SESSION, { action: 'start_recording' });
    await captureFrame(SESSION, 1, 'left click drag', [8, 2], [2, 2]);
    await gifCreator(SESSION, { action: 'export' });

    const shaft = lines.slice(0, 2);
    expect(shaft).toEqual([[2, 2], [8, 2]]);
  });

  it('leaves the dragged path out when told to', async () => {
    await gifCreator(SESSION, { action: 'start_recording' });
    await captureFrame(SESSION, 1, 'left click drag', [8, 2], [2, 2]);

    await gifCreator(SESSION, {
      action: 'export',
      options: { showDragPaths: false },
    });

    expect(lines).toEqual([]);
  });

  it('draws no path for a drag that never said where it ended', async () => {
    await gifCreator(SESSION, { action: 'start_recording' });
    await captureFrame(SESSION, 1, 'left click drag', undefined, [2, 2]);
    await gifCreator(SESSION, { action: 'export' });

    expect(lines).toEqual([]);
  });

  it('draws the label and the progress bar by default', async () => {
    await record(1);
    await gifCreator(SESSION, { action: 'export' });

    expect(painted).toContain('fillText');
    expect(painted).toContain('fillRect');
  });

  it('leaves out what it is told to leave out', async () => {
    await record(1, [5, 5]);

    await gifCreator(SESSION, {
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
    await gifCreator(SESSION, { action: 'export' });

    expect(canvasSizes[0]).toEqual([800, 400]);

    expect(arcs).toEqual([[
      50,
      25,
      11,
    ]]);
  });

  it('reports a canvas it cannot draw on', async () => {
    await record(1);

    vi.stubGlobal('OffscreenCanvas', class {
      getContext = (): FakeContext2D | null => {
        return null;
      };
    });

    const gifReply = gifCreator(SESSION, { action: 'export' });
    await expect(gifReply).rejects.toThrow('Could not get a 2d context');
  });
});
