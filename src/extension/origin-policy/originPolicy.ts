// The per-origin allow/deny store, shared by the background's permission gate and the options page.
import {
  isString,
  readLocal,
  readManaged,
} from '../storage';

import type { JsonValue } from '@lib/protocol';

export type OriginPolicy = Record<string, 'allow'>;

const KEY = 'originPolicy';

// Both a policy entry, for "use any site", and the only host permission Firefox takes screenshots under.
export const ALL_SITES = '<all_urls>';

export const originOf = (url: string): string | null => {
  try {
    const { protocol, origin } = new URL(url);
    return protocol === 'http:' || protocol === 'https:' ? origin : null;
  }
  catch {
    return null;
  }
};

// Host permissions cannot name a port, so one covers every port and only the policy tells them apart.
export const hostPattern = (origin: string): string => {
  if (origin === ALL_SITES) {
    return ALL_SITES;
  }

  const { hostname, protocol } = new URL(origin);
  return `${protocol}//${hostname}/*`;
};

const isOriginPolicy = (value: unknown): value is OriginPolicy => {
  if (typeof value !== 'object' || value === null) {
    return false;
  }

  return Object.values(value)
    .every((entry) => {
      return entry === 'allow';
    });
};

export const readOriginPolicy = async (): Promise<OriginPolicy> => {
  const local = await readLocal(KEY, isOriginPolicy);
  return local ?? {};
};

const isSet = (value: JsonValue): value is NonNullable<JsonValue> => {
  return value !== null;
};

// Null when the administrator set something else than a list, so that a typo cannot switch the blocking off.
export const readBlocklist = async (): Promise<string[] | null> => {
  try {
    const managed = await readManaged('blockedUrlPatterns', isSet);

    if (managed === undefined) {
      return [];
    }

    return Array.isArray(managed) ? managed.filter(isString) : null;
  }
  catch {
    // No managed storage configured is the normal case, and it throws rather than returning {}.
    return [];
  }
};

export const allowOrigin = async (origin: string): Promise<void> => {
  const policy = await readOriginPolicy();

  await browser.storage.local.set({
    [KEY]: {
      ...policy,
      [origin]: 'allow',
    },
  });
};

export const clearOriginPolicy = async (origin: string): Promise<void> => {
  const policy = await readOriginPolicy();
  const next = Object.fromEntries(
    Object.entries(policy)
      .filter(([key]) => {
        return key !== origin;
      }),
  );
  await browser.storage.local.set({ [KEY]: next });

  const pattern = hostPattern(origin);
  const isShared = Object.keys(next)
    .some((key) => {
      return hostPattern(key) === pattern;
    });

  // Another port of the same host may still be allowed, and it stands on the same permission.
  if (!isShared) {
    await browser.permissions.remove({ origins: [pattern] });
  }
};

export const clearAllOriginPolicy = async (): Promise<void> => {
  const policy = await readOriginPolicy();
  await browser.storage.local.set({ [KEY]: {} });
  const patterns = Object.keys(policy).map(hostPattern);
  await browser.permissions.remove({ origins: [...new Set([...patterns, ALL_SITES])] });
};
