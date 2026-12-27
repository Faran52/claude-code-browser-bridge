// A capture is device-resolution then shrunk, so its pixels match neither grid. Each capture's shape is recorded.
import { readSession, writeSession } from '../../storage';

import type { JsonObject } from '@lib/protocol';

export interface ViewportMap extends JsonObject {
  screenshotHeight: number;
  screenshotWidth: number;
  viewportHeight: number;
  viewportWidth: number;
}

interface ViewportRecord extends JsonObject {
  map: ViewportMap;
  tabId: number;
}

const KEY = 'viewportMaps';

// Both axes independently: rounding lets the two ratios differ.
export const toCss = (x: number, y: number, map: ViewportMap): [number, number] => {
  const items: [number, number] = [
    Math.round(x * map.viewportWidth / map.screenshotWidth),
    Math.round(y * map.viewportHeight / map.screenshotHeight),
  ];
  return items;
};

const isRecord = (value: unknown): value is ViewportRecord => {
  if (typeof value !== 'object' || value === null) {
    return false;
  }

  const isValid = typeof Reflect.get(value, 'tabId') === 'number' && isMap(Reflect.get(value, 'map'));
  return isValid;
};

const isMap = (value: unknown): value is ViewportMap => {
  if (typeof value !== 'object' || value === null) {
    return false;
  }

  const fields: (keyof ViewportMap)[] = [
    'screenshotHeight',
    'screenshotWidth',
    'viewportHeight',
    'viewportWidth',
  ];
  return fields
    .every((field) => {
      return typeof Reflect.get(value, field) === 'number';
    });
};

const isRecords = (value: unknown): value is ViewportRecord[] => {
  return Array.isArray(value) && value.every(isRecord);
};

const readAll = async (): Promise<ViewportRecord[]> => {
  const session = await readSession(KEY, isRecords);
  return session ?? [];
};

export const rememberViewport = async (tabId: number, map: ViewportMap): Promise<void> => {
  const all = await readAll();
  const others = (all)
    .filter((record) => {
      return record.tabId !== tabId;
    });

  await writeSession(KEY, [...others, {
    map,
    tabId,
  }]);
};

export const recall = async (tabId: number): Promise<ViewportMap | undefined> => {
  const all = await readAll();
  return (all)
    .find((record) => {
      return record.tabId === tabId;
    })?.map;
};

// A navigation or a resize invalidates the mapping: the shot the model is holding is of the old page.
export const forgetViewport = async (tabId: number): Promise<void> => {
  const all = await readAll();

  await writeSession(KEY, (all)
    .filter((record) => {
      return record.tabId !== tabId;
    }));
};
