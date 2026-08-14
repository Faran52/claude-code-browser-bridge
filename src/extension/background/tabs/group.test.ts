import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import { CommandFailure } from '@lib/protocol';

import {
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

import type { JsonValue } from '@lib/protocol';
import type { Controls } from '@mocks/index';

let browserFake: Controls;

const stored = (): JsonValue | undefined => {
  return browserFake.session.get('groupTabs');
};

beforeEach(() => {
  browserFake = installBrowserFake();
});

afterEach(() => {
  uninstallBrowserFake();
});

describe('members', () => {
  it('is empty before anything has been opened', async () => {
    await expect(members()).resolves.toEqual([]);
  });

  it('reads back what was stored', async () => {
    browserFake.session.set('groupTabs', [1]);
    await expect(members()).resolves.toEqual([1]);
  });

  it('drops ids whose tabs the user has since closed', async () => {
    browserFake.session.set('groupTabs', [1, 404]);

    await expect(members()).resolves.toEqual([1]);
    expect(stored()).toEqual([1]);
  });

  it('ignores stored junk rather than trusting it', async () => {
    browserFake.session.set('groupTabs', 'not-an-array');
    await expect(members()).resolves.toEqual([]);

    browserFake.session.set('groupTabs', [1, 'two', null]);
    await expect(members()).resolves.toEqual([1]);
  });
});

describe('context', () => {
  it('reports an existing group without creating anything', async () => {
    browserFake.session.set('groupTabs', [1]);
    const create = vi.spyOn(browser.windows, 'create');

    await expect(context(true)).resolves.toEqual({ created: false, tabIds: [1] });
    expect(create).not.toHaveBeenCalled();
  });

  it('reports an empty group when not asked to create one', async () => {
    await expect(context(false)).resolves.toEqual({ created: false, tabIds: [] });
    expect(stored()).toBeUndefined();
  });

  it('opens a window of its own when asked, so the agent\'s tabs are visibly separate', async () => {
    const result = await context(true);

    expect(result.created).toBe(true);
    expect(result.tabIds).toEqual([200]);
    expect(stored()).toEqual([200]);
  });

  it('falls back to a plain tab when the new window arrives without one', async () => {
    vi.spyOn(browser.windows, 'create').mockResolvedValueOnce({ id: 20 } as browser.windows.Window);

    const result = await context(true);

    expect(result).toMatchObject({ created: true });
    expect(result.tabIds).toEqual([99]);
  });
});

describe('createTab', () => {
  it('opens a tab and remembers it', async () => {
    await expect(createTab()).resolves.toBe(99);
    expect(stored()).toEqual([99]);
  });

  it('does not record the same tab twice', async () => {
    browserFake.session.set('groupTabs', [99]);
    vi.spyOn(browser.tabs, 'create').mockResolvedValueOnce(fakeTab({ id: 99 }));
    browserFake.tabs.push(fakeTab({ active: true, id: 99, url: 'about:blank', windowId: 10 }));

    await createTab();
    expect(stored()).toEqual([99]);
  });

  it('reports a tab that came back without an id', async () => {
    vi.spyOn(browser.tabs, 'create').mockResolvedValueOnce(fakeTab({ id: undefined }));

    await expect(createTab()).rejects.toThrow(CommandFailure);
  });

  it('groups the tabs visually where the browser offers it', async () => {
    const group = vi.fn(() => {
      return Promise.resolve(1);
    });
    Reflect.set(browser, 'tabGroups', { group });

    await createTab();

    expect(group).toHaveBeenCalledWith({ tabIds: [99] });
  });

  it('carries on when grouping fails, because grouping is decoration', async () => {
    Reflect.set(browser, 'tabGroups', {
      group: vi.fn(() => {
        return Promise.reject(new Error('refused'));
      }),
    });

    await expect(createTab()).resolves.toBe(99);
    expect(stored()).toEqual([99]);
  });

  it('carries on when the browser has no tab-group API at all', async () => {
    expect(Reflect.get(browser, 'tabGroups')).toBeUndefined();

    await expect(createTab()).resolves.toBe(99);
    expect(stored()).toEqual([99]);
  });
});

describe('forget', () => {
  it('removes one id and leaves the rest', async () => {
    browserFake.tabs.push(fakeTab({ active: false, id: 2, url: 'https://example.com/', windowId: 10 }));
    browserFake.session.set('groupTabs', [1, 2]);

    await forget(1);
    expect(stored()).toEqual([2]);
  });
});

describe('assertInGroup', () => {
  it('accepts a tab in the group', async () => {
    browserFake.session.set('groupTabs', [1]);
    await expect(assertInGroup(1)).resolves.toBeUndefined();
  });

  it('refuses one that is not, in words that say what to do next', async () => {
    await expect(assertInGroup(1)).rejects.toThrow('Must be a tab in the current group');
  });

  it('reports it as its own kind of refusal, not a permission problem', async () => {
    await expect(assertInGroup(1)).rejects.toMatchObject({ code: 'NOT_IN_GROUP' });
  });
});
