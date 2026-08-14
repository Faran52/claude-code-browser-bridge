// One page, shown as both the popup and the options tab. It has to exist because
// `permissions.request()` needs a user gesture, which an event page does not have.

import { DEFAULT_HOST, DEFAULT_PORT } from '@shared/protocol';

import {
  clearOriginPolicy,
  originOf,
  readOriginPolicy,
  setOriginPolicy,
} from '../originPolicy';

import type { OriginPolicy } from '../originPolicy';

const $ = (id: string): HTMLElement => {
  const found = document.getElementById(id);
  if (found === null) {
    throw new Error(`missing #${id}`);
  }
  return found;
};

const status = $('status');
const message = $('message');
const pairingSection = $('pairing');
const currentSection = $('current');
const approvedSection = $('approved');
const currentOrigin = $('currentOrigin');
const originList = $('origins');
const codeInput = $('code') as HTMLInputElement;
const portInput = $('port') as HTMLInputElement;

const say = (text: string): void => {
  message.textContent = text;
};

const settings = async (): Promise<{ port: number; token: string | undefined }> => {
  const stored = await browser.storage.local.get(['port', 'token']) as { port?: number; token?: string };
  return { port: stored.port ?? DEFAULT_PORT, token: stored.token };
};

/** Null in the options tab, whose own "current site" is itself and never worth offering. */
const siteInFront = async (): Promise<string | null> => {
  const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
  if (tab?.url === undefined || tab.url.startsWith('moz-extension://')) {
    return null;
  }
  return originOf(tab.url);
};

const render = async (): Promise<void> => {
  const { port, token } = await settings();
  portInput.value = String(port);

  const paired = token !== undefined && token !== '';
  pairingSection.hidden = paired;
  approvedSection.hidden = !paired;

  if (!paired) {
    status.textContent = 'Not paired yet.';
    status.dataset.state = 'off';
    currentSection.hidden = true;
    return;
  }

  const policy = await readOriginPolicy();
  await renderConnection(port, token);
  await renderCurrentSite(policy);
  renderApproved(policy);
};

const renderConnection = async (port: number, token: string): Promise<void> => {
  try {
    const response = await fetch(`http://${DEFAULT_HOST}:${String(port)}/health`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const body = await response.json() as { connected?: boolean };
    status.textContent = body.connected === true ? 'Connected.' : 'Server is up, browser not attached yet.';
    status.dataset.state = body.connected === true ? 'on' : 'off';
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

  const button = $('allowCurrent') as HTMLButtonElement;
  button.textContent = shownAllowed ? 'Remove' : 'Allow';
  button.className = shownAllowed ? 'secondary' : '';
};

const renderApproved = (policy: OriginPolicy): void => {
  const origins = Object.keys(policy).toSorted((a, b) => {
    return a.localeCompare(b);
  });
  originList.replaceChildren();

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

const pair = async (): Promise<void> => {
  const port = Number(portInput.value) || DEFAULT_PORT;
  say('Pairing…');

  try {
    const response = await fetch(`http://${DEFAULT_HOST}:${String(port)}/pair`, {
      body: JSON.stringify({ code: codeInput.value.trim() }),
      headers: { 'Content-Type': 'application/json' },
      method: 'POST',
    });

    if (!response.ok) {
      say('That code was rejected. Five wrong tries rotate the code and pause pairing for 30 seconds — '
        + 'check the MCP log for the current one.');
      return;
    }

    const { token } = await response.json() as { token: string };
    await browser.storage.local.set({ port, token });
    codeInput.value = '';
    say('');
    await render();
  }
  catch {
    say(`Could not reach the server on port ${String(port)}. Check it under Advanced.`);
  }
};

/**
 * Resolved during render, not on click: `permissions.request()` only works inside the gesture's
 * task, and any `await` before it ends that task.
 */
let shownOrigin: string | null = null;
let shownAllowed = false;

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
    // An async body runs synchronously up to its first await, so the request is still inside the
    // gesture's task. Nothing may be awaited before it.
    const granted = await browser.permissions.request({ origins: [`${origin}/*`] });
    if (!granted) {
      say(`${origin} was not granted.`);
      return;
    }
    await setOriginPolicy(origin, 'allow');
    await render();
  })();
};

$('pair').addEventListener('click', () => {
  void pair();
});

$('allowCurrent').addEventListener('click', requestCurrent);

$('unpair').addEventListener('click', () => {
  void (async () => {
    await browser.storage.local.remove('token');
    say('Unpaired. Restart the server for a fresh code.');
    await render();
  })();
});

codeInput.addEventListener('keydown', (event) => {
  if (event.key === 'Enter') {
    void pair();
  }
});

void render();
