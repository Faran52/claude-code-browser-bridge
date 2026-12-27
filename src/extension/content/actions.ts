import { CommandFailure, type JsonObject } from '@lib/protocol';

import { isVisible, resolveRef } from './accessibilityTree';
import { elementAt } from './hitTest';
import { pointAt, ripple } from './indicator';

import type {
  ClickOptions,
  Direction,
  FormInputArgs,
  FormValue,
  ModifierFlag,
  ParsedKey,
  Point,
  PressKeyArgs,
  ScrollArgs,
  TypeArgs,
} from './types';

export interface Target {
  point?: number[] | undefined;
  ref?: string | undefined;
}

export interface Clicked {
  clicked: true;
  x: number;
  y: number;
}

export interface Hovered {
  hovered: true;
  x: number;
  y: number;
}

export interface Dragged {
  dragged: true;
}

export interface Typed {
  typed: number;
}

export interface Pressed {
  pressed: string;
  repeated: number;
}

interface CheckedInput extends JsonObject {
  checked: boolean;
}

interface SelectedInput extends JsonObject {
  selected: string;
}

interface SetInput extends JsonObject {
  set: true;
}

export type FormInputResult = CheckedInput
  | SelectedInput
  | SetInput;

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

interface Placed {
  element: Element;
  x: number;
  y: number;
}

const FRAME_MS = 16;

const centreOf = (element: Element): Point => {
  const rect = element.getBoundingClientRect();
  const result: Point = {
    x: rect.left + rect.width / 2,
    y: rect.top + rect.height / 2,
  };
  return result;
};

// A ref is scrolled into view and clicked at its centre, as Chrome does; a coordinate is taken as given.
export const place = async (target: Target): Promise<Placed> => {
  if (target.ref !== undefined) {
    const element = resolveRef(target.ref);

    element.scrollIntoView({
      behavior: 'instant',
      block: 'center',
      inline: 'center',
    });

    const centre = centreOf(element);
    await pointAt(centre);
    const placed: Placed = {
      element,
      ...centre,
    };
    return placed;
  }

  if (target.point !== undefined) {
    const [x = 0, y = 0] = target.point;

    await pointAt({
      x,
      y,
    });

    return elementAt(document, x, y);
  }

  throw new CommandFailure('INVALID_ARGS', 'Either ref or coordinate parameter is required for this action.');
};

const MODIFIER_FLAGS: Record<string, ModifierFlag> = {
  alt: 'altKey',
  cmd: 'metaKey',
  command: 'metaKey',
  control: 'ctrlKey',
  ctrl: 'ctrlKey',
  meta: 'metaKey',
  shift: 'shiftKey',
  win: 'metaKey',
  windows: 'metaKey',
};

// Chrome spells these as one "+"-joined string, so a model that learnt that spelling still works.
export const modifierFlags = (modifiers: string | undefined): Partial<Record<ModifierFlag, boolean>> => {
  const flags: Partial<Record<ModifierFlag, boolean>> = {};

  for (const part of (modifiers ?? '')
    .toLowerCase()
    .split('+')) {
    const flag = MODIFIER_FLAGS[part.trim()];

    if (flag !== undefined) {
      flags[flag] = true;
    }
  }

  return flags;
};

export const pause = (ms: number): Promise<void> => {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
};

// Chrome's timing, which hover menus and double-click detectors depend on. Skipped in a hidden tab.
const SETTLE_MS = 300;
const PRESS_MS = 12;
const BETWEEN_CLICKS_MS = 100;

const visible = (): boolean => {
  return document.visibilityState === 'visible';
};

// Only HTML elements take focus; an SVG icon or a MathML node is clicked without one.
export const focus = (element: Element): void => {
  if (element instanceof HTMLElement) {
    element.focus();
  }
};

const BUTTONS: Record<'left' | 'middle' | 'right', number> = {
  left: 0,
  middle: 1,
  right: 2,
};

// The whole arrival sequence. A menu listening for mouseenter never sees a bare mousemove.
export const pointerOnto = (element: Element, base: MouseEventInit): void => {
  // enter and over differ only in bubbling, which is the reason a menu picks one over the other.
  const enter = {
    ...base,
    bubbles: false,
  };

  element.dispatchEvent(new PointerEvent('pointerover', {
    ...base,
    pointerType: 'mouse',
  }));

  element.dispatchEvent(new PointerEvent('pointerenter', {
    ...enter,
    pointerType: 'mouse',
  }));

  element.dispatchEvent(new MouseEvent('mouseover', base));
  element.dispatchEvent(new MouseEvent('mouseenter', enter));

  element.dispatchEvent(new PointerEvent('pointermove', {
    ...base,
    pointerType: 'mouse',
  }));

  element.dispatchEvent(new MouseEvent('mousemove', base));
};

export const click = async (args: Target & ClickOptions): Promise<Clicked> => {
  const {
    element,
    x,
    y,
  } = await place(args);

  if (args.ref !== undefined && !isVisible(element)) {
    throw new CommandFailure('NOT_FOUND', 'Element is present but not visible.');
  }

  const button = BUTTONS[args.button ?? 'left'];
  const base = {
    bubbles: true,
    button,
    cancelable: true,
    clientX: x,
    clientY: y,
    ...modifierFlags(args.modifiers),
  };

  ripple(x, y);
  pointerOnto(element, base);

  if (visible()) {
    await pause(SETTLE_MS);
  }

  const count = args.clickCount ?? 1;

  for (let i = 1; i <= count; i += 1) {
    element.dispatchEvent(new PointerEvent('pointerdown', {
      ...base,
      pointerType: 'mouse',
    }));

    element.dispatchEvent(new MouseEvent('mousedown', {
      ...base,
      detail: i,
    }));

    focus(element);
    await pause(PRESS_MS);

    element.dispatchEvent(new PointerEvent('pointerup', {
      ...base,
      pointerType: 'mouse',
    }));

    element.dispatchEvent(new MouseEvent('mouseup', {
      ...base,
      detail: i,
    }));

    element.dispatchEvent(new MouseEvent(button === 2 ? 'contextmenu' : 'click', {
      ...base,
      detail: i,
    }));

    if (i < count) {
      await pause(BETWEEN_CLICKS_MS);
    }
  }

  const clicked: Clicked = {
    clicked: true,
    x,
    y,
  };
  return clicked;
};

export const hover = async (args: Target): Promise<Hovered> => {
  const {
    element,
    x,
    y,
  } = await place(args);

  pointerOnto(element, {
    bubbles: true,
    cancelable: true,
    clientX: x,
    clientY: y,
  });

  const hovered: Hovered = {
    hovered: true,
    x,
    y,
  };
  return hovered;
};

// Five interpolated moves, as Chrome does. A press-then-release at the far end drags nothing.
const DRAG_STEPS = 5;

export const drag = async (from: number[], to: number[]): Promise<Dragged> => {
  const [startX = 0, startY = 0] = from;
  const [endX = 0, endY = 0] = to;

  await pointAt({
    x: startX,
    y: startY,
  });

  const { element } = elementAt(document, startX, startY);

  const at = (x: number, y: number): MouseEventInit => {
    const eventInit: MouseEventInit = {
      bubbles: true,
      cancelable: true,
      clientX: x,
      clientY: y,
    };
    return eventInit;
  };

  const mouseInit = at(startX, startY);
  element.dispatchEvent(new MouseEvent('mousemove', mouseInit));

  element.dispatchEvent(new PointerEvent('pointerdown', {
    ...at(startX, startY),
    pointerType: 'mouse',
  }));

  const pressInit = at(startX, startY);
  element.dispatchEvent(new MouseEvent('mousedown', pressInit));

  // Not awaited: the pointer travels while the drag does.
  void pointAt({
    x: endX,
    y: endY,
  });

  for (let step = 1; step <= DRAG_STEPS; step += 1) {
    const x = startX + (endX - startX) * (step / DRAG_STEPS);
    const y = startY + (endY - startY) * (step / DRAG_STEPS);

    element.dispatchEvent(new PointerEvent('pointermove', {
      ...at(x, y),
      pointerType: 'mouse',
    }));

    const moveInit = at(x, y);
    element.dispatchEvent(new MouseEvent('mousemove', moveInit));
    // A frame between moves: drag handlers that batch on rAF see one position otherwise.
    await pause(FRAME_MS);
  }

  const target = elementAt(document, endX, endY).element;

  target.dispatchEvent(new PointerEvent('pointerup', {
    ...at(endX, endY),
    pointerType: 'mouse',
  }));

  const releaseInit = at(endX, endY);
  target.dispatchEvent(new MouseEvent('mouseup', releaseInit));
  const dragged: Dragged = { dragged: true };
  return dragged;
};

// React installs its own value descriptor; writing through it marks the value seen and onChange never fires.
const setNativeValue = (field: HTMLInputElement | HTMLTextAreaElement, value: string): void => {
  const prototype = field instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype;
  const descriptor = Object.getOwnPropertyDescriptor(prototype, 'value');

  if (descriptor?.set === undefined) {
    field.value = value;
    return;
  }

  descriptor.set.call(field, value);
};

const editable = (element: Element): HTMLInputElement | HTMLTextAreaElement => {
  if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) {
    return element;
  }

  throw new CommandFailure('INVALID_ARGS', `${element.tagName.toLowerCase()} is not a text field.`);
};

// Chrome's `type` and `key` have no target: they go wherever focus already is.
const focused = (): Element => {
  return document.activeElement ?? document.body;
};

export const type = (args: TypeArgs): Typed => {
  const element = focused();

  if (element instanceof HTMLElement && element.isContentEditable) {
    element.focus();
    element.textContent = `${element.textContent}${args.text}`;
    element.dispatchEvent(new InputEvent('input', { bubbles: true }));
    const typed: Typed = { typed: args.text.length };
    return typed;
  }

  const field = editable(element);
  field.focus();

  for (const char of args.text) {
    field.dispatchEvent(new KeyboardEvent('keydown', {
      bubbles: true,
      cancelable: true,
      key: char,
    }));

    setNativeValue(field, field.value + char);

    field.dispatchEvent(new InputEvent('input', {
      bubbles: true,
      data: char,
      inputType: 'insertText',
    }));

    field.dispatchEvent(new KeyboardEvent('keyup', {
      bubbles: true,
      key: char,
    }));
  }

  field.dispatchEvent(new Event('change', { bubbles: true }));

  const result: Typed = { typed: args.text.length };
  return result;
};

// Chrome spells a shortcut "cmd+a" and a sequence "Backspace Delete", so those strings mean the same here.
const parseKey = (spec: string): ParsedKey => {
  const split = spec.lastIndexOf('+');

  if (split === -1) {
    const result: ParsedKey = {
      key: spec,
      modifiers: {},
    };
    return result;
  }

  const held = spec.slice(0, split);
  const outcome: ParsedKey = {
    key: spec.slice(split + 1),
    modifiers: modifierFlags(held),
  };
  return outcome;
};

export const pressKey = (args: PressKeyArgs): Pressed => {
  const element = focused();
  const keys = args.key
    .split(/\s+/)
    .filter((entry) => {
      return entry !== '';
    });

  for (let round = 0; round < (args.repeat ?? 1); round += 1) {
    for (const spec of keys) {
      const { key, modifiers } = parseKey(spec);
      const init = {
        bubbles: true,
        cancelable: true,
        key,
        ...modifiers,
      };
      element.dispatchEvent(new KeyboardEvent('keydown', init));
      element.dispatchEvent(new KeyboardEvent('keyup', init));
    }
  }

  const pressed: Pressed = {
    pressed: args.key,
    repeated: args.repeat ?? 1,
  };
  return pressed;
};

const setValue = (field: HTMLInputElement | HTMLTextAreaElement, value: string): void => {
  field.focus();
  setNativeValue(field, value);
  field.dispatchEvent(new InputEvent('input', { bubbles: true }));
  field.dispatchEvent(new Event('change', { bubbles: true }));
};

const selectOption = (element: HTMLSelectElement, wanted: string): FormInputResult => {
  let matched = 0;

  for (const option of element.options) {
    // Fall back to the label, because a model reading a tree sees labels, not values.
    const hit = option.value === wanted || option.textContent.trim() === wanted;
    option.selected = hit;

    if (hit) {
      matched += 1;
    }
  }

  if (matched === 0) {
    throw new CommandFailure('NOT_FOUND', `No option matches ${wanted}.`);
  }

  element.dispatchEvent(new Event('change', { bubbles: true }));
  const outcome: FormInputResult = { selected: wanted };
  return outcome;
};

const CHECKABLE = new Set(['checkbox', 'radio']);

// A JSON argument carries the string forms as readily as the real ones, so both mean the same here.
const OFF_VALUES = new Set<FormValue>([
  false,
  0,
  '',
  'false',
  '0',
]);

const isOff = (value: FormValue): boolean => {
  return OFF_VALUES.has(value);
};

export const formInput = (args: FormInputArgs): FormInputResult => {
  const element = resolveRef(args.ref);

  if (element instanceof HTMLSelectElement) {
    const text = String(args.value);
    return selectOption(element, text);
  }

  const inputType = element instanceof HTMLInputElement ? element.type.toLowerCase() : '';

  if (element instanceof HTMLInputElement && CHECKABLE.has(inputType)) {
    element.checked = !isOff(args.value);
    element.dispatchEvent(new Event('change', { bubbles: true }));
    const outcome: FormInputResult = { checked: element.checked };
    return outcome;
  }

  setValue(editable(element), String(args.value));
  const result: FormInputResult = { set: true };
  return result;
};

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
  const [x, y] = args.point ?? [];

  // A coordinate scroll targets whatever scrollable box sits under the pointer; without one, the page itself scrolls.
  const container = x === undefined || y === undefined
    ? null
    : scrollableFrom(elementAt(document, x, y).element);

  const [stepX, stepY] = DIRECTIONS[args.direction ?? 'down'];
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

// The nearest ancestor that can actually move, so a scroll over an inner pane does not move the page.
const scrollableFrom = (element: Element): Element | null => {
  let node: Element | null = element;

  while (node !== null && node !== document.body && node !== document.documentElement) {
    if (node.scrollHeight > node.clientHeight || node.scrollWidth > node.clientWidth) {
      return node;
    }

    node = node.parentElement;
  }

  return null;
};
