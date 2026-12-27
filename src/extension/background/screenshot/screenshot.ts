import {
  CommandFailure,
  fieldOf,
  type Part,
} from '@lib/protocol';

import { type IdentifiedTab, sendToContent } from '../tabs';

import { fit } from './sizing';
import { type PageMetrics, planStrips } from './stripPlan';
import { rememberViewport } from './viewportMap';

export interface CaptureOptions {
  fullPage?: boolean | undefined;
  // [x0, y0, x1, y1] in CSS pixels, already mapped out of screenshot space by the router.
  region?: number[] | undefined;
  scale?: number | undefined;
}

interface Raw {
  dataUrl: string;
  truncated?: boolean;
}

// The rectangle of the capture that gets drawn, in device pixels.
interface Source {
  height: number;
  width: number;
  x: number;
  y: number;
}

// Chrome's numbers. JPEG because a page is a photograph, and the quality ladder keeps it under the limit.
const MAX_BASE64_CHARS = 1_398_100;
const INITIAL_QUALITY = 0.75;
const QUALITY_STEP = 0.05;
const MIN_QUALITY = 0.1;

export const capture = async (
  sessionId: string,
  tab: IdentifiedTab,
  options: CaptureOptions = {},
): Promise<Part[]> => {
  if (tab.windowId === undefined) {
    throw new CommandFailure('TAB_GONE', 'Tab has no window.');
  }

  // captureVisibleTab only captures the focused tab, and the last focused window need not be the one holding it.
  const [previous] = await browser.tabs.query({
    active: true,
    windowId: tab.windowId,
  });

  if (!tab.active) {
    await browser.tabs.update(tab.id, { active: true });
  }

  try {
    const metrics = await readMetrics(sessionId, tab.id);
    await showIndicator(sessionId, tab.id, false);

    try {
      const raw = options.fullPage === true
        ? await stitch(sessionId, tab.id, tab.windowId, metrics)
        : await shoot(tab.windowId, metrics.devicePixelRatio);

      return await encode(tab.id, raw, metrics, options);
    }
    finally {
      await showIndicator(sessionId, tab.id, true);
    }
  }
  finally {
    if (previous?.id !== undefined && previous.id !== tab.id) {
      await browser.tabs.update(previous.id, { active: true });
    }
  }
};

// Stated, not defaulted: every offset and region below is measured against the ratio the page reported.
const shoot = async (windowId: number, ratio: number): Promise<Raw> => {
  const dataUrl = await browser.tabs.captureVisibleTab(windowId, {
    format: 'png',
    scale: ratio,
  });
  const raw: Raw = { dataUrl };
  return raw;
};

// Best effort on both edges: a page that cannot answer is still a page worth photographing.
const showIndicator = async (sessionId: string, tabId: number, visible: boolean): Promise<void> => {
  try {
    await sendToContent(sessionId, tabId, {
      args: {
        tabId,
        visible,
      },
      kind: 'command',
      tool: 'indicator',
    });
  }
  catch {
    // No content script, or a page that refused it. The capture proceeds either way.
  }
};

const encode = async (
  tabId: number,
  raw: Raw,
  metrics: PageMetrics,
  options: CaptureOptions,
): Promise<Part[]> => {
  const { region } = options;
  const response = await fetch(raw.dataUrl);
  const blob = await response.blob();
  const bitmap = await createImageBitmap(blob);
  const ratio = metrics.devicePixelRatio;

  // A region arrives in CSS pixels; the bitmap is in device pixels.
  const [
    x0 = 0,
    y0 = 0,
    x1 = bitmap.width / ratio,
    y1 = bitmap.height / ratio,
  ] = region ?? [];
  const wanted = region === undefined
    ? {
        height: bitmap.height,
        width: bitmap.width,
        x: 0,
        y: 0,
      }
    : {
        height: (y1 - y0) * ratio,
        width: (x1 - x0) * ratio,
        x: x0 * ratio,
        y: y0 * ratio,
      };
  const source = clamp(wanted, bitmap);

  if (source.width <= 0 || source.height <= 0) {
    bitmap.close();
    throw new CommandFailure('INVALID_ARGS', 'Region has no area.');
  }

  const [fullWidth, fullHeight] = fit(Math.round(source.width), Math.round(source.height));
  const scale = options.scale ?? 1;
  const width = Math.max(1, Math.round(fullWidth * scale));
  const height = Math.max(1, Math.round(fullHeight * scale));
  const canvas = new OffscreenCanvas(width, height);
  const context = canvas.getContext('2d');

  if (context === null) {
    bitmap.close();
    throw new CommandFailure('SCRIPT_ERROR', 'Could not get a 2d context to encode the screenshot.');
  }

  context.drawImage(bitmap, source.x, source.y, source.width, source.height, 0, 0, width, height);
  bitmap.close();

  const base64 = await toJpeg(canvas);

  // Only a plain viewport capture is a picture the page showed at once, so only it defines a clickable space.
  const isClickable = region === undefined && options.fullPage !== true;

  // The full size, not the shrunk one, so that coordinates mean the same at every scale.
  if (isClickable) {
    await rememberViewport(tabId, {
      screenshotHeight: fullHeight,
      screenshotWidth: fullWidth,
      viewportHeight: metrics.viewportHeight,
      viewportWidth: metrics.viewportWidth,
    });
  }

  const cropped = raw.truncated === true ? ', truncated: the page is taller than 20 screens' : '';
  const frame = isClickable && scale < 1
    ? `, shrunk: coordinates use the full ${String(fullWidth)}x${String(fullHeight)} frame`
    : '';
  const parts: Part[] = [
    {
      kind: 'text',
      text: `Screenshot ${String(width)}x${String(height)}${cropped}${frame}`,
    },
    {
      base64,
      kind: 'image',
      mimeType: 'image/jpeg',
    },
  ];
  return parts;
};

// Held inside the picture: drawing from past its edge fills the overhang with black rather than failing.
const clamp = (source: Source, bitmap: ImageBitmap): Source => {
  const x = Math.min(Math.max(source.x, 0), bitmap.width);
  const y = Math.min(Math.max(source.y, 0), bitmap.height);
  const result: Source = {
    height: Math.min(source.height, bitmap.height - y),
    width: Math.min(source.width, bitmap.width - x),
    x,
    y,
  };
  return result;
};

// Steps the quality down until it fits, exactly as Chrome does, rather than failing outright.
const toJpeg = async (canvas: OffscreenCanvas): Promise<string> => {
  let quality = INITIAL_QUALITY;
  const blob = await canvas.convertToBlob({
    quality,
    type: 'image/jpeg',
  });
  let encoded = await blobToBase64(blob);

  while (encoded.length > MAX_BASE64_CHARS && quality > MIN_QUALITY) {
    quality -= QUALITY_STEP;

    const nextBlob = await canvas.convertToBlob({
      quality,
      type: 'image/jpeg',
    });
    encoded = await blobToBase64(nextBlob);
  }

  return encoded;
};

const stitch = async (
  sessionId: string,
  tabId: number,
  windowId: number,
  metrics: PageMetrics,
): Promise<Raw> => {
  const plan = planStrips(metrics);

  if (plan.offsets.length <= 1) {
    return await shoot(windowId, metrics.devicePixelRatio);
  }

  const canvas = new OffscreenCanvas(plan.canvasWidth, plan.canvasHeight);
  const ctx = canvas.getContext('2d');

  if (ctx === null) {
    throw new CommandFailure('SCRIPT_ERROR', 'Could not get a 2d context to stitch the screenshot.');
  }

  try {
    for (const offset of plan.offsets) {
      // Draw where the page reached: the browser clamps the last scroll, and the asked-for offset duplicates a band.
      const reached = await scrollTo(sessionId, tabId, offset);
      const { dataUrl } = await shoot(windowId, metrics.devicePixelRatio);
      const response = await fetch(dataUrl);
      const blob = await response.blob();
      const bitmap = await createImageBitmap(blob);
      ctx.drawImage(bitmap, 0, reached * metrics.devicePixelRatio);
      bitmap.close();
    }
  }
  finally {
    await restore(sessionId, tabId, metrics.scrollY);
  }

  const nextBlob = await canvas.convertToBlob({ type: 'image/png' });
  const nextDataUrl = await blobToDataUrl(nextBlob);
  const result: Raw = {
    dataUrl: nextDataUrl,
    ...plan.truncated ? { truncated: true } : {},
  };
  return result;
};

const METRIC_FIELDS: (keyof PageMetrics)[] = [
  'devicePixelRatio',
  'scrollHeight',
  'scrollY',
  'viewportHeight',
  'viewportWidth',
];

const isMetrics = (value: unknown): value is PageMetrics => {
  if (typeof value !== 'object' || value === null) {
    return false;
  }

  return METRIC_FIELDS
    .every((field) => {
      return typeof Reflect.get(value, field) === 'number';
    });
};

// Absolute, and internal: the page answers with where it actually landed, which is what gets drawn.
const scrollTo = async (sessionId: string, tabId: number, y: number): Promise<number> => {
  const result = await sendToContent(sessionId, tabId, {
    args: {
      tabId,
      y,
    },
    kind: 'command',
    tool: 'scroll_page',
  });
  const reached = fieldOf(result, 'scrollY');
  return typeof reached === 'number' ? reached : y;
};

// Outside the loop's success path: a failed capture must not leave the page parked at the bottom.
const restore = async (sessionId: string, tabId: number, y: number): Promise<void> => {
  try {
    await scrollTo(sessionId, tabId, y);
  }
  catch {
    // The capture already failed; a failed restore on top of it is not worth reporting.
  }
};

// A zero viewport would make the strip count Infinity, and a zero ratio a canvas with no pixels.
export const readMetrics = async (sessionId: string, tabId: number): Promise<PageMetrics> => {
  const info = await sendToContent(sessionId, tabId, {
    args: { tabId },
    kind: 'command',
    tool: 'page_info',
  });
  const metrics = fieldOf(info, 'metrics');

  if (!isMetrics(metrics)
    || metrics.viewportHeight <= 0 || metrics.viewportWidth <= 0 || metrics.devicePixelRatio <= 0) {
    throw new CommandFailure('SCRIPT_ERROR', 'Page reported no usable viewport to capture.');
  }

  return metrics;
};

const blobToBase64 = async (blob: Blob): Promise<string> => {
  const buffer = await blob.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  let binary = '';

  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }

  return btoa(binary);
};

const blobToDataUrl = async (blob: Blob): Promise<string> => {
  const base64 = await blobToBase64(blob);
  return `data:image/png;base64,${base64}`;
};
