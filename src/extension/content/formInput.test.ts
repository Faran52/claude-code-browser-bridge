import {
  beforeEach,
  describe,
  expect,
  it,
} from 'vitest';

import { present } from '@mocks/present';

import { refFor, resetRefs } from './accessibilityTree';
import { formInput } from './formInput';

const render = (html: string): void => {
  document.body.innerHTML = html;
};

const refOf = (selector: string): string => {
  const selectorElement = present(document.querySelector(selector));
  return refFor(selectorElement);
};

const record = (element: Element, names: string[]): string[] => {
  const seen: string[] = [];

  for (const name of names) {
    element
      .addEventListener(name, () => {
        seen.push(name);
      });
  }

  return seen;
};

beforeEach(() => {
  resetRefs();
});

describe('formInput', () => {
  it('sets a text field and tells the page', () => {
    render('<input>');
    const input = present(document.querySelector('input'));
    const seen = record(input, ['input', 'change']);

    const outcome = formInput({
      ref: refOf('input'),
      value: 'typed',
    });
    expect(outcome).toEqual({ set: true });

    expect(input.value).toBe('typed');
    expect(seen).toEqual(['input', 'change']);
  });

  it('sets a textarea, which has no input type', () => {
    render('<textarea></textarea>');

    const outcome = formInput({
      ref: refOf('textarea'),
      value: 'typed',
    });
    expect(outcome).toEqual({ set: true });

    const textarea = present(document.querySelector('textarea'));
    expect(textarea.value).toBe('typed');
  });

  it('stringifies a number', () => {
    render('<input>');

    formInput({
      ref: refOf('input'),
      value: 42,
    });

    const inputElement = document.querySelector('input');
    expect((present(inputElement)).value).toBe('42');
  });

  it('ticks and unticks a checkbox from a boolean', () => {
    render('<input type="checkbox">');
    const box = present(document.querySelector('input'));
    const ref = refOf('input');

    const outcome = formInput({
      ref,
      value: true,
    });
    expect(outcome).toEqual({ checked: true });

    expect(box.checked).toBe(true);

    const nextOutcome = formInput({
      ref,
      value: false,
    });
    expect(nextOutcome).toEqual({ checked: false });

    expect(box.checked).toBe(false);
  });

  it('treats every spelling of off a model is likely to send as off', () => {
    render('<input type="checkbox" checked>');
    const ref = refOf('input');

    const items = [
      'false',
      '0',
      '',
      0,
      false,
    ];

    for (const value of items) {
      const outcome = formInput({
        ref,
        value,
      });
      expect(outcome).toEqual({ checked: false });
    }
  });

  it('leaves anything else on, including the strings that only look falsey', () => {
    render('<input type="checkbox">');
    const ref = refOf('input');

    const items = [
      'true',
      'no',
      1,
      true,
    ];

    for (const value of items) {
      const outcome = formInput({
        ref,
        value,
      });
      expect(outcome).toEqual({ checked: true });
    }
  });

  it('chooses an option by value', () => {
    render('<select><option value="a">Apple</option><option value="b">Banana</option></select>');

    formInput({
      ref: refOf('select'),
      value: 'b',
    });

    const selectElement = document.querySelector('select');
    expect((present(selectElement)).value).toBe('b');
  });

  it('chooses an option by its label, which is what a tree shows', () => {
    render('<select><option value="a">Apple</option><option value="b">Banana</option></select>');

    formInput({
      ref: refOf('select'),
      value: 'Banana',
    });

    const selectElement = document.querySelector('select');
    expect((present(selectElement)).value).toBe('b');
  });

  it('clicks a checkbox only when its state has to change', () => {
    render('<input type="checkbox">');
    const box = present(document.querySelector('input'));
    const seen = record(box, ['click']);
    const ref = refOf('input');

    formInput({
      ref,
      value: true,
    });

    formInput({
      ref,
      value: true,
    });

    expect(seen).toEqual(['click']);
  });

  it('refuses an option that is not there, and leaves the choice alone', () => {
    render('<select><option value="a">Apple</option></select>');

    expect(() => {
      return formInput({
        ref: refOf('select'),
        value: 'Durian',
      });
    }).toThrow('No option matches Durian');

    const select = present(document.querySelector('select'));
    expect(select.value).toBe('a');
  });
});

describe('a field with no value setter on its prototype', () => {
  it('is written to directly rather than being left unchanged', () => {
    const original = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
    Reflect.deleteProperty(HTMLInputElement.prototype, 'value');

    try {
      render('<input>');
      const input = present(document.querySelector('input'));

      formInput({
        ref: refOf('input'),
        value: 'assigned',
      });

      expect(input.value).toBe('assigned');
    }
    finally {
      Object.defineProperty(HTMLInputElement.prototype, 'value', present(original));
    }
  });
});
