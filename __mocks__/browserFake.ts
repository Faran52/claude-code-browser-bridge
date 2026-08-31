import { vi } from 'vitest';

import { PERMISSION_PROMPT_RESULT } from '@lib/protocol';

import { present } from './present';

import type {
  ContentResponse,
  JsonObject,
  JsonValue,
} from '@lib/protocol';
import type { ContentRequest } from '@lib/tools';

export type ContentReply = ContentResponse
  | ((request: ContentRequest) => ContentResponse)
  | undefined;

export interface Controls {
  alarms: Map<string, browser.alarms.Alarm>;
  captureResult: string;
  fireAlarm: (name: string) => void;
  // Drives `tabs.onUpdated`, which is how `waitForLoad` learns a navigation finished.
  fireTabUpdated: (tabId: number, change: browser.tabs._OnUpdatedChangeInfo) => void;
  // How many `tabs.onUpdated` listeners are attached: a wait that settled must leave none.
  tabUpdatedListeners: () => number;
  granted: Set<string>;
  grantOnRequest: boolean;
  // Drives `extension.getViews({ type: 'popup' })`, which is how the options page tells popup from tab.
  isPopup: boolean;
  local: Map<string, JsonValue>;
  managed: Map<string, JsonValue>;
  // How the simulated grant popup answers `windows.create`; 'silent' never answers, for the timeout test.
  promptDecision: 'allow' | 'decline' | 'silent';
  // Replies keyed by tool name; anything unset returns `{ ok: true, data: null }`. A function is
  // called with the request, for a tool whose answer depends on its arguments.
  contentReplies: Map<string, ContentReply>;
  contentThrows: boolean;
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
  sent: { message: ContentRequest;
    tabId: number; }[];
}

/**
 * An in-memory stand-in for the WebExtension APIs this extension touches.
 *
 * Deliberately a real fake rather than a pile of per-test `vi.fn()`s: storage actually stores, so
 * a test can drive `setOriginPolicy` and then read the decision back through `decide`, which is
 * what makes these tests worth having. Only behaviour the code relies on is modelled.
 */
// Fills in the fields the code never reads, so a fixture is a real Tab rather than an assertion.
export const fakeTab = (props: Partial<browser.tabs.Tab> = {}): browser.tabs.Tab => {
  return {
    active: true,
    attention: false,
    audible: false,
    discarded: false,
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
};

// `storage.get` takes a key, a list of keys, or an object whose keys are wanted; read as three cases rather than a
// nested ternary, which reads as one condition until you count the colons.
const requestedKeys = (keys: JsonObject | string | string[]): string[] => {
  if (typeof keys === 'string') {
    return [keys];
  }

  if (Array.isArray(keys)) {
    return keys;
  }

  return Object.keys(keys);
};

/**
 * The real `browser.*` API returns promises, so the fake does too. A wrapper rather than `async` on each method: a body
 * with nothing to await is not an async function, which is what `require-await` reports, and saying "resolved promise
 * around a synchronous body" once is closer to what these are than repeating `async` twenty-two times.
 */
// The parameter list, not a payload: `storage.get` takes an optional key, so `undefined` is one of the arguments.
const resolved = <A extends (JsonValue | undefined)[], R>(fn: (...args: A) => R) => {
  return (...args: A): Promise<R> => {
    return Promise.resolve(fn(...args));
  };
};

// Only the four calls the code makes; the whole fake is installed untyped, so it need not be a StorageArea.
const area = (store: Map<string, JsonValue>) => {
  return {
    get: vi.fn(resolved((keys?: JsonObject | string | string[] | null) => {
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
    })),
    set: vi.fn(resolved((items: JsonObject) => {
      for (const [key, value] of Object.entries(items)) {
        store.set(key, value ?? null);
      }
    })),
    remove: vi.fn(resolved((keys: string | string[]) => {
      for (const key of typeof keys === 'string' ? [keys] : keys) {
        store.delete(key);
      }
    })),
    clear: vi.fn(resolved(() => {
      store.clear();
    })),
  };
};

export const installBrowserFake = (): Controls => {
  const controls: Controls = {
    alarms: new Map(),
    captureResult: 'data:image/png;base64,AAAA',
    contentReplies: new Map(),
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
    tabUpdatedListeners: () => {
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
    for (const listener of [...updatedListeners]) {
      listener(tabId, change);
    }
  };
  controls.tabUpdatedListeners = (): number => {
    return updatedListeners.size;
  };

  const runtimeMessageListeners = new Set<(message: JsonValue) => void>();
  const dispatchRuntimeMessage = (message: JsonValue): void => {
    for (const listener of [...runtimeMessageListeners]) {
      listener(message);
    }
  };

  // Models the standalone grant popup a real user would click, without loading `options.html` for it: a window
  // opened for `?prompt=<origin>` answers on the spot per `promptDecision`, exactly as that popup would report back.
  const simulatePromptResponse = (url: string | undefined): void => {
    const match = /[?&]prompt=([^&]+)/.exec(url ?? '');
    if (match?.[1] === undefined || controls.promptDecision === 'silent') {
      return;
    }
    const origin = decodeURIComponent(match[1]);
    const allowed = controls.promptDecision === 'allow';
    if (allowed) {
      controls.granted.add(`${origin}/*`);
      controls.local.set('originPolicy', { [origin]: 'allow' });
    }
    dispatchRuntimeMessage({
      allowed,
      origin,
      type: PERMISSION_PROMPT_RESULT,
    });
  };

  const fake = {
    action: {
      setBadgeBackgroundColor: vi.fn(resolved(() => {
        return undefined;
      })),
      setBadgeText: vi.fn(resolved(() => {
        return undefined;
      })),
    },

    alarms: {
      create: vi.fn((name: string, info: { periodInMinutes?: number }) => {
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
      getViews: vi.fn(({ type }: { type?: string }) => {
        return controls.isPopup && type === 'popup' ? [window] : [];
      }),
    },

    permissions: {
      contains: vi.fn(resolved(({ origins }: { origins: string[] }) => {
        return origins.every((origin) => {
          return controls.granted.has(origin);
        });
      })),
      remove: vi.fn(resolved(({ origins }: { origins: string[] }) => {
        for (const origin of origins) {
          controls.granted.delete(origin);
        }
        return true;
      })),
      request: vi.fn(resolved(({ origins }: { origins: string[] }) => {
        if (!controls.grantOnRequest) {
          return false;
        }
        for (const origin of origins) {
          controls.granted.add(origin);
        }
        return true;
      })),
    },

    runtime: {
      connectNative: vi.fn(() => {
        if (controls.nativeThrows) {
          throw new Error('no such native application');
        }
        const messageListeners: ((message: JsonValue) => void)[] = [];
        const disconnectListeners: (() => void)[] = [];
        return {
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
      }),
      getURL: vi.fn((path: string) => {
        return `moz-extension://claude-firefox/${path}`;
      }),
      openOptionsPage: vi.fn(resolved(() => {
        return undefined;
      })),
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
      sendMessage: vi.fn(resolved((message: JsonValue) => {
        dispatchRuntimeMessage(message);
        return undefined;
      })),
    },

    storage: {
      local: area(controls.local),
      managed: {
        get: vi.fn(resolved((key: string) => {
          if (controls.managed.size === 0) {
            // Firefox throws rather than returning {} when no policy is configured.
            throw new Error('Managed storage manifest not found');
          }
          return controls.managed.has(key) ? { [key]: controls.managed.get(key) } : {};
        })),
      },
      onChanged: { addListener: vi.fn() },
      session: area(controls.session),
    },

    tabs: {
      captureVisibleTab: vi.fn(resolved(() => {
        return controls.captureResult;
      })),
      create: vi.fn(resolved((props: { active?: boolean;
        url?: string; }) => {
        const tab = fakeTab({
          active: props.active ?? true,
          id: 99,
          url: props.url,
        });
        controls.tabs.push(tab);
        return tab;
      })),
      get: vi.fn(resolved((id: number) => {
        const tab = controls.tabs.find((candidate) => {
          return candidate.id === id;
        });
        if (tab === undefined) {
          throw new Error('No tab with that id');
        }
        return tab;
      })),
      onUpdated: {
        addListener: vi.fn((fn: UpdatedListener) => {
          updatedListeners.add(fn);
        }),
        removeListener: vi.fn((fn: UpdatedListener) => {
          updatedListeners.delete(fn);
        }),
      },
      query: vi.fn(resolved((info: { active?: boolean;
        windowId?: number; }) => {
        return controls.tabs.filter((tab) => {
          const wantedWindow = info.windowId === undefined || tab.windowId === info.windowId;
          return (info.active !== true || tab.active) && wantedWindow;
        });
      })),
      goBack: vi.fn(resolved(() => {
        return undefined;
      })),
      goForward: vi.fn(resolved(() => {
        return undefined;
      })),
      reload: vi.fn(resolved(() => {
        return undefined;
      })),
      // Actually removes: the tab group prunes ids whose tabs have gone, and a remove that left
      // the tab in place would make that impossible to exercise.
      remove: vi.fn(resolved((id: number) => {
        const index = controls.tabs.findIndex((candidate) => {
          return candidate.id === id;
        });
        if (index >= 0) {
          controls.tabs.splice(index, 1);
        }
      })),
      sendMessage: vi.fn(resolved((tabId: number, message: ContentRequest) => {
        controls.sent.push({
          message,
          tabId,
        });
        if (controls.contentThrows) {
          throw new Error('Could not establish connection');
        }
        const { tool } = message;
        // `has`, not `??`: a reply explicitly set to undefined models a content script that
        // answered with nothing, which is a case the router has to handle.
        if (!controls.contentReplies.has(tool)) {
          return {
            data: null,
            ok: true,
          };
        }
        const reply = controls.contentReplies.get(tool);
        return typeof reply === 'function' ? reply(message) : reply;
      })),
      update: vi.fn(resolved((id: number, props: { active?: boolean;
        url?: string; }) => {
        const tab = controls.tabs.find((candidate) => {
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
      })),
    },

    windows: {
      WINDOW_ID_CURRENT: -2,
      create: vi.fn(resolved((props: { url?: string }) => {
        const tab = fakeTab({
          id: 200,
          url: 'about:blank',
          windowId: 20,
        });
        controls.tabs.push(tab);
        simulatePromptResponse(props.url);
        return {
          id: 20,
          tabs: [tab],
        };
      })),
      remove: vi.fn(resolved(() => {
        return undefined;
      })),
      update: vi.fn(resolved(() => {
        return {};
      })),
    },

    // No `tabGroups`: Firefox's is recent and may not be there, and enforcement must never depend
    // on it. A test that wants it assigns one.
  };

  // The fake models only what the code calls, so it is not assignable to the full API surface.
  Reflect.set(globalThis, 'browser', fake);
  return controls;
};

export const uninstallBrowserFake = (): void => {
  Reflect.deleteProperty(globalThis, 'browser');
};
