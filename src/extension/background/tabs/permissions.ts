import { CommandFailure } from '@lib/protocol';

import { originOf, readOriginPolicy } from '../../origin-policy';
import { isString, readManaged } from '../../storage';

export type Decision = 'allow' | 'deny' | 'managed-deny' | 'prompt';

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

// Managed blocklist, then the user's own decision, then prompt. The managed list wins outright.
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

  return (await readOriginPolicy())[origin] ?? 'prompt';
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
