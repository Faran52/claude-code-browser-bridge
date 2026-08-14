import { CommandFailure } from '@shared';

import { originOf, readOriginPolicy } from '../originPolicy';

export type Decision = 'allow' | 'deny' | 'managed-deny' | 'prompt';

// The store itself lives one level up so the options page can reach it without importing from the
// background; re-exported here because this is the gate's own vocabulary.
export {
  originOf,
  setOriginPolicy,
} from '../originPolicy';

/**
 * Pattern grammar for the managed blocklist: matched against hostname plus path, `*` is any run of
 * characters, case-insensitive, a leading scheme or `www.` is ignored, a bare domain means the
 * whole domain.
 */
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

/**
 * `https://www.Example.com/A/b?q=1` becomes `example.com/a/b`. The root path keeps its slash: a
 * bare pattern expands to `domain/*`, so stripping it would make `example.com` miss
 * `https://example.com/`.
 */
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

/** Managed blocklist, then the user's own decision, then prompt. The managed list wins outright. */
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

/** Throws unless the URL is permitted *and* the host permission is actually held right now. */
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

  // Firefox 127+ lets a user revoke a host permission at any time, so a stored allow is a record
  // of intent, not proof of access. Ask the browser every call.
  const granted = await browser.permissions.contains({ origins: [`${origin}/*`] });
  if (!granted) {
    throw new CommandFailure(
      'PERMISSION_REQUIRED',
      `Host permission for ${origin} is not currently granted. Re-grant it from the extension.`,
    );
  }
};

const managedBlocklist = async (): Promise<string[]> => {
  try {
    const managed = await browser.storage.managed.get('blockedUrlPatterns') as { blockedUrlPatterns?: string[] };
    return managed.blockedUrlPatterns ?? [];
  }
  catch {
    // No managed storage configured is the normal case, and it throws rather than returning {}.
    return [];
  }
};
