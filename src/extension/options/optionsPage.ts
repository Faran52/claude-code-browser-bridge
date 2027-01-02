// Both the popup and the options tab. It exists because permissions.request() needs a user gesture.

import {
  CONNECT_NOW,
  DEFAULT_HOST,
  DEFAULT_PORT,
  fieldOf,
  type JsonValue,
  PERMISSION_PROMPT_RESULT,
} from '@lib/protocol';

import {
  ALL_SITES,
  allowOrigin,
  clearAllOriginPolicy,
  clearOriginPolicy,
  hostPattern,
  originOf,
  type OriginPolicy,
  readBlocklist,
  readOriginPolicy,
} from '../origin-policy';
import {
  isNumber,
  isString,
  readLocal,
} from '../storage';

interface Settings {
  port: number;
  token: string | undefined;
}

type ConnectionState = 'off' | 'on' | 'wait';

const LOOK_AGAIN_MS = 2000;
const COPIED_MS = 2000;
const SCHEME_END = '://';

const $ = <T extends HTMLElement>(selector: string, kind: abstract new () => T): T => {
  const found = document.querySelector(selector);

  if (!(found instanceof kind)) {
    throw new Error(`missing ${selector}`);
  }

  return found;
};

// The scheme is set apart so the page can quieten it, never dropped: http and https are different sites.
const showOrigin = (target: HTMLElement, origin: string): void => {
  const hostAt = origin.indexOf(SCHEME_END) + SCHEME_END.length;
  const scheme = document.createElement('small');
  scheme.textContent = origin.slice(0, hostAt);
  const host = origin.slice(hostAt);
  target.replaceChildren(scheme, host);
};

// Firefox has view transitions from 144 on; before that the change simply shows at once.
const animated = async (change: () => Promise<void>): Promise<void> => {
  if (!('startViewTransition' in document)) {
    await change();
    return;
  }

  await document.startViewTransition(change).updateCallbackDone;
};

// Reports back and closes itself either way, so the background's wait never outlives this window.
const installPromptView = (origin: string): void => {
  $('#masthead', HTMLElement).hidden = true;
  const section = $('#prompt', HTMLElement);
  section.hidden = false;

  // Asked for screenshots, not for a site: the permission is wider, and which sites may be used is still asked.
  const isCapture = origin === ALL_SITES;
  $('#promptSite', HTMLElement).hidden = isCapture;
  $('#promptCapture', HTMLElement).hidden = !isCapture;
  $('#promptAllowAll', HTMLElement).hidden = isCapture;
  showOrigin($('#promptOrigin', HTMLElement), origin);

  if (isCapture) {
    $('#promptAllow', HTMLElement).textContent = 'Allow screenshots';
  }

  // Awaited before closing: the window disappearing mid-send is exactly the kind of drop no unit test can catch.
  const respond = async (allowed: boolean): Promise<void> => {
    await browser.runtime.sendMessage({
      allowed,
      origin,
      type: PERMISSION_PROMPT_RESULT,
    });

    window.close();
  };

  $('#promptAllow', HTMLElement)
    .addEventListener('click', () => {
      void (async () => {
        // An async body runs synchronously to its first await, so the request is still inside the gesture.
        const granted = await browser.permissions.request({ origins: [hostPattern(origin)] });

        if (granted && !isCapture) {
          await allowOrigin(origin);
        }

        await respond(granted);
      })();
    });

  $('#promptDecline', HTMLElement)
    .addEventListener('click', () => {
      void respond(false);
    });

  // The safe answer holds the focus, so a stray Enter grants nothing.
  $('#promptDecline', HTMLElement).focus();

  section
    .addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        void respond(false);
      }
    });

  $('#promptAllowAll', HTMLElement)
    .addEventListener('click', () => {
      void (async () => {
        // An async body runs synchronously to its first await, so the request is still inside the gesture.
        const granted = await browser.permissions.request({ origins: [ALL_SITES] });

        if (granted) {
          await allowOrigin(ALL_SITES);
        }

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
  const blocklistNotice = $('#blocklistNotice', HTMLElement);
  const setupSection = $('#setup', HTMLElement);
  const installStep = $('#stepInstall', HTMLElement);
  const installDone = $('#installDone', HTMLElement);
  const approvedTitle = $('#approvedTitle', HTMLElement);
  const commandRow = $('#commandRow', HTMLElement);
  const unpairRow = $('#unpairRow', HTMLElement);
  const advancedSection = $('#advanced', HTMLElement);
  const allSettingsRow = $('#allSettingsRow', HTMLElement);
  const currentSection = $('#current', HTMLElement);
  const approvedSection = $('#approved', HTMLElement);
  const currentOrigin = $('#currentOrigin', HTMLElement);
  const originList = $('#origins', HTMLElement);
  const currentHint = $('#currentHint', HTMLElement);
  const portValue = $('#port', HTMLElement);

  const isPopup = browser.extension.getViews({ type: 'popup' }).includes(window);

  const say = (text: string): void => {
    message.textContent = text;
  };

  // Written only when it changes, or a screen reader would hear the same status at every look.
  const showStatus = (state: ConnectionState, text: string): void => {
    if (status.textContent !== text) {
      status.textContent = text;
    }

    status.dataset.state = state;
  };

  const settings = async (): Promise<Settings> => {
    const local = await readLocal('port', isNumber);
    const tokenLocal = await readLocal('token', isString);
    const result: Settings = {
      port: local ?? DEFAULT_PORT,
      token: tokenLocal === '' ? undefined : tokenLocal,
    };
    return result;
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

    if (haveToken) {
      return;
    }

    const setupState = await readLocal('setupState', isString);
    // An installed connector means the server has run, so what is missing is a session rather than registration.
    const registered = setupState === 'no-server';

    showStatus('wait', registered ? 'Waiting for a Claude Code session.' : 'Not connected yet.');

    // Left visible once the connector has run, the command reads as a step still owed.
    commandRow.hidden = registered;
    installDone.hidden = !registered;
    installStep.dataset.done = String(registered);
  };

  const render = async (): Promise<void> => {
    const { port, token } = await settings();
    portValue.textContent = String(port);

    paired = token !== undefined;
    await renderSetup(paired);
    // Before the connection, whose answer can be slow to come.
    await renderSites();

    if (token !== undefined) {
      await renderConnection(port, token);
    }
  };

  const renderSites = async (): Promise<void> => {
    const blocklist = await readBlocklist();
    blocklistNotice.hidden = blocklist !== null;

    const policy = await readOriginPolicy();
    // First, because both lists below read differently once every site is allowed.
    renderAllSites(policy);

    if (!paired) {
      currentSection.hidden = true;
      approvedSection.hidden = true;
      return;
    }

    await renderCurrentSite(policy);
    renderApproved(policy);
  };

  const renderConnection = async (port: number, token: string): Promise<void> => {
    try {
      const response = await fetch(`http://${DEFAULT_HOST}:${String(port)}/health`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const body = await response.json() as JsonValue;
      const connected = fieldOf(body, 'connected') === true;
      showStatus(connected ? 'on' : 'wait', connected ? 'Connected.' : 'Connecting to Claude Code.');
    }
    catch {
      showStatus('off', 'Claude Code is not running. Start a session to connect.');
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
    showOrigin(currentOrigin, origin);

    const button = $('#allowCurrent', HTMLButtonElement);
    button.textContent = shownAllowed ? 'Remove' : 'Allow';
    button.setAttribute('aria-label', `${shownAllowed ? 'Remove' : 'Allow'} ${origin}`);
    button.className = shownAllowed ? 'secondary' : '';
    button.hidden = shownAllSites;
    currentHint.textContent = describeAccess();
  };

  const describeAccess = (): string => {
    if (shownAllSites) {
      return 'Claude Code can use this site because you allowed all sites.';
    }

    return shownAllowed
      ? 'Claude Code can read and act on this site.'
      : 'Claude Code cannot see this site until you allow it.';
  };

  const renderApproved = (policy: OriginPolicy): void => {
    // The popup already shows the site in front in its own card.
    const listed = Object.keys(policy)
      .filter((origin) => {
        return !isPopup || origin !== shownOrigin;
      });
    approvedTitle.textContent = isPopup && shownOrigin !== null ? 'Other allowed sites' : 'Allowed sites';
    approvedSection.hidden = isPopup && shownOrigin !== null && (shownAllSites || listed.length === 0);

    const origins = listed
      .toSorted((a, b) => {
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
      empty.textContent = 'None yet. Claude Code asks the first time it needs one.';
      originList.appendChild(empty);
      return;
    }

    for (const origin of origins) {
      const row = document.createElement('li');

      const label = document.createElement('span');
      showOrigin(label, origin);

      const remove = document.createElement('button');
      remove.className = 'quiet danger';
      remove.textContent = 'Remove';
      // Every row's button reads "Remove"; only the label says which site it removes.
      remove.setAttribute('aria-label', `Remove ${origin}`);

      remove
        .addEventListener('click', () => {
          void forget(origin);
        });

      // Names the row across the change, so the one removed fades and the rest slide up.
      row.style.viewTransitionName = CSS.escape(`site-${origin}`);
      row.append(label, remove);
      originList.appendChild(row);
    }
  };

  const forget = async (origin: string): Promise<void> => {
    say('');
    await clearOriginPolicy(origin);
    await animated(renderSites);
  };

  const renderAllSites = (policy: OriginPolicy): void => {
    shownAllSites = policy[ALL_SITES] !== undefined;
    const button = $('#allowAllSites', HTMLButtonElement);
    button.textContent = shownAllSites ? 'Revoke all sites' : 'Allow all sites';
  };

  // Resolved during render: permissions.request() dies outside the gesture's task, and any await ends it.
  let paired: boolean;
  let shownOrigin: string | null = null;
  let shownAllowed: boolean;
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
      const granted = await browser.permissions.request({ origins: [hostPattern(origin)] });

      if (!granted) {
        say(`${origin} was not granted.`);
        return;
      }

      say('');
      await allowOrigin(origin);
      await animated(renderSites);
    })();
  };

  $('#allowCurrent', HTMLElement).addEventListener('click', requestCurrent);

  $('#allowAllSites', HTMLElement)
    .addEventListener('click', () => {
      if (shownAllSites) {
        void (async () => {
          say('');
          await clearAllOriginPolicy();
          await animated(renderSites);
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

        say('');
        await allowOrigin(ALL_SITES);
        await animated(renderSites);
      })();
    });

  // The popup can't animate its own resize smoothly (Mozilla bug 1373490), so Advanced only ever shows in the tab.
  advancedSection.hidden = isPopup;
  allSettingsRow.hidden = !isPopup;

  $('#allSettings', HTMLElement)
    .addEventListener('click', () => {
      void browser.runtime.openOptionsPage();
    });

  const copyButton = $('#copyCommand', HTMLElement);

  copyButton
    .addEventListener('click', () => {
      void (async () => {
        try {
          await navigator.clipboard.writeText($('#setupCommand', HTMLElement).textContent);
          copyButton.textContent = 'Copied';
          copyButton.dataset.copied = 'true';
          say('Copied. Paste it into a terminal.');

          setTimeout(() => {
            copyButton.textContent = 'Copy command';
            delete copyButton.dataset.copied;
          }, COPIED_MS);
        }
        catch {
          say('Could not reach the clipboard. Select the command and copy it by hand.');
        }
      })();
    });

  $('#unpair', HTMLElement)
    .addEventListener('click', () => {
      void (async () => {
        await browser.storage.local.remove('token');
        await clearAllOriginPolicy();
        say('Reset. This browser connects again by itself.');
        await render();
      })();
    });

  // Pairing finishes in the background, and a page left open would go on asking for a step already done.
  browser.storage.onChanged
    .addListener((changes) => {
      if ('token' in changes || 'setupState' in changes) {
        void render();
      }
    });

  // Only while there is nothing to show yet: a connected page is left alone.
  const lookAgain = async (): Promise<void> => {
    if (status.dataset.state === 'on') {
      return;
    }

    await browser.runtime.sendMessage({ type: CONNECT_NOW });
    const { port, token } = await settings();

    if (token !== undefined) {
      await renderConnection(port, token);
    }
  };

  setInterval(() => {
    void lookAgain();
  }, LOOK_AGAIN_MS);

  $('#windowsNote', HTMLElement).hidden = !navigator.userAgent.includes('Windows');

  await render();
};
