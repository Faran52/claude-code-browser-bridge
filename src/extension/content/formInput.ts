import { CommandFailure, type JsonObject } from '@lib/protocol';

import { resolveRef } from './accessibilityTree';
import { realmOf } from './frames';
import {
  editable,
  isInput,
  setNativeValue,
} from './textFields';

import type { FormInputArgs, FormValue } from './types';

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

const setValue = (field: HTMLInputElement | HTMLTextAreaElement, value: string): void => {
  field.focus();
  setNativeValue(field, value);
  field.dispatchEvent(new InputEvent('input', { bubbles: true }));
  field.dispatchEvent(new Event('change', { bubbles: true }));
};

const selectOption = (element: HTMLSelectElement, wanted: string): FormInputResult => {
  // By label too, because a model reading a tree sees labels, not values.
  const match = [...element.options]
    .find((option) => {
      return option.value === wanted || option.textContent.trim() === wanted;
    });

  if (match === undefined) {
    throw new CommandFailure('NOT_FOUND', `No option matches ${wanted}.`);
  }

  for (const option of element.options) {
    option.selected = option === match;
  }

  element.dispatchEvent(new Event('input', { bubbles: true }));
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

  if (element instanceof realmOf(element).HTMLSelectElement) {
    const text = String(args.value);
    return selectOption(element, text);
  }

  if (isInput(element) && CHECKABLE.has(element.type)) {
    // A click rather than setting the property: React hears a checkbox through its click.
    if (element.checked === isOff(args.value)) {
      element.click();
    }

    const outcome: FormInputResult = { checked: element.checked };
    return outcome;
  }

  setValue(editable(element), String(args.value));
  const result: FormInputResult = { set: true };
  return result;
};
