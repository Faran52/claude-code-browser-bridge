// Frames and encoding stay in the extension: the event page has OffscreenCanvas, so no offscreen document.
import {
  applyPalette,
  GIFEncoder,
  quantize,
} from 'gifenc';

import {
  CommandFailure,
  fieldOf,
  type JsonObject,
  type JsonValue,
} from '@lib/protocol';

import { readSession, writeSession } from '../storage';

import { readMetrics } from './screenshot';
import { sendToContent } from './tabs';

interface Frame extends JsonObject {
  click?: number[];
  dataUrl: string;
  label: string;
  // Device pixels per CSS pixel: the frame is captured in device pixels, the click arrives in CSS.
  scale: number;
  // Where a drag began, in CSS pixels like `click`, which holds where it ended.
  start?: number[];
}

interface Session extends JsonObject {
  frames: Frame[];
  recording: boolean;
}

interface ExportedGif extends JsonObject {
  base64: string;
  frames: number;
}

interface StoppedRecording extends JsonObject {
  frames: number;
  output: string;
}

interface GifNotice extends JsonObject {
  output: string;
}

export type GifResult
  = | ExportedGif
    | StoppedRecording
    | GifNotice;

interface Overlay {
  height: number;
  scale: number;
  width: number;
}

export interface ExportOptions {
  quality?: number | undefined;
  showActionLabels?: boolean | undefined;
  showClickIndicators?: boolean | undefined;
  showDragPaths?: boolean | undefined;
  showProgressBar?: boolean | undefined;
}

interface GifCreatorArgs {
  action: 'clear' | 'export' | 'start_recording' | 'stop_recording';
  options?: ExportOptions | undefined;
}

const KEY = 'gifSession';

// Session storage is a megabyte-scale budget, and a frame is a JPEG of a whole viewport.
const MAX_FRAMES = 40;
const FRAME_DELAY_MS = 700;

// A recording is watched, not measured. Forty device-pixel frames encode past what the server accepts.
const MAX_GIF_PX = 800;

// The GIF format holds one byte per pixel.
const MAX_COLOURS = 256;

const CURSOR_RADIUS = 22;
const CURSOR_STROKE = 4;
const ARROW_LENGTH = 18;
const ARROW_SPREAD = 0.5;
const LABEL_FONT = 16;
const LABEL_PADDING = 10;
const LABEL_LEFT = 12;
const LABEL_BOTTOM = 46;
const LABEL_HEIGHT = 28;
const LABEL_BASELINE = 27;
const PROGRESS_HEIGHT = 5;

const isFrame = (value: unknown): value is Frame => {
  if (typeof value !== 'object' || value === null) {
    return false;
  }

  return typeof Reflect.get(value, 'dataUrl') === 'string'
    && typeof Reflect.get(value, 'label') === 'string'
    && typeof Reflect.get(value, 'scale') === 'number';
};

// Every frame, not just the array: one written before `scale` existed would draw its overlay at NaN.
const isSession = (value: JsonValue): value is Session => {
  if (typeof value !== 'object' || value === null || typeof Reflect.get(value, 'recording') !== 'boolean') {
    return false;
  }

  const frames = fieldOf(value, 'frames');

  return Array.isArray(frames) && frames.every(isFrame);
};

const read = async (): Promise<Session> => {
  const session = await readSession(KEY, isSession);
  const result: Session = session ?? {
    frames: [],
    recording: false,
  };
  return result;
};

const write = async (session: Session): Promise<void> => {
  await writeSession(KEY, session);
};

const withIndicatorHidden = async <T>(sessionId: string, tabId: number, work: () => Promise<T>): Promise<T> => {
  try {
    await sendToContent(sessionId, tabId, {
      args: {
        tabId,
        visible: false,
      },
      kind: 'command',
      tool: 'indicator',
    });
  }
  catch {
    // A page with no content script still photographs fine.
  }

  try {
    return await work();
  }
  finally {
    try {
      await sendToContent(sessionId, tabId, {
        args: {
          tabId,
          visible: true,
        },
        kind: 'command',
        tool: 'indicator',
      });
    }
    catch {
      // Same again: nothing here is worth failing the recording over.
    }
  }
};

// A page that cannot report its ratio is still worth photographing, at one device pixel per CSS pixel.
const ratioOf = async (sessionId: string, tabId: number): Promise<number> => {
  try {
    const metrics = await readMetrics(sessionId, tabId);
    return metrics.devicePixelRatio;
  }
  catch {
    return 1;
  }
};

// Silent throughout: a failed frame must never turn a successful click into a failed tool call.
export const captureFrame = async (
  sessionId: string,
  tabId: number,
  label: string,
  click?: number[],
  start?: number[],
): Promise<void> => {
  try {
    const session = await read();

    if (!session.recording || session.frames.length >= MAX_FRAMES) {
      return;
    }

    const tab = await browser.tabs.get(tabId);

    if (tab.windowId === undefined) {
      return;
    }

    const { windowId } = tab;
    const dataUrl = await withIndicatorHidden(sessionId, tabId, async () => {
      // The user can focus another tab during the overlay round trip, and captureVisibleTab photographs it.
      const found = await browser.tabs.get(tabId);

      if (!found.active) {
        return null;
      }

      return await browser.tabs.captureVisibleTab(windowId, {
        format: 'jpeg',
        quality: 70,
      });
    });

    if (dataUrl === null) {
      return;
    }

    const ratio = await ratioOf(sessionId, tabId);

    session.frames.push({
      dataUrl,
      label,
      scale: ratio,
      ...click === undefined ? {} : { click },
      ...start === undefined ? {} : { start },
    });

    await write(session);
  }
  catch {
    // Recording is best effort by design.
  }
};

const ACCENT = '#d97757';

// A line from where the drag began, with a head at the end showing which way it went.
const drawDragPath = (
  context: OffscreenCanvasRenderingContext2D,
  start: number[],
  end: number[],
  scale: number,
): void => {
  const [fromX = 0, fromY = 0] = start
    .map((value) => {
      return value * scale;
    });
  const [toX = 0, toY = 0] = end
    .map((value) => {
      return value * scale;
    });
  const angle = Math.atan2(toY - fromY, toX - fromX);

  context.beginPath();
  context.moveTo(fromX, fromY);
  context.lineTo(toX, toY);

  const length = ARROW_LENGTH * scale;
  const sides = [angle - ARROW_SPREAD, angle + ARROW_SPREAD];

  for (const side of sides) {
    context.moveTo(toX, toY);
    context.lineTo(toX - length * Math.cos(side), toY - length * Math.sin(side));
  }

  context.strokeStyle = ACCENT;
  context.lineWidth = CURSOR_STROKE * scale;
  context.stroke();
};

// A frame is device pixels and a click is CSS pixels, so every overlay length goes through `scale`.
const decorate = (
  context: OffscreenCanvasRenderingContext2D,
  frame: Frame,
  progress: number,
  options: ExportOptions,
  canvas: Overlay,
): void => {
  const { height, scale } = canvas;

  if (options.showClickIndicators !== false && frame.click !== undefined) {
    const [x = 0, y = 0] = frame.click;
    context.beginPath();
    context.arc(x * scale, y * scale, CURSOR_RADIUS * scale, 0, Math.PI * 2);
    context.strokeStyle = ACCENT;
    context.lineWidth = CURSOR_STROKE * scale;
    context.stroke();
  }

  if (options.showDragPaths !== false && frame.start !== undefined && frame.click !== undefined) {
    drawDragPath(context, frame.start, frame.click, scale);
  }

  if (options.showActionLabels !== false && frame.label !== '') {
    const rounded = Math.round(LABEL_FONT * scale);
    context.font = `${String(rounded)}px sans-serif`;
    const width = context.measureText(frame.label).width + LABEL_PADDING * 2 * scale;
    context.fillStyle = 'rgba(0,0,0,.75)';
    context.fillRect(LABEL_LEFT * scale, height - LABEL_BOTTOM * scale, width, LABEL_HEIGHT * scale);
    context.fillStyle = '#fff';
    context.fillText(frame.label, (LABEL_LEFT + LABEL_PADDING) * scale, height - LABEL_BASELINE * scale);
  }

  if (options.showProgressBar !== false) {
    context.fillStyle = ACCENT;
    context.fillRect(0, height - PROGRESS_HEIGHT * scale, canvas.width * progress, PROGRESS_HEIGHT * scale);
  }
};

const encode = async (frames: [Frame, ...Frame[]], options: ExportOptions): Promise<string> => {
  const response = await fetch(frames[0].dataUrl);
  const blob = await response.blob();
  const first = await createImageBitmap(blob);
  const shrink = Math.min(1, MAX_GIF_PX / Math.max(first.width, first.height, 1));
  const width = Math.max(1, Math.round(first.width * shrink));
  const height = Math.max(1, Math.round(first.height * shrink));
  first.close();

  const canvas = new OffscreenCanvas(width, height);
  const context = canvas.getContext('2d');

  if (context === null) {
    throw new CommandFailure('SCRIPT_ERROR', 'Could not get a 2d context to encode the recording.');
  }

  const encoder = GIFEncoder();

  for (const [index, frame] of frames.entries()) {
    const nextResponse = await fetch(frame.dataUrl);
    const nextBlob = await nextResponse.blob();
    const bitmap = await createImageBitmap(nextBlob);
    context.clearRect(0, 0, width, height);
    context.drawImage(bitmap, 0, 0, width, height);
    bitmap.close();

    // Two steps out of css pixels: the frame was captured in device pixels, then shrunk to fit the gif.
    const canvasSize = {
      height,
      scale: frame.scale * shrink,
      width,
    };
    decorate(context, frame, (index + 1) / frames.length, options, canvasSize);

    const { data } = context.getImageData(0, 0, width, height);
    const palette = quantize(data, MAX_COLOURS);

    encoder.writeFrame(applyPalette(data, palette), width, height, {
      delay: FRAME_DELAY_MS,
      palette,
    });
  }

  encoder.finish();

  const bytes = encoder.bytes();
  return toBase64(bytes);
};

const toBase64 = (bytes: Uint8Array): string => {
  let binary = '';

  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }

  return btoa(binary);
};

export const gifCreator = async (args: GifCreatorArgs): Promise<GifResult> => {
  const session = await read();

  switch (args.action) {
    case 'start_recording': {
      await write({
        frames: [],
        recording: true,
      });

      const gifResult: GifResult = { output: 'Recording started. Take a screenshot now to capture the opening frame.' };
      return gifResult;
    }

    case 'stop_recording': {
      await write({
        ...session,
        recording: false,
      });

      const gifResult: GifResult = {
        frames: session.frames.length,
        output: `Recording stopped with ${String(session.frames.length)} frames.`,
      };
      return gifResult;
    }

    case 'clear': {
      await write({
        frames: [],
        recording: false,
      });

      const gifResult: GifResult = { output: 'Frames discarded.' };
      return gifResult;
    }

    default: {
      const [first, ...rest] = session.frames;

      if (first === undefined) {
        throw new CommandFailure('NOT_FOUND', 'Nothing recorded yet. Call start_recording, act, then export.');
      }

      const base64 = await encode([first, ...rest], args.options ?? {});
      const gifResult: GifResult = {
        base64,
        frames: session.frames.length,
      };
      return gifResult;
    }
  }
};
