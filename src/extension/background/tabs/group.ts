// Enforcement is a tab-id set in session storage, which works everywhere; browser.tabs.group() is decoration on top.
import {
  CommandFailure,
  fieldOf,
  isJsonObject,
  type JsonObject,
  type JsonValue,
} from '@lib/protocol';

import { readSession, writeSession } from '../../storage';

export interface GroupContext {
  created: boolean;
  tabIds: number[];
}

// One entry per session, so two Claude Code sessions never see or act on each other's tabs.
interface SessionTabs extends JsonObject {
  sessionId: string;
  tabIds: number[];
}

const KEY = 'groupTabs';

// What `tabs.Tab.groupId` holds outside any group. The constant for it needs the `tabGroups` permission.
const NO_GROUP = -1;

const isNumberArray = (value: JsonValue | undefined): value is number[] => {
  return Array.isArray(value) && value
    .every((item): item is number => {
      return typeof item === 'number';
    });
};

// The stored value is whatever was written to `browser.storage`, which is JSON; only its shape matters here.
const isSessionTabsList = (value: JsonValue): value is SessionTabs[] => {
  return Array.isArray(value) && value
    .every((entry): entry is SessionTabs => {
      const isValid = isJsonObject(entry)
        && typeof fieldOf(entry, 'sessionId') === 'string'
        && isNumberArray(fieldOf(entry, 'tabIds'));
      return isValid;
    });
};

const readAll = async (): Promise<SessionTabs[]> => {
  const session = await readSession(KEY, isSessionTabsList);
  return session ?? [];
};

const writeAll = async (all: SessionTabs[]): Promise<void> => {
  await writeSession(KEY, all);
};

// Replaces one session's entry, dropping it once empty, so a closed session leaves nothing behind.
const withTabIds = (all: SessionTabs[], sessionId: string, tabIds: number[]): SessionTabs[] => {
  const rest = all
    .filter((entry) => {
      return entry.sessionId !== sessionId;
    });
  const sessionTabss: SessionTabs[] = tabIds.length === 0
    ? rest
    : [...rest, {
        sessionId,
        tabIds,
      }];
  return sessionTabss;
};

const tabIdsOf = (all: SessionTabs[], sessionId: string): number[] => {
  return all
    .find((entry) => {
      return entry.sessionId === sessionId;
    })?.tabIds ?? [];
};

const stillOpen = async (tabId: number): Promise<boolean> => {
  let isOpen = false;

  try {
    await browser.tabs.get(tabId);
    isOpen = true;
  }
  catch {
    // The browser rejects for a tab that has closed.
  }

  return isOpen;
};

// Reads this session's set, dropping ids the user has since closed.
export const members = async (sessionId: string): Promise<number[]> => {
  const all = await readAll();
  const ids = tabIdsOf(all, sessionId);

  const live: number[] = [];

  for (const id of ids) {
    const isOpen = await stillOpen(id);

    if (isOpen) {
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

  const matches = current
    .filter((id) => {
      return id !== tabId;
    });
  await writeAll(withTabIds(all, sessionId, matches));
};

// Decoration for the tab strip, never what decides which tabs the agent may touch.
const groupVisually = async (tabId: number, tabIds: number[]): Promise<void> => {
  try {
    const { windowId } = await browser.tabs.get(tabId);
    const neighbours: number[] = [];

    for (const id of tabIds) {
      const { groupId = NO_GROUP, windowId: home } = await browser.tabs.get(id);

      // Grouping a tab of another window would move it out of that window.
      if (home === windowId) {
        neighbours.push(id);

        if (groupId !== NO_GROUP) {
          await browser.tabs.group({
            groupId,
            tabIds: [tabId],
          });

          return;
        }
      }
    }

    await browser.tabs.group({
      createProperties: { windowId },
      tabIds: neighbours,
    });
  }
  catch {
    // Firefox for Android has no tab groups, and a tab can close meanwhile. Neither changes enforcement.
  }
};

export const createTab = async (sessionId: string): Promise<number> => {
  const created = await browser.tabs.create({ active: true });

  if (created.id === undefined) {
    throw new CommandFailure('TAB_GONE', 'The new tab has no id.');
  }

  await remember(sessionId, created.id);
  const tabIds = await members(sessionId);
  await groupVisually(created.id, tabIds);
  return created.id;
};

export const context = async (sessionId: string, createIfEmpty: boolean): Promise<GroupContext> => {
  const existing = await members(sessionId);

  if (existing.length > 0 || !createIfEmpty) {
    const groupContext: GroupContext = {
      created: false,
      tabIds: existing,
    };
    return groupContext;
  }

  // A window of its own, as Chrome does, so the agent's tabs are visibly separate from the user's.
  const window = await browser.windows.create({});
  const opened = window.tabs?.[0]?.id;

  if (opened === undefined) {
    const tab = await createTab(sessionId);
    const groupContext: GroupContext = {
      created: true,
      tabIds: [tab],
    };
    return groupContext;
  }

  await remember(sessionId, opened);
  const result: GroupContext = {
    created: true,
    tabIds: [opened],
  };
  return result;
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
