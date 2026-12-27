// The per-origin allow/deny store, shared by the background's permission gate and the options page.
import { readLocal } from '../storage';

export type OriginPolicy = Record<string, 'allow' | 'deny'>;

const KEY = 'originPolicy';

export const originOf = (url: string): string | null => {
  try {
    const { protocol, origin } = new URL(url);
    return protocol === 'http:' || protocol === 'https:' ? origin : null;
  }
  catch {
    return null;
  }
};

const isOriginPolicy = (value: unknown): value is OriginPolicy => {
  if (typeof value !== 'object' || value === null) {
    return false;
  }

  return Object.values(value)
    .every((entry) => {
      return entry === 'allow' || entry === 'deny';
    });
};

export const readOriginPolicy = async (): Promise<OriginPolicy> => {
  const local = await readLocal(KEY, isOriginPolicy);
  return local ?? {};
};

export const setOriginPolicy = async (origin: string, value: 'allow' | 'deny'): Promise<void> => {
  const policy = await readOriginPolicy();

  await browser.storage.local.set({
    [KEY]: {
      ...policy,
      [origin]: value,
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
  await browser.permissions.remove({ origins: [`${origin}/*`] });
};

// Revokes granted origins too: `decide` falls back to a held permission, so they would stay allowed.
export const clearAllOriginPolicy = async (): Promise<void> => {
  const policy = await readOriginPolicy();
  await browser.storage.local.set({ [KEY]: {} });

  await Promise.all(Object.keys(policy)
    .map((origin) => {
      return browser.permissions.remove({ origins: [`${origin}/*`] });
    }));
};
