import { CommandFailure } from '@lib/protocol';

import { realmOf } from './frames';

// React installs its own value descriptor; writing through it marks the value seen and onChange never fires.
export const setNativeValue = (field: HTMLInputElement | HTMLTextAreaElement, value: string): void => {
  const realm = realmOf(field);
  const { prototype } = isInput(field) ? realm.HTMLInputElement : realm.HTMLTextAreaElement;
  const descriptor = Object.getOwnPropertyDescriptor(prototype, 'value');

  if (descriptor?.set === undefined) {
    field.value = value;
    return;
  }

  descriptor.set.call(field, value);
};

export const isInput = (element: Element): element is HTMLInputElement => {
  return element instanceof realmOf(element).HTMLInputElement;
};

export const editable = (element: Element): HTMLInputElement | HTMLTextAreaElement => {
  if (isInput(element) || element instanceof realmOf(element).HTMLTextAreaElement) {
    return element;
  }

  throw new CommandFailure('INVALID_ARGS', `${element.tagName.toLowerCase()} is not a text field.`);
};
