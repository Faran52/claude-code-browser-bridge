import { CommandFailure } from '@lib/protocol';

import { isVisible, resolveRef } from './accessibilityTree';
import { realmOf, toTopPage } from './frames';
import { elementAt } from './hitTest';
import { pointAt, ripple } from './indicator';

import type {
  ClickOptions,
  ModifierFlag,
  Point,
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

interface Placed {
  element: Element;
  // Where to draw the overlay: x and y are measured inside the element's own frame.
  marker: Point;
  x: number;
  y: number;
}

const FRAME_MS = 16;

export const centreOf = (element: Element): Point => {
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
    const marker = toTopPage(element, centre);
    await pointAt(marker);
    const placed: Placed = {
      element,
      marker,
      ...centre,
    };
    return placed;
  }

  if (target.point !== undefined) {
    const [x = 0, y = 0] = target.point;
    const marker: Point = {
      x,
      y,
    };
    await pointAt(marker);
    const placed: Placed = {
      ...elementAt(document, x, y),
      marker,
    };
    return placed;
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

  if (modifiers === undefined) {
    return flags;
  }

  for (const part of modifiers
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

const FOCUSABLE = [
  'a[href]',
  'button',
  'input',
  'select',
  'textarea',
  '[tabindex]',
  '[contenteditable]:not([contenteditable="false"])',
].join(', ');

// As a real press does: a paragraph in an editor or an icon in a button hands focus to what holds it.
export const focus = (element: Element): void => {
  const target = element.closest<HTMLElement>(FOCUSABLE);
  target?.focus();
};

// Synthetic clicks leave the caret where it was, so text typed next would land in the wrong place.
const placeCaret = (element: Element, x: number, y: number): void => {
  const editor = element.closest<HTMLElement>('[contenteditable]');

  if (editor?.isContentEditable !== true) {
    return;
  }

  const caret = element.ownerDocument.caretPositionFromPoint(x, y);

  if (caret !== null) {
    realmOf(element)
      .getSelection()
      ?.collapse(caret.offsetNode, caret.offset);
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
    marker,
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

  ripple(marker.x, marker.y);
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
    placeCaret(element, x, y);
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

    // Browsers derive this from real clicks only.
    if (i === 2 && button === 0) {
      element.dispatchEvent(new MouseEvent('dblclick', {
        ...base,
        detail: i,
      }));
    }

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

  const start = elementAt(document, startX, startY);
  const { element } = start;

  // Events carry coordinates of the frame they fire in.
  const at = (x: number, y: number): MouseEventInit => {
    const eventInit: MouseEventInit = {
      bubbles: true,
      cancelable: true,
      clientX: x + start.x - startX,
      clientY: y + start.y - startY,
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

  const end = elementAt(document, endX, endY);
  const releaseInit: MouseEventInit = {
    bubbles: true,
    cancelable: true,
    clientX: end.x,
    clientY: end.y,
  };

  end.element.dispatchEvent(new PointerEvent('pointerup', {
    ...releaseInit,
    pointerType: 'mouse',
  }));

  end.element.dispatchEvent(new MouseEvent('mouseup', releaseInit));
  const dragged: Dragged = { dragged: true };
  return dragged;
};
