import {
  CommandFailure,
  fail,
  isToolName,
  ok,
  TOOL_SCHEMAS,
  TOOL_TARGET,
} from '@shared';

import { assertAllowed, decide } from './permissions';
import { capture } from './screenshot';
import { resolveTab, sendToContent } from './tabs';

import type {
  Command,
  Result,
  ToolArgs,
  ToolName,
} from '@shared';

/** zod has already checked these args; the cast names the shape it proved. */
const as = <N extends ToolName>(args: unknown): ToolArgs<N> => {
  return args as ToolArgs<N>;
};

/** Turns a wire command into a result. An unexpected throw still becomes a structured error. */
export const dispatch = async (command: Command): Promise<Result> => {
  try {
    if (!isToolName(command.tool)) {
      throw new CommandFailure('INVALID_ARGS', `Unknown tool "${command.tool}".`);
    }

    const parsed = TOOL_SCHEMAS[command.tool].safeParse(command.args ?? {});
    if (!parsed.success) {
      throw new CommandFailure('INVALID_ARGS', parsed.error.issues.map((i) => {
        return i.message;
      }).join('; '));
    }

    const args: unknown = parsed.data;
    const tabId = (args as { tabId?: number }).tabId;

    const data = TOOL_TARGET[command.tool] === 'content'
      ? await sendToContent(tabId, { args, kind: 'command', tool: command.tool })
      : await runInBackground(command.tool, args, tabId);

    return ok(command.id, data);
  }
  catch (error) {
    if (error instanceof CommandFailure) {
      return fail(command.id, error.code, error.message);
    }
    return fail(command.id, 'SCRIPT_ERROR', error instanceof Error ? error.message : String(error));
  }
};

const runInBackground = async (
  tool: ToolName,
  args: unknown,
  tabId: number | undefined,
): Promise<unknown> => {
  switch (tool) {
    case 'browser_navigate': {
      const { url, waitUntil } = as<'browser_navigate'>(args);
      const tab = await resolveTab(tabId);
      await assertAllowed(url);
      await browser.tabs.update(tab.id, { url });
      await waitForLoad(tab.id, waitUntil ?? 'complete');
      return { tabId: tab.id, url };
    }

    case 'browser_reload': {
      const { bypassCache } = as<'browser_reload'>(args);
      const tab = await resolveTab(tabId);
      if (tab.url === undefined) {
        throw new CommandFailure('TAB_GONE', 'Tab has no URL.');
      }
      await assertAllowed(tab.url);
      await browser.tabs.reload(tab.id, { bypassCache: bypassCache === true });
      await waitForLoad(tab.id, 'complete');
      return { reloaded: tab.id };
    }

    case 'browser_screenshot': {
      const { fullPage } = as<'browser_screenshot'>(args);
      const tab = await resolveTab(tabId);
      if (tab.url === undefined) {
        throw new CommandFailure('TAB_GONE', 'Tab has no URL.');
      }
      await assertAllowed(tab.url);
      return await capture(tab, fullPage === true);
    }

    case 'browser_tabs': {
      const tabs = await browser.tabs.query({});
      // id and active stay so browser_tab_select still works; url and title are the page's
      // content and are withheld unless that origin was approved.
      return await Promise.all(tabs.map(async (t) => {
        const visible = t.url !== undefined && await decide(t.url) === 'allow';
        return {
          active: t.active,
          id: t.id,
          windowId: t.windowId,
          ...visible ? { title: t.title, url: t.url } : { withheld: true },
        };
      }));
    }

    case 'browser_tab_new': {
      const { active, url } = as<'browser_tab_new'>(args);
      if (url !== undefined) {
        await assertAllowed(url);
      }
      const created = await browser.tabs.create({
        active: active !== false,
        ...(url === undefined ? {} : { url }),
      });
      return { id: created.id, url: created.url };
    }

    case 'browser_tab_close': {
      const { tabId: target } = as<'browser_tab_close'>(args);
      await browser.tabs.remove(target);
      return { closed: target };
    }

    case 'browser_tab_select': {
      const { tabId: target } = as<'browser_tab_select'>(args);
      const tab = await browser.tabs.update(target, { active: true });
      await browser.windows.update(tab.windowId ?? browser.windows.WINDOW_ID_CURRENT, { focused: true });
      return { focused: target };
    }

    default: {
      // Only reachable by mis-wiring TOOL_TARGET, which is what this arm exists to catch.
      throw new CommandFailure('INVALID_ARGS', `${tool} is not a background tool.`);
    }
  }
};

const LOAD_TIMEOUT_MS = 20_000;

const waitForLoad = (tabId: number, until: 'complete' | 'interactive'): Promise<void> => {
  return new Promise((resolve) => {
    const done = (): void => {
      browser.tabs.onUpdated.removeListener(listener);
      clearTimeout(timer);
      resolve();
    };

    const listener = (changedId: number, change: browser.tabs._OnUpdatedChangeInfo): void => {
      // 'interactive' never reaches onUpdated as a status, so it settles on the first status tick.
      if (changedId === tabId && (change.status === 'complete' || until === 'interactive')) {
        done();
      }
    };

    // Resolving on timeout rather than failing: a page that never finishes loading is still worth
    // acting on, and the individual tool has its own timeout anyway.
    const timer = setTimeout(done, LOAD_TIMEOUT_MS);
    browser.tabs.onUpdated.addListener(listener);
  });
};
