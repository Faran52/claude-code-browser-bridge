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
  hover,
  modifierFlags,
  place,
} from './actions';
import { pointAt, ripple } from './indicator';
import { pressAndHold } from './pressAndHold';

vi.mock('./indicator', { spy: true });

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

const POINTER_EVENTS = [
  'pointerover',
  'pointerenter',
  'pointermove',
  'pointerdown',
  'pointerup',
];

const MOUSE_EVENTS = [
  'mouseover',
  'mouseenter',
  'mousemove',
  'mousedown',
  'mouseup',
  'click',
  'contextmenu',
  'dblclick',
];

const trace = (element: Element): string[] => {
  const seen: string[] = [];

  const note = (event: Event): void => {
    if (!(event instanceof MouseEvent)) {
      return;
    }

    const at = `${String(event.clientX)},${String(event.clientY)}`;
    const press = `button ${String(event.button)} detail ${String(event.detail)}`;
    const source = event instanceof PointerEvent ? `pointer ${event.pointerType}` : 'mouse';
    const reach = event.bubbles ? 'bubbles' : 'stays';
    const say = event.cancelable ? 'cancelable' : 'final';
    seen.push(`${event.type} ${at} ${press} ${source} ${reach} ${say}`);
  };

  const names = [...POINTER_EVENTS, ...MOUSE_EVENTS];

  for (const name of names) {
    element.addEventListener(name, note);
  }

  return seen;
};

const clock = (element: Element, names: string[]): string[] => {
  const started = Date.now();
  const seen: string[] = [];

  for (const name of names) {
    element
      .addEventListener(name, () => {
        const elapsed = Date.now() - started;
        seen.push(`${name} ${String(elapsed)}`);
      });
  }

  return seen;
};

beforeEach(() => {
  resetRefs();
  vi.clearAllMocks();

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

const ARRIVAL = [
  'pointerover 30,50 button 0 detail 0 pointer mouse bubbles cancelable',
  'pointerenter 30,50 button 0 detail 0 pointer mouse stays cancelable',
  'mouseover 30,50 button 0 detail 0 mouse bubbles cancelable',
  'mouseenter 30,50 button 0 detail 0 mouse stays cancelable',
  'pointermove 30,50 button 0 detail 0 pointer mouse bubbles cancelable',
  'mousemove 30,50 button 0 detail 0 mouse bubbles cancelable',
];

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
    const controlFlags = modifierFlags('control');
    expect(controlFlags).toEqual({ ctrlKey: true });
  });

  it('treats every name for the platform key as the same key', () => {
    const items = [
      'meta',
      'cmd',
      'command',
      'win',
      'windows',
    ];

    for (const name of items) {
      const modifierFlagsResult = modifierFlags(name);
      expect(modifierFlagsResult).toEqual({ metaKey: true });
    }
  });

  it('allows spaces around the plus', () => {
    const flags = modifierFlags('ctrl + shift');

    expect(flags).toEqual({
      ctrlKey: true,
      shiftKey: true,
    });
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
      marker: {
        x: 7,
        y: 9,
      },
      x: 7,
      y: 9,
    });
  });

  it('refuses to guess with neither', async () => {
    const placement = place({});
    await expect(placement).rejects.toThrow(CommandFailure);

    await expect(placement).rejects.toMatchObject({
      code: 'INVALID_ARGS',
      message: 'Either ref or coordinate parameter is required for this action.',
    });
  });

  it('brings a ref to the middle of the screen at once, so its centre is where the click lands', async () => {
    render('<button>Save</button>');
    const button = present(document.querySelector('button'));
    const scroll = vi.fn();
    button.scrollIntoView = scroll;

    await place({ ref: refOf('button') });

    expect(scroll).toHaveBeenCalledExactlyOnceWith({
      behavior: 'instant',
      block: 'center',
      inline: 'center',
    });
  });
});

describe('click', () => {
  it('sends a page everything a real double click does', async () => {
    render('<button>Save</button>');
    const button = present(document.querySelector('button'));
    boxAt(button, 20, 40);
    const seen = trace(button);

    await click({
      clickCount: 2,
      ref: refOf('button'),
    });

    expect(seen).toEqual([
      ...ARRIVAL,
      'pointerdown 30,50 button 0 detail 0 pointer mouse bubbles cancelable',
      'mousedown 30,50 button 0 detail 1 mouse bubbles cancelable',
      'pointerup 30,50 button 0 detail 0 pointer mouse bubbles cancelable',
      'mouseup 30,50 button 0 detail 1 mouse bubbles cancelable',
      'click 30,50 button 0 detail 1 mouse bubbles cancelable',
      'pointerdown 30,50 button 0 detail 0 pointer mouse bubbles cancelable',
      'mousedown 30,50 button 0 detail 2 mouse bubbles cancelable',
      'pointerup 30,50 button 0 detail 0 pointer mouse bubbles cancelable',
      'mouseup 30,50 button 0 detail 2 mouse bubbles cancelable',
      'click 30,50 button 0 detail 2 mouse bubbles cancelable',
      'dblclick 30,50 button 0 detail 2 mouse bubbles cancelable',
    ]);

    expect(ripple).toHaveBeenCalledExactlyOnceWith(30, 50);
  });

  it('holds each press and rests between two, but waits for nobody in a hidden tab', async () => {
    vi.useFakeTimers();
    render('<button>Save</button>');
    const button = present(document.querySelector('button'));
    const seen = clock(button, ['mousedown', 'mouseup']);
    const started = Date.now();

    let finished = 0;

    const run = async (): Promise<void> => {
      await click({
        clickCount: 2,
        ref: refOf('button'),
      });

      finished = Date.now() - started;
    };

    const pending = run();
    await vi.advanceTimersByTimeAsync(1000);

    expect(seen).toEqual([
      'mousedown 0',
      'mouseup 12',
      'mousedown 112',
      'mouseup 124',
    ]);

    await pending;
    expect(finished).toBe(124);
  });

  it('never turns two right clicks into a double click', async () => {
    render('<button>Save</button>');
    const button = present(document.querySelector('button'));
    const seen = record(button, ['contextmenu', 'dblclick']);

    await click({
      button: 'right',
      clickCount: 2,
      ref: refOf('button'),
    });

    expect(seen).toEqual(['contextmenu', 'contextmenu']);
  });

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

    await expect(clickResult).rejects.toMatchObject({
      code: 'NOT_FOUND',
      message: 'Element is present but not visible.',
    });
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

describe('pressAndHold', () => {
  it('sends a page everything a real long press does, the button down until it lets go', async () => {
    render('<button>Hold</button>');
    const button = present(document.querySelector('button'));
    boxAt(button, 20, 40);
    const seen = trace(button);
    const down: string[] = [];

    const names = [
      'pointerdown',
      'mousedown',
      'pointerup',
      'mouseup',
    ];

    for (const name of names) {
      button
        .addEventListener(name, (event) => {
          const buttons = event instanceof MouseEvent ? event.buttons : -1;
          down.push(`${name} ${String(buttons)}`);
        });
    }

    await pressAndHold({
      seconds: 0.01,
      target: refOf('button'),
    });

    expect(seen).toEqual([
      ...ARRIVAL,
      'pointerdown 30,50 button 0 detail 0 pointer mouse bubbles cancelable',
      'mousedown 30,50 button 0 detail 1 mouse bubbles cancelable',
      'pointerup 30,50 button 0 detail 0 pointer mouse bubbles cancelable',
      'mouseup 30,50 button 0 detail 1 mouse bubbles cancelable',
      'click 30,50 button 0 detail 1 mouse bubbles cancelable',
    ]);

    expect(down).toEqual([
      'pointerdown 1',
      'mousedown 1',
      'pointerup 0',
      'mouseup 0',
    ]);

    expect(document.activeElement).toBe(button);
    expect(ripple).toHaveBeenCalledExactlyOnceWith(30, 50);
  });

  it('refuses an element that is not visible', async () => {
    render('<button style="visibility:hidden">Hold</button>');

    const pending = pressAndHold({
      seconds: 0.01,
      target: refOf('button'),
    });

    await expect(pending).rejects
      .toThrow(new CommandFailure('NOT_FOUND', 'Element is present but not visible.'));
  });
});

describe('hover', () => {
  it('sends a page everything a real arrival does, and says where it went', async () => {
    render('<div id="menu">Menu</div>');
    const menu = present(document.querySelector('#menu'));
    boxAt(menu, 20, 40);
    const seen = trace(menu);

    const result = await hover({ ref: refOf('#menu') });

    expect(seen).toEqual(ARRIVAL);

    expect(result).toEqual({
      hovered: true,
      x: 30,
      y: 50,
    });
  });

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
  it('sends a page everything a real drag does, along both axes', async () => {
    render('<div id="handle">Handle</div>');
    const handle = present(document.querySelector('#handle'));
    placeAt(new Map([['10,20', handle], ['60,120', handle]]));
    const seen = trace(handle);

    const result = await drag([10, 20], [60, 120]);

    expect(seen).toEqual([
      'mousemove 10,20 button 0 detail 0 mouse bubbles cancelable',
      'pointerdown 10,20 button 0 detail 0 pointer mouse bubbles cancelable',
      'mousedown 10,20 button 0 detail 0 mouse bubbles cancelable',
      'pointermove 20,40 button 0 detail 0 pointer mouse bubbles cancelable',
      'mousemove 20,40 button 0 detail 0 mouse bubbles cancelable',
      'pointermove 30,60 button 0 detail 0 pointer mouse bubbles cancelable',
      'mousemove 30,60 button 0 detail 0 mouse bubbles cancelable',
      'pointermove 40,80 button 0 detail 0 pointer mouse bubbles cancelable',
      'mousemove 40,80 button 0 detail 0 mouse bubbles cancelable',
      'pointermove 50,100 button 0 detail 0 pointer mouse bubbles cancelable',
      'mousemove 50,100 button 0 detail 0 mouse bubbles cancelable',
      'pointermove 60,120 button 0 detail 0 pointer mouse bubbles cancelable',
      'mousemove 60,120 button 0 detail 0 mouse bubbles cancelable',
      'pointerup 60,120 button 0 detail 0 pointer mouse bubbles cancelable',
      'mouseup 60,120 button 0 detail 0 mouse bubbles cancelable',
    ]);

    expect(result).toEqual({ dragged: true });
  });

  it('shows the pointer at the start, then travelling to the end', async () => {
    render('<div id="handle">Handle</div>');
    const handle = present(document.querySelector('#handle'));
    placeAt(new Map([['10,20', handle], ['60,120', handle]]));

    await drag([10, 20], [60, 120]);

    expect(vi.mocked(pointAt).mock.calls).toEqual([
      [
        {
          x: 10,
          y: 20,
        },
      ],
      [
        {
          x: 60,
          y: 120,
        },
      ],
    ]);
  });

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

describe('what a real press does besides clicking', () => {
  it('hands focus to the control around an icon', async () => {
    render('<button><svg></svg></button>');
    await click({ ref: refOf('svg') });

    const button = document.querySelector('button');
    expect(document.activeElement).toBe(button);
  });

  it('puts the caret where an editor was pressed', async () => {
    render('<div id="editor" contenteditable="true" tabindex="0"><b>bold</b></div>');
    const editor = present(document.querySelector<HTMLElement>('#editor'));
    const bold = present(document.querySelector('b'));
    const text = present(bold.firstChild);
    Object.defineProperty(editor, 'isContentEditable', { value: true });
    const caretAt = vi.fn();

    Object.defineProperty(document, 'caretPositionFromPoint', {
      configurable: true,
      value: caretAt,
    });

    caretAt.mockReturnValueOnce({
      offset: 2,
      offsetNode: text,
    });

    await click({ ref: refOf('b') });

    const selection = document.getSelection();
    expect(selection?.anchorNode).toBe(text);
    expect(selection?.anchorOffset).toBe(2);

    caretAt.mockReturnValueOnce(null);
    await click({ ref: refOf('b') });
    expect(selection?.anchorOffset).toBe(2);
  });

  it('still clicks in an editor whose frame has no selection to move', async () => {
    render('<div id="editor" contenteditable="true">text</div>');
    const editor = present(document.querySelector<HTMLElement>('#editor'));
    Object.defineProperty(editor, 'isContentEditable', { value: true });

    const caretAt = vi.fn();

    caretAt.mockReturnValue({
      offset: 0,
      offsetNode: editor,
    });

    Object.defineProperty(document, 'caretPositionFromPoint', {
      configurable: true,
      value: caretAt,
    });

    const selection = vi.spyOn(window, 'getSelection');
    const nothing = null;
    selection.mockReturnValue(nothing);

    const result = click({ ref: refOf('#editor') });

    await expect(result).resolves.toMatchObject({ clicked: true });
    expect(selection).toHaveBeenCalled();
    selection.mockRestore();
  });

  it('fires dblclick once, on the second click', async () => {
    render('<button>Open</button>');
    const button = present(document.querySelector('button'));
    const seen = record(button, ['click', 'dblclick']);

    await click({
      clickCount: 3,
      ref: refOf('button'),
    });

    expect(seen).toEqual([
      'click',
      'click',
      'dblclick',
      'click',
    ]);
  });
});

describe('the remaining corners', () => {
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
