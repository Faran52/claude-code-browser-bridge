// The one place that touches browser.storage's untyped bag. Every read says what it expects to find there.

export const isNumber = (value: unknown): value is number => {
  return typeof value === 'number';
};

export const isString = (value: unknown): value is string => {
  return typeof value === 'string';
};

const readFrom = async (
  area: browser.storage.StorageArea,
  key: string,
): Promise<unknown> => {
  const bag: Record<string, unknown> = await area.get(key);
  return bag[key];
};

export const readLocal = async <T>(
  key: string,
  accept: (value: unknown) => value is T,
): Promise<T | undefined> => {
  const value = await readFrom(browser.storage.local, key);
  return accept(value) ? value : undefined;
};

export const readManaged = async <T>(
  key: string,
  accept: (value: unknown) => value is T,
): Promise<T | undefined> => {
  const value = await readFrom(browser.storage.managed, key);
  return accept(value) ? value : undefined;
};

export const readSession = async <T>(
  key: string,
  accept: (value: unknown) => value is T,
): Promise<T | undefined> => {
  const value = await readFrom(browser.storage.session, key);
  return accept(value) ? value : undefined;
};

export const writeSession = async (key: string, value: unknown): Promise<void> => {
  await browser.storage.session.set({ [key]: value });
};
