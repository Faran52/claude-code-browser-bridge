import { CommandFailure } from '@shared/protocol';

import { isVisible, resolveRef } from './accessibilityTree';
import { pointAt, ripple } from './indicator';

interface Targeting {
  ref?: string;
  selector?: string;
}

/** A ref names the node the model saw; a selector is the escape hatch when it never snapshotted. */
export const locate = ({ ref, selector }: Targeting): Element => {
  if (ref !== undefined) {
    return resolveRef(ref);
  }
  if (selector !== undefined) {
    const found = document.querySelector(selector);
    if (found === null) {
      throw new CommandFailure('NOT_FOUND', `No element matches ${selector}.`);
    }
    return found;
  }
  throw new CommandFailure('INVALID_ARGS', 'Provide either ref or selector.');
};

const scrollIntoView = async (element: Element): Promise<void> => {
  element.scrollIntoView({ behavior: 'instant', block: 'center', inline: 'center' });
  await pointAt(element);
};

const modifierFlags = (modifiers: string[] | undefined): Partial<MouseEventInit> => {
  const set = new Set(modifiers ?? []);
  return {
    altKey: set.has('Alt'),
    ctrlKey: set.has('Control'),
    metaKey: set.has('Meta'),
    shiftKey: set.has('Shift'),
  };
};

export const click = async (args: Targeting & {
  button?: 'left' | 'middle' | 'right';
  clickCount?: number;
  modifiers?: string[];
}): Promise<unknown> => {
  const element = locate(args);
  if (!isVisible(element)) {
    throw new CommandFailure('NOT_FOUND', 'Element is present but not visible.');
  }
  await scrollIntoView(element);

  const rect = element.getBoundingClientRect();
  const x = rect.left + rect.width / 2;
  const y = rect.top + rect.height / 2;
  const button = { left: 0, middle: 1, right: 2 }[args.button ?? 'left'];
  const base = { bubbles: true, button, cancelable: true, clientX: x, clientY: y, ...modifierFlags(args.modifiers) };

  ripple(x, y);
  element.dispatchEvent(new PointerEvent('pointerdown', { ...base, pointerType: 'mouse' }));
  element.dispatchEvent(new MouseEvent('mousedown', base));
  (element as HTMLElement).focus();
  element.dispatchEvent(new PointerEvent('pointerup', { ...base, pointerType: 'mouse' }));
  element.dispatchEvent(new MouseEvent('mouseup', base));

  for (let i = 0; i < (args.clickCount ?? 1); i += 1) {
    element.dispatchEvent(new MouseEvent(button === 2 ? 'contextmenu' : 'click', { ...base, detail: i + 1 }));
  }

  return { clicked: true, x, y };
};

export const hover = async (args: Targeting): Promise<unknown> => {
  const element = locate(args);
  await scrollIntoView(element);
  const rect = element.getBoundingClientRect();
  const base = {
    bubbles: true,
    cancelable: true,
    clientX: rect.left + rect.width / 2,
    clientY: rect.top + rect.height / 2,
  };
  element.dispatchEvent(new PointerEvent('pointerover', { ...base, pointerType: 'mouse' }));
  element.dispatchEvent(new MouseEvent('mouseover', base));
  element.dispatchEvent(new MouseEvent('mousemove', base));
  return { hovered: true };
};

/**
 * Assign through the prototype's setter: React installs its own `value` descriptor, and writing
 * through that marks the value already-seen, so `onChange` never fires and the field reverts.
 */
const setNativeValue = (field: HTMLInputElement | HTMLTextAreaElement, value: string): void => {
  const prototype = field instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype;
  const descriptor = Object.getOwnPropertyDescriptor(prototype, 'value');

  if (descriptor?.set === undefined) {
    field.value = value;
    return;
  }
  Reflect.apply(descriptor.set, field, [value]);
};

const editable = (element: Element): HTMLInputElement | HTMLTextAreaElement => {
  if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) {
    return element;
  }
  throw new CommandFailure('INVALID_ARGS', `${element.tagName.toLowerCase()} is not a text field.`);
};

export const type = async (args: Targeting & {
  clear?: boolean;
  submit?: boolean;
  text: string;
}): Promise<unknown> => {
  const element = locate(args);
  await scrollIntoView(element);

  if ((element as HTMLElement).isContentEditable) {
    const host = element as HTMLElement;
    host.focus();
    if (args.clear === true) {
      host.textContent = '';
    }
    host.textContent = `${host.textContent}${args.text}`;
    host.dispatchEvent(new InputEvent('input', { bubbles: true }));
    return { typed: args.text.length };
  }

  const field = editable(element);
  field.focus();
  if (args.clear === true) {
    setNativeValue(field, '');
    field.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'deleteContentBackward' }));
  }

  for (const char of args.text) {
    field.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: char }));
    setNativeValue(field, field.value + char);
    field.dispatchEvent(new InputEvent('input', { bubbles: true, data: char, inputType: 'insertText' }));
    field.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, key: char }));
  }
  field.dispatchEvent(new Event('change', { bubbles: true }));

  if (args.submit === true) {
    // Submit only if nothing cancelled the keydown: every autocomplete and chat box intercepts
    // Enter, and submitting anyway would fire the action twice.
    const enter = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'Enter' });
    if (field.dispatchEvent(enter)) {
      field.form?.requestSubmit();
    }
  }

  return { typed: args.text.length };
};

export const pressKey = async (args: Targeting & { key: string; modifiers?: string[] }): Promise<unknown> => {
  const element = args.ref === undefined && args.selector === undefined
    ? document.activeElement ?? document.body
    : locate(args);
  if (args.ref !== undefined || args.selector !== undefined) {
    await scrollIntoView(element);
    (element as HTMLElement).focus();
  }

  const init = { bubbles: true, cancelable: true, key: args.key, ...modifierFlags(args.modifiers) };
  element.dispatchEvent(new KeyboardEvent('keydown', init));
  element.dispatchEvent(new KeyboardEvent('keyup', init));
  return { pressed: args.key };
};

export const setValue = (args: Targeting & { value: string }): unknown => {
  const field = editable(locate(args));
  field.focus();
  setNativeValue(field, args.value);
  field.dispatchEvent(new InputEvent('input', { bubbles: true }));
  field.dispatchEvent(new Event('change', { bubbles: true }));
  return { set: true };
};

export const selectOption = (args: Targeting & { values: string[] }): unknown => {
  const element = locate(args);
  if (!(element instanceof HTMLSelectElement)) {
    throw new CommandFailure('INVALID_ARGS', 'Element is not a <select>.');
  }

  const wanted = new Set(args.values);
  let matched = 0;
  for (const option of element.options) {
    // Fall back to the label, because a model reading a snapshot sees labels, not values.
    const hit = wanted.has(option.value) || wanted.has(option.textContent.trim());
    option.selected = hit;
    if (hit) {
      matched += 1;
    }
  }

  if (matched === 0) {
    throw new CommandFailure('NOT_FOUND', `No option matches ${args.values.join(', ')}.`);
  }
  element.dispatchEvent(new Event('change', { bubbles: true }));
  return { selected: matched };
};

export const scroll = (args: Targeting & {
  deltaY?: number;
  toBottom?: boolean;
  x?: number;
  y?: number;
}): unknown => {
  const target = args.ref !== undefined || args.selector !== undefined ? locate(args) : null;

  if (target !== null) {
    if (args.toBottom === true) {
      target.scrollTop = target.scrollHeight;
    }
    else if (args.deltaY !== undefined) {
      target.scrollTop += args.deltaY;
    }
    else {
      target.scrollTo({ behavior: 'instant', left: args.x ?? target.scrollLeft, top: args.y ?? target.scrollTop });
    }
    return { scrollTop: target.scrollTop };
  }

  if (args.toBottom === true) {
    window.scrollTo({ behavior: 'instant', top: document.documentElement.scrollHeight });
  }
  else if (args.deltaY !== undefined) {
    window.scrollBy({ behavior: 'instant', top: args.deltaY });
  }
  else {
    window.scrollTo({ behavior: 'instant', left: args.x ?? window.scrollX, top: args.y ?? window.scrollY });
  }
  return { scrollX: window.scrollX, scrollY: window.scrollY };
};
