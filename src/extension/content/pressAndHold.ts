import { CommandFailure, type JsonObject } from '@lib/protocol';

import { isVisible } from './accessibilityTree';
import {
  focus,
  pause,
  place,
  pointerOnto,
  type Target,
} from './actions';
import { ripple } from './indicator';

export interface Held extends JsonObject {
  output: string;
}

interface HoldArgs {
  coordinate?: number[] | undefined;
  seconds: number;
  target: string;
}

const MS_PER_SECOND = 1000;

// No click follows a release on an element the page removed while the button was down.
const release = (element: Element, base: MouseEventInit): void => {
  const isAttached = element.isConnected;
  const landing = isAttached ? element : document.documentElement;

  landing.dispatchEvent(new PointerEvent('pointerup', {
    ...base,
    pointerType: 'mouse',
  }));

  const counted = {
    ...base,
    detail: 1,
  };

  landing.dispatchEvent(new MouseEvent('mouseup', counted));

  if (isAttached) {
    element.dispatchEvent(new MouseEvent('click', counted));
  }
};

export const pressAndHold = async (args: HoldArgs): Promise<Held> => {
  const aim: Target = args.coordinate === undefined ? { ref: args.target } : { point: args.coordinate };
  const {
    element,
    marker,
    x,
    y,
  } = await place(aim);

  if (!isVisible(element)) {
    throw new CommandFailure('NOT_FOUND', 'Element is present but not visible.');
  }

  const base = {
    bubbles: true,
    button: 0,
    cancelable: true,
    clientX: x,
    clientY: y,
  };
  const pressed = {
    ...base,
    buttons: 1,
  };

  ripple(marker.x, marker.y);
  pointerOnto(element, base);

  element.dispatchEvent(new PointerEvent('pointerdown', {
    ...pressed,
    pointerType: 'mouse',
  }));

  element.dispatchEvent(new MouseEvent('mousedown', {
    ...pressed,
    detail: 1,
  }));

  focus(element);

  await pause(args.seconds * MS_PER_SECOND);
  release(element, base);

  const held: Held = { output: `Held for ${String(args.seconds)}s, then released` };
  return held;
};
