import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import {
  CommandFailure,
  fieldOf,
  isJsonObject,
  type JsonValue,
} from '@lib/protocol';

import {
  type Controls,
  fakeTab,
  installBrowserFake,
  uninstallBrowserFake,
} from '@mocks/index';

import {
  assertInGroup,
  context,
  createTab,
  forget,
  members,
} from './group';

let browserFake: Controls;

const SESSION = 'session-1';
const OTHER_SESSION = 'session-2';

const stored = (): JsonValue | undefined => {
  return browserFake.session.get('groupTabs');
};

const storedTabIds = (sessionId: string = SESSION): number[] | undefined => {
  const all = stored();

  if (!Array.isArray(all)) {
    return undefined;
  }

  const entry = all
    .find((candidate) => {
      return isJsonObject(candidate) && fieldOf(candidate, 'sessionId') === sessionId;
    });
  const tabIds = entry === undefined ? undefined : fieldOf(entry, 'tabIds');
  return Array.isArray(tabIds)
    ? tabIds
        .filter((id): id is number => {
          return typeof id === 'number';
        })
    : undefined;
};

const remembered = (...tabIds: number[]): void => {
  browserFake.session.set('groupTabs', [{
    sessionId: SESSION,
    tabIds,
  }]);
};

const groupOf = (...tabIds: number[]): (number | undefined)[] => {
  return tabIds
    .map((tabId) => {
      return browserFake.tabs
        .find(({ id }) => {
          return id === tabId;
        })?.groupId;
    });
};

beforeEach(() => {
  browserFake = installBrowserFake();
});

afterEach(() => {
  uninstallBrowserFake();
});

describe('members', () => {
  it('is empty before anything has been opened', async () => {
    const tabIds = members(SESSION);
    await expect(tabIds).resolves.toEqual([]);
  });

  it('reads back what was stored', async () => {
    browserFake.session.set('groupTabs', [{
      sessionId: SESSION,
      tabIds: [1],
    }]);

    const tabIds = members(SESSION);
    await expect(tabIds).resolves.toEqual([1]);
  });

  it('drops ids whose tabs the user has since closed', async () => {
    browserFake.session.set('groupTabs', [{
      sessionId: SESSION,
      tabIds: [1, 404],
    }]);

    const tabIds = members(SESSION);
    await expect(tabIds).resolves.toEqual([1]);
    const nextStoredTabIds = storedTabIds();
    expect(nextStoredTabIds).toEqual([1]);
  });

  it('ignores stored junk rather than trusting it', async () => {
    browserFake.session.set('groupTabs', 'not-an-array');
    const tabIds = members(SESSION);
    await expect(tabIds).resolves.toEqual([]);

    browserFake.session.set('groupTabs', [{
      sessionId: SESSION,
      tabIds: [
        1,
        'two',
        null,
      ],
    }]);

    const SESSIONMembersResult = members(SESSION);
    await expect(SESSIONMembersResult).resolves.toEqual([]);
  });

  it.each([
    'junk',
    null,
    { tabIds: [2] },
    { sessionId: OTHER_SESSION },
  ])('trusts nothing stored beside a %j', async (junk) => {
    browserFake.session.set('groupTabs', [{
      sessionId: SESSION,
      tabIds: [1],
    }, junk]);

    const tabIds = members(SESSION);
    await expect(tabIds).resolves.toEqual([]);
  });

  it('never sees another session\'s tabs', async () => {
    browserFake.tabs.push(fakeTab({
      active: false,
      id: 2,
      url: 'https://example.com/',
      windowId: 10,
    }));

    browserFake.session.set('groupTabs', [
      {
        sessionId: SESSION,
        tabIds: [1],
      },
      {
        sessionId: OTHER_SESSION,
        tabIds: [2],
      },
    ]);

    const tabIds = members(SESSION);
    await expect(tabIds).resolves.toEqual([1]);
    const OTHER_SESSIONMembersResult = members(OTHER_SESSION);
    await expect(OTHER_SESSIONMembersResult).resolves.toEqual([2]);
  });
});

describe('context', () => {
  it('reports an existing group without creating anything', async () => {
    browserFake.session.set('groupTabs', [{
      sessionId: SESSION,
      tabIds: [1],
    }]);

    const create = vi.spyOn(browser.windows, 'create');

    const nextContext = context(SESSION, true);

    await expect(nextContext).resolves.toEqual({
      created: false,
      tabIds: [1],
    });

    expect(create).not.toHaveBeenCalled();
  });

  it('reports an empty group when not asked to create one', async () => {
    const nextContext = context(SESSION, false);

    await expect(nextContext).resolves.toEqual({
      created: false,
      tabIds: [],
    });

    const storedResult = stored();
    expect(storedResult).toBeUndefined();
  });

  it('opens a window of its own when asked, so the agent\'s tabs are visibly separate', async () => {
    const result = await context(SESSION, true);

    expect(result.created).toBe(true);
    expect(result.tabIds).toEqual([200]);
    const nextStoredTabIds = storedTabIds();
    expect(nextStoredTabIds).toEqual([200]);
  });

  it.each([undefined, []])('falls back to a plain tab when the new window arrives with %j for tabs', async (tabs) => {
    vi.spyOn(browser.windows, 'create').mockResolvedValueOnce({
      alwaysOnTop: false,
      focused: true,
      id: 20,
      incognito: false,
      tabs,
    });

    const result = await context(SESSION, true);

    expect(result).toMatchObject({ created: true });
    expect(result.tabIds).toEqual([99]);
  });
});

describe('createTab', () => {
  it('opens a tab and remembers it', async () => {
    const tab = createTab(SESSION);
    await expect(tab).resolves.toBe(99);
    expect(browser.tabs.create).toHaveBeenCalledWith({ active: true });
    const nextStoredTabIds = storedTabIds();
    expect(nextStoredTabIds).toEqual([99]);
  });

  it('leaves a list the next read trusts, holding this session alone', async () => {
    await createTab(SESSION);

    const storedResult = stored();

    expect(storedResult).toEqual([{
      sessionId: SESSION,
      tabIds: [99],
    }]);
  });

  it('does not record the same tab twice', async () => {
    browserFake.session.set('groupTabs', [{
      sessionId: SESSION,
      tabIds: [99],
    }]);

    vi.spyOn(browser.tabs, 'create').mockResolvedValueOnce(fakeTab({ id: 99 }));

    browserFake.tabs.push(fakeTab({
      active: true,
      id: 99,
      url: 'about:blank',
      windowId: 10,
    }));

    await createTab(SESSION);
    const nextStoredTabIds = storedTabIds();
    expect(nextStoredTabIds).toEqual([99]);
  });

  it('reports a tab that came back without an id', async () => {
    vi.spyOn(browser.tabs, 'create').mockResolvedValueOnce(fakeTab({ id: undefined }));

    const tab = createTab(SESSION);
    await expect(tab).rejects.toThrow(new CommandFailure('TAB_GONE', 'The new tab has no id.'));
  });

  it('puts the tabs of one window in a tab group', async () => {
    remembered(1);

    await createTab(SESSION);

    const groups = groupOf(1, 99);
    expect(groups).toEqual([1, 1]);
  });

  it('adds a tab to the group its window already has, and moves no other tab', async () => {
    browserFake.tabs.push(
      fakeTab({ id: 2 }),
      fakeTab({
        groupId: 7,
        id: 3,
      }),
    );

    remembered(2, 3);

    await createTab(SESSION);

    const groups = groupOf(2, 3, 99);

    expect(groups).toEqual([
      -1,
      7,
      7,
    ]);
  });

  it('leaves a tab in the window it is in, whether or not it is grouped there', async () => {
    vi.spyOn(browser.tabs, 'create').mockResolvedValueOnce(fakeTab({ id: 99 }));

    browserFake.tabs.push(
      fakeTab({
        id: 2,
        windowId: 10,
      }),
      fakeTab({
        groupId: 7,
        id: 3,
        windowId: 10,
      }),
      fakeTab({
        id: 99,
        windowId: 20,
      }),
    );

    remembered(2, 3);

    await createTab(SESSION);

    const groups = groupOf(2, 3, 99);

    expect(groups).toEqual([
      -1,
      7,
      1,
    ]);

    const windows = browserFake.tabs
      .map(({ windowId }) => {
        return windowId;
      });

    expect(windows).toEqual([
      10,
      10,
      10,
      20,
    ]);
  });

  it('carries on when grouping fails, because grouping is decoration', async () => {
    vi.spyOn(browser.tabs, 'group').mockRejectedValueOnce(new Error('refused'));

    const tab = createTab(SESSION);
    await expect(tab).resolves.toBe(99);
    const nextStoredTabIds = storedTabIds();
    expect(nextStoredTabIds).toEqual([99]);
  });

  it('carries on when the browser has no tab-group API at all', async () => {
    Reflect.deleteProperty(browser.tabs, 'group');

    const tab = createTab(SESSION);
    await expect(tab).resolves.toBe(99);
    const nextStoredTabIds = storedTabIds();
    expect(nextStoredTabIds).toEqual([99]);
  });
});

describe('forget', () => {
  it('removes one id and leaves the rest', async () => {
    browserFake.tabs.push(fakeTab({
      active: false,
      id: 2,
      url: 'https://example.com/',
      windowId: 10,
    }));

    browserFake.session.set('groupTabs', [{
      sessionId: SESSION,
      tabIds: [1, 2],
    }]);

    await forget(SESSION, 1);
    const nextStoredTabIds = storedTabIds();
    expect(nextStoredTabIds).toEqual([2]);
  });

  it('leaves nothing behind once a session has no tab', async () => {
    remembered(1);

    await forget(SESSION, 1);

    const storedResult = stored();
    expect(storedResult).toEqual([]);
  });

  it('leaves other sessions untouched', async () => {
    browserFake.session.set('groupTabs', [
      {
        sessionId: SESSION,
        tabIds: [1],
      },
      {
        sessionId: OTHER_SESSION,
        tabIds: [2],
      },
    ]);

    await forget(SESSION, 1);
    const nextStoredTabIds = storedTabIds(OTHER_SESSION);
    expect(nextStoredTabIds).toEqual([2]);
  });
});

describe('assertInGroup', () => {
  it('accepts a tab in the group', async () => {
    browserFake.session.set('groupTabs', [{
      sessionId: SESSION,
      tabIds: [1],
    }]);

    const membership = assertInGroup(SESSION, 1);
    await expect(membership).resolves.toBeUndefined();
  });

  it('refuses one that is not, in words that say what to do next', async () => {
    const membership = assertInGroup(SESSION, 1);

    await expect(membership).rejects.toThrow(
      'Tab 1 is not in this session\'s tab group. '
      + 'Must be a tab in the current group. Call tabs_context_mcp to see which tabs are.',
    );
  });

  it('reports it as its own kind of refusal, not a permission problem', async () => {
    const membership = assertInGroup(SESSION, 1);
    await expect(membership).rejects.toMatchObject({ code: 'NOT_IN_GROUP' });
  });

  it('refuses a tab that belongs to a different session', async () => {
    browserFake.tabs.push(fakeTab({
      active: false,
      id: 1,
      url: 'https://example.com/',
      windowId: 10,
    }));

    browserFake.session.set('groupTabs', [{
      sessionId: OTHER_SESSION,
      tabIds: [1],
    }]);

    const membership = assertInGroup(SESSION, 1);
    await expect(membership).rejects.toMatchObject({ code: 'NOT_IN_GROUP' });
  });
});
