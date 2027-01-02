import { CommandFailure } from '@lib/protocol';

import { assertAllowed } from '../tabs';

interface TabInFront {
  url: string | undefined;
  windowId: number;
}

const assertInFront = async (tabId: number): Promise<TabInFront> => {
  const {
    active,
    url,
    windowId,
  } = await browser.tabs.get(tabId);

  if (!active || windowId === undefined) {
    throw new CommandFailure('TAB_GONE', 'Another tab was brought to the front during the screenshot. Try again.');
  }

  const inFront: TabInFront = {
    url,
    windowId,
  };
  return inFront;
};

// Firefox pictures whichever tab is in front, so the tab is checked on both sides of the shutter.
export const photograph = async (
  tabId: number,
  options: browser.extensionTypes.ImageDetails,
): Promise<string> => {
  const { url, windowId } = await assertInFront(tabId);
  await assertAllowed(url);
  const dataUrl = await browser.tabs.captureVisibleTab(windowId, options);
  await assertInFront(tabId);
  return dataUrl;
};
