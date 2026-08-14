// The per-origin allow/deny store, shared by the background's permission gate and the options page.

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

export const readOriginPolicy = async (): Promise<OriginPolicy> => {
  const { [KEY]: policy } = await browser.storage.local.get(KEY) as { originPolicy?: OriginPolicy };
  return policy ?? {};
};

export const setOriginPolicy = async (origin: string, value: 'allow' | 'deny'): Promise<void> => {
  await browser.storage.local.set({ [KEY]: { ...await readOriginPolicy(), [origin]: value } });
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
