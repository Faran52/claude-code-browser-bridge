import {
  type Command,
  CommandFailure,
  fail,
  type JsonObject,
  type JsonValue,
  messageOf,
  ok,
  type Part,
  type Result,
} from '@lib/protocol';
import {
  type BackgroundTool,
  parseCommand,
  type ParsedCommand,
  type WireArgs,
} from '@lib/tools';

import { captureFrame, gifCreator } from './gif';
import {
  capture,
  forgetViewport,
  recall,
  toCss,
} from './screenshot';
import {
  assertAllowed,
  assertAllowedInteractive,
  assertInGroup,
  context,
  createTab,
  forget,
  type IdentifiedTab,
  members,
  resolveAllowedTab,
  resolveTab,
  sendToContent,
} from './tabs';

interface BackgroundToolMatch {
  tool: Exclude<BackgroundTool, 'computer'>;
}

type BackgroundCommand = Extract<ParsedCommand, BackgroundToolMatch>;

// These extend JsonObject because an interface has no index signature, so `route` could not return it otherwise.
interface Landed extends JsonObject {
  tabId: number;
  url: string | undefined;
}

// History lands wherever it lands, so an unapproved destination is withheld rather than reported.
interface LandedWithheld extends JsonObject {
  tabId: number;
  withheld: true;
}

type Navigated = Landed | LandedWithheld;

interface TabIdentity extends JsonObject {
  active: boolean | undefined;
  id: number;
  windowId: number | undefined;
}

interface TabSeen extends TabIdentity {
  title: string | undefined;
  url: string | undefined;
}

// url and title are page content, so they are withheld unless that origin was approved.
interface TabWithheld extends TabIdentity {
  withheld: true;
}

type TabSummary = TabSeen | TabWithheld;

const MAX_LABEL_CHARS = 40;

// Turns a wire command into a result. An unexpected throw still becomes a structured error.
export const dispatch = async (command: Command): Promise<Result> => {
  try {
    const parsed = parseCommand(command.tool, command.args);

    if (!parsed.ok) {
      throw new CommandFailure('INVALID_ARGS', parsed.issues);
    }

    const routed = await route(parsed.command, command.sessionId);
    return ok(command.id, routed);
  }
  catch (error) {
    if (error instanceof CommandFailure) {
      return fail(command.id, error.code, error.message);
    }

    const errorMessage = messageOf(error);
    return fail(command.id, 'SCRIPT_ERROR', errorMessage);
  }
};

// The exhaustive switch makes a new background tool without a handler a compile error.
const route = async (command: ParsedCommand, sessionId: string): Promise<JsonValue> => {
  const tabId = tabOf(command);

  switch (command.tool) {
    case 'gif_creator':
    case 'navigate':
    case 'reload':
    case 'resize_window':
    case 'tabs_close_mcp':
    case 'tabs_context_mcp':

    case 'tabs_create_mcp': {
      return await runInBackground(command, tabId, sessionId);
    }

    case 'computer': {
      if (command.args.action === 'screenshot' || command.args.action === 'zoom') {
        const parts = await screenshot(command.args, command.args.tabId, sessionId);
        await captureFrame(sessionId, command.args.tabId, label(command.args));
        return parts;
      }

      break;
    }

    case 'file_upload': {
      const coordinate = await mapPoint(command.args.tabId, command.args.coordinate);
      return await sendToContent(sessionId, tabId, {
        args: {
          ...command.args,
          coordinate,
        },
        kind: 'command',
        tool: 'file_upload',
      });
    }

    case 'browser_press_and_hold': {
      const coordinate = await mapPoint(command.args.tabId, command.args.coordinate);
      const held = await sendToContent(sessionId, tabId, {
        args: {
          ...command.args,
          coordinate,
        },
        kind: 'command',
        tool: 'browser_press_and_hold',
      });
      await captureFrame(sessionId, command.args.tabId, 'press and hold', coordinate);
      return held;
    }

    default: {
      break;
    }
  }

  if (command.tool !== 'computer') {
    return await sendToContent(sessionId, tabId, {
      ...command,
      kind: 'command',
    });
  }

  const { tabId: target } = command.args;
  const forwarded = await mapCoordinates(command.args, target);
  const data = await sendToContent(sessionId, target, {
    args: forwarded,
    kind: 'command',
    tool: 'computer',
  });
  await captureFrame(sessionId, target, label(forwarded), forwarded.coordinate, forwarded.start_coordinate);
  return data;
};

const tabOf = (command: ParsedCommand): number | undefined => {
  return 'tabId' in command.args ? command.args.tabId : undefined;
};

// What a recorded frame is captioned with.
const label = (args: WireArgs<'computer'>): string => {
  const verb = args.action.replace(/_/g, ' ');
  return args.text === undefined ? verb : `${verb}: ${args.text.slice(0, MAX_LABEL_CHARS)}`;
};

// Chrome accepts a bare host and fills in the scheme. A local server rarely speaks https.
const withScheme = (url: string): string => {
  // `localhost:3000` reads as a scheme too, so a colon followed by a port number is not one.
  if (/^[a-z][a-z0-9+.-]*:(?!\d+(?:[/?#]|$))/i.test(url)) {
    return url;
  }

  const isLocal = /^(?:localhost|127\.0\.0\.1)(?:[:/?#]|$)/i.test(url);
  return `${isLocal ? 'http' : 'https'}://${url}`;
};

// Best effort: where the page cannot be reached the navigation still runs, and says so if it is held.
const discardUnsaved = async (sessionId: string, tab: IdentifiedTab): Promise<void> => {
  // Checked here because `sendToContent` would otherwise ask the user to approve a page being left.
  const isReachable = tab.url !== undefined && await allowed(tab.url);

  if (!isReachable) {
    return;
  }

  try {
    await sendToContent(sessionId, tab.id, {
      args: { tabId: tab.id },
      kind: 'command',
      tool: 'discard_changes',
    });
  }
  catch {
    // No content script, so nothing here can answer for the page.
  }
};

// A page holding the tab with a dialog never reports a load, and reporting the new url would be untrue.
const assertMoved = async (tab: IdentifiedTab, url: string): Promise<void> => {
  const found = await browser.tabs.get(tab.id);

  if (found.url === tab.url && found.url !== new URL(url).href) {
    throw new CommandFailure(
      'TIMEOUT',
      'The tab is still on its old page. The site may be slow, or the page may be asking about unsaved changes. '
      + 'Pass force:true to discard them.',
    );
  }
};

const navigate = async (
  args: WireArgs<'navigate'>,
  tabId: number | undefined,
  sessionId: string,
): Promise<Navigated> => {
  if (args.url === 'back' || args.url === 'forward') {
    if (tabId === undefined) {
      throw new CommandFailure('INVALID_ARGS', 'tabId is required for url:"back"/"forward".');
    }

    const tab = await resolveTab(tabId);
    await assertInGroup(sessionId, tab.id);

    if (args.force === true) {
      await discardUnsaved(sessionId, tab);
    }

    await whileLoading(tab.id, async () => {
      if (args.url === 'back') {
        await browser.tabs.goBack(tab.id);
      }
      else {
        await browser.tabs.goForward(tab.id);
      }
    });

    await forgetViewport(tab.id);

    // The destination is only known after the step, and history can land on an origin nobody approved.
    const found = await browser.tabs.get(tab.id);
    const reached = found.url;
    const visible = reached !== undefined && await allowed(reached);
    const navigated: Navigated = {
      tabId: tab.id,
      ...visible ? { url: reached } : { withheld: true },
    };
    return navigated;
  }

  const url = withScheme(args.url);
  const tab = await resolveTab(tabId);
  await assertInGroup(sessionId, tab.id);
  await assertAllowedInteractive(url);

  if (args.force === true) {
    await discardUnsaved(sessionId, tab);
  }

  const loaded = await whileLoading(tab.id, () => {
    return browser.tabs.update(tab.id, { url });
  });

  if (!loaded) {
    await assertMoved(tab, url);
  }

  await forgetViewport(tab.id);
  const result: Navigated = {
    tabId: tab.id,
    url,
  };
  return result;
};

const screenshot = async (args: WireArgs<'computer'>, tabId: number, sessionId: string): Promise<Part[]> => {
  const tab = await resolveAllowedTab(sessionId, tabId);

  if (args.action === 'zoom' && args.region === undefined) {
    throw new CommandFailure(
      'INVALID_ARGS',
      'Region parameter is required for zoom action and must be [x0, y0, x1, y1]',
    );
  }

  const region = args.region === undefined ? undefined : await mapRegion(tab.id, args.region);

  return await capture(sessionId, tab, {
    fullPage: args.full_page,
    region,
    scale: args.scale,
  });
};

// A region names screenshot pixels, so it is mapped to CSS first, exactly as a click is.
const mapRegion = async (tabId: number, region: number[]): Promise<number[]> => {
  const map = await recall(tabId);

  if (map === undefined) {
    return region;
  }

  const [
    x0 = 0,
    y0 = 0,
    x1 = 0,
    y1 = 0,
  ] = region;
  const items: number[] = [...toCss(x0, y0, map), ...toCss(x1, y1, map)];
  return items;
};

const mapPoint = async (tabId: number, point: number[] | undefined): Promise<number[] | undefined> => {
  const map = await recall(tabId);

  if (map === undefined || point === undefined) {
    return point;
  }

  const [x = 0, y = 0] = point;
  return toCss(x, y, map);
};

// Coordinates arrive in screenshot pixel space; they are translated once here, before the page sees them.
const mapCoordinates = async (command: WireArgs<'computer'>, tabId: number): Promise<WireArgs<'computer'>> => {
  const coordinate = await mapPoint(tabId, command.coordinate);
  const start = await mapPoint(tabId, command.start_coordinate);
  const wireArgs: WireArgs<'computer'> = {
    ...command,
    ...coordinate === undefined ? {} : { coordinate },
    ...start === undefined ? {} : { start_coordinate: start },
  };
  return wireArgs;
};

const runInBackground = async (
  command: BackgroundCommand,
  tabId: number | undefined,
  sessionId: string,
): Promise<JsonValue> => {
  switch (command.tool) {
    case 'navigate': {
      const navigated = await navigate(command.args, tabId, sessionId);
      await captureFrame(sessionId, navigated.tabId, 'navigate');
      return navigated;
    }

    case 'reload': {
      const { bypassCache } = command.args;
      const tab = await resolveAllowedTab(sessionId, tabId);

      await whileLoading(tab.id, () => {
        return browser.tabs.reload(tab.id, { bypassCache: bypassCache === true });
      });

      const payload: JsonValue = { reloaded: tab.id };
      return payload;
    }

    case 'resize_window': {
      const { height, width } = command.args;
      const tab = await resolveTab(tabId);
      await assertInGroup(sessionId, tab.id);

      if (tab.windowId === undefined) {
        throw new CommandFailure('TAB_GONE', 'Tab has no window.');
      }

      await browser.windows.update(tab.windowId, {
        height,
        width,
      });

      await forgetViewport(tab.id);
      const payload: JsonValue = {
        height,
        width,
      };
      return payload;
    }

    case 'tabs_context_mcp': {
      const { createIfEmpty } = command.args;
      const group = await context(sessionId, createIfEmpty === true);
      const described = await describe(group.tabIds);
      const payload: JsonValue = {
        ...group,
        tabs: described,
      };
      return payload;
    }

    case 'tabs_create_mcp': {
      const created = await createTab(sessionId);
      const tabIds = await members(sessionId);
      const described = await describe(tabIds);
      const payload: JsonValue = {
        tabId: created,
        tabs: described,
      };
      return payload;
    }

    case 'gif_creator': {
      return await gifCreator(sessionId, command.args);
    }

    case 'tabs_close_mcp': {
      const { tabId: target } = command.args;
      await assertInGroup(sessionId, target);
      await browser.tabs.remove(target);
      await forget(sessionId, target);
      await forgetViewport(target);
      const payload: JsonValue = { closed: target };
      return payload;
    }
  }
};

// url and title are page content, so they are withheld unless that origin was approved.
const describe = async (tabIds: number[]): Promise<TabSummary[]> => {
  return await Promise.all(tabIds
    .map(async (id): Promise<TabSummary> => {
      const tab = await browser.tabs.get(id);
      const visible = tab.url !== undefined && await allowed(tab.url);
      const identity = {
        active: tab.active,
        id,
        windowId: tab.windowId,
      };
      const summary: TabSummary = visible
        ? {
            ...identity,
            title: tab.title,
            url: tab.url,
          }
        : {
            ...identity,
            withheld: true,
          };
      return summary;
    }));
};

const allowed = async (url: string): Promise<boolean> => {
  try {
    await assertAllowed(url);
    return true;
  }
  catch {
    return false;
  }
};

const LOAD_TIMEOUT_MS = 20_000;

// The listener goes on before `act`: a cached page reports complete before a later-attached one exists.
const whileLoading = <T>(tabId: number, act: () => Promise<T>): Promise<boolean> => {
  return new Promise((resolve, reject) => {
    const stop = (): void => {
      browser.tabs.onUpdated.removeListener(listener);
      clearTimeout(timer);
    };

    const listener = (changedId: number, change: browser.tabs._OnUpdatedChangeInfo): void => {
      if (changedId === tabId && change.status === 'complete') {
        stop();
        resolve(true);
      }
    };

    // Resolve rather than fail: a page that never finishes loading is still worth acting on.
    const timer = setTimeout(() => {
      stop();
      resolve(false);
    }, LOAD_TIMEOUT_MS);

    browser.tabs.onUpdated.addListener(listener);

    // A navigation that never started has nothing to report, and would otherwise hold the listener for the timeout.
    void (async () => {
      try {
        await act();
      }
      catch (error) {
        stop();
        const reason = messageOf(error);
        reject(error instanceof Error ? error : new Error(reason));
      }
    })();
  });
};
