import { CommandFailure } from '@shared';

import { planStrips } from './stripPlan';
import { sendToContent } from './tabs';

import type { PageMetrics } from './stripPlan';
import type { IdentifiedTab } from './tabs';

export interface Capture {
  dataUrl: string;
  truncated?: boolean;
}

export const capture = async (tab: IdentifiedTab, fullPage: boolean): Promise<Capture> => {
  if (tab.windowId === undefined) {
    throw new CommandFailure('TAB_GONE', 'Tab has no window.');
  }

  // captureVisibleTab only captures the focused tab. Query the target's own window: the last
  // focused window need not be the one holding it.
  const [previous] = await browser.tabs.query({ active: true, windowId: tab.windowId });
  if (!tab.active) {
    await browser.tabs.update(tab.id, { active: true });
  }

  try {
    return fullPage
      ? await stitch(tab.id, tab.windowId)
      : { dataUrl: await browser.tabs.captureVisibleTab(tab.windowId, { format: 'png' }) };
  }
  finally {
    if (previous?.id !== undefined && previous.id !== tab.id) {
      await browser.tabs.update(previous.id, { active: true });
    }
  }
};

const stitch = async (tabId: number, windowId: number): Promise<Capture> => {
  const metrics = await readMetrics(tabId);
  const plan = planStrips(metrics);

  if (plan.offsets.length <= 1) {
    return { dataUrl: await browser.tabs.captureVisibleTab(windowId, { format: 'png' }) };
  }

  const canvas = new OffscreenCanvas(plan.canvasWidth, plan.canvasHeight);
  const ctx = canvas.getContext('2d');
  if (ctx === null) {
    throw new CommandFailure('SCRIPT_ERROR', 'Could not get a 2d context to stitch the screenshot.');
  }

  try {
    for (const offset of plan.offsets) {
      // Draw at the position the page actually reached: the browser clamps the last scroll, and
      // drawing at the requested offset duplicates a band and clips the tail.
      const reached = await scrollTo(tabId, offset);
      const dataUrl = await browser.tabs.captureVisibleTab(windowId, { format: 'png' });
      const bitmap = await createImageBitmap(await (await fetch(dataUrl)).blob());
      ctx.drawImage(bitmap, 0, reached * metrics.devicePixelRatio);
      bitmap.close();
    }
  }
  finally {
    await restore(tabId, metrics.scrollY);
  }

  return {
    dataUrl: await blobToDataUrl(await canvas.convertToBlob({ type: 'image/png' })),
    ...plan.truncated ? { truncated: true } : {},
  };
};

const scrollTo = async (tabId: number, y: number): Promise<number> => {
  const result = await sendToContent(tabId, { args: { y }, kind: 'command', tool: 'browser_scroll' });
  const reached = (result as { scrollY?: number }).scrollY;
  return typeof reached === 'number' ? reached : y;
};

/** Outside the loop's success path: a failed capture must not leave the page parked at the bottom. */
const restore = async (tabId: number, y: number): Promise<void> => {
  try {
    await scrollTo(tabId, y);
  }
  catch {
    // The capture already failed; a failed restore on top of it is not worth reporting.
  }
};

const readMetrics = async (tabId: number): Promise<PageMetrics> => {
  const info = await sendToContent(tabId, { args: {}, kind: 'command', tool: 'browser_page_info' });
  const metrics = (info as { metrics?: PageMetrics }).metrics;

  // A zero viewport would make the strip count Infinity.
  if (metrics === undefined || metrics.viewportHeight <= 0 || metrics.viewportWidth <= 0) {
    throw new CommandFailure('SCRIPT_ERROR', 'Page reported no usable viewport to capture.');
  }
  return metrics;
};

const blobToDataUrl = async (blob: Blob): Promise<string> => {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = '';
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return `data:image/png;base64,${btoa(binary)}`;
};
