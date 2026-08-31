// Enforcement is a tab-id set in session storage, which works everywhere; tabs.group() is decoration on top.
import {
  CommandFailure,
  fieldOf,
  isJsonObject,
} from '@lib/protocol';

import { readSession, writeSession } from '../../storage';

import type { JsonObject, JsonValue } from '@lib/protocol';

export interface GroupContext {
  created: boolean;
  tabIds: number[];
}

// One entry per session, so two Claude Code sessions never see or act on each other's tabs.
interface SessionTabs extends JsonObject {
  sessionId: string;
  tabIds: number[];
}

// browser.tabGroups is absent from the type definitions, and from most Firefox builds.
interface Groupable {
  group: (options: { tabIds: number[] }) => Promise<number>;
}

const KEY = 'groupTabs';

const isNumberArray = (value: JsonValue | undefined): value is number[] => {
  return Array.isArray(value) && value.every((item): item is number => {
    return typeof item === 'number';
  });
};

// The stored value is whatever was written to `browser.storage`, which is JSON; only its shape matters here.
const isSessionTabsList = (value: JsonValue): value is SessionTabs[] => {
  return Array.isArray(value) && value.every((entry): entry is SessionTabs => {
    return isJsonObject(entry)
      && typeof fieldOf(entry, 'sessionId') === 'string'
      && isNumberArray(fieldOf(entry, 'tabIds'));
  });
};

const readAll = async (): Promise<SessionTabs[]> => {
  return await readSession(KEY, isSessionTabsList) ?? [];
};

const writeAll = async (all: SessionTabs[]): Promise<void> => {
  await writeSession(KEY, all);
};

// Replaces one session's entry, dropping it once empty, so a closed session leaves nothing behind.
const withTabIds = (all: SessionTabs[], sessionId: string, tabIds: number[]): SessionTabs[] => {
  const rest = all.filter((entry) => {
    return entry.sessionId !== sessionId;
  });
  return tabIds.length === 0
    ? rest
    : [...rest, {
        sessionId,
        tabIds,
      }];
};

const tabIdsOf = (all: SessionTabs[], sessionId: string): number[] => {
  return all.find((entry) => {
    return entry.sessionId === sessionId;
  })?.tabIds ?? [];
};

const stillOpen = async (tabId: number): Promise<boolean> => {
  try {
    await browser.tabs.get(tabId);
    return true;
  }
  catch {
    return false;
  }
};

// Reads this session's set, dropping ids the user has since closed.
export const members = async (sessionId: string): Promise<number[]> => {
  const all = await readAll();
  const ids = tabIdsOf(all, sessionId);

  const live: number[] = [];
  for (const id of ids) {
    if (await stillOpen(id)) {
      live.push(id);
    }
  }

  if (live.length !== ids.length) {
    await writeAll(withTabIds(all, sessionId, live));
  }
  return live;
};

const remember = async (sessionId: string, tabId: number): Promise<void> => {
  const all = await readAll();
  const current = tabIdsOf(all, sessionId);
  if (!current.includes(tabId)) {
    await writeAll(withTabIds(all, sessionId, [...current, tabId]));
  }
};

export const forget = async (sessionId: string, tabId: number): Promise<void> => {
  const current = await members(sessionId);
  const all = await readAll();
  await writeAll(withTabIds(all, sessionId, current.filter((id) => {
    return id !== tabId;
  })));
};

const isGroupable = (value: unknown): value is Groupable => {
  return typeof value === 'object' && value !== null && typeof Reflect.get(value, 'group') === 'function';
};

// Decoration for the tab strip, never what decides which tabs the agent may touch.
const groupVisually = async (tabIds: number[]): Promise<void> => {
  // Absent on Firefox, so this is a feature test rather than a payload read.
  const api = Reflect.get(browser, 'tabGroups');
  if (!isGroupable(api) || tabIds.length === 0) {
    return;
  }
  try {
    await api.group({ tabIds });
  }
  catch {
    // A Firefox without the API, or one that refuses the grouping. Neither changes enforcement.
  }
};

export const createTab = async (sessionId: string): Promise<number> => {
  const created = await browser.tabs.create({ active: true });
  if (created.id === undefined) {
    throw new CommandFailure('TAB_GONE', 'The new tab has no id.');
  }
  await remember(sessionId, created.id);
  await groupVisually(await members(sessionId));
  return created.id;
};

export const context = async (sessionId: string, createIfEmpty: boolean): Promise<GroupContext> => {
  const existing = await members(sessionId);
  if (existing.length > 0 || !createIfEmpty) {
    return {
      created: false,
      tabIds: existing,
    };
  }

  // A window of its own, as Chrome does, so the agent's tabs are visibly separate from the user's.
  const window = await browser.windows.create({});
  const opened = window.tabs?.[0]?.id;
  if (opened === undefined) {
    return {
      created: true,
      tabIds: [await createTab(sessionId)],
    };
  }

  await remember(sessionId, opened);
  return {
    created: true,
    tabIds: [opened],
  };
};

export const assertInGroup = async (sessionId: string, tabId: number): Promise<void> => {
  const current = await members(sessionId);
  if (!current.includes(tabId)) {
    throw new CommandFailure(
      'NOT_IN_GROUP',
      `Tab ${String(tabId)} is not in this session's tab group. `
      + 'Must be a tab in the current group. Call tabs_context_mcp to see which tabs are.',
    );
  }
};
