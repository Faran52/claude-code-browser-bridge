// Both the popup and the options tab. It exists because permissions.request() needs a user gesture.

import {
  DEFAULT_HOST,
  DEFAULT_PORT,
  fieldOf,
  PERMISSION_PROMPT_RESULT,
} from '@lib/protocol';

import {
  clearAllOriginPolicy,
  clearOriginPolicy,
  originOf,
  readOriginPolicy,
  setOriginPolicy,
} from '../origin-policy';
import {
  isNumber,
  isString,
  readLocal,
} from '../storage';

import type { JsonValue } from '@lib/protocol';
import type { OriginPolicy } from '../origin-policy';

interface Settings {
  port: number;
  token: string | undefined;
}

// The one broader grant `decide()` also recognises, so approving it once is enough to stop every future prompt.
const ALL_SITES = '<all_urls>';

const $ = <T extends HTMLElement>(selector: string, kind: abstract new () => T): T => {
  const found = document.querySelector(selector);
  if (!(found instanceof kind)) {
    throw new Error(`missing ${selector}`);
  }
  return found;
};

// A standalone popup window `promptForAccess` opened for one origin, not the toolbar action or the tab. Reports
// back over `runtime.sendMessage` and closes itself either way, so the background's wait never outlives the window.
const installPromptView = (origin: string): void => {
  $('#status', HTMLElement).hidden = true;
  const section = $('#prompt', HTMLElement);
  section.hidden = false;
  $('#promptOrigin', HTMLElement).textContent = origin;

  // Awaited before closing: the window disappearing mid-send is exactly the kind of drop no unit test can catch.
  const respond = async (allowed: boolean): Promise<void> => {
    await browser.runtime.sendMessage({
      allowed,
      origin,
      type: PERMISSION_PROMPT_RESULT,
    });
    window.close();
  };

  $('#promptAllow', HTMLElement).addEventListener('click', () => {
    void (async () => {
      // An async body runs synchronously to its first await, so the request is still inside the gesture.
      const granted = await browser.permissions.request({ origins: [`${origin}/*`] });
      if (!granted) {
        await respond(false);
        return;
      }
      await setOriginPolicy(origin, 'allow');
      await respond(true);
    })();
  });

  $('#promptDecline', HTMLElement).addEventListener('click', () => {
    void respond(false);
  });

  $('#promptAllowAll', HTMLElement).addEventListener('click', () => {
    void (async () => {
      // An async body runs synchronously to its first await, so the request is still inside the gesture.
      const granted = await browser.permissions.request({ origins: [ALL_SITES] });
      await respond(granted);
    })();
  });
};

export const installOptionsPage = async (): Promise<void> => {
  const promptOrigin = new URLSearchParams(window.location.search).get('prompt');
  if (promptOrigin !== null) {
    installPromptView(promptOrigin);
    return;
  }

  const status = $('#status', HTMLElement);
  const message = $('#message', HTMLElement);
  const setupSection = $('#setup', HTMLElement);
  const setupLead = $('#setupLead', HTMLElement);
  const commandRow = $('#commandRow', HTMLElement);
  const unpairRow = $('#unpairRow', HTMLElement);
  const unpairHint = $('#unpairHint', HTMLElement);
  const advancedSection = $('#advanced', HTMLElement);
  const allSettingsRow = $('#allSettingsRow', HTMLElement);
  const currentSection = $('#current', HTMLElement);
  const approvedSection = $('#approved', HTMLElement);
  const currentOrigin = $('#currentOrigin', HTMLElement);
  const originList = $('#origins', HTMLElement);
  const portInput = $('#port', HTMLInputElement);

  const say = (text: string): void => {
    message.textContent = text;
  };

  const settings = async (): Promise<Settings> => {
    return {
      port: await readLocal('port', isNumber) ?? DEFAULT_PORT,
      token: await readLocal('token', isString),
    };
  };

  // Null in the options tab, whose own "current site" is itself and never worth offering.
  const siteInFront = async (): Promise<string | null> => {
    const [tab] = await browser.tabs.query({
      active: true,
      currentWindow: true,
    });
    if (tab?.url === undefined || tab.url.startsWith('moz-extension://')) {
      return null;
    }
    return originOf(tab.url);
  };

  // Informational only: the server is the only source of a token, so there is nothing to type here.
  const renderSetup = async (haveToken: boolean): Promise<void> => {
    setupSection.hidden = haveToken;
    unpairRow.hidden = !haveToken;
    unpairHint.hidden = !haveToken;
    if (haveToken) {
      return;
    }

    const setupState = await readLocal('setupState', isString);
    // An installed connector means the server has run, so what is missing is a session rather than registration.
    const registered = setupState === 'no-server';

    status.textContent = registered ? 'Waiting for a Claude Code session.' : 'Not connected.';
    status.dataset.state = 'off';

    /**
     * The command answers "what do I run", and once the connector has run there is nothing left to run: what is
     * outstanding is a session. Shown anyway it reads as an instruction still owed, which is the thing a reader acts
     * on, and it is the longest element on a panel whose whole message is "wait".
     */
    commandRow.hidden = registered;
    setupLead.textContent = registered
      ? 'The connector is installed. Start a Claude Code session and this browser pairs itself.'
      : 'Run this once, in a terminal:';
  };

  const render = async (): Promise<void> => {
    const { port, token } = await settings();
    portInput.value = String(port);

    const haveToken = token !== undefined && token !== '';
    approvedSection.hidden = !haveToken;

    if (!haveToken) {
      await renderSetup(false);
      currentSection.hidden = true;
      return;
    }

    const policy = await readOriginPolicy();
    await renderSetup(true);
    await renderConnection(port, token);
    await renderCurrentSite(policy);
    await renderAllSites();
    renderApproved(policy);
  };

  const renderConnection = async (port: number, token: string): Promise<void> => {
    try {
      const response = await fetch(`http://${DEFAULT_HOST}:${String(port)}/health`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const body = await response.json() as JsonValue;
      const connected = fieldOf(body, 'connected') === true;
      status.textContent = connected ? 'Connected.' : 'Server is up, browser not attached yet.';
      status.dataset.state = connected ? 'on' : 'off';
    }
    catch {
      status.textContent = `Nothing is listening on port ${String(port)}. Is Claude Code running?`;
      status.dataset.state = 'off';
    }
  };

  const renderCurrentSite = async (policy: OriginPolicy): Promise<void> => {
    const origin = await siteInFront();
    shownOrigin = origin;

    if (origin === null) {
      currentSection.hidden = true;
      return;
    }

    shownAllowed = policy[origin] === 'allow';
    currentSection.hidden = false;
    currentOrigin.textContent = origin;

    const button = $('#allowCurrent', HTMLButtonElement);
    button.textContent = shownAllowed ? 'Remove' : 'Allow';
    button.setAttribute('aria-label', `${shownAllowed ? 'Remove' : 'Allow'} ${origin}`);
    button.className = shownAllowed ? 'secondary' : '';
  };

  const renderApproved = (policy: OriginPolicy): void => {
    const origins = Object.keys(policy).toSorted((a, b) => {
      return a.localeCompare(b);
    });
    originList.replaceChildren();

    if (shownAllSites) {
      const all = document.createElement('li');
      all.textContent = 'All sites';
      originList.appendChild(all);
      return;
    }

    if (origins.length === 0) {
      const empty = document.createElement('li');
      empty.className = 'empty';
      empty.textContent = 'None yet.';
      originList.appendChild(empty);
      return;
    }

    for (const origin of origins) {
      const row = document.createElement('li');

      const label = document.createElement('span');
      label.textContent = origin;

      const remove = document.createElement('button');
      remove.className = 'secondary';
      remove.textContent = 'Remove';
      // Every row's button reads "Remove"; only the label says which site it removes.
      remove.setAttribute('aria-label', `Remove ${origin}`);
      remove.addEventListener('click', () => {
        void forget(origin);
      });

      row.append(label, remove);
      originList.appendChild(row);
    }
  };

  const forget = async (origin: string): Promise<void> => {
    await clearOriginPolicy(origin);
    await render();
  };

  const renderAllSites = async (): Promise<void> => {
    shownAllSites = await browser.permissions.contains({ origins: [ALL_SITES] });
    const button = $('#allowAllSites', HTMLButtonElement);
    button.textContent = shownAllSites ? 'Revoke all sites' : 'Allow all sites';
    button.className = shownAllSites ? 'secondary' : '';
  };

  // Resolved during render: permissions.request() dies outside the gesture's task, and any await ends it.
  let shownOrigin: string | null = null;
  let shownAllowed = false;
  let shownAllSites = false;

  const requestCurrent = (): void => {
    const origin = shownOrigin;
    if (origin === null) {
      return;
    }

    if (shownAllowed) {
      void forget(origin);
      return;
    }

    void (async () => {
      // An async body runs synchronously to its first await, so the request is still inside the gesture.
      const granted = await browser.permissions.request({ origins: [`${origin}/*`] });
      if (!granted) {
        say(`${origin} was not granted.`);
        return;
      }
      await setOriginPolicy(origin, 'allow');
      await render();
    })();
  };

  $('#allowCurrent', HTMLElement).addEventListener('click', requestCurrent);

  $('#allowAllSites', HTMLElement).addEventListener('click', () => {
    if (shownAllSites) {
      void (async () => {
        await browser.permissions.remove({ origins: [ALL_SITES] });
        await clearAllOriginPolicy();
        await render();
      })();
      return;
    }

    void (async () => {
      // An async body runs synchronously to its first await, so the request is still inside the gesture.
      const granted = await browser.permissions.request({ origins: [ALL_SITES] });
      if (!granted) {
        say('All sites was not granted.');
        return;
      }
      await render();
    })();
  });

  // The popup can't animate its own resize smoothly (Mozilla bug 1373490), so Advanced only ever shows in the tab.
  const isPopup = browser.extension.getViews({ type: 'popup' }).includes(window);
  advancedSection.hidden = isPopup;
  allSettingsRow.hidden = !isPopup;

  $('#allSettings', HTMLElement).addEventListener('click', () => {
    void browser.runtime.openOptionsPage();
  });

  $('#copyCommand', HTMLElement).addEventListener('click', () => {
    void (async () => {
      try {
        await navigator.clipboard.writeText($('#setupCommand', HTMLElement).textContent);
        say('Copied. Paste it into a terminal.');
      }
      catch {
        say('Could not reach the clipboard. Select the command and copy it by hand.');
      }
    })();
  });

  $('#unpair', HTMLElement).addEventListener('click', () => {
    void (async () => {
      await browser.storage.local.remove('token');
      await browser.permissions.remove({ origins: [ALL_SITES] });
      say('Reset. This browser pairs again within about twenty seconds.');
      await render();
    })();
  });

  await render();
};
