import {
  CommandFailure,
  type ContentResponse,
  type JsonValue,
  messageOf,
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

// Past what the command itself says it will take, a silent page is showing a dialog or has hung.
const ANSWER_MS = 10_000;
const LISTENING_MS = 1000;
const LISTEN_AGAIN_MS = 50;
const NOT_LISTENING = 'Receiving end does not exist';
const MS_PER_SECOND = 1000;

const allowanceFor = ({ args }: ContentRequest): number => {
  const inMs = Number(Reflect.get(args, 'timeoutMs') ?? 0);
  const inSeconds = Number(Reflect.get(args, 'seconds') ?? Reflect.get(args, 'duration') ?? 0);
  return ANSWER_MS + inMs + inSeconds * MS_PER_SECOND;
};

const within = async <T>(ms: number, work: Promise<T>): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new CommandFailure(
        'TIMEOUT',
        'The page did not answer. It may be showing a dialog that only the user can close in Firefox. '
        + 'The action may still have happened, so look at the page before repeating it.',
      ));
    }, ms);
  });

  try {
    return await Promise.race([work, expired]);
  }
  finally {
    clearTimeout(timer);
  }
};

// Forward a command to the page, after checking the tab is ours and its URL one the user approved.
export const sendToContent = async (
  sessionId: string,
  tabId: number | undefined,
  request: ContentRequest,
): Promise<JsonValue> => {
  return await sendBy(Date.now() + LISTENING_MS, sessionId, tabId, request);
};

// Firefox starts the content script once a page is idle, which can come just after its load is reported.
const sendBy = async (
  deadline: number,
  sessionId: string,
  tabId: number | undefined,
  request: ContentRequest,
): Promise<JsonValue> => {
  const tab = await resolveAllowedTab(sessionId, tabId);

  // `sendMessage` answers `any`, and the guard below is what narrows it.
  let response: JsonValue;

  try {
    // Frame 0 explicitly: sendMessage broadcasts, and a sub-frame answers STALE_REF before the top frame finishes.
    const answer = browser.tabs.sendMessage(tab.id, request, { frameId: 0 });
    response = await within(allowanceFor(request), answer) as JsonValue;
  }
  catch (error) {
    if (error instanceof CommandFailure) {
      throw error;
    }

    // Only this refusal proves that the page never got the message, so nothing runs twice.
    if (messageOf(error).includes(NOT_LISTENING) && Date.now() < deadline) {
      await new Promise((resolve) => {
        setTimeout(resolve, LISTEN_AGAIN_MS);
      });

      // From the top, because the tab may have moved to a site nobody approved.
      return sendBy(deadline, sessionId, tab.id, request);
    }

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
