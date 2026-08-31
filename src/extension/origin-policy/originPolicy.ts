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
  return Object.values(value).every((entry) => {
    return entry === 'allow' || entry === 'deny';
  });
};

export const readOriginPolicy = async (): Promise<OriginPolicy> => {
  return await readLocal(KEY, isOriginPolicy) ?? {};
};

export const setOriginPolicy = async (origin: string, value: 'allow' | 'deny'): Promise<void> => {
  await browser.storage.local.set({
    [KEY]: {
      ...await readOriginPolicy(),
      [origin]: value,
    },
  });
};

export const clearOriginPolicy = async (origin: string): Promise<void> => {
  const next = Object.fromEntries(
    Object.entries(await readOriginPolicy()).filter(([key]) => {
      return key !== origin;
    }),
  );
  await browser.storage.local.set({ [KEY]: next });
  await browser.permissions.remove({ origins: [`${origin}/*`] });
};

// Revokes every individually granted origin too: `decide()` falls back to a held permission when no policy is
// stored, so leaving those granted would silently keep every one of them allowed after "clearing" the list.
export const clearAllOriginPolicy = async (): Promise<void> => {
  const policy = await readOriginPolicy();
  await browser.storage.local.set({ [KEY]: {} });
  await Promise.all(Object.keys(policy).map((origin) => {
    return browser.permissions.remove({ origins: [`${origin}/*`] });
  }));
};
