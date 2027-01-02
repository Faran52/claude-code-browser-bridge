import {
  CommandFailure,
  type JsonValue,
  type PermissionPromptResult,
} from '@lib/protocol';

import {
  ALL_SITES,
  hostPattern,
  originOf,
  readOriginPolicy,
} from '../../origin-policy';
import { isString, readManaged } from '../../storage';

export type Decision = 'allow' | 'managed-deny' | 'prompt' | 'unsupported';

// Matches Chrome's own 30s wait on its permission popup before it counts the call as declined.
const PROMPT_TIMEOUT_MS = 30_000;

// A call already waiting on this origin is reused, so a second command never stacks a second window.
const inFlight = new Map<string, Promise<boolean>>();

// The listener is added per call, because the `browser` global a test installs does not exist at import.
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
      browser.windows.onRemoved.removeListener(closed);
      resolve(allowed);
    };

    const listener = (message: PermissionPromptResult): undefined => {
      if (message.origin === origin) {
        settle(message.allowed);
      }

      return undefined;
    };

    // Closing the window is an answer too, and without this it would be waited out.
    const closed = (removedId: number): void => {
      if (removedId === windowId) {
        settle(false);
      }
    };

    // A user who never answers otherwise leaves the popup sitting open forever: the background is what notices.
    const timer = setTimeout(() => {
      settle(false);
      void closeOrphanedPrompt(windowId);
    }, PROMPT_TIMEOUT_MS);

    browser.runtime.onMessage.addListener(listener);
    browser.windows.onRemoved.addListener(closed);

    void (async () => {
      try {
        const created = await browser.windows.create({
          height: 360,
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

// Matched against hostname plus path: * is any run, case-insensitive, scheme and trailing slash ignored.
export const matchesPattern = (pattern: string, url: string): boolean => {
  const target = normalise(url);

  if (target === null) {
    return false;
  }

  let cleaned = pattern
    .trim()
    .toLowerCase()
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
    const host = parsed.hostname
      .toLowerCase()
      .replace(/^www\./, '');
    const path = parsed.pathname.toLowerCase();
    return `${host}${path.length > 1 ? path.replace(/\/$/, '') : path}`;
  }
  catch {
    return null;
  }
};

// The managed blocklist wins outright, then the user's own decision.
export const decide = async (url: string): Promise<Decision> => {
  const origin = originOf(url);

  if (origin === null) {
    return 'unsupported';
  }

  const blocked = await managedBlocklist();

  if (blocked
    .some((pattern) => {
      return matchesPattern(pattern, url);
    })) {
    return 'managed-deny';
  }

  const policy = await readOriginPolicy();

  if (policy[origin] === undefined && policy[ALL_SITES] === undefined) {
    return 'prompt';
  }

  // A stored allow is intent, not access: Firefox lets a user take the permission back at any time.
  const granted = await browser.permissions.contains({ origins: [hostPattern(origin)] });
  return granted ? 'allow' : 'prompt';
};

// Firefox leaves the address out of a tab this extension may not read, and no address is never allowed.
export const assertAllowed = async (url = ''): Promise<void> => {
  const decision = await decide(url);

  if (decision === 'unsupported') {
    throw new CommandFailure('PERMISSION_REQUIRED', `${url} is not a site this extension can drive.`);
  }

  if (decision === 'managed-deny') {
    throw new CommandFailure('PERMISSION_REQUIRED', `${url} is blocked by administrator policy.`);
  }

  if (decision === 'prompt') {
    throw new CommandFailure(
      'PERMISSION_REQUIRED',
      `${url} has not been approved. The user can allow it from the extension, then retry.`,
    );
  }
};

// Separate from `assertAllowed` so that a passive listing never pops a window just to report a tab's title.
export const assertAllowedInteractive = async (url: string): Promise<void> => {
  const decision = await decide(url);

  if (decision === 'prompt') {
    const { origin } = new URL(url);
    await promptForAccess(origin);
  }

  await assertAllowed(url);
};

// Firefox takes pictures only for an extension that may read every site. Which sites may be used is still asked.
export const assertCanCapture = async (): Promise<void> => {
  const wanted = { origins: [ALL_SITES] };
  const isHeld = await browser.permissions.contains(wanted);

  if (isHeld) {
    return;
  }

  const isGranted = await promptForAccess(ALL_SITES);

  if (!isGranted) {
    throw new CommandFailure(
      'PERMISSION_REQUIRED',
      'Firefox only allows screenshots once the user turns them on, and they have not. '
      + 'read_page and get_page_text work without them.',
    );
  }
};

const isList = (value: JsonValue): value is JsonValue[] => {
  return Array.isArray(value);
};

const managedBlocklist = async (): Promise<string[]> => {
  try {
    const managed = await readManaged('blockedUrlPatterns', isList);
    const entries = managed ?? [];
    return entries.filter(isString);
  }
  catch {
    // No managed storage configured is the normal case, and it throws rather than returning {}.
    return [];
  }
};
