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
  return deepestFocus(document.activeElement ?? document.body);
};

const deepestFocus = (element: Element): Element => {
  const root = isIframe(element) ? element.contentDocument : element.shadowRoot;
  const inner = root?.activeElement ?? null;
  return inner === null ? element : deepestFocus(inner);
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
  // The last character is always part of the key, so that a plus can be pressed too.
  const split = spec
    .slice(0, -1)
    .lastIndexOf('+');

  const held = spec.slice(0, split + 1);
  const outcome: ParsedKey = {
    key: spec.slice(split + 1),
    modifiers: modifierFlags(held),
  };
  return outcome;
};

export const pressKey = (args: PressKeyArgs): Pressed => {
  const element = focused();
  const keys = args.key
    .split(/\s/)
    .filter((entry) => {
      return entry !== '';
    });

  const rounds = Array.from({ length: args.repeat ?? 1 }, () => {
    return keys;
  });

  for (const round of rounds) {
    for (const spec of round) {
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
