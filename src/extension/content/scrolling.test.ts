import {
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import { present } from '@mocks/present';

import { refFor, resetRefs } from './accessibilityTree';
import { scroll, scrollTo } from './scrolling';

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

const sizeOf = (element: Element, side: 'Height' | 'Width', scrolled: number, shown: number): void => {
  Object.defineProperty(element, `scroll${side}`, {
    configurable: true,
    value: scrolled,
  });

  Object.defineProperty(element, `client${side}`, {
    configurable: true,
    value: shown,
  });
};

beforeEach(() => {
  resetRefs();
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
    render('<div id="pane" style="overflow-y: auto"><p>tall</p></div>');
    const pane = present(document.querySelector('#pane'));
    sizeOf(pane, 'Height', 900, 100);
    const paragraph = present(document.querySelector('p'));
    placeAt(new Map([['10,10', paragraph]]));

    const outcome = scroll({
      direction: 'down',
      point: [10, 10],
    });
    expect(outcome).toMatchObject({ scrollTop: 300 });
  });

  it('scrolls a box sideways', () => {
    render('<div id="pane" style="overflow-x: scroll"></div>');
    const pane = present(document.querySelector('#pane'));
    sizeOf(pane, 'Width', 900, 100);
    placeAt(new Map([['10,10', pane]]));

    const outcome = scroll({
      direction: 'right',
      point: [10, 10],
    });
    expect(outcome).toMatchObject({ scrollLeft: 300 });
  });

  it('passes over a box whose content only spills out', () => {
    render('<div id="pane"></div>');
    const by = vi.fn();
    window.scrollBy = by;
    const pane = present(document.querySelector('#pane'));
    sizeOf(pane, 'Height', 900, 100);
    sizeOf(document.body, 'Height', 900, 100);
    placeAt(new Map([['10,10', pane]]));

    scroll({ point: [10, 10] });
    expect(by).toHaveBeenCalled();
  });

  it('scrolls the page inside a frame', () => {
    render('<iframe srcdoc=""></iframe>');
    const frame = present(document.querySelector('iframe'));
    const inner = present(frame.contentDocument);
    sizeOf(inner.documentElement, 'Height', 900, 100);
    placeAt(new Map([['10,10', frame]]));

    inner.elementFromPoint = () => {
      return inner.body;
    };

    const outcome = scroll({ point: [10, 10] });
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
