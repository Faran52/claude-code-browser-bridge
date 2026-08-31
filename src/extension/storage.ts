/**
 * The one place that touches browser.storage's untyped bag. Every read says what it expects to find there.
 *
 * `JsonValue` throughout, because that is what the area holds: everything written here goes through the extension's
 * structured-clone boundary and comes back as data, never as a function or a class instance.
 */
import type { JsonValue } from '@lib/protocol';

export const isNumber = (value: JsonValue): value is number => {
  return typeof value === 'number';
};

export const isString = (value: JsonValue): value is string => {
  return typeof value === 'string';
};

const readFrom = async (
  area: browser.storage.StorageArea,
  key: string,
): Promise<JsonValue> => {
  const bag = await area.get(key) as Record<string, JsonValue>;
  return bag[key] ?? null;
};

export const readLocal = async <T extends JsonValue>(
  key: string,
  accept: (value: JsonValue) => value is T,
): Promise<T | undefined> => {
  const value = await readFrom(browser.storage.local, key);
  return accept(value) ? value : undefined;
};

export const readManaged = async <T extends JsonValue>(
  key: string,
  accept: (value: JsonValue) => value is T,
): Promise<T | undefined> => {
  const value = await readFrom(browser.storage.managed, key);
  return accept(value) ? value : undefined;
};

export const readSession = async <T extends JsonValue>(
  key: string,
  accept: (value: JsonValue) => value is T,
): Promise<T | undefined> => {
  const value = await readFrom(browser.storage.session, key);
  return accept(value) ? value : undefined;
};

export const writeSession = async (key: string, value: JsonValue): Promise<void> => {
  await browser.storage.session.set({ [key]: value });
};
