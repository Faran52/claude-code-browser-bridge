// elementFromPoint stops at the shadow host and at the iframe, so both have to be descended into.
import { CommandFailure } from '@lib/protocol';

import { contentOrigin, isIframe } from './frames';

export interface Hit {
  // Coordinates translated into the frame the element actually lives in.
  element: Element;
  x: number;
  y: number;
}

// seen is not an optimisation: a shadow root answering with its own host would recurse forever.
const descend = (
  root: Document | ShadowRoot,
  x: number,
  y: number,
  seen: Set<Document | ShadowRoot>,
): Hit | null => {
  if (seen.has(root)) {
    return null;
  }

  seen.add(root);

  const found = root.elementFromPoint(x, y);

  if (found === null) {
    return null;
  }

  const { shadowRoot } = found;

  if (shadowRoot !== null) {
    const inner = descend(shadowRoot, x, y, seen);

    // A shadow root that reports its own host back is the end of the line, not a step down.
    if (inner !== null && inner.element !== found) {
      return inner;
    }
  }

  if (isIframe(found)) {
    const doc = found.contentDocument;

    if (doc !== null) {
      const origin = contentOrigin(found);
      const inner = descend(doc, x - origin.x, y - origin.y, seen);

      if (inner !== null) {
        return inner;
      }
    }
  }

  const result: Hit | null = {
    element: found,
    x,
    y,
  };
  return result;
};

export const elementAt = (doc: Document, x: number, y: number): Hit => {
  const hit = descend(doc, x, y, new Set());

  if (hit === null) {
    const left = Math.round(x);
    const top = Math.round(y);
    throw new CommandFailure('NOT_FOUND', `Nothing is at (${String(left)}, ${String(top)}).`);
  }

  return hit;
};
