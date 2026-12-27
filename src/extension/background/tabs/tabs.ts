import {
  CommandFailure,
  type ContentResponse,
  type JsonValue,
} from '@lib/protocol';

import { assertInGroup } from './group';
import { assertAllowedInteractive } from './permissions';

import type { ContentRequest } from '@lib/tools';

// A tab that has already been proved to have an id, so callers need not re-check.
export interface IdentifiedTab extends browser.tabs.Tab {
  id: number;
}

export interface AllowedTab extends IdentifiedTab {
  url: string;
}

export const resolveTab = async (tabId?: number): Promise<IdentifiedTab> => {
  const tab = tabId === undefined ? await activeTab() : await tabById(tabId);
  const { id } = tab;

  if (id === undefined) {
    throw new CommandFailure('TAB_GONE', 'Tab has no id.');
  }

  const identifiedTab: IdentifiedTab = {
    ...tab,
    id,
  };
  return identifiedTab;
};

export const resolveAllowedTab = async (sessionId: string, tabId?: number): Promise<AllowedTab> => {
  const tab = await resolveTab(tabId);
  await assertInGroup(sessionId, tab.id);

  if (tab.url === undefined) {
    throw new CommandFailure('TAB_GONE', 'Tab has no URL.');
  }

  await assertAllowedInteractive(tab.url);
  const allowedTab: AllowedTab = {
    ...tab,
    url: tab.url,
  };
  return allowedTab;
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
  const [active] = await browser.tabs.query({
    active: true,
    currentWindow: true,
  });

  if (active === undefined) {
    throw new CommandFailure('TAB_GONE', 'No active tab in the current window.');
  }

  return active;
};

const isContentResponse = (value: unknown): value is ContentResponse => {
  return typeof value === 'object' && value !== null && typeof Reflect.get(value, 'ok') === 'boolean';
};

// Forward a command to the page, after checking the tab is ours and its URL one the user approved.
export const sendToContent = async (
  sessionId: string,
  tabId: number | undefined,
  request: ContentRequest,
): Promise<JsonValue> => {
  const tab = await resolveAllowedTab(sessionId, tabId);

  // `sendMessage` answers `any`, and the guard below is what narrows it.
  let response: JsonValue;

  try {
    // Frame 0 explicitly: sendMessage broadcasts, and a sub-frame answers STALE_REF before the top frame finishes.
    response = await browser.tabs.sendMessage(tab.id, request, { frameId: 0 }) as JsonValue;
  }
  catch {
    throw new CommandFailure(
      'SCRIPT_ERROR',
      `No content script in tab ${String(tab.id)}. Reload the page, or check the URL is not a `
      + 'restricted one such as about: or addons.mozilla.org.',
    );
  }

  if (!isContentResponse(response)) {
    throw new CommandFailure('SCRIPT_ERROR', 'Content script returned nothing.');
  }

  if (!response.ok) {
    throw new CommandFailure(response.error.code, response.error.message);
  }

  return response.data;
};
