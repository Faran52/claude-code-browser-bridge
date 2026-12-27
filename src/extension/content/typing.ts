import { CommandFailure } from '@lib/protocol';

import { modifierFlags } from './actions';
import { isIframe, realmOf } from './frames';
import { editable, setNativeValue } from './textFields';

import type {
  ParsedKey,
  PressKeyArgs,
  TypeArgs,
} from './types';

export interface Typed {
  typed: number;
}

export interface Pressed {
  pressed: string;
  repeated: number;
}

// Chrome's `type` and `key` have no target: they go wherever focus already is, inside frames and shadow roots too.
const focused = (): Element => {
  let element = document.activeElement ?? document.body;
  let inner = focusedWithin(element);

  while (inner !== null) {
    element = inner;
    inner = focusedWithin(element);
  }

  return element;
};

const focusedWithin = (element: Element): Element | null => {
  const root = isIframe(element) ? element.contentDocument : element.shadowRoot;
  return root?.activeElement ?? null;
};

// The browser's own insertion, so formatting survives and the editor sees the events it expects.
const typeInEditor = (editor: HTMLElement, text: string): void => {
  const selection = realmOf(editor).getSelection();

  if (selection !== null && !editor.contains(selection.anchorNode)) {
    selection.selectAllChildren(editor);
    selection.collapseToEnd();
  }

  if (!editor.ownerDocument.execCommand('insertText', false, text)) {
    throw new CommandFailure('SCRIPT_ERROR', 'The editor did not accept the text.');
  }
};

export const type = (args: TypeArgs): Typed => {
  const element = focused();

  if (element instanceof realmOf(element).HTMLElement && element.isContentEditable) {
    typeInEditor(element, args.text);
    const typed: Typed = { typed: args.text.length };
    return typed;
  }

  const field = editable(element);
  field.focus();

  // Kept here, because a number or date field empties itself while its value is half typed.
  let { value } = field;

  for (const char of args.text) {
    value += char;

    field.dispatchEvent(new KeyboardEvent('keydown', {
      bubbles: true,
      cancelable: true,
      key: char,
    }));

    setNativeValue(field, value);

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
