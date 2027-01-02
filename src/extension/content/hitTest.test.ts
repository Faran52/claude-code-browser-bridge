import {
  beforeEach,
  describe,
  expect,
  it,
} from 'vitest';

import { CommandFailure } from '@lib/protocol';

import { present } from '@mocks/present';

import { elementAt } from './hitTest';

const placeAt = (root: Document | ShadowRoot, hits: Map<string, Element>): void => {
  root.elementFromPoint = (x: number, y: number): Element | null => {
    return hits.get(`${String(x)},${String(y)}`) ?? null;
  };
};

beforeEach(() => {
  document.body.innerHTML = '';
});

describe('elementAt', () => {
  it('returns what the document reports, with the point unchanged', () => {
    document.body.innerHTML = '<button id="go">Go</button>';
    const button = present(document.querySelector('#go'));
    placeAt(document, new Map([['10,20', button]]));

    const elementAtResult = elementAt(document, 10, 20);

    expect(elementAtResult).toEqual({
      element: button,
      x: 10,
      y: 20,
    });
  });

  it('fails with the coordinate named when nothing is there', () => {
    placeAt(document, new Map());

    const refusal = new CommandFailure('NOT_FOUND', 'Nothing is at (5, 6).');

    expect(() => {
      return elementAt(document, 5, 6);
    }).toThrow(refusal);
  });

  it('descends into an open shadow root rather than stopping at the host', () => {
    document.body.innerHTML = '<div id="host"></div>';
    const host = present(document.querySelector('#host'));
    const shadow = host.attachShadow({ mode: 'open' });
    const inner = document.createElement('button');
    shadow.append(inner);

    placeAt(document, new Map([['30,40', host]]));
    placeAt(shadow, new Map([['30,40', inner]]));

    expect(elementAt(document, 30, 40).element).toBe(inner);
  });

  it('stops at the host when the shadow root only reports the host back', () => {
    document.body.innerHTML = '<div id="host"></div>';
    const host = present(document.querySelector('#host'));
    const shadow = host.attachShadow({ mode: 'open' });

    placeAt(document, new Map([['1,1', host]]));
    let asked = 0;

    shadow.elementFromPoint = () => {
      asked += 1;

      if (asked > 1) {
        throw new Error('the same shadow root was asked twice');
      }

      return host;
    };

    expect(elementAt(document, 1, 1).element).toBe(host);
  });

  it('descends into a same-origin iframe, translating into its frame', () => {
    document.body.innerHTML = '<iframe id="f" srcdoc=""></iframe>';
    const frame = present(document.querySelector<HTMLIFrameElement>('#f'));

    frame.getBoundingClientRect = () => {
      const result = {
        bottom: 0,
        height: 0,
        left: 100,
        right: 0,
        toJSON: () => {
          return {};
        },
        top: 50,
        width: 0,
        x: 100,
        y: 50,
      };
      return result;
    };

    const inner = present(frame.contentDocument).createElement('a');
    placeAt(document, new Map([['150,80', frame]]));
    placeAt(present(frame.contentDocument), new Map([['50,30', inner]]));

    const elementAtResult = elementAt(document, 150, 80);

    expect(elementAtResult).toEqual({
      element: inner,
      x: 50,
      y: 30,
    });
  });

  it('returns the frame itself when the frame has no document yet', () => {
    document.body.innerHTML = '<iframe id="f" srcdoc=""></iframe>';
    const frame = present(document.querySelector<HTMLIFrameElement>('#f'));

    Object.defineProperty(frame, 'contentDocument', {
      get: () => {
        return null;
      },
    });

    placeAt(document, new Map([['7,8', frame]]));
    expect(elementAt(document, 7, 8).element).toBe(frame);
  });

  it('returns the frame itself when nothing inside it is at the point', () => {
    document.body.innerHTML = '<iframe id="f" srcdoc=""></iframe>';
    const frame = present(document.querySelector<HTMLIFrameElement>('#f'));

    frame.getBoundingClientRect = () => {
      const result = {
        bottom: 0,
        height: 0,
        left: 0,
        right: 0,
        toJSON: () => {
          return {};
        },
        top: 0,
        width: 0,
        x: 0,
        y: 0,
      };
      return result;
    };

    placeAt(document, new Map([['3,3', frame]]));
    placeAt(present(frame.contentDocument), new Map());

    expect(elementAt(document, 3, 3).element).toBe(frame);
  });
});
