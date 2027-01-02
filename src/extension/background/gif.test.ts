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

interface FakeBitmap {
  close: () => void;
  height: number;
  width: number;
}

interface FakeContext2D {
  arc: (x: number, y: number, radius: number, from: number, to: number) => void;
  beginPath: () => void;
  drawImage: (bitmap: FakeBitmap, x: number, y: number, width: number, height: number) => void;
  fillRect: (x: number, y: number, width: number, height: number) => void;
  fillStyle: string;
  fillText: (text: string, x: number, y: number) => void;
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
let drawn: string[];
let closed: number;
let canvasSizes: number[][];

const SIZE = 4;

const note = (step: string, ...values: number[]): void => {
  const rounded = values
    .map((value) => {
      return Math.round(value * 1000) / 1000;
    });
  drawn.push(`${step} ${rounded.join(' ')}`);
};

const answerMetrics = (viewportWidth: number, viewportHeight: number): void => {
  browserFake.contentReplies.set('page_info', {
    data: {
      metrics: {
        devicePixelRatio: 2,
        scrollHeight: 20,
        scrollY: 0,
        viewportHeight,
        viewportWidth,
      },
    },
    ok: true,
  });
};

const stubWorkerGraphics = (): void => {
  painted = [];
  arcs = [];
  lines = [];
  drawn = [];
  closed = 0;
  canvasSizes = [];

  class FakeOffscreenCanvas {
    constructor(width: number, height: number) {
      canvasSizes.push([width, height]);
    }

    getContext = (kind: string): FakeContext2D | null => {
      const result: FakeContext2D = {
        arc: vi.fn((x: number, y: number, radius: number, from: number, to: number) => {
          painted.push('arc');

          note('arc', x, y, radius, from, to);

          arcs.push([
            x,
            y,
            radius,
          ]);
        }),
        beginPath: vi.fn(() => {
          drawn.push('beginPath');
        }),
        drawImage: vi.fn((_bitmap: FakeBitmap, x: number, y: number, width: number, height: number) => {
          note('drawImage', x, y, width, height);
        }),
        fillRect: vi.fn((x: number, y: number, width: number, height: number) => {
          painted.push('fillRect');

          note(`fillRect ${result.fillStyle}`, x, y, width, height);
        }),
        fillStyle: '',
        fillText: vi.fn((text: string, x: number, y: number) => {
          painted.push('fillText');

          note(`fillText ${text} ${result.fillStyle} ${result.font}`, x, y);
        }),
        font: '',
        getImageData: vi.fn(() => {
          const outcome = { data: new Uint8ClampedArray(SIZE * SIZE * 4).fill(120) };
          return outcome;
        }),
        lineTo: vi.fn((x: number, y: number) => {
          note('lineTo', x, y);

          lines.push([x, y]);
        }),
        lineWidth: 0,
        measureText: vi.fn(() => {
          const outcome = { width: 40 };
          return outcome;
        }),
        moveTo: vi.fn((x: number, y: number) => {
          note('moveTo', x, y);

          lines.push([x, y]);
        }),
        stroke: vi.fn(() => {
          drawn.push(`stroke ${result.strokeStyle} ${String(result.lineWidth)}`);
        }),
        strokeStyle: '',
      };
      return kind === '2d' ? result : null;
    };
  }

  vi.stubGlobal('OffscreenCanvas', FakeOffscreenCanvas);

  vi.stubGlobal('createImageBitmap', vi.fn(() => {
    return Promise.resolve({
      close: () => {
        closed += 1;
      },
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
    const result = await gifCreator(SESSION, { action: 'start_recording' });

    expect(result).toEqual({
      output: 'Recording started. Take a screenshot now to capture the opening frame.',
    });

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

    expect(result).toEqual({
      frames: 1,
      output: 'Recording stopped with 1 frames.',
    });

    expect(session()?.recording).toBe(false);
  });

  it('discards frames on clear', async () => {
    await gifCreator(SESSION, { action: 'start_recording' });
    await captureFrame(SESSION, 1, 'left click');
    const result = await gifCreator(SESSION, { action: 'clear' });
    expect(result).toEqual({ output: 'Frames discarded.' });

    const nextSession = session();

    expect(nextSession).toEqual({
      frames: [],
      recording: false,
    });
  });

  it('refuses to export with nothing recorded', async () => {
    const gifReply = gifCreator(SESSION, { action: 'export' });
    const nothing = new CommandFailure(
      'NOT_FOUND',
      'Nothing recorded yet. Call start_recording, act, then export.',
    );
    await expect(gifReply).rejects.toThrow(nothing);
    await expect(gifReply).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  const whole = {
    dataUrl: 'x',
    label: 'old',
    scale: 1,
  };

  it.each([
    ['is not a recording at all', 'text'],
    ['does not say whether it is running', { frames: [whole] }],
    ['has no list of frames', { recording: true }],
    [
      'holds something other than frames',
      {
        frames: [null],
        recording: true,
      },
    ],
    [
      'holds a frame with no picture',
      {
        frames: [{
          ...whole,
          dataUrl: 1,
        }],
        recording: true,
      },
    ],
    [
      'holds a frame with no label',
      {
        frames: [{
          ...whole,
          label: null,
        }],
        recording: true,
      },
    ],
    [
      'predates the scale, which would draw at NaN',
      {
        frames: [{
          dataUrl: 'x',
          label: 'old',
        }],
        recording: true,
      },
    ],
  ])('drops a stored recording that %s', async (_title, stored) => {
    browserFake.session.set('gif:session-1', stored);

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

    expect(session()?.frames[0]).toStrictEqual({
      click: [10, 20],
      dataUrl: 'data:image/jpeg;base64,aGk=',
      label: 'left click',
      scale: 1,
    });
  });

  it('records neither a click nor a drag for an action that had none', async () => {
    await gifCreator(SESSION, { action: 'start_recording' });
    await captureFrame(SESSION, 1, 'scroll');

    expect(session()?.frames[0]).toStrictEqual({
      dataUrl: 'data:image/jpeg;base64,aGk=',
      label: 'scroll',
      scale: 1,
    });
  });

  it('photographs as a small jpeg, sized for the gif', async () => {
    const capture = vi.spyOn(browser.tabs, 'captureVisibleTab');
    answerMetrics(1000, 3200);
    await gifCreator(SESSION, { action: 'start_recording' });
    await captureFrame(SESSION, 1, 'scroll');

    expect(capture).toHaveBeenCalledWith(10, {
      format: 'jpeg',
      quality: 70,
      scale: 0.25,
    });
  });

  it('hides the overlay while photographing, then puts it back', async () => {
    await gifCreator(SESSION, { action: 'start_recording' });
    await captureFrame(SESSION, 1, 'left click');

    const messages = browserFake.sent
      .map((entry) => {
        return entry.message;
      })
      .filter(({ tool }) => {
        return tool === 'indicator';
      });

    const overlay = [false, true]
      .map((visible) => {
        const message = {
          args: {
            tabId: 1,
            visible,
          },
          kind: 'command',
        };
        return message;
      });

    expect(messages).toMatchObject(overlay);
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
    const endsWithTrailer = bytes.endsWith(';');
    expect(endsWithTrailer).toBe(true);
    expect(closed).toBe(3);
  });

  it('draws the click, the drag, the label and the progress, all at the size of the frame', async () => {
    answerMetrics(1600, 1000);
    await gifCreator(SESSION, { action: 'start_recording' });
    await captureFrame(SESSION, 1, 'drag', [44, 64], [14, 24]);
    await captureFrame(SESSION, 1, '');
    await gifCreator(SESSION, { action: 'export' });

    expect(drawn).toEqual([
      'drawImage 0 0 4 4',
      'beginPath',
      'arc 22 32 11 0 6.283',
      'stroke #d97757 2',
      'beginPath',
      'moveTo 7 12',
      'lineTo 22 32',
      'moveTo 22 32',
      'lineTo 13.809 28.27',
      'moveTo 22 32',
      'lineTo 20.713 23.093',
      'stroke #d97757 2',
      'fillRect rgba(0,0,0,.75) 6 -19 50 14',
      'fillText drag #fff 8px sans-serif 11 -9.5',
      'fillRect #d97757 0 1.5 2 2.5',
      'drawImage 0 0 4 4',
      'fillRect #d97757 0 1.5 4 2.5',
    ]);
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
    answerMetrics(1600, 1000);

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

    await expect(gifReply).rejects.toMatchObject({
      code: 'SCRIPT_ERROR',
      message: 'Could not get a 2d context to encode the recording.',
    });
  });
});
