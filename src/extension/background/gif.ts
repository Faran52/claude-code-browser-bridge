// Frames and encoding stay in the extension: the event page has OffscreenCanvas, so no offscreen document.
import {
  applyPalette,
  GIFEncoder,
  quantize,
} from 'gifenc';

import { CommandFailure, fieldOf } from '@lib/protocol';

import { readSession, writeSession } from '../storage';

import { readMetrics } from './screenshot';
import { sendToContent } from './tabs';

import type { JsonObject, JsonValue } from '@lib/protocol';

interface Frame extends JsonObject {
  click?: number[];
  dataUrl: string;
  label: string;
  // Device pixels per CSS pixel: the frame is captured in device pixels, the click arrives in CSS.
  scale: number;
}

interface Session extends JsonObject {
  frames: Frame[];
  recording: boolean;
}

export type GifResult
  = | { base64: string;
    frames: number; }
    | { frames: number;
      output: string; }
      | { output: string };

interface Overlay {
  height: number;
  scale: number;
  width: number;
}

export interface ExportOptions {
  quality?: number | undefined;
  showActionLabels?: boolean | undefined;
  showClickIndicators?: boolean | undefined;
  showProgressBar?: boolean | undefined;
}

const KEY = 'gifSession';

// Session storage is a megabyte-scale budget, and a frame is a JPEG of a whole viewport.
const MAX_FRAMES = 40;
const FRAME_DELAY_MS = 700;

// A recording is watched, not measured. Forty device-pixel frames encode past what the server accepts.
const MAX_GIF_PX = 800;

const isFrame = (value: unknown): value is Frame => {
  return typeof value === 'object'
    && value !== null
    && typeof Reflect.get(value, 'dataUrl') === 'string'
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
  return await readSession(KEY, isSession) ?? {
    frames: [],
    recording: false,
  };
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
    return (await readMetrics(sessionId, tabId)).devicePixelRatio;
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
      if (!(await browser.tabs.get(tabId)).active) {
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

    session.frames.push({
      dataUrl,
      label,
      scale: await ratioOf(sessionId, tabId),
      ...click === undefined ? {} : { click },
    });
    await write(session);
  }
  catch {
    // Recording is best effort by design.
  }
};

const ACCENT = '#d97757';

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
    context.arc(x * scale, y * scale, 22 * scale, 0, Math.PI * 2);
    context.strokeStyle = ACCENT;
    context.lineWidth = 4 * scale;
    context.stroke();
  }

  if (options.showActionLabels !== false && frame.label !== '') {
    context.font = `${String(Math.round(16 * scale))}px sans-serif`;
    const width = context.measureText(frame.label).width + 20 * scale;
    context.fillStyle = 'rgba(0,0,0,.75)';
    context.fillRect(12 * scale, height - 46 * scale, width, 28 * scale);
    context.fillStyle = '#fff';
    context.fillText(frame.label, 22 * scale, height - 27 * scale);
  }

  if (options.showProgressBar !== false) {
    context.fillStyle = ACCENT;
    context.fillRect(0, height - 5 * scale, canvas.width * progress, 5 * scale);
  }
};

const encode = async (frames: [Frame, ...Frame[]], options: ExportOptions): Promise<string> => {
  const first = await createImageBitmap(await (await fetch(frames[0].dataUrl)).blob());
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
    const bitmap = await createImageBitmap(await (await fetch(frame.dataUrl)).blob());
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
    const palette = quantize(data, 256);
    encoder.writeFrame(applyPalette(data, palette), width, height, {
      delay: FRAME_DELAY_MS,
      palette,
    });
  }
  encoder.finish();

  return toBase64(encoder.bytes());
};

const toBase64 = (bytes: Uint8Array): string => {
  let binary = '';
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary);
};

export const gifCreator = async (args: {
  action: 'clear' | 'export' | 'start_recording' | 'stop_recording';
  options?: ExportOptions | undefined;
}): Promise<GifResult> => {
  const session = await read();

  switch (args.action) {
    case 'start_recording': {
      await write({
        frames: [],
        recording: true,
      });
      return { output: 'Recording started. Take a screenshot now to capture the opening frame.' };
    }
    case 'stop_recording': {
      await write({
        ...session,
        recording: false,
      });
      return {
        frames: session.frames.length,
        output: `Recording stopped with ${String(session.frames.length)} frames.`,
      };
    }
    case 'clear': {
      await write({
        frames: [],
        recording: false,
      });
      return { output: 'Frames discarded.' };
    }
    default: {
      const [first, ...rest] = session.frames;
      if (first === undefined) {
        throw new CommandFailure('NOT_FOUND', 'Nothing recorded yet. Call start_recording, act, then export.');
      }
      const base64 = await encode([first, ...rest], args.options ?? {});
      return {
        base64,
        frames: session.frames.length,
      };
    }
  }
};
