import {
  describe,
  expect,
  it,
} from 'vitest';

import { CommandFailure } from '@lib/protocol';

import { present } from '@mocks/present';

import { pressKey, type } from './typing';

const render = (html: string): void => {
  document.body.innerHTML = html;
};

describe('type', () => {
  it('types into whichever element has focus', () => {
    render('<input>');
    const input = present(document.querySelector('input'));
    input.focus();

    type({ text: 'hello' });

    expect(input.value).toBe('hello');
  });

  it('fires an input event per character, which is what React listens for', () => {
    render('<input>');
    const input = present(document.querySelector('input'));
    let inputs = 0;

    input
      .addEventListener('input', () => {
        inputs += 1;
      });

    input.focus();

    type({ text: 'abc' });
    expect(inputs).toBe(3);
  });

  it('appends to what the field already holds', () => {
    render('<input>');
    const input = present(document.querySelector('input'));
    input.value = 'old';
    input.focus();

    type({ text: '-new' });
    expect(input.value).toBe('old-new');
  });

  it('writes into a contenteditable host', () => {
    render('<div id="editor" contenteditable="true" tabindex="0"></div>');
    const editor = present(document.querySelector<HTMLElement>('#editor'));
    Object.defineProperty(editor, 'isContentEditable', { value: true });
    editor.focus();
    const insert = vi.fn();

    Object.defineProperty(document, 'execCommand', {
      configurable: true,
      value: insert,
    });

    insert.mockReturnValue(true);
    const typed = type({ text: 'rich' });
    expect(typed).toEqual({ typed: 4 });
    expect(insert).toHaveBeenCalledWith('insertText', false, 'rich');
    const selection = document.getSelection();
    expect(selection?.anchorNode).toBe(editor);

    insert.mockReturnValue(false);

    const refusal = new CommandFailure('SCRIPT_ERROR', 'The editor did not accept the text.');

    expect(() => {
      return type({ text: 'more' });
    }).toThrow(refusal);
  });

  it('puts the caret after what an editor already holds when it has none', () => {
    render('<p id="aside">aside</p><div id="editor" contenteditable="true" tabindex="0"><b>one</b><i>two</i></div>');
    const editor = present(document.querySelector<HTMLElement>('#editor'));
    Object.defineProperty(editor, 'isContentEditable', { value: true });
    editor.focus();
    const selection = present(document.getSelection());
    const aside = present(document.querySelector('#aside'));
    selection.selectAllChildren(aside);

    Object.defineProperty(document, 'execCommand', {
      configurable: true,
      value: () => {
        return true;
      },
    });

    type({ text: 'x' });
    expect(selection.isCollapsed).toBe(true);
    expect(selection.anchorNode).toBe(editor);
    expect(selection.anchorOffset).toBe(2);
  });

  it('sends a page listening above the field the events a real key press would', () => {
    render('<form><input></form>');
    const form = present(document.querySelector('form'));
    const input = present(document.querySelector('input'));
    input.focus();
    const seen: string[] = [];

    const onKey = (event: KeyboardEvent): void => {
      seen.push(`${event.type} ${event.key}`);
    };

    form.addEventListener('keydown', onKey);
    form.addEventListener('keyup', onKey);

    form
      .addEventListener('input', (event) => {
        if (event instanceof InputEvent) {
          seen.push(`input ${event.inputType} ${event.data ?? 'nothing'}`);
        }
      });

    form
      .addEventListener('change', () => {
        seen.push('change');
      });

    const typed = type({ text: 'ab' });
    expect(typed).toEqual({ typed: 2 });

    expect(seen).toEqual([
      'keydown a',
      'input insertText a',
      'keyup a',
      'keydown b',
      'input insertText b',
      'keyup b',
      'change',
    ]);
  });

  it('lets the page cancel the key press of a typed character', () => {
    render('<input>');
    const input = present(document.querySelector('input'));
    input.focus();
    let prevented = false;

    input
      .addEventListener('keydown', (event) => {
        event.preventDefault();
        prevented = event.defaultPrevented;
      });

    type({ text: 'a' });
    expect(prevented).toBe(true);
  });

  it('keeps the caret an editor already has', () => {
    render('<div id="editor" contenteditable="true" tabindex="0">some text</div>');
    const editor = present(document.querySelector<HTMLElement>('#editor'));
    Object.defineProperty(editor, 'isContentEditable', { value: true });
    editor.focus();
    const selection = present(document.getSelection());
    selection.collapse(editor.firstChild, 4);

    Object.defineProperty(document, 'execCommand', {
      configurable: true,
      value: () => {
        return true;
      },
    });

    type({ text: 'x' });
    expect(selection.anchorOffset).toBe(4);
  });

  it('still types where the page offers no selection', () => {
    render('<div id="editor" contenteditable="true" tabindex="0"></div>');
    const editor = present(document.querySelector<HTMLElement>('#editor'));
    Object.defineProperty(editor, 'isContentEditable', { value: true });
    editor.focus();
    vi.spyOn(window, 'getSelection').mockReturnValueOnce(null);

    Object.defineProperty(document, 'execCommand', {
      configurable: true,
      value: () => {
        return true;
      },
    });

    const typed = type({ text: 'x' });
    expect(typed).toEqual({ typed: 1 });
  });

  it('keeps digits a number field would drop while half typed', () => {
    render('<input>');
    const input = present(document.querySelector('input'));
    input.focus();

    input
      .addEventListener('input', () => {
        if (input.value.endsWith('.')) {
          input.value = '';
        }
      });

    type({ text: '1.5' });
    expect(input.value).toBe('1.5');
  });

  it('types into the field focused inside a shadow root', () => {
    render('<div id="host" tabindex="0"></div>');
    const host = present(document.querySelector<HTMLElement>('#host'));
    const root = host.attachShadow({ mode: 'open' });
    const input = document.createElement('input');
    root.append(input);

    Object.defineProperty(root, 'activeElement', { value: input });
    host.focus();

    type({ text: 'deep' });
    expect(input.value).toBe('deep');
  });

  it('types into the field focused inside a frame', () => {
    render('<iframe srcdoc=""></iframe>');
    const frame = present(document.querySelector('iframe'));
    const inner = present(frame.contentDocument);
    const input = inner.createElement('input');
    inner.body.append(input);
    input.focus();

    Object.defineProperty(document, 'activeElement', {
      configurable: true,
      value: frame,
    });

    try {
      type({ text: 'framed' });
      expect(input.value).toBe('framed');
    }
    finally {
      Reflect.deleteProperty(document, 'activeElement');
    }
  });

  it('types into a textarea, whose value setter lives on its own prototype', () => {
    render('<textarea></textarea>');
    const area = present(document.querySelector('textarea'));
    area.focus();

    type({ text: 'a note' });
    expect(area.value).toBe('a note');
  });

  it('falls back to the body when nothing at all has focus', () => {
    render('<p>no fields here</p>');

    Object.defineProperty(document, 'activeElement', {
      configurable: true,
      value: null,
    });

    try {
      expect(() => {
        return type({ text: 'x' });
      }).toThrow('is not a text field');
    }
    finally {
      Reflect.deleteProperty(document, 'activeElement');
    }
  });
});

describe('pressKey', () => {
  it('sends a key to the focused element', () => {
    render('<input>');
    const input = present(document.querySelector('input'));
    input.focus();
    const keys: string[] = [];

    input
      .addEventListener('keydown', (event) => {
        keys.push(event.key);
      });

    pressKey({ key: 'Enter' });
    expect(keys).toEqual(['Enter']);
  });

  it('sends a space-separated sequence in order', () => {
    render('<input>');
    const input = present(document.querySelector('input'));
    input.focus();
    const keys: string[] = [];

    input
      .addEventListener('keydown', (event) => {
        keys.push(event.key);
      });

    pressKey({ key: 'Backspace Backspace Delete' });

    expect(keys).toEqual([
      'Backspace',
      'Backspace',
      'Delete',
    ]);
  });

  it('splits a shortcut into its key and its modifiers', () => {
    render('<input>');
    const input = present(document.querySelector('input'));
    input.focus();
    let event: KeyboardEvent | undefined;

    input
      .addEventListener('keydown', (received) => {
        event = received;
      });

    pressKey({ key: 'cmd+a' });

    expect(event?.key).toBe('a');
    expect(event?.metaKey).toBe(true);
  });

  it('sends the plus key, by itself and inside a shortcut', () => {
    render('<input>');
    const input = present(document.querySelector('input'));
    input.focus();
    const seen: string[] = [];

    input
      .addEventListener('keydown', ({ ctrlKey, key }) => {
        seen.push(`${key} ${String(ctrlKey)}`);
      });

    pressKey({ key: '+ ctrl++' });

    expect(seen).toEqual(['+ false', '+ true']);
  });

  it('sends a modifier pressed by itself as a plain key', () => {
    render('<input>');
    const input = present(document.querySelector('input'));
    input.focus();
    let event: KeyboardEvent | undefined;

    input
      .addEventListener('keydown', (received) => {
        event = received;
      });

    pressKey({ key: 'Shift' });

    expect(event?.key).toBe('Shift');
    expect(event?.shiftKey).toBe(false);
  });

  it('presses and releases each key where the page can hear it, ignoring stray spaces', () => {
    render('<form><input></form>');
    const form = present(document.querySelector('form'));
    const input = present(document.querySelector('input'));
    input.focus();
    const seen: string[] = [];

    const onKey = (event: KeyboardEvent): void => {
      event.preventDefault();
      seen.push(`${event.type} ${event.key} ${String(event.defaultPrevented)}`);
    };

    form.addEventListener('keydown', onKey);
    form.addEventListener('keyup', onKey);

    pressKey({ key: ' Tab  Enter ' });

    expect(seen).toEqual([
      'keydown Tab true',
      'keyup Tab true',
      'keydown Enter true',
      'keyup Enter true',
    ]);
  });

  it('repeats the sequence', () => {
    render('<input>');
    const input = present(document.querySelector('input'));
    input.focus();
    let downs = 0;

    input
      .addEventListener('keydown', () => {
        downs += 1;
      });

    const result = pressKey({
      key: 'ArrowDown',
      repeat: 4,
    });

    expect(downs).toBe(4);
    expect(result).toMatchObject({ repeated: 4 });
  });
});
