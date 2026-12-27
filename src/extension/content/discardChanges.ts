import type { JsonObject } from '@lib/protocol';

export interface Discarding extends JsonObject {
  discarding: true;
}

// Short, so that a navigation that never starts does not cost the user their own warning later.
const ACTIVE_MS = 5000;

// A capture listener on the window runs before the page's own, so the page never gets to ask for the dialog.
export const discardChanges = (): Discarding => {
  const controller = new AbortController();

  window.addEventListener('beforeunload', (event) => {
    event.stopImmediatePropagation();
  }, {
    capture: true,
    once: true,
    signal: controller.signal,
  });

  setTimeout(() => {
    controller.abort();
  }, ACTIVE_MS);

  const discarding: Discarding = { discarding: true };
  return discarding;
};
