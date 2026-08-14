import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import { CommandFailure } from '@shared';

import { resetRefs, snapshot } from './accessibilityTree';
import {
  click,
  hover,
  locate,
  pressKey,
  scroll,
  selectOption,
  setValue,
  type,
} from './actions';

const RECT = { bottom: 60, height: 40, left: 10, right: 110, top: 20, width: 100, x: 10, y: 20 };
const CENTRE = { x: RECT.left + RECT.width / 2, y: RECT.top + RECT.height / 2 };

const render = (html: string): void => {
  document.body.innerHTML = html;
};

beforeEach(() => {
  resetRefs();
  render('');
  // happy-dom gives every element a zero rect, and `isVisible` reads it.
  Element.prototype.getBoundingClientRect = function rect(this: Element): DOMRect {
    const hidden = this.ownerDocument.defaultView?.getComputedStyle(this).display === 'none';
    return hidden
      ? { bottom: 0, height: 0, left: 0, right: 0, top: 0, width: 0, x: 0, y: 0, toJSON: () => {
          return {};
        } }
      : { ...RECT, toJSON: () => {
          return {};
        } };
  };
  // The indicator's cursor animation is 180ms of dead wall-clock in every action test otherwise.
  window.matchMedia = vi.fn(() => {
    return { matches: true } as MediaQueryList;
  });
});

afterEach(() => {
  vi.useRealTimers();
});

/** `.focus()` dispatches these itself; the tests that care assert on the focus call directly. */
const FOCUS_EVENTS = new Set(['blur', 'focus', 'focusin', 'focusout']);

/**
 * Records everything dispatched at an element, in order, while still letting it dispatch.
 *
 * Deduplicated by event identity: happy-dom re-enters `dispatchEvent` once per propagation phase,
 * so a single logical dispatch arrives three times with the same object.
 */
const recorder = (element: Element): Event[] => {
  const seen: Event[] = [];
  const original = element.dispatchEvent.bind(element);
  vi.spyOn(element, 'dispatchEvent').mockImplementation((event: Event) => {
    if (!seen.includes(event) && !FOCUS_EVENTS.has(event.type)) {
      seen.push(event);
    }
    return original(event);
  });
  return seen;
};

const typesOf = (events: Event[]): string[] => {
  return events.map((event) => {
    return event.type;
  });
};

const codeOf = (run: () => unknown): string => {
  try {
    run();
  }
  catch (error) {
    return (error as CommandFailure).code;
  }
  throw new Error('expected a CommandFailure');
};

const asyncCodeOf = async (run: Promise<unknown>): Promise<string> => {
  try {
    await run;
  }
  catch (error) {
    return (error as CommandFailure).code;
  }
  throw new Error('expected a CommandFailure');
};

describe('locate', () => {
  it('resolves a ref minted by a snapshot', () => {
    render('<button>Go</button>');
    const ref = /\[ref=(e\d+)]/.exec(snapshot(document))![1]!;

    expect(locate({ ref })).toBe(document.querySelector('button'));
  });

  it('falls back to a CSS selector', () => {
    render('<button id="go">Go</button>');

    expect(locate({ selector: '#go' })).toBe(document.querySelector('#go'));
  });

  it('reports NOT_FOUND for a selector that matches nothing', () => {
    expect(codeOf(() => {
      return locate({ selector: '#missing' });
    })).toBe('NOT_FOUND');
  });

  it('reports INVALID_ARGS when given neither', () => {
    expect(codeOf(() => {
      return locate({});
    })).toBe('INVALID_ARGS');
  });
});

describe('click', () => {
  it('fires the pointer, mouse and click sequence in order', async () => {
    render('<button id="go">Go</button>');
    const button = document.querySelector('#go')!;
    const seen = recorder(button);

    const result = await click({ selector: '#go' });

    expect(typesOf(seen)).toEqual(['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']);
    expect(result).toEqual({ clicked: true, ...CENTRE });
  });

  it('focuses between pressing and releasing, so a blur handler sees the press', async () => {
    render('<button id="go">Go</button>');
    const button = document.querySelector<HTMLElement>('#go')!;
    const seen = recorder(button);
    let focusedAfter = -1;
    vi.spyOn(button, 'focus').mockImplementation(() => {
      focusedAfter = seen.length;
    });

    await click({ selector: '#go' });

    expect(typesOf(seen)).toEqual(['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']);
    expect(focusedAfter).toBe(2);
  });

  it('sends the click at the centre of the element, with bubbling and cancellable set', async () => {
    render('<button id="go">Go</button>');
    const seen = recorder(document.querySelector('#go')!);

    await click({ selector: '#go' });

    const down = seen[0] as PointerEvent;
    expect({ x: down.clientX, y: down.clientY }).toEqual(CENTRE);
    expect(down.bubbles).toBe(true);
    expect(down.cancelable).toBe(true);
    expect(down.pointerType).toBe('mouse');
  });

  it('carries the modifier flags the caller asked for', async () => {
    render('<button id="go">Go</button>');
    const seen = recorder(document.querySelector('#go')!);

    await click({ modifiers: ['Alt', 'Meta'], selector: '#go' });

    const down = seen[0] as MouseEvent;
    expect({ alt: down.altKey, ctrl: down.ctrlKey, meta: down.metaKey, shift: down.shiftKey })
      .toEqual({ alt: true, ctrl: false, meta: true, shift: false });
  });

  it('numbers repeated clicks so a double click reads as one', async () => {
    render('<button id="go">Go</button>');
    const seen = recorder(document.querySelector('#go')!);

    await click({ clickCount: 2, selector: '#go' });

    const clicks = seen.filter((event) => {
      return event.type === 'click';
    }) as MouseEvent[];
    expect(clicks.map((event) => {
      return event.detail;
    })).toEqual([1, 2]);
  });

  it('sends contextmenu rather than click for the right button', async () => {
    render('<button id="go">Go</button>');
    const seen = recorder(document.querySelector('#go')!);

    await click({ button: 'right', selector: '#go' });

    expect(typesOf(seen).at(-1)).toBe('contextmenu');
    expect((seen[0] as MouseEvent).button).toBe(2);
  });

  it('uses button 1 for the middle button', async () => {
    render('<button id="go">Go</button>');
    const seen = recorder(document.querySelector('#go')!);

    await click({ button: 'middle', selector: '#go' });

    expect((seen[0] as MouseEvent).button).toBe(1);
  });

  it('refuses to click an element that is present but not visible', async () => {
    render('<button id="go" style="display:none">Go</button>');

    await expect(asyncCodeOf(click({ selector: '#go' }))).resolves.toBe('NOT_FOUND');
  });
});

describe('hover', () => {
  it('fires pointerover, mouseover and mousemove at the centre', async () => {
    render('<div id="menu">Menu</div>');
    const seen = recorder(document.querySelector('#menu')!);

    await expect(hover({ selector: '#menu' })).resolves.toEqual({ hovered: true });
    expect(typesOf(seen)).toEqual(['pointerover', 'mouseover', 'mousemove']);
    expect((seen[2] as MouseEvent).clientX).toBe(CENTRE.x);
  });
});

describe('type', () => {
  it('fires keydown, input and keyup per character and one change at the end', async () => {
    render('<input id="f">');
    const field = document.querySelector<HTMLInputElement>('#f')!;
    const seen = recorder(field);

    const result = await type({ selector: '#f', text: 'hi' });

    expect(typesOf(seen)).toEqual(['keydown', 'input', 'keyup', 'keydown', 'input', 'keyup', 'change']);
    expect(field.value).toBe('hi');
    expect(result).toEqual({ typed: 2 });
  });

  it('describes each keystroke as an insertText input event carrying the character', async () => {
    render('<input id="f">');
    const seen = recorder(document.querySelector('#f')!);

    await type({ selector: '#f', text: 'a' });

    const input = seen[1] as InputEvent;
    expect({ data: input.data, inputType: input.inputType }).toEqual({ data: 'a', inputType: 'insertText' });
    expect((seen[0] as KeyboardEvent).key).toBe('a');
  });

  it('clears with a deleteContentBackward input event before typing', async () => {
    render('<input id="f" value="old">');
    const field = document.querySelector<HTMLInputElement>('#f')!;
    const seen = recorder(field);

    await type({ clear: true, selector: '#f', text: 'new' });

    expect((seen[0] as InputEvent).inputType).toBe('deleteContentBackward');
    expect(field.value).toBe('new');
  });

  it('appends to the existing value when not clearing', async () => {
    render('<input id="f" value="ab">');

    await type({ selector: '#f', text: 'c' });

    expect(document.querySelector<HTMLInputElement>('#f')!.value).toBe('abc');
  });

  it('handles a contenteditable host with a single input event', async () => {
    render('<div id="e" contenteditable="true">start</div>');
    const host = document.querySelector<HTMLElement>('#e')!;
    const seen = recorder(host);

    const result = await type({ selector: '#e', text: '!' });

    expect(typesOf(seen)).toEqual(['input']);
    expect(host.textContent).toBe('start!');
    expect(result).toEqual({ typed: 1 });
  });

  it('clears a contenteditable host first when asked', async () => {
    render('<div id="e" contenteditable="true">start</div>');

    await type({ clear: true, selector: '#e', text: 'fresh' });

    expect(document.querySelector('#e')!.textContent).toBe('fresh');
  });

  it('refuses a target that is not a text field', async () => {
    render('<div id="d">not a field</div>');

    await expect(asyncCodeOf(type({ selector: '#d', text: 'x' }))).resolves.toBe('INVALID_ARGS');
  });

  it('submits the form when nothing intercepted the Enter keydown', async () => {
    render('<form id="form"><input id="f"></form>');
    const form = document.querySelector<HTMLFormElement>('#form')!;
    const submit = vi.spyOn(form, 'requestSubmit').mockImplementation(() => {
      return undefined;
    });

    await type({ selector: '#f', submit: true, text: 'q' });

    expect(submit).toHaveBeenCalledOnce();
  });

  it('does NOT submit when the Enter keydown was cancelled', async () => {
    // Every autocomplete and chat box intercepts Enter; submitting anyway fires the action twice.
    render('<form id="form"><input id="f"></form>');
    const form = document.querySelector<HTMLFormElement>('#form')!;
    const field = document.querySelector<HTMLInputElement>('#f')!;
    const submit = vi.spyOn(form, 'requestSubmit').mockImplementation(() => {
      return undefined;
    });
    field.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
      }
    });

    await type({ selector: '#f', submit: true, text: 'q' });

    expect(submit).not.toHaveBeenCalled();
  });

  it('does not throw when there is no form to submit', async () => {
    render('<input id="f">');

    await expect(type({ selector: '#f', submit: true, text: 'q' })).resolves.toEqual({ typed: 1 });
  });
});

describe('setValue', () => {
  it('assigns through the prototype setter, not an instance one', () => {
    // React installs its own `value` descriptor on the node for change tracking. Writing through
    // it marks the value already-seen, so onChange never fires and the field reverts.
    render('<input id="f">');
    const field = document.querySelector<HTMLInputElement>('#f')!;
    const tracker = vi.fn();
    let tracked = '';
    // React's own descriptor, in miniature: it shadows the node's `value` with its own store, and
    // an assignment that goes through it is recorded as already-seen so onChange never fires.
    Object.defineProperty(field, 'value', {
      configurable: true,
      get: (): string => {
        return tracked;
      },
      set: (next: string): void => {
        tracker(next);
        tracked = next;
      },
    });
    const seen = recorder(field);

    expect(setValue({ selector: '#f', value: 'hello' })).toEqual({ set: true });

    expect(tracker).not.toHaveBeenCalled();
    // With the tracker's descriptor out of the way, the node's real value is the one that took.
    Reflect.deleteProperty(field, 'value');
    expect(field.value).toBe('hello');
    expect(typesOf(seen)).toEqual(['input', 'change']);
  });

  it('falls back to a plain assignment when the prototype exposes no setter', () => {
    render('<textarea id="t"></textarea>');
    const original = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!;
    Object.defineProperty(HTMLTextAreaElement.prototype, 'value', {
      configurable: true,
      value: '',
      writable: true,
    });
    try {
      setValue({ selector: '#t', value: 'plain' });

      expect(document.querySelector<HTMLTextAreaElement>('#t')!.value).toBe('plain');
    }
    finally {
      Object.defineProperty(HTMLTextAreaElement.prototype, 'value', original);
    }
  });

  it('refuses a target that is not a text field', () => {
    render('<div id="d"></div>');

    expect(codeOf(() => {
      return setValue({ selector: '#d', value: 'x' });
    })).toBe('INVALID_ARGS');
  });
});

describe('pressKey', () => {
  it('presses on the focused element when given no target', async () => {
    render('<input id="f">');
    const field = document.querySelector<HTMLInputElement>('#f')!;
    field.focus();
    const seen = recorder(field);

    await expect(pressKey({ key: 'Escape' })).resolves.toEqual({ pressed: 'Escape' });
    expect(typesOf(seen)).toEqual(['keydown', 'keyup']);
  });

  it('falls back to the body when nothing at all is focused', async () => {
    const seen = recorder(document.body);
    Object.defineProperty(document, 'activeElement', { configurable: true, get: () => {
      return null;
    } });
    try {
      await pressKey({ key: 'Escape' });
    }
    finally {
      Reflect.deleteProperty(document, 'activeElement');
    }

    expect(typesOf(seen)).toEqual(['keydown', 'keyup']);
  });

  it('focuses the named element first and carries modifiers', async () => {
    render('<input id="f">');
    const field = document.querySelector<HTMLInputElement>('#f')!;
    const focus = vi.spyOn(field, 'focus');
    const seen = recorder(field);

    await pressKey({ key: 'a', modifiers: ['Control', 'Shift'], selector: '#f' });

    expect(focus).toHaveBeenCalled();
    const down = seen[0] as KeyboardEvent;
    expect({ ctrl: down.ctrlKey, key: down.key, shift: down.shiftKey })
      .toEqual({ ctrl: true, key: 'a', shift: true });
  });

  it('accepts a ref as the target', async () => {
    render('<button id="go">Go</button>');
    const ref = /\[ref=(e\d+)]/.exec(snapshot(document))![1]!;
    const seen = recorder(document.querySelector('#go')!);

    await pressKey({ key: 'Enter', ref });

    expect(typesOf(seen)).toEqual(['keydown', 'keyup']);
  });
});

describe('selectOption', () => {
  it('selects by value', () => {
    render('<select id="s"><option value="a">Apple</option><option value="b">Banana</option></select>');
    const select = document.querySelector<HTMLSelectElement>('#s')!;
    const seen = recorder(select);

    expect(selectOption({ selector: '#s', values: ['b'] })).toEqual({ selected: 1 });
    expect(select.options[1]!.selected).toBe(true);
    expect(typesOf(seen)).toEqual(['change']);
  });

  it('falls back to the label, because a snapshot shows labels rather than values', () => {
    render('<select id="s"><option value="a">Apple</option><option value="b">Banana</option></select>');

    expect(selectOption({ selector: '#s', values: ['Banana'] })).toEqual({ selected: 1 });
  });

  it('selects several at once', () => {
    render('<select id="s" multiple><option value="a">A</option><option value="b">B</option></select>');

    expect(selectOption({ selector: '#s', values: ['a', 'b'] })).toEqual({ selected: 2 });
  });

  it('reports NOT_FOUND when nothing matches', () => {
    render('<select id="s"><option value="a">Apple</option></select>');

    expect(codeOf(() => {
      return selectOption({ selector: '#s', values: ['zzz'] });
    })).toBe('NOT_FOUND');
  });

  it('refuses an element that is not a select', () => {
    render('<div id="d"></div>');

    expect(codeOf(() => {
      return selectOption({ selector: '#d', values: ['a'] });
    })).toBe('INVALID_ARGS');
  });
});

describe('scroll', () => {
  it('scrolls a named element to the bottom', () => {
    render('<div id="box"></div>');
    const box = document.querySelector<HTMLElement>('#box')!;
    Object.defineProperty(box, 'scrollHeight', { configurable: true, value: 900 });

    expect(scroll({ selector: '#box', toBottom: true })).toEqual({ scrollTop: 900 });
  });

  it('scrolls a named element by a delta', () => {
    render('<div id="box"></div>');
    const box = document.querySelector<HTMLElement>('#box')!;
    box.scrollTop = 100;

    expect(scroll({ deltaY: 50, selector: '#box' })).toEqual({ scrollTop: 150 });
  });

  it('scrolls a named element to an absolute position', () => {
    render('<div id="box"></div>');
    const box = document.querySelector<HTMLElement>('#box')!;
    const scrollTo = vi.spyOn(box, 'scrollTo').mockImplementation(() => {
      return undefined;
    });

    scroll({ selector: '#box', x: 5, y: 60 });

    expect(scrollTo).toHaveBeenCalledWith({ behavior: 'instant', left: 5, top: 60 });
  });

  it('keeps the current position for an axis the caller left out', () => {
    render('<div id="box"></div>');
    const box = document.querySelector<HTMLElement>('#box')!;
    box.scrollTop = 42;
    const scrollTo = vi.spyOn(box, 'scrollTo').mockImplementation(() => {
      return undefined;
    });

    scroll({ selector: '#box' });

    expect(scrollTo).toHaveBeenCalledWith({ behavior: 'instant', left: 0, top: 42 });
  });

  it('scrolls the window to the bottom when no element is named', () => {
    const scrollTo = vi.spyOn(window, 'scrollTo').mockImplementation(() => {
      return undefined;
    });
    Object.defineProperty(document.documentElement, 'scrollHeight', { configurable: true, value: 4000 });

    expect(scroll({ toBottom: true })).toEqual({ scrollX: 0, scrollY: 0 });
    expect(scrollTo).toHaveBeenCalledWith({ behavior: 'instant', top: 4000 });
  });

  it('scrolls the window by a delta', () => {
    const scrollBy = vi.spyOn(window, 'scrollBy').mockImplementation(() => {
      return undefined;
    });

    scroll({ deltaY: -200 });

    expect(scrollBy).toHaveBeenCalledWith({ behavior: 'instant', top: -200 });
  });

  it('leaves the window where it is when neither axis is named', () => {
    const scrollTo = vi.spyOn(window, 'scrollTo').mockImplementation(() => {
      return undefined;
    });

    scroll({});

    expect(scrollTo).toHaveBeenCalledWith({ behavior: 'instant', left: window.scrollX, top: window.scrollY });
  });

  it('scrolls the window to an absolute position', () => {
    const scrollTo = vi.spyOn(window, 'scrollTo').mockImplementation(() => {
      return undefined;
    });

    scroll({ x: 0, y: 300 });

    expect(scrollTo).toHaveBeenCalledWith({ behavior: 'instant', left: 0, top: 300 });
  });
});
