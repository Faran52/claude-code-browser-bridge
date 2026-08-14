// Enforcement is a tab-id set in session storage, which works everywhere; tabs.group() is decoration on top.
import { CommandFailure } from '@lib/protocol';

import { readSession, writeSession } from '../../storage';

import type { JsonValue } from '@lib/protocol';

export interface GroupContext {
  created: boolean;
  tabIds: number[];
}

// browser.tabGroups is absent from the type definitions, and from most Firefox builds.
interface Groupable {
  group: (options: { tabIds: number[] }) => Promise<number>;
}

const KEY = 'groupTabs';

// The stored value is whatever was written to `browser.storage`, which is JSON; only its arrayness matters here.
const isList = (value: JsonValue): value is JsonValue[] => {
  return Array.isArray(value);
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

// Reads the set, dropping ids the user has since closed.
export const members = async (): Promise<number[]> => {
  const ids = (await readSession(KEY, isList) ?? []).filter((id): id is number => {
    return typeof id === 'number';
  });

  const live: number[] = [];
  for (const id of ids) {
    if (await stillOpen(id)) {
      live.push(id);
    }
  }

  if (live.length !== ids.length) {
    await writeSession(KEY, live);
  }
  return live;
};

const remember = async (tabId: number): Promise<void> => {
  const current = await members();
  if (!current.includes(tabId)) {
    await writeSession(KEY, [...current, tabId]);
  }
};

export const forget = async (tabId: number): Promise<void> => {
  const current = await members();
  await writeSession(KEY, current.filter((id) => {
    return id !== tabId;
  }));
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

export const createTab = async (): Promise<number> => {
  const created = await browser.tabs.create({ active: true });
  if (created.id === undefined) {
    throw new CommandFailure('TAB_GONE', 'The new tab has no id.');
  }
  await remember(created.id);
  await groupVisually(await members());
  return created.id;
};

export const context = async (createIfEmpty: boolean): Promise<GroupContext> => {
  const existing = await members();
  if (existing.length > 0 || !createIfEmpty) {
    return { created: false, tabIds: existing };
  }

  // A window of its own, as Chrome does, so the agent's tabs are visibly separate from the user's.
  const window = await browser.windows.create({});
  const opened = window.tabs?.[0]?.id;
  if (opened === undefined) {
    return { created: true, tabIds: [await createTab()] };
  }

  await remember(opened);
  return { created: true, tabIds: [opened] };
};

export const assertInGroup = async (tabId: number): Promise<void> => {
  const current = await members();
  if (!current.includes(tabId)) {
    throw new CommandFailure(
      'NOT_IN_GROUP',
      `Tab ${String(tabId)} is not in this session's tab group. `
      + 'Must be a tab in the current group. Call tabs_context_mcp to see which tabs are.',
    );
  }
};
