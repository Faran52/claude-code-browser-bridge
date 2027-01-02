import { centreOf, place } from './actions';
import { realmOf } from './frames';
import { elementAt } from './hitTest';

import type { JsonObject } from '@lib/protocol';
import type { Direction, ScrollArgs } from './types';

export interface ScrolledTo extends JsonObject {
  scrolled: true;
  x: number;
  y: number;
}

interface ElementScroll extends JsonObject {
  scrollLeft: number;
  scrollTop: number;
}

interface WindowScroll extends JsonObject {
  scrollX: number;
  scrollY: number;
}

export type ScrollResult = ElementScroll
  | WindowScroll;

export const scrollTo = async (ref: string): Promise<ScrolledTo> => {
  const { element } = await place({ ref });
  const scrolledTo: ScrolledTo = {
    scrolled: true,
    ...centreOf(element),
  };
  return scrolledTo;
};

const TICK_PX = 100;
const DEFAULT_TICKS = 3;

const DIRECTIONS: Record<Direction, [number, number]> = {
  down: [0, 1],
  left: [-1, 0],
  right: [1, 0],
  up: [0, -1],
};

export const scroll = (args: ScrollArgs): ScrollResult => {
  const distance = (args.amount ?? DEFAULT_TICKS) * TICK_PX;

  // A coordinate scroll targets whatever scrollable box sits under the pointer; without one, the page itself scrolls.
  const [stepX, stepY] = DIRECTIONS[args.direction ?? 'down'];
  const container = args.point === undefined ? null : scrollableAt(args.point, stepX !== 0);

  const deltaX = stepX * distance;
  const deltaY = stepY * distance;

  if (container === null) {
    window.scrollBy({
      behavior: 'instant',
      left: deltaX,
      top: deltaY,
    });

    const outcome: ScrollResult = {
      scrollX: window.scrollX,
      scrollY: window.scrollY,
    };
    return outcome;
  }

  container.scrollLeft += deltaX;
  container.scrollTop += deltaY;
  const result: ScrollResult = {
    scrollLeft: container.scrollLeft,
    scrollTop: container.scrollTop,
  };
  return result;
};

const scrollableAt = (point: number[], sideways: boolean): Element | null => {
  const [x = 0, y = 0] = point;
  const { element } = elementAt(document, x, y);
  return scrollableFrom(element, sideways);
};

// The nearest ancestor that can actually move, so a scroll over an inner pane does not move the page.
const scrollableFrom = (element: Element, sideways: boolean): Element | null => {
  for (
    let node: Element | null = element;
    node !== null && node !== document.documentElement;
    node = node.parentElement
  ) {
    if (canScroll(node, sideways)) {
      return node;
    }
  }

  return null;
};

// Content that merely spills out of a box does not make it scroll. A body hands its overflow to the root.
const canScroll = (node: Element, sideways: boolean): boolean => {
  const overflows = sideways ? node.scrollWidth > node.clientWidth : node.scrollHeight > node.clientHeight;

  if (!overflows || node === node.ownerDocument.body) {
    return false;
  }

  if (node === node.ownerDocument.documentElement) {
    return true;
  }

  const { overflowX, overflowY } = realmOf(node).getComputedStyle(node);
  const overflow = sideways ? overflowX : overflowY;
  return overflow === 'auto' || overflow === 'scroll';
};
