import { readFileSync } from 'node:fs';

import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import { PERMISSION_PROMPT_RESULT } from '@lib/protocol';

import {
  fakeTab,
  installBrowserFake,
  uninstallBrowserFake,
} from '@mocks/index';

import { installOptionsPage } from './optionsPage';

import type { Controls } from '@mocks/index';
import type { OriginPolicy } from '../origin-policy';

let browserFake: Controls;

const loadPage = (): void => {
  const source = readFileSync('src/extension/options/options.html', 'utf8')
    .replace(/<link[^>]+>/g, '')
    .replace(/<script[^>]+><\/script>/g, '');
  const parsed = new DOMParser().parseFromString(source, 'text/html');
  document.head.innerHTML = parsed.head.innerHTML;
  document.body.innerHTML = parsed.body.innerHTML;
};

const element = <T extends HTMLElement>(selector: string, kind: abstract new () => T): T => {
  const found = document.querySelector(selector);
  if (!(found instanceof kind)) {
    throw new Error(`missing ${selector}`);
  }
  return found;
};

const setPaired = (policy: OriginPolicy = {}): void => {
  browserFake.local.set('port', 9123);
  browserFake.local.set('token', 'secret');
  browserFake.local.set('originPolicy', policy);
};

const stubHealth = (body: object | string | null): void => {
  vi.stubGlobal('fetch', vi.fn(() => {
    return Promise.resolve(new Response(JSON.stringify(body)));
  }));
};

const click = (selector: string): void => {
  element(selector, HTMLButtonElement).click();
};

beforeEach(() => {
  loadPage();
  browserFake = installBrowserFake();
  stubHealth({ connected: true });
});

afterEach(() => {
  uninstallBrowserFake();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.documentElement.innerHTML = '';
  window.history.pushState({}, '', '/');
});

describe('installOptionsPage', () => {
  it('shows setup instructions when the browser has not paired', async () => {
    await installOptionsPage();

    expect(element('#setup', HTMLElement).hidden).toBe(false);
    expect(element('#status', HTMLElement).textContent).toBe('Not connected.');
    expect(element('#setupLead', HTMLElement).textContent).toBe('Run this once, in a terminal:');
    expect(element('#current', HTMLElement).hidden).toBe(true);
    // Nothing installed, so the command is the whole point of the panel.
    expect(element('#commandRow', HTMLElement).hidden).toBe(false);
  });

  it('waits for a session when the connector is already installed', async () => {
    browserFake.local.set('setupState', 'no-server');

    await installOptionsPage();

    expect(element('#status', HTMLElement).textContent).toBe('Waiting for a Claude Code session.');
    expect(element('#setupLead', HTMLElement).textContent).toContain('connector is installed');
    // The connector has run, so there is nothing left to type and the command stops reading as an instruction.
    expect(element('#commandRow', HTMLElement).hidden).toBe(true);
  });

  it('renders a connected browser and the site in front', async () => {
    setPaired();

    await installOptionsPage();

    expect(element('#status', HTMLElement).textContent).toBe('Connected.');
    expect(element('#status', HTMLElement).dataset.state).toBe('on');
    expect(element('#port', HTMLInputElement).value).toBe('9123');
    expect(element('#currentOrigin', HTMLElement).textContent).toBe('https://example.com');
    expect(element('#allowCurrent', HTMLButtonElement).textContent).toBe('Allow');
    expect(element('#origins', HTMLElement).textContent).toContain('None yet.');
    expect(element('#approved', HTMLElement).hidden).toBe(false);
  });

  it('reports a server whose browser stream is not attached', async () => {
    setPaired();
    stubHealth({ connected: false });

    await installOptionsPage();

    expect(element('#status', HTMLElement).textContent).toBe('Server is up, browser not attached yet.');
    expect(element('#status', HTMLElement).dataset.state).toBe('off');
  });

  it.each([null, 'invalid'])('treats non-object health payload %j as disconnected', async (body) => {
    setPaired();
    stubHealth(body);

    await installOptionsPage();

    expect(element('#status', HTMLElement).textContent).toBe('Server is up, browser not attached yet.');
  });

  it('reports when the server cannot be reached', async () => {
    setPaired();
    vi.stubGlobal('fetch', vi.fn(() => {
      return Promise.reject(new Error('offline'));
    }));

    await installOptionsPage();

    expect(element('#status', HTMLElement).textContent).toContain('Nothing is listening on port 9123');
  });

  it.each([
    { tabs: [] },
    { tabs: [fakeTab({ url: undefined })] },
    { tabs: [fakeTab({ url: 'moz-extension://claude-firefox/options.html' })] },
    { tabs: [fakeTab({ url: 'about:config' })] },
  ])('hides the current-site action when no web origin is in front', async ({ tabs }) => {
    setPaired();
    browserFake.tabs = tabs;

    await installOptionsPage();
    click('#allowCurrent');

    expect(element('#current', HTMLElement).hidden).toBe(true);
    expect(browser.permissions.request).not.toHaveBeenCalled();
  });

  it('removes the current site when it is already allowed', async () => {
    setPaired({ 'https://example.com': 'allow' });
    browserFake.granted.add('https://example.com/*');

    await installOptionsPage();
    expect(element('#allowCurrent', HTMLButtonElement).textContent).toBe('Remove');
    click('#allowCurrent');

    await vi.waitFor(() => {
      expect(element('#allowCurrent', HTMLButtonElement).textContent).toBe('Allow');
    });
    expect(browserFake.granted.has('https://example.com/*')).toBe(false);
  });

  it('sorts allowed sites and removes one from its labelled row', async () => {
    setPaired({
      'https://z.test': 'allow',
      'https://a.test': 'allow',
    });
    browserFake.granted.add('https://z.test/*');
    browserFake.granted.add('https://a.test/*');

    await installOptionsPage();

    const labels = [...document.querySelectorAll('#origins span')].map((label) => {
      return label.textContent;
    });
    expect(labels).toEqual(['https://a.test', 'https://z.test']);

    click('[aria-label="Remove https://a.test"]');
    await vi.waitFor(() => {
      expect(element('#origins', HTMLElement).textContent).not.toContain('https://a.test');
    });
  });

  it('reports a site permission the user declines', async () => {
    setPaired();
    browserFake.grantOnRequest = false;

    await installOptionsPage();
    click('#allowCurrent');

    expect(browser.permissions.request).toHaveBeenCalledOnce();
    await vi.waitFor(() => {
      expect(element('#message', HTMLElement).textContent).toContain('was not granted');
    });
  });

  it('requests permission inside the click and records a grant', async () => {
    setPaired();

    await installOptionsPage();
    click('#allowCurrent');

    expect(browser.permissions.request).toHaveBeenCalledOnce();
    await vi.waitFor(() => {
      expect(element('#allowCurrent', HTMLButtonElement).textContent).toBe('Remove');
    });
    expect(browserFake.local.get('originPolicy')).toEqual({ 'https://example.com': 'allow' });
  });

  it('requests all sites inside the click and shows the grant once made', async () => {
    setPaired();

    await installOptionsPage();
    expect(element('#allowAllSites', HTMLButtonElement).textContent).toBe('Allow all sites');
    click('#allowAllSites');

    expect(browser.permissions.request).toHaveBeenCalledWith({ origins: ['<all_urls>'] });
    await vi.waitFor(() => {
      expect(element('#allowAllSites', HTMLButtonElement).textContent).toBe('Revoke all sites');
    });
    expect(element('#origins', HTMLElement).textContent).toBe('All sites');
  });

  it('shows All sites in the approved list instead of the individual sites it makes redundant', async () => {
    setPaired({ 'https://example.com': 'allow' });
    browserFake.granted.add('<all_urls>');

    await installOptionsPage();

    const labels = [...document.querySelectorAll('#origins li')].map((row) => {
      return row.textContent;
    });
    expect(labels).toEqual(['All sites']);
  });

  it('reports when the browser declines all sites', async () => {
    setPaired();
    browserFake.grantOnRequest = false;

    await installOptionsPage();
    click('#allowAllSites');

    await vi.waitFor(() => {
      expect(element('#message', HTMLElement).textContent).toContain('All sites was not granted.');
    });
    expect(element('#allowAllSites', HTMLButtonElement).textContent).toBe('Allow all sites');
  });

  it('revokes all sites on a second click, clearing individually approved sites too', async () => {
    setPaired({ 'https://example.com': 'allow' });
    browserFake.granted.add('<all_urls>');
    browserFake.granted.add('https://example.com/*');

    await installOptionsPage();
    expect(element('#allowAllSites', HTMLButtonElement).textContent).toBe('Revoke all sites');
    click('#allowAllSites');

    await vi.waitFor(() => {
      expect(element('#allowAllSites', HTMLButtonElement).textContent).toBe('Allow all sites');
    });
    expect(browserFake.granted.has('<all_urls>')).toBe(false);
    expect(browserFake.granted.has('https://example.com/*')).toBe(false);
    expect(browserFake.local.get('originPolicy')).toEqual({});
    expect(element('#origins', HTMLElement).textContent).toContain('None yet.');
  });

  it('revokes all sites when the connection is reset', async () => {
    setPaired();
    browserFake.granted.add('<all_urls>');

    await installOptionsPage();
    click('#unpair');

    await vi.waitFor(() => {
      expect(browserFake.granted.has('<all_urls>')).toBe(false);
    });
  });

  it('shows Advanced settings directly in the tab', async () => {
    await installOptionsPage();

    expect(element('#advanced', HTMLElement).hidden).toBe(false);
    expect(element('#allSettingsRow', HTMLElement).hidden).toBe(true);
  });

  it('links to the tab for All settings instead of showing Advanced in the popup', async () => {
    browserFake.isPopup = true;
    await installOptionsPage();

    expect(element('#advanced', HTMLElement).hidden).toBe(true);
    expect(element('#allSettingsRow', HTMLElement).hidden).toBe(false);

    click('#allSettings');
    expect(browser.runtime.openOptionsPage).toHaveBeenCalledOnce();
  });

  it('copies the setup command and reports success', async () => {
    const writeText = vi.fn(() => {
      return Promise.resolve();
    });
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });
    await installOptionsPage();

    click('#copyCommand');

    await vi.waitFor(() => {
      expect(element('#message', HTMLElement).textContent).toContain('Copied.');
    });
    expect(writeText).toHaveBeenCalledWith('claude mcp add -s user claude-firefox -- npx -y claude-firefox');
  });

  it('reports when the clipboard is unavailable', async () => {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: vi.fn(() => {
          return Promise.reject(new Error('blocked'));
        }),
      },
    });
    await installOptionsPage();

    click('#copyCommand');

    await vi.waitFor(() => {
      expect(element('#message', HTMLElement).textContent).toContain('copy it by hand');
    });
  });

  it('resets the connection token and returns to setup', async () => {
    setPaired();
    await installOptionsPage();

    click('#unpair');

    await vi.waitFor(() => {
      expect(element('#setup', HTMLElement).hidden).toBe(false);
    });
    expect(browserFake.local.has('token')).toBe(false);
    expect(element('#message', HTMLElement).textContent).toContain('pairs again');
  });

  it('fails clearly when required markup is missing', async () => {
    element('#status', HTMLElement).remove();

    await expect(installOptionsPage()).rejects.toThrow('missing #status');
  });
});

describe('the standalone grant popup', () => {
  const ORIGIN = 'https://example.com';

  let close: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    window.history.pushState({}, '', `?prompt=${encodeURIComponent(ORIGIN)}`);
    close = vi.spyOn(window, 'close').mockImplementation(() => {
      return undefined;
    });
  });

  it('shows only the requested origin, none of the tab or popup chrome', async () => {
    await installOptionsPage();

    expect(element('#prompt', HTMLElement).hidden).toBe(false);
    expect(element('#promptOrigin', HTMLElement).textContent).toBe(ORIGIN);
    expect(element('#setup', HTMLElement).hidden).toBe(true);
  });

  it('grants, records the origin and reports back before closing', async () => {
    await installOptionsPage();

    click('#promptAllow');

    await vi.waitFor(() => {
      expect(close).toHaveBeenCalledOnce();
    });
    expect(browser.permissions.request).toHaveBeenCalledWith({ origins: [`${ORIGIN}/*`] });
    expect(browserFake.local.get('originPolicy')).toEqual({ [ORIGIN]: 'allow' });
    expect(browser.runtime.sendMessage).toHaveBeenCalledWith({
      allowed: true,
      origin: ORIGIN,
      type: PERMISSION_PROMPT_RESULT,
    });
  });

  it('reports a decline without recording anything, once the user refuses the browser prompt', async () => {
    browserFake.grantOnRequest = false;

    await installOptionsPage();
    click('#promptAllow');

    await vi.waitFor(() => {
      expect(close).toHaveBeenCalledOnce();
    });
    expect(browserFake.local.has('originPolicy')).toBe(false);
    expect(browser.runtime.sendMessage).toHaveBeenCalledWith({
      allowed: false,
      origin: ORIGIN,
      type: PERMISSION_PROMPT_RESULT,
    });
  });

  it('reports a decline and closes without ever asking the browser, on Decline', async () => {
    await installOptionsPage();

    click('#promptDecline');

    expect(browser.permissions.request).not.toHaveBeenCalled();
    expect(browser.runtime.sendMessage).toHaveBeenCalledWith({
      allowed: false,
      origin: ORIGIN,
      type: PERMISSION_PROMPT_RESULT,
    });
    await vi.waitFor(() => {
      expect(close).toHaveBeenCalledOnce();
    });
  });

  it('grants all sites and reports this origin as allowed, on Allow all sites', async () => {
    await installOptionsPage();

    click('#promptAllowAll');

    await vi.waitFor(() => {
      expect(close).toHaveBeenCalledOnce();
    });
    expect(browser.permissions.request).toHaveBeenCalledWith({ origins: ['<all_urls>'] });
    expect(browser.runtime.sendMessage).toHaveBeenCalledWith({
      allowed: true,
      origin: ORIGIN,
      type: PERMISSION_PROMPT_RESULT,
    });
  });

  it('reports a decline when the browser refuses all sites', async () => {
    browserFake.grantOnRequest = false;

    await installOptionsPage();
    click('#promptAllowAll');

    await vi.waitFor(() => {
      expect(close).toHaveBeenCalledOnce();
    });
    expect(browser.runtime.sendMessage).toHaveBeenCalledWith({
      allowed: false,
      origin: ORIGIN,
      type: PERMISSION_PROMPT_RESULT,
    });
  });
});
