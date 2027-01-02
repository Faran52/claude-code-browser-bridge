import { vi } from 'vitest';

import {
  type ContentResponse,
  type JsonObject,
  type JsonValue,
  PERMISSION_PROMPT_RESULT,
} from '@lib/protocol';

import { ALL_SITES, hostPattern } from '../src/extension/origin-policy';

import { present } from './present';

import type { ContentRequest } from '@lib/tools';

export type ContentReply = ContentResponse
  | ((request: ContentRequest) => ContentResponse)
  | undefined;

interface SentMessage {
  message: ContentRequest;
  tabId: number;
}

export interface Controls {
  alarms: Map<string, browser.alarms.Alarm>;
  captureResult: string;
  fireAlarm: (name: string) => void;
  // Drives `tabs.onUpdated`, which is how `waitForLoad` learns a navigation finished.
  fireTabUpdated: (tabId: number, change: browser.tabs._OnUpdatedChangeInfo) => void;
  // How many `tabs.onUpdated` listeners are attached: a wait that settled must leave none.
  tabUpdatedListeners: () => number;
  // The same for a prompt's listeners: messages from its window, and the window closing.
  promptListeners: () => number;
  // Drives `windows.onRemoved`, as closing a window by its own button does.
  closeWindow: (windowId: number) => void;
  granted: Set<string>;
  grantOnRequest: boolean;
  // Drives `extension.getViews({ type: 'popup' })`, which is how the options page tells popup from tab.
  isPopup: boolean;
  local: Map<string, JsonValue>;
  managed: Map<string, JsonValue>;
  // How the simulated grant popup answers `windows.create`; 'silent' never answers, for the timeout test.
  promptDecision: 'allow' | 'decline' | 'silent';
  // Replies keyed by tool name. Unset answers `{ ok: true, data: null }`; a function is called with the request.
  contentReplies: Map<string, ContentReply>;
  contentThrows: boolean;
  contentScripts: browser.scripting.RegisteredContentScript[];
  // `port.disconnect()` throwing models a host that already went away.
  nativeDisconnectThrows: boolean;
  nativeReply: JsonValue;
  // A host that accepts the message and never answers, which is what the timeout is for.
  nativeSilent: boolean;
  // A host that answers and then exits, which is what a one-shot broker actually does.
  nativeThenDisconnects: boolean;
  nativeThrows: boolean;
  session: Map<string, JsonValue>;
  tabs: browser.tabs.Tab[];
  sent: SentMessage[];
}

interface AlarmInfo {
  periodInMinutes?: number;
}

interface ViewFilter {
  type?: string;
}

interface ScriptFilter extends JsonObject {
  ids?: string[] | undefined;
}

interface OriginList extends JsonObject {
  origins: string[];
}

interface TabProps extends JsonObject {
  active?: boolean;
  url?: string;
}

interface TabQuery extends JsonObject {
  active?: boolean;
  windowId?: number;
}

interface GroupCreation extends JsonObject {
  windowId?: number;
}

interface GroupProps extends JsonObject {
  createProperties?: GroupCreation;
  groupId?: number;
  tabIds: number[];
}

interface WindowProps extends JsonObject {
  url?: string;
}

// A wrapper, because `require-await` rejects an async function whose body has nothing to await.
type FakeArgument = ContentRequest | JsonValue | undefined;

// Fills in the fields the code never reads, so a fixture is a real Tab rather than an assertion.
export const fakeTab = (props: Partial<browser.tabs.Tab> = {}): browser.tabs.Tab => {
  const browsertabsTab: browser.tabs.Tab = {
    active: true,
    attention: false,
    audible: false,
    discarded: false,
    groupId: -1,
    hidden: false,
    highlighted: false,
    id: 1,
    incognito: false,
    index: 0,
    isArticle: false,
    isInReaderMode: false,
    lastAccessed: 0,
    pinned: false,
    url: 'https://example.com/page',
    windowId: 10,
    ...props,
  };
  return browsertabsTab;
};

// `storage.get` takes a key, a list of keys, or an object whose keys are wanted.
const requestedKeys = (keys: JsonObject | string | string[]): string[] => {
  if (typeof keys === 'string') {
    const items: string[] = [keys];
    return items;
  }

  if (Array.isArray(keys)) {
    return keys;
  }

  return Object.keys(keys);
};

// The parameter list, not a payload: `storage.get` takes an optional key, so `undefined` is one of the arguments.
const resolved = <A extends FakeArgument[], R>(fn: (...args: A) => R) => {
  return (...args: A): Promise<R> => {
    const mock = fn(...args);
    return Promise.resolve(mock);
  };
};

const asyncFake = <A extends FakeArgument[], R>(fn: (...args: A) => R) => {
  const wrapped = resolved(fn);
  return vi.fn(wrapped);
};

// Only the four calls the code makes; the whole fake is installed untyped, so it need not be a StorageArea.
const area = (store: Map<string, JsonValue>) => {
  const resolvedResult = resolved((keys?: JsonObject | string | string[] | null) => {
    if (keys === undefined || keys === null) {
      return Object.fromEntries(store);
    }

    const wanted = requestedKeys(keys);
    const out: JsonObject = {};

    for (const key of wanted) {
      if (store.has(key)) {
        out[key] = store.get(key);
      }
    }

    return out;
  });
  const result = {
    get: vi.fn(resolvedResult),
    set: asyncFake((items: JsonObject) => {
      for (const [key, value] of Object.entries(items)) {
        store.set(key, value ?? null);
      }
    }),
    remove: asyncFake((keys: string | string[]) => {
      const wanted = typeof keys === 'string' ? [keys] : keys;

      for (const key of wanted) {
        store.delete(key);
      }
    }),
    clear: asyncFake(() => {
      store.clear();
    }),
  };
  return result;
};

export const installBrowserFake = (): Controls => {
  const controls: Controls = {
    alarms: new Map(),
    captureResult: 'data:image/png;base64,AAAA',
    contentReplies: new Map(),
    contentScripts: [],
    contentThrows: false,
    fireAlarm: () => {
      return undefined;
    },
    fireTabUpdated: () => {
      return undefined;
    },
    granted: new Set(),
    grantOnRequest: true,
    isPopup: false,
    local: new Map(),
    managed: new Map(),
    nativeDisconnectThrows: false,
    nativeReply: {
      ok: true,
      port: 8765,
      token: 'tok',
    },
    nativeSilent: false,
    nativeThenDisconnects: false,
    nativeThrows: false,
    promptDecision: 'decline',
    closeWindow: () => {
      return undefined;
    },
    tabUpdatedListeners: () => {
      return 0;
    },
    promptListeners: () => {
      return 0;
    },
    sent: [],
    session: new Map(),
    tabs: [fakeTab()],
  };

  const alarmListeners: ((alarm: browser.alarms.Alarm) => void)[] = [];

  controls.fireAlarm = (name: string): void => {
    for (const listener of alarmListeners) {
      listener({
        name,
        scheduledTime: 0,
      });
    }
  };

  type UpdatedListener = (tabId: number, change: browser.tabs._OnUpdatedChangeInfo) => void;
  const updatedListeners = new Set<UpdatedListener>();

  controls.fireTabUpdated = (tabId, change): void => {
    const items = [...updatedListeners];

    for (const listener of items) {
      listener(tabId, change);
    }
  };

  controls.tabUpdatedListeners = (): number => {
    return updatedListeners.size;
  };

  const windowClosedListeners = new Set<(windowId: number) => void>();

  controls.closeWindow = (windowId: number): void => {
    for (const listener of windowClosedListeners) {
      listener(windowId);
    }
  };

  const runtimeMessageListeners = new Set<(message: JsonValue) => void>();

  controls.promptListeners = (): number => {
    return runtimeMessageListeners.size + windowClosedListeners.size;
  };

  const dispatchRuntimeMessage = (message: JsonValue): void => {
    const items = [...runtimeMessageListeners];

    for (const listener of items) {
      listener(message);
    }
  };

  // Answers a `?prompt=<origin>` window on the spot per `promptDecision`, as the real popup would.
  const simulatePromptResponse = (url: string | undefined): void => {
    const match = /[?&]prompt=([^&]+)/.exec(url ?? '');

    if (match?.[1] === undefined || controls.promptDecision === 'silent') {
      return;
    }

    const origin = decodeURIComponent(match[1]);
    const allowed = controls.promptDecision === 'allow';

    if (allowed) {
      controls.granted.add(hostPattern(origin));
    }

    if (allowed && origin !== ALL_SITES) {
      controls.local.set('originPolicy', { [origin]: 'allow' });
    }

    dispatchRuntimeMessage({
      allowed,
      origin,
      type: PERMISSION_PROMPT_RESULT,
    });
  };

  let lastGroupId = 0;

  const resolvedResult = resolved(() => {
    return undefined;
  });
  const fake = {
    action: {
      setBadgeBackgroundColor: vi.fn(resolvedResult),
      setBadgeText: asyncFake(() => {
        return undefined;
      }),
    },

    alarms: {
      create: vi.fn((name: string, info: AlarmInfo) => {
        controls.alarms.set(name, {
          name,
          scheduledTime: 0,
          ...info,
        });
      }),
      onAlarm: {
        addListener: (fn: (alarm: browser.alarms.Alarm) => void) => {
          return alarmListeners.push(fn);
        },
      },
    },

    extension: {
      getViews: vi.fn(({ type }: ViewFilter) => {
        const value = controls.isPopup && type === 'popup' ? [window] : [];
        return value;
      }),
    },

    scripting: {
      getRegisteredContentScripts: asyncFake(({ ids }: ScriptFilter) => {
        return controls.contentScripts
          .filter(({ id }) => {
            return ids === undefined || ids.includes(id);
          });
      }),
      registerContentScripts: vi.fn(async (scripts: browser.scripting.RegisteredContentScript[]) => {
        controls.contentScripts.push(...scripts);
        await Promise.resolve();
      }),
    },
    permissions: {
      contains: asyncFake(({ origins }: OriginList) => {
        return origins
          .every((origin) => {
            return controls.granted.has(origin) || controls.granted.has(ALL_SITES);
          });
      }),
      remove: asyncFake(({ origins }: OriginList) => {
        for (const origin of origins) {
          controls.granted.delete(origin);
        }

        return true;
      }),
      request: asyncFake(({ origins }: OriginList) => {
        if (!controls.grantOnRequest) {
          return false;
        }

        for (const origin of origins) {
          controls.granted.add(origin);
        }

        return true;
      }),
    },

    runtime: {
      connectNative: vi.fn(() => {
        if (controls.nativeThrows) {
          throw new Error('no such native application');
        }

        const messageListeners: ((message: JsonValue) => void)[] = [];
        const disconnectListeners: (() => void)[] = [];
        const result = {
          disconnect: vi.fn(() => {
            if (controls.nativeDisconnectThrows) {
              throw new Error('Attempt to postMessage on disconnected port');
            }
          }),
          onDisconnect: {
            addListener: (fn: () => void) => {
              return disconnectListeners.push(fn);
            },
          },
          onMessage: {
            addListener: (fn: (message: JsonValue) => void) => {
              return messageListeners.push(fn);
            },
          },
          postMessage: vi.fn(() => {
            if (controls.nativeSilent) {
              return;
            }

            queueMicrotask(() => {
              if (controls.nativeReply === null) {
                for (const listener of disconnectListeners) {
                  listener();
                }

                return;
              }

              for (const listener of messageListeners) {
                listener(controls.nativeReply);
              }

              if (controls.nativeThenDisconnects) {
                for (const listener of disconnectListeners) {
                  listener();
                }
              }
            });
          }),
        };
        return result;
      }),
      getURL: vi.fn((path: string) => {
        return `moz-extension://claude-code-browser-bridge/${path}`;
      }),
      openOptionsPage: asyncFake(() => {
        return undefined;
      }),
      onInstalled: { addListener: vi.fn() },
      onMessage: {
        addListener: vi.fn((fn: (message: JsonValue) => void) => {
          runtimeMessageListeners.add(fn);
        }),
        removeListener: vi.fn((fn: (message: JsonValue) => void) => {
          runtimeMessageListeners.delete(fn);
        }),
      },
      onStartup: { addListener: vi.fn() },
      sendMessage: asyncFake((message: JsonValue) => {
        dispatchRuntimeMessage(message);
        return undefined;
      }),
    },

    storage: {
      local: area(controls.local),
      managed: {
        get: asyncFake((key: string) => {
          if (controls.managed.size === 0) {
            // Firefox throws rather than returning {} when no policy is configured.
            throw new Error('Managed storage manifest not found');
          }

          const value = controls.managed.has(key) ? { [key]: controls.managed.get(key) } : {};
          return value;
        }),
      },
      onChanged: { addListener: vi.fn() },
      session: area(controls.session),
    },

    tabs: {
      captureVisibleTab: asyncFake(() => {
        return controls.captureResult;
      }),
      create: asyncFake((props: TabProps) => {
        const tab = fakeTab({
          active: props.active ?? true,
          id: 99,
          url: props.url,
        });
        controls.tabs.push(tab);
        return tab;
      }),
      get: asyncFake((id: number) => {
        const tab = controls.tabs
          .find((candidate) => {
            return candidate.id === id;
          });

        if (tab === undefined) {
          throw new Error('No tab with that id');
        }

        return tab;
      }),
      // As Firefox: the tabs move into the group's window, and a bad id rejects before anything moves.
      group: asyncFake(({
        createProperties,
        groupId,
        tabIds,
      }: GroupProps) => {
        const moving = controls.tabs
          .filter(({ id }) => {
            return id !== undefined && tabIds.includes(id);
          });
        const grouped = controls.tabs
          .find((tab) => {
            return tab.groupId === groupId;
          });

        if (tabIds.length === 0 || moving.length !== tabIds.length) {
          throw new Error('Invalid tab ID');
        }

        if (groupId !== undefined && grouped === undefined) {
          throw new Error(`No group with id: ${String(groupId)}`);
        }

        lastGroupId += 1;

        for (const tab of moving) {
          tab.groupId = groupId ?? lastGroupId;
          tab.windowId = grouped?.windowId ?? createProperties?.windowId ?? 10;
        }

        return groupId ?? lastGroupId;
      }),
      onUpdated: {
        addListener: vi.fn((fn: UpdatedListener) => {
          updatedListeners.add(fn);
        }),
        removeListener: vi.fn((fn: UpdatedListener) => {
          updatedListeners.delete(fn);
        }),
      },
      query: asyncFake((info: TabQuery) => {
        return controls.tabs
          .filter((tab) => {
            const wantedWindow = info.windowId === undefined || tab.windowId === info.windowId;
            return (info.active !== true || tab.active) && wantedWindow;
          });
      }),
      goBack: asyncFake(() => {
        return undefined;
      }),
      goForward: asyncFake(() => {
        return undefined;
      }),
      reload: asyncFake(() => {
        return undefined;
      }),
      // Really removes the tab, because the group prunes ids whose tabs have gone.
      remove: asyncFake((id: number) => {
        const index = controls.tabs
          .findIndex((candidate) => {
            return candidate.id === id;
          });

        if (index >= 0) {
          controls.tabs.splice(index, 1);
        }
      }),
      sendMessage: asyncFake((tabId: number, message: ContentRequest) => {
        controls.sent.push({
          message,
          tabId,
        });

        if (controls.contentThrows) {
          throw new Error('Could not establish connection. Receiving end does not exist.');
        }

        const { tool } = message;

        // `has`, not `??`: a reply set to undefined models a content script that answered with nothing.
        if (!controls.contentReplies.has(tool)) {
          const result = {
            data: null,
            ok: true,
          };
          return result;
        }

        const reply = controls.contentReplies.get(tool);
        return typeof reply === 'function' ? reply(message) : reply;
      }),
      update: asyncFake((id: number, props: TabProps) => {
        const tab = controls.tabs
          .find((candidate) => {
            return candidate.id === id;
          });

        if (tab !== undefined && props.url !== undefined) {
          tab.url = props.url;
        }

        if (tab !== undefined && props.active !== undefined) {
          for (const candidate of controls.tabs) {
            candidate.active = false;
          }

          tab.active = props.active;
        }

        return present(tab ?? controls.tabs[0], 'a tab to update');
      }),
    },

    windows: {
      WINDOW_ID_CURRENT: -2,
      onRemoved: {
        addListener: (fn: (windowId: number) => void) => {
          windowClosedListeners.add(fn);
        },
        removeListener: (fn: (windowId: number) => void) => {
          windowClosedListeners.delete(fn);
        },
      },
      create: asyncFake((props: WindowProps) => {
        const tab = fakeTab({
          id: 200,
          url: 'about:blank',
          windowId: 20,
        });
        controls.tabs.push(tab);
        simulatePromptResponse(props.url);
        const result = {
          id: 20,
          tabs: [tab],
        };
        return result;
      }),
      remove: asyncFake(() => {
        return undefined;
      }),
      update: asyncFake(() => {
        return {};
      }),
    },

    // No `tabGroups`: Firefox only offers it to an extension that holds its permission, and this one does not.
  };

  // The fake models only what the code calls, so it is not assignable to the full API surface.
  Reflect.set(globalThis, 'browser', fake);
  return controls;
};

export const uninstallBrowserFake = (): void => {
  Reflect.deleteProperty(globalThis, 'browser');
};
