import { CommandFailure } from '@lib/protocol';

import { originOf, readOriginPolicy } from '../../origin-policy';
import { isString, readManaged } from '../../storage';

import type { PermissionPromptResult } from '@lib/protocol';

export type Decision = 'allow' | 'deny' | 'managed-deny' | 'prompt';

// Matches Chrome's own 30s wait on its permission popup before it counts the call as declined.
const PROMPT_TIMEOUT_MS = 30_000;

// A call already waiting on this origin is reused, so a second command never stacks a second window.
const inFlight = new Map<string, Promise<boolean>>();

/**
 * Opens the grant popup and waits for it to answer or time out. The listener is added per call, not at module load,
 * since the fake `browser` global a test installs does not exist yet when this file is first imported. The message is
 * trusted the way `content/index.ts` trusts one: only our own options page ever sends it, on this channel.
 */
const promptForAccess = async (origin: string): Promise<boolean> => {
  const waiting = inFlight.get(origin);
  if (waiting !== undefined) {
    return waiting;
  }

  const asked = new Promise<boolean>((resolve) => {
    let windowId: number | undefined;

    const settle = (allowed: boolean): void => {
      clearTimeout(timer);
      browser.runtime.onMessage.removeListener(listener);
      resolve(allowed);
    };

    const listener = (message: PermissionPromptResult): undefined => {
      if (message.origin === origin) {
        settle(message.allowed);
      }
      return undefined;
    };

    // A user who never answers otherwise leaves the popup sitting open forever: the background is what notices.
    const timer = setTimeout(() => {
      settle(false);
      void closeOrphanedPrompt(windowId);
    }, PROMPT_TIMEOUT_MS);

    browser.runtime.onMessage.addListener(listener);
    void (async () => {
      try {
        const created = await browser.windows.create({
          height: 290,
          type: 'popup',
          url: browser.runtime.getURL(`options.html?prompt=${encodeURIComponent(origin)}`),
          width: 420,
        });
        windowId = created.id;
      }
      catch {
        settle(false);
      }
    })();
  });

  inFlight.set(origin, asked);
  try {
    return await asked;
  }
  finally {
    inFlight.delete(origin);
  }
};

const closeOrphanedPrompt = async (windowId: number | undefined): Promise<void> => {
  if (windowId === undefined) {
    return;
  }
  try {
    await browser.windows.remove(windowId);
  }
  catch {
    // Already closed by the user at the same moment the timeout fired.
  }
};

// Re-exported so the options page reaches the store without importing from the background.
export {
  originOf,
  setOriginPolicy,
} from '../../origin-policy';

// Matched against hostname plus path: * is any run, case-insensitive, scheme and trailing slash ignored.
export const matchesPattern = (pattern: string, url: string): boolean => {
  const target = normalise(url);
  if (target === null) {
    return false;
  }

  let cleaned = pattern.trim().toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/^www\./, '');
  if (cleaned === '') {
    return false;
  }
  if (!cleaned.includes('/')) {
    cleaned = `${cleaned}/*`;
  }

  const source = cleaned
    .split('*')
    .map((part) => {
      return part.replace(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);
    })
    .join('.*');

  return new RegExp(`^${source}$`).test(target);
};

// The root keeps its slash: a bare pattern expands to domain/*, so stripping it would miss the origin root.
const normalise = (url: string): string | null => {
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
    const path = parsed.pathname.toLowerCase();
    return `${host}${path.length > 1 ? path.replace(/\/$/, '') : path}`;
  }
  catch {
    return null;
  }
};

// Managed blocklist, then the user's own decision, then whatever Firefox already granted (an explicit per-site
// request, or a single "Allow all sites" covering it), then prompt. The managed list wins outright.
export const decide = async (url: string): Promise<Decision> => {
  const origin = originOf(url);
  if (origin === null) {
    return 'deny';
  }

  const blocked = await managedBlocklist();
  if (blocked.some((pattern) => {
    return matchesPattern(pattern, url);
  })) {
    return 'managed-deny';
  }

  const policy = (await readOriginPolicy())[origin];
  if (policy !== undefined) {
    return policy;
  }

  const granted = await browser.permissions.contains({ origins: [`${origin}/*`] });
  return granted ? 'allow' : 'prompt';
};

// Throws unless the URL is permitted *and* the host permission is actually held right now.
export const assertAllowed = async (url: string): Promise<void> => {
  const origin = originOf(url);
  if (origin === null) {
    throw new CommandFailure('PERMISSION_REQUIRED', `${url} is not a site this extension can drive.`);
  }

  const decision = await decide(url);
  if (decision === 'managed-deny') {
    throw new CommandFailure('PERMISSION_REQUIRED', `${url} is blocked by administrator policy.`);
  }
  if (decision === 'deny') {
    throw new CommandFailure('PERMISSION_REQUIRED', `Access to ${origin} was denied.`);
  }
  if (decision === 'prompt') {
    throw new CommandFailure(
      'PERMISSION_REQUIRED',
      `${origin} has not been approved. Open the extension and grant access, then retry.`,
    );
  }

  // Firefox 127+ lets a user revoke at any time, so a stored allow is intent, not access. Ask the browser every call.
  const granted = await browser.permissions.contains({ origins: [`${origin}/*`] });
  if (!granted) {
    throw new CommandFailure(
      'PERMISSION_REQUIRED',
      `Host permission for ${origin} is not currently granted. Re-grant it from the extension.`,
    );
  }
};

/**
 * `assertAllowed` alone for a site nobody has ever decided about: a passive listing such as `describe()` must
 * never pop a window just to report a tab's title. `navigate` and `resolveAllowedTab` want the popup, so they call
 * this instead, which pauses for a decision before falling through to the same checks and the same error text.
 */
export const assertAllowedInteractive = async (url: string): Promise<void> => {
  const origin = originOf(url);
  if (origin !== null && await decide(url) === 'prompt') {
    await promptForAccess(origin);
  }
  await assertAllowed(url);
};

const isPatternList = (value: unknown): value is string[] => {
  return Array.isArray(value) && value.every(isString);
};

const managedBlocklist = async (): Promise<string[]> => {
  try {
    return await readManaged('blockedUrlPatterns', isPatternList) ?? [];
  }
  catch {
    // No managed storage configured is the normal case, and it throws rather than returning {}.
    return [];
  }
};
