import {
  CommandFailure,
  fail,
  messageOf,
  ok,
} from '@lib/protocol';
import { parseCommand } from '@lib/tools';

import { captureFrame, gifCreator } from './gif';
import {
  capture,
  forgetViewport,
  recall,
  toCss,
} from './screenshot';
import {
  assertAllowed,
  assertInGroup,
  context,
  createTab,
  forget,
  members,
  resolveAllowedTab,
  resolveTab,
  sendToContent,
} from './tabs';

import type {
  Command,
  JsonObject,
  JsonValue,
  Part,
  Result,
} from '@lib/protocol';
import type {
  BackgroundTool,
  ParsedCommand,
  WireArgs,
} from '@lib/tools';

type BackgroundCommand = Extract<ParsedCommand, { tool: Exclude<BackgroundTool, 'computer'> }>;

// Every shape below is answered to the caller and serialised onto the wire, so each says it is a JSON payload:
// an interface carries no index signature otherwise, and would not be assignable to what `route` returns.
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

// Turns a wire command into a result. An unexpected throw still becomes a structured error.
export const dispatch = async (command: Command): Promise<Result> => {
  try {
    const parsed = parseCommand(command.tool, command.args);
    if (!parsed.ok) {
      throw new CommandFailure('INVALID_ARGS', parsed.issues);
    }

    return ok(command.id, await route(parsed.command));
  }
  catch (error) {
    if (error instanceof CommandFailure) {
      return fail(command.id, error.code, error.message);
    }
    return fail(command.id, 'SCRIPT_ERROR', messageOf(error));
  }
};

// The exhaustive switch makes a new background tool without a handler a compile error.
const route = async (command: ParsedCommand): Promise<JsonValue> => {
  const tabId = tabOf(command);

  switch (command.tool) {
    case 'gif_creator':
    case 'navigate':
    case 'reload':
    case 'resize_window':
    case 'tabs_close_mcp':
    case 'tabs_context_mcp':
    case 'tabs_create_mcp': {
      return await runInBackground(command, tabId);
    }
    case 'computer': {
      if (command.args.action === 'screenshot' || command.args.action === 'zoom') {
        return await screenshot(command.args, command.args.tabId);
      }
      break;
    }
    default: {
      break;
    }
  }

  if (command.tool !== 'computer') {
    return await sendToContent(tabId, { ...command, kind: 'command' });
  }

  const { tabId: target } = command.args;
  const forwarded = await mapCoordinates(command.args, target);
  const data = await sendToContent(target, { args: forwarded, kind: 'command', tool: 'computer' });
  await captureFrame(target, label(forwarded), forwarded.coordinate);
  return data;
};

const tabOf = (command: ParsedCommand): number | undefined => {
  return 'tabId' in command.args ? command.args.tabId : undefined;
};

// What a recorded frame is captioned with.
const label = (args: WireArgs<'computer'>): string => {
  const verb = args.action.replace(/_/g, ' ');
  return args.text === undefined ? verb : `${verb}: ${args.text.slice(0, 40)}`;
};

// Chrome accepts a bare host and fills in the scheme, so a model that types one is not punished.
const withScheme = (url: string): string => {
  return /^[a-z][a-z0-9+.-]*:/i.test(url) ? url : `https://${url}`;
};

const navigate = async (args: WireArgs<'navigate'>, tabId: number | undefined): Promise<Navigated> => {
  if (args.url === 'back' || args.url === 'forward') {
    if (tabId === undefined) {
      throw new CommandFailure('INVALID_ARGS', 'tabId is required for url:"back"/"forward".');
    }
    const tab = await resolveTab(tabId);
    await assertInGroup(tab.id);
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
    const reached = (await browser.tabs.get(tab.id)).url;
    const visible = reached !== undefined && await allowed(reached);
    return { tabId: tab.id, ...visible ? { url: reached } : { withheld: true } };
  }

  const url = withScheme(args.url);
  const tab = await resolveTab(tabId);
  await assertInGroup(tab.id);
  await assertAllowed(url);
  await whileLoading(tab.id, () => {
    return browser.tabs.update(tab.id, { url });
  });
  await forgetViewport(tab.id);
  return { tabId: tab.id, url };
};

const screenshot = async (args: WireArgs<'computer'>, tabId: number): Promise<Part[]> => {
  const tab = await resolveAllowedTab(tabId);

  if (args.action === 'zoom' && args.region === undefined) {
    throw new CommandFailure(
      'INVALID_ARGS',
      'Region parameter is required for zoom action and must be [x0, y0, x1, y1]',
    );
  }
  return await capture(tab, {
    fullPage: args.full_page,
    region: args.region === undefined ? undefined : await mapRegion(tab.id, args.region),
  });
};

// A region names screenshot pixels, so it is mapped to CSS first, exactly as a click is.
const mapRegion = async (tabId: number, region: number[]): Promise<number[]> => {
  const map = await recall(tabId);
  if (map === undefined) {
    return region;
  }
  const [x0 = 0, y0 = 0, x1 = 0, y1 = 0] = region;
  return [...toCss(x0, y0, map), ...toCss(x1, y1, map)];
};

// Coordinates arrive in screenshot pixel space; they are translated once here, before the page sees them.
const mapCoordinates = async (command: WireArgs<'computer'>, tabId: number): Promise<WireArgs<'computer'>> => {
  if (command.coordinate === undefined && command.start_coordinate === undefined) {
    return command;
  }

  const map = await recall(tabId);
  if (map === undefined) {
    return command;
  }

  const translate = (point: number[]): number[] => {
    const [x = 0, y = 0] = point;
    return toCss(x, y, map);
  };

  return {
    ...command,
    ...command.coordinate === undefined ? {} : { coordinate: translate(command.coordinate) },
    ...command.start_coordinate === undefined ? {} : { start_coordinate: translate(command.start_coordinate) },
  };
};

const runInBackground = async (command: BackgroundCommand, tabId: number | undefined): Promise<JsonValue> => {
  switch (command.tool) {
    case 'navigate': {
      return await navigate(command.args, tabId);
    }

    case 'reload': {
      const { bypassCache } = command.args;
      const tab = await resolveAllowedTab(tabId);
      await whileLoading(tab.id, () => {
        return browser.tabs.reload(tab.id, { bypassCache: bypassCache === true });
      });
      return { reloaded: tab.id };
    }

    case 'resize_window': {
      const { height, width } = command.args;
      const tab = await resolveTab(tabId);
      await assertInGroup(tab.id);
      if (tab.windowId === undefined) {
        throw new CommandFailure('TAB_GONE', 'Tab has no window.');
      }
      await browser.windows.update(tab.windowId, { height, width });
      await forgetViewport(tab.id);
      return { height, width };
    }

    case 'tabs_context_mcp': {
      const { createIfEmpty } = command.args;
      const group = await context(createIfEmpty === true);
      return { ...group, tabs: await describe(group.tabIds) };
    }

    case 'tabs_create_mcp': {
      const created = await createTab();
      return { tabId: created, tabs: await describe(await members()) };
    }

    case 'gif_creator': {
      return await gifCreator(command.args);
    }

    case 'tabs_close_mcp': {
      const { tabId: target } = command.args;
      await assertInGroup(target);
      await browser.tabs.remove(target);
      await forget(target);
      await forgetViewport(target);
      return { closed: target };
    }
  }
};

// url and title are page content, so they are withheld unless that origin was approved.
const describe = async (tabIds: number[]): Promise<TabSummary[]> => {
  return await Promise.all(tabIds.map(async (id) => {
    const tab = await browser.tabs.get(id);
    const visible = tab.url !== undefined && await allowed(tab.url);
    return {
      active: tab.active,
      id,
      windowId: tab.windowId,
      ...visible ? { title: tab.title, url: tab.url } : { withheld: true },
    };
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
// Generic rather than naming a return type: this waits for a load and discards the value, whatever it was.
const whileLoading = <T>(tabId: number, act: () => Promise<T>): Promise<void> => {
  return new Promise((resolve, reject) => {
    const stop = (): void => {
      browser.tabs.onUpdated.removeListener(listener);
      clearTimeout(timer);
    };

    const listener = (changedId: number, change: browser.tabs._OnUpdatedChangeInfo): void => {
      if (changedId === tabId && change.status === 'complete') {
        stop();
        resolve();
      }
    };

    // Resolve rather than fail: a page that never finishes loading is still worth acting on.
    const timer = setTimeout(() => {
      stop();
      resolve();
    }, LOAD_TIMEOUT_MS);

    browser.tabs.onUpdated.addListener(listener);

    // A navigation that never started has nothing to report, and would otherwise hold the listener for the timeout.
    void (async () => {
      try {
        await act();
      }
      catch (error) {
        stop();
        reject(error instanceof Error ? error : new Error(messageOf(error)));
      }
    })();
  });
};
