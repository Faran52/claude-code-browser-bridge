import {
  beforeEach,
  describe,
  expect,
  it,
} from 'vitest';

import { present } from '@mocks/present';

import {
  contentOrigin,
  isIframe,
  toTopPage,
} from './frames';

const framed = (): HTMLIFrameElement => {
  document.body.innerHTML = '<iframe srcdoc="" style="padding: 5px 0 0 7px"></iframe>';
  const frame = present(document.querySelector('iframe'));

  frame.getBoundingClientRect = () => {
    return new DOMRect(100, 50, 300, 200);
  };

  Object.defineProperty(frame, 'clientLeft', { value: 2 });
  Object.defineProperty(frame, 'clientTop', { value: 3 });
  return frame;
};

let frame: HTMLIFrameElement;

beforeEach(() => {
  frame = framed();
});

describe('frames', () => {
  it('starts a frame\'s page inside its border and padding', () => {
    const origin = contentOrigin(frame);

    expect(origin).toEqual({
      x: 109,
      y: 58,
    });
  });

  it('carries a point inside a frame out to the top page', () => {
    const inner = present(frame.contentDocument);

    Object.defineProperty(present(inner.defaultView), 'frameElement', {
      configurable: true,
      value: frame,
    });

    const point = toTopPage(inner.body, {
      x: 10,
      y: 20,
    });

    expect(point).toEqual({
      x: 119,
      y: 78,
    });
  });

  it('recognises a frame by the classes of its own page, and in a page with no window', () => {
    const detached = document.implementation.createHTMLDocument('')
      .createElement('p');

    const frameIsFrame = isIframe(frame);
    const paragraphIsFrame = isIframe(detached);
    expect(frameIsFrame).toBe(true);
    expect(paragraphIsFrame).toBe(false);
  });
});
