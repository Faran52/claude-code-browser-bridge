import type { Point } from './types';

type Realm = typeof globalThis & Window;

// An element in an iframe is built from that iframe's own classes, so `instanceof` has to use them too.
export const realmOf = (element: Element): Realm => {
  return element.ownerDocument.defaultView ?? window;
};

export const isIframe = (element: Element): element is HTMLIFrameElement => {
  return element instanceof realmOf(element).HTMLIFrameElement;
};

// Where a frame's page starts, which is inside its border and padding.
export const contentOrigin = (frame: Element): Point => {
  const rect = frame.getBoundingClientRect();
  const style = realmOf(frame).getComputedStyle(frame);
  const origin: Point = {
    x: rect.left + frame.clientLeft + (Number.parseFloat(style.paddingLeft) || 0),
    y: rect.top + frame.clientTop + (Number.parseFloat(style.paddingTop) || 0),
  };
  return origin;
};

// The overlay is drawn in the top page, so a point measured inside a frame has to be carried out to it.
export const toTopPage = (element: Element, point: Point): Point => {
  const { frameElement } = realmOf(element);

  if (frameElement === null) {
    return point;
  }

  const origin = contentOrigin(frameElement);
  return toTopPage(frameElement, {
    x: point.x + origin.x,
    y: point.y + origin.y,
  });
};
