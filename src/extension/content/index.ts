import { resetRefs } from './accessibilityTree';
import { respond } from './dispatch';
import { setBusy } from './indicator';
import { installObservers } from './observers';

import type { ContentResponse } from '@lib/protocol';
import type { ContentRequest } from '@lib/tools';

installObservers();

// A stale ref would resolve to whatever now sits at that position.
window.addEventListener('pagehide', () => {
  resetRefs();
});

browser.runtime.onMessage.addListener((message: ContentRequest): Promise<ContentResponse> => {
  return respond(message);
});

// Prime the overlay in the top frame at load; a sub-frame builds one only if a command reaches it.
if (window.top === window) {
  setBusy(false);
}
