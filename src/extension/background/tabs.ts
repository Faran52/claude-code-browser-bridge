import { CommandFailure } from '@shared';

import { assertAllowed } from './permissions';

import type { ContentRequest, ContentResponse } from '@shared';

/** A tab that has already been proved to have an id, so callers need not re-check. */
export type IdentifiedTab = browser.tabs.Tab & { id: number };

export const resolveTab = async (tabId?: number): Promise<IdentifiedTab> => {
  const tab = tabId === undefined ? await activeTab() : await tabById(tabId);
  if (tab.id === undefined) {
    throw new CommandFailure('TAB_GONE', 'Tab has no id.');
  }
  return tab as IdentifiedTab;
};

const tabById = async (tabId: number): Promise<browser.tabs.Tab> => {
  try {
    return await browser.tabs.get(tabId);
  }
  catch {
    throw new CommandFailure('TAB_GONE', `Tab ${String(tabId)} no longer exists.`);
  }
};

const activeTab = async (): Promise<browser.tabs.Tab> => {
  const [active] = await browser.tabs.query({ active: true, currentWindow: true });
  if (active === undefined) {
    throw new CommandFailure('TAB_GONE', 'No active tab in the current window.');
  }
  return active;
};

/** Forward a command to the page, after checking the tab's URL is one the user approved. */
export const sendToContent = async (tabId: number | undefined, request: ContentRequest): Promise<unknown> => {
  const tab = await resolveTab(tabId);
  if (tab.url === undefined) {
    throw new CommandFailure('TAB_GONE', 'Tab has no URL.');
  }
  await assertAllowed(tab.url);

  let response: ContentResponse | undefined;
  try {
    // Frame 0 explicitly: sendMessage broadcasts, and a sub-frame that cannot resolve the ref
    // answers STALE_REF long before the top frame finishes, so the wrong reply wins.
    response = await browser.tabs.sendMessage(tab.id, request, { frameId: 0 }) as ContentResponse | undefined;
  }
  catch {
    throw new CommandFailure(
      'SCRIPT_ERROR',
      `No content script in tab ${String(tab.id)}. Reload the page, or check the URL is not a restricted one such as about: or addons.mozilla.org.`,
    );
  }

  if (response === undefined) {
    throw new CommandFailure('SCRIPT_ERROR', 'Content script returned nothing.');
  }
  if (!response.ok) {
    throw new CommandFailure(response.error.code, response.error.message);
  }
  return response.data;
};
