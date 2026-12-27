import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import { CommandFailure } from '@lib/protocol';

import { present } from '@mocks/present';

import { refFor, resetRefs } from './accessibilityTree';
import {
  click,
  drag,
  formInput,
  hover,
  modifierFlags,
  place,
  pressKey,
  scroll,
  scrollTo,
  type,
} from './actions';

const render = (html: string): void => {
  document.body.innerHTML = html;
};

const refOf = (selector: string): string => {
  const selectorElement = present(document.querySelector(selector));
  return refFor(selectorElement);
};

const boxAt = (element: Element, left: number, top: number, size = 20): void => {
  element.getBoundingClientRect = () => {
    const result = {
      bottom: top + size,
      height: size,
      left,
      right: left + size,
      top,
      width: size,
      x: left,
      y: top,
      toJSON: () => {
        return {};
      },
    };
    return result;
  };
};

const placeAt = (hits: Map<string, Element>): void => {
  document.elementFromPoint = (x: number, y: number): Element | null => {
    return hits.get(`${String(x)},${String(y)}`) ?? null;
  };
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

  Element.prototype.getBoundingClientRect = function rect(this: Element): DOMRect {
    const style = this.ownerDocument.defaultView?.getComputedStyle(this);
    const box = style?.display === 'none' ? 0 : 20;
    const rect: DOMRect = {
      bottom: box,
      height: box,
      left: 0,
      right: box,
      top: 0,
      width: box,
      x: 0,
      y: 0,
      toJSON: () => {
        return {};
      },
    };
    return rect;
  };

  Element.prototype.scrollIntoView = (): void => {
    return undefined;
  };

  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    value: 'hidden',
  });
});

afterEach(() => {
  vi.useRealTimers();
});

describe('modifierFlags', () => {
  it('parses Chrome\'s "+"-joined spelling', () => {
    const modifierFlagsResult = modifierFlags('ctrl+shift');

    expect(modifierFlagsResult).toEqual({
      ctrlKey: true,
      shiftKey: true,
    });

    const cmdModifierFlagsResult = modifierFlags('cmd');
    expect(cmdModifierFlagsResult).toEqual({ metaKey: true });
    const altModifierFlagsResult = modifierFlags('Alt');
    expect(altModifierFlagsResult).toEqual({ altKey: true });
  });

  it('treats every name for the platform key as the same key', () => {
    const items = [
      'meta',
      'command',
      'win',
      'windows',
    ];

    for (const name of items) {
      const modifierFlagsResult = modifierFlags(name);
      expect(modifierFlagsResult).toEqual({ metaKey: true });
    }
  });

  it('ignores nonsense and an absent value', () => {
    const modifierFlagsResult = modifierFlags('banana');
    expect(modifierFlagsResult).toEqual({});
    const undefinedModifierFlagsResult = modifierFlags(undefined);
    expect(undefinedModifierFlagsResult).toEqual({});
  });
});

describe('place', () => {
  it('resolves a ref to the centre of its box', async () => {
    render('<button>Save</button>');
    const buttonElement = document.querySelector('button');
    boxAt(present(buttonElement), 100, 50);

    const placement = place({ ref: refOf('button') });

    await expect(placement).resolves.toMatchObject({
      x: 110,
      y: 60,
    });
  });

  it('takes a coordinate at face value', async () => {
    render('<button>Save</button>');
    const button = present(document.querySelector('button'));
    placeAt(new Map([['7,9', button]]));

    const placement = place({ point: [7, 9] });

    await expect(placement).resolves.toEqual({
      element: button,
      x: 7,
      y: 9,
    });
  });

  it('refuses to guess with neither', async () => {
    const placement = place({});
    await expect(placement).rejects.toThrow(CommandFailure);
  });
});

describe('click', () => {
  it('fires the full pointer and mouse sequence', async () => {
    render('<button>Save</button>');
    const button = present(document.querySelector('button'));
    const seen = record(button, [
      'pointerdown',
      'mousedown',
      'pointerup',
      'mouseup',
      'click',
    ]);

    await click({ ref: refOf('button') });

    expect(seen).toEqual([
      'pointerdown',
      'mousedown',
      'pointerup',
      'mouseup',
      'click',
    ]);
  });

  it('clicks at a coordinate, on whatever is under it', async () => {
    render('<a href="#">Link</a>');
    const link = present(document.querySelector('a'));
    placeAt(new Map([['40,60', link]]));
    const seen = record(link, ['click']);

    const result = await click({ point: [40, 60] });

    expect(seen).toEqual(['click']);

    expect(result).toMatchObject({
      x: 40,
      y: 60,
    });
  });

  it('clicks an SVG node, which takes no focus', async () => {
    render('<svg><circle r="4"></circle></svg>');
    const circle = present(document.querySelector('circle'));
    placeAt(new Map([['5,5', circle]]));
    const seen = record(circle, ['click']);

    await click({ point: [5, 5] });

    expect(seen).toEqual(['click']);
  });

  it('reports the coordinate it clicked at on the event', async () => {
    render('<button>Save</button>');
    const button = present(document.querySelector('button'));
    boxAt(button, 200, 300);
    let point = {
      x: 0,
      y: 0,
    };

    button
      .addEventListener('click', (event) => {
        point = event instanceof MouseEvent
          ? {
              x: event.clientX,
              y: event.clientY,
            }
          : point;
      });

    await click({ ref: refOf('button') });

    expect(point).toEqual({
      x: 210,
      y: 310,
    });
  });

  it('carries modifiers onto the event', async () => {
    render('<button>Save</button>');
    const button = present(document.querySelector('button'));
    let event: MouseEvent | undefined;

    button
      .addEventListener('click', (received) => {
        event = received;
      });

    await click({
      modifiers: 'ctrl+shift',
      ref: refOf('button'),
    });

    expect(event?.ctrlKey).toBe(true);
    expect(event?.shiftKey).toBe(true);
  });

  it('sends contextmenu rather than click for a right button', async () => {
    render('<button>Save</button>');
    const button = present(document.querySelector('button'));
    const seen = record(button, ['click', 'contextmenu']);

    await click({
      button: 'right',
      ref: refOf('button'),
    });

    expect(seen).toEqual(['contextmenu']);
  });

  it('repeats and numbers a multiple click', async () => {
    render('<button>Save</button>');
    const button = present(document.querySelector('button'));
    const details: number[] = [];

    button
      .addEventListener('click', (event) => {
        if (event instanceof MouseEvent) {
          details.push(event.detail);
        }
      });

    await click({
      clickCount: 3,
      ref: refOf('button'),
    });

    expect(details).toEqual([
      1,
      2,
      3,
    ]);
  });

  it('focuses the element it presses', async () => {
    render('<input>');
    await click({ ref: refOf('input') });

    expect(document.activeElement).toBe(document.querySelector('input'));
  });

  it('refuses a ref whose element is not visible', async () => {
    render('<button style="display:none">Hidden</button>');
    const clickResult = click({ ref: refOf('button') });
    await expect(clickResult).rejects.toThrow('not visible');
  });

  it('does not apply the visibility check to a coordinate, which came from a picture', async () => {
    render('<button style="display:none">Odd</button>');
    const button = present(document.querySelector('button'));
    placeAt(new Map([['1,1', button]]));

    const clickResult = click({ point: [1, 1] });
    await expect(clickResult).resolves.toMatchObject({ clicked: true });
  });

  it('settles after moving when someone is watching', async () => {
    vi.useFakeTimers();

    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      value: 'visible',
    });

    render('<button>Save</button>');
    const buttonElement = document.querySelector('button');
    const seen = record(present(buttonElement), ['mousemove', 'click']);

    const pending = click({ ref: refOf('button') });
    await vi.advanceTimersByTimeAsync(400);
    expect(seen).toEqual(['mousemove']);

    await vi.advanceTimersByTimeAsync(1000);
    await pending;
    expect(seen).toEqual(['mousemove', 'click']);
  });
});

describe('hover', () => {
  it('moves the pointer over an element without pressing', async () => {
    render('<div id="menu">Menu</div>');
    const menu = present(document.querySelector('#menu'));
    const seen = record(menu, [
      'pointerover',
      'mouseover',
      'mousemove',
      'click',
    ]);

    await hover({ ref: refOf('#menu') });

    expect(seen).toEqual([
      'pointerover',
      'mouseover',
      'mousemove',
    ]);
  });

  it('fires the enter events a menu opens on, which do not bubble and so are not mouseover', async () => {
    render('<div id="menu">Menu</div>');
    const menu = present(document.querySelector('#menu'));
    const seen = record(menu, ['pointerenter', 'mouseenter']);

    await hover({ ref: refOf('#menu') });

    expect(seen).toEqual(['pointerenter', 'mouseenter']);
  });

  it('arrives on an element the same way before a click, so a hover menu is open by then', async () => {
    render('<button id="target">Go</button>');
    const target = present(document.querySelector('#target'));
    const seen = record(target, ['mouseenter', 'click']);

    await click({ ref: refOf('#target') });

    expect(seen).toEqual(['mouseenter', 'click']);
  });
});

describe('drag', () => {
  it('interpolates moves between press and release', async () => {
    render('<div id="handle">Handle</div>');
    const handle = present(document.querySelector('#handle'));
    placeAt(new Map([['0,0', handle], ['100,0', handle]]));

    const moves: number[] = [];

    handle
      .addEventListener('mousemove', (event) => {
        if (event instanceof MouseEvent) {
          moves.push(event.clientX);
        }
      });

    const seen = record(handle, ['mousedown', 'mouseup']);

    await drag([0, 0], [100, 0]);

    expect(moves).toEqual([
      0,
      20,
      40,
      60,
      80,
      100,
    ]);

    expect(seen).toEqual(['mousedown', 'mouseup']);
  });

  it('releases on whatever is under the end point', async () => {
    render('<div id="from">A</div><div id="to">B</div>');
    const from = present(document.querySelector('#from'));
    const to = present(document.querySelector('#to'));
    placeAt(new Map([['0,0', from], ['50,50', to]]));
    const released = record(to, ['mouseup']);

    await drag([0, 0], [50, 50]);
    expect(released).toEqual(['mouseup']);
  });
});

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

    type({ text: 'rich' });
    expect(editor.textContent).toBe('rich');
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

  it('refuses an option that is not there', () => {
    render('<select><option value="a">Apple</option></select>');

    expect(() => {
      return formInput({
        ref: refOf('select'),
        value: 'Durian',
      });
    }).toThrow('No option matches Durian');
  });
});

describe('scroll', () => {
  it('scrolls the page when given no point', () => {
    const by = vi.fn();
    window.scrollBy = by;

    scroll({ direction: 'down' });

    expect(by).toHaveBeenCalledWith({
      behavior: 'instant',
      left: 0,
      top: 300,
    });
  });

  it('turns ticks into pixels', () => {
    const by = vi.fn();
    window.scrollBy = by;

    scroll({
      amount: 5,
      direction: 'up',
    });

    expect(by).toHaveBeenCalledWith({
      behavior: 'instant',
      left: 0,
      top: -500,
    });
  });

  it('scrolls horizontally', () => {
    const by = vi.fn();
    window.scrollBy = by;

    scroll({ direction: 'right' });

    expect(by).toHaveBeenCalledWith({
      behavior: 'instant',
      left: 300,
      top: 0,
    });

    scroll({ direction: 'left' });

    expect(by).toHaveBeenCalledWith({
      behavior: 'instant',
      left: -300,
      top: 0,
    });
  });

  it('scrolls the nearest scrollable box under the point, not the page', () => {
    render('<div id="pane"><p>tall</p></div>');
    const pane = present(document.querySelector('#pane'));

    Object.defineProperty(pane, 'scrollHeight', {
      configurable: true,
      value: 900,
    });

    Object.defineProperty(pane, 'clientHeight', {
      configurable: true,
      value: 100,
    });

    pane.scrollTop = 0;
    const pElement = document.querySelector('p');
    placeAt(new Map([['10,10', present(pElement)]]));

    const outcome = scroll({
      direction: 'down',
      point: [10, 10],
    });
    expect(outcome).toMatchObject({ scrollTop: 300 });
  });

  it('falls back to the page when nothing under the point can scroll', () => {
    render('<p>flat</p>');
    const by = vi.fn();
    window.scrollBy = by;
    const pElement = document.querySelector('p');
    placeAt(new Map([['10,10', present(pElement)]]));

    scroll({
      direction: 'down',
      point: [10, 10],
    });

    expect(by).toHaveBeenCalled();
  });

  it('defaults to scrolling down when given no direction', () => {
    const by = vi.fn();
    window.scrollBy = by;

    scroll({});

    expect(by).toHaveBeenCalledWith({
      behavior: 'instant',
      left: 0,
      top: 300,
    });
  });
});

describe('scrollTo', () => {
  it('brings a ref into view and reports where it landed', async () => {
    render('<button>Far away</button>');
    const button = present(document.querySelector('button'));
    boxAt(button, 10, 20);
    const into = vi.fn();
    button.scrollIntoView = into;

    const scrollToResult = scrollTo(refOf('button'));

    await expect(scrollToResult).resolves.toEqual({
      scrolled: true,
      x: 20,
      y: 30,
    });

    expect(into).toHaveBeenCalled();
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

describe('the remaining corners', () => {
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

  it('defaults an unrecognised mouse button to the left one', async () => {
    render('<button>Save</button>');
    const buttonElement = document.querySelector('button');
    const seen = record(present(buttonElement), ['click']);

    await click({
      button: 'middle',
      ref: refOf('button'),
    });

    expect(seen).toEqual(['click']);
  });
});
