import { readFileSync } from 'node:fs';

import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import { CONNECT_NOW, PERMISSION_PROMPT_RESULT } from '@lib/protocol';

import {
  type Controls,
  fakeTab,
  installBrowserFake,
  present,
  uninstallBrowserFake,
} from '@mocks/index';

import { installOptionsPage } from './optionsPage';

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
    const response = new Response(JSON.stringify(body));
    return Promise.resolve(response);
  }));
};

const refuseEarlier = (): void => {
  element('#message', HTMLElement).textContent = 'All sites was not granted.';
};

const click = (selector: string): void => {
  element(selector, HTMLButtonElement).click();
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  loadPage();
  browserFake = installBrowserFake();
  stubHealth({ connected: true });
});

afterEach(() => {
  vi.useRealTimers();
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
    expect(element('#status', HTMLElement).textContent).toBe('Not connected yet.');
    expect(element('#installDone', HTMLElement).hidden).toBe(true);
    expect(element('#windowsNote', HTMLElement).hidden).toBe(true);
    expect(element('#current', HTMLElement).hidden).toBe(true);
    expect(element('#commandRow', HTMLElement).hidden).toBe(false);
  });

  it('waits for a session when the connector is already installed', async () => {
    browserFake.local.set('setupState', 'no-server');

    await installOptionsPage();

    expect(element('#status', HTMLElement).textContent).toBe('Waiting for a Claude Code session.');
    expect(element('#installDone', HTMLElement).hidden).toBe(false);
    expect(element('#commandRow', HTMLElement).hidden).toBe(true);
  });

  it('names the extra step Windows needs', async () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (Windows NT 10.0; Win64; x64)');

    await installOptionsPage();

    expect(element('#windowsNote', HTMLElement).hidden).toBe(false);
  });

  it('offers a reset only where there is a connection to reset', async () => {
    await installOptionsPage();
    expect(element('#unpairRow', HTMLElement).hidden).toBe(true);
    expect(element('#status', HTMLElement).dataset.state).toBe('wait');

    setPaired();
    await installOptionsPage();
    expect(element('#unpairRow', HTMLElement).hidden).toBe(false);
  });

  it('takes an empty token for none, and sends the server nothing', async () => {
    setPaired();
    browserFake.local.set('token', '');

    await installOptionsPage();
    await vi.advanceTimersByTimeAsync(2000);

    expect(element('#setup', HTMLElement).hidden).toBe(false);
    expect(element('#current', HTMLElement).hidden).toBe(true);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('asks the server on this machine, with the token it was given', async () => {
    setPaired();
    await installOptionsPage();

    expect(fetch).toHaveBeenCalledExactlyOnceWith(
      'http://127.0.0.1:9123/health',
      { headers: { Authorization: 'Bearer secret' } },
    );
  });

  it('falls back to the usual port when the stored one is not a number', async () => {
    setPaired();
    browserFake.local.set('port', 'nonsense');
    await installOptionsPage();

    expect(element('#port', HTMLElement).textContent).toBe('8765');
  });

  it('has the background look for a session while it waits, and stops once connected', async () => {
    await installOptionsPage();

    await vi.advanceTimersByTimeAsync(2000);
    expect(browser.runtime.sendMessage).toHaveBeenCalledExactlyOnceWith({ type: CONNECT_NOW });
    expect(element('#status', HTMLElement).textContent).toBe('Not connected yet.');

    setPaired();
    await vi.advanceTimersByTimeAsync(2000);

    await vi.waitFor(() => {
      expect(element('#status', HTMLElement).textContent).toBe('Connected.');
    });

    vi.mocked(browser.runtime.sendMessage).mockClear();

    await vi.advanceTimersByTimeAsync(6000);
    expect(browser.runtime.sendMessage).not.toHaveBeenCalled();
  });

  it('gives the site in front one card in the popup, and lists only the others', async () => {
    browserFake.isPopup = true;

    setPaired({
      'https://example.com': 'allow',
      'https://other.example': 'allow',
    });

    await installOptionsPage();

    expect(element('#approvedTitle', HTMLElement).textContent).toBe('Other allowed sites');
    expect(element('#approved', HTMLElement).hidden).toBe(false);
    expect(element('#origins', HTMLElement).textContent).toContain('https://other.example');
    expect(element('#origins', HTMLElement).textContent).not.toContain('https://example.com');
  });

  it('lists every allowed site in the popup when no site is in front', async () => {
    browserFake.isPopup = true;
    browserFake.tabs = [];
    setPaired();

    await installOptionsPage();

    expect(element('#approvedTitle', HTMLElement).textContent).toBe('Allowed sites');
    expect(element('#approved', HTMLElement).hidden).toBe(false);
  });

  it('drops the list from the popup when there are no other sites', async () => {
    browserFake.isPopup = true;
    setPaired({ 'https://example.com': 'allow' });

    await installOptionsPage();

    expect(element('#approved', HTMLElement).hidden).toBe(true);
  });

  it('renders a connected browser and the site in front', async () => {
    setPaired();

    await installOptionsPage();

    expect(element('#status', HTMLElement).textContent).toBe('Connected.');
    expect(element('#status', HTMLElement).dataset.state).toBe('on');
    expect(element('#port', HTMLElement).textContent).toBe('9123');
    expect(element('#current', HTMLElement).hidden).toBe(false);
    expect(element('#currentOrigin', HTMLElement).textContent).toBe('https://example.com');
    expect(element('#allowCurrent[aria-label="Allow https://example.com"]', HTMLButtonElement).textContent).toBe('Allow');
    expect(element('#allowCurrent', HTMLButtonElement).className).toBe('');
    expect(element('#origins .empty', HTMLElement).textContent).toContain('None yet.');
    expect(element('#approvedTitle', HTMLElement).textContent).toBe('Allowed sites');
    expect(element('#approved', HTMLElement).hidden).toBe(false);

    expect(browser.tabs.query).toHaveBeenCalledWith({
      active: true,
      currentWindow: true,
    });
  });

  it('goes by how the address in front starts, not by what it mentions later', async () => {
    setPaired();
    browserFake.tabs = [fakeTab({ url: 'https://example.com/?about=moz-extension://' })];

    await installOptionsPage();

    expect(element('#currentOrigin', HTMLElement).textContent).toBe('https://example.com');
  });

  it('reports a server whose browser stream is not attached', async () => {
    setPaired();
    stubHealth({ connected: false });

    await installOptionsPage();

    expect(element('#status', HTMLElement).textContent).toBe('Connecting to Claude Code.');
    expect(element('#status', HTMLElement).dataset.state).toBe('wait');
  });

  it.each([null, 'invalid'])('treats non-object health payload %j as disconnected', async (body) => {
    setPaired();
    stubHealth(body);

    await installOptionsPage();

    expect(element('#status', HTMLElement).textContent).toBe('Connecting to Claude Code.');
  });

  it('reports when the server cannot be reached', async () => {
    setPaired();

    vi.stubGlobal('fetch', vi.fn(() => {
      const error = new Error('offline');
      return Promise.reject(error);
    }));

    await installOptionsPage();

    expect(element('#status', HTMLElement).textContent).toContain('not running');
    expect(element('#status', HTMLElement).dataset.state).toBe('off');
  });

  it.each([
    { tabs: [] },
    { tabs: [fakeTab({ url: undefined })] },
    { tabs: [fakeTab({ url: 'moz-extension://claude-code-browser-bridge/options.html' })] },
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
    expect(element('#allowCurrent[aria-label="Remove https://example.com"]', HTMLButtonElement).textContent).toBe('Remove');
    expect(element('#allowCurrent', HTMLButtonElement).className).toBe('secondary');
    click('#allowCurrent');

    await vi.waitFor(() => {
      expect(element('#allowCurrent', HTMLButtonElement).textContent).toBe('Allow');
    });

    const isPresent = browserFake.granted.has('https://example.com/*');
    expect(isPresent).toBe(false);
  });

  it('sorts allowed sites and removes one from its labelled row', async () => {
    setPaired({
      'https://z.test': 'allow',
      'https://a.test': 'allow',
    });

    browserFake.granted.add('https://z.test/*');
    browserFake.granted.add('https://a.test/*');

    await installOptionsPage();

    const labels = [...document.querySelectorAll('#origins span')]
      .map((label) => {
        return label.textContent;
      });
    expect(labels).toEqual(['https://a.test', 'https://z.test']);

    const remove = element('[aria-label="Remove https://a.test"]', HTMLButtonElement);
    expect(remove.textContent).toBe('Remove');
    expect(remove.className).toBe('quiet danger');
    remove.click();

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
    refuseEarlier();
    click('#allowCurrent');

    expect(browser.permissions.request).toHaveBeenCalledExactlyOnceWith({ origins: ['https://example.com/*'] });

    await vi.waitFor(() => {
      expect(element('#allowCurrent', HTMLButtonElement).textContent).toBe('Remove');
    });

    const found = browserFake.local.get('originPolicy');
    expect(found).toEqual({ 'https://example.com': 'allow' });
    expect(element('#message', HTMLElement).textContent).toBe('');
  });

  it('requests all sites even where the click comes before the page has read anything', async () => {
    const installed = installOptionsPage();
    click('#allowAllSites');

    expect(browser.permissions.request).toHaveBeenCalledExactlyOnceWith({ origins: ['<all_urls>'] });
    await installed;
  });

  it('requests all sites inside the click and shows the grant once made', async () => {
    setPaired();

    await installOptionsPage();
    expect(element('#allowAllSites', HTMLButtonElement).textContent).toBe('Allow all sites');
    refuseEarlier();
    click('#allowAllSites');

    expect(browser.permissions.request).toHaveBeenCalledWith({ origins: ['<all_urls>'] });

    await vi.waitFor(() => {
      expect(element('#allowAllSites', HTMLButtonElement).textContent).toBe('Revoke all sites');
    });

    expect(element('#origins', HTMLElement).textContent).toBe('All sites');
    expect(element('#message', HTMLElement).textContent).toBe('');
  });

  it('shows All sites in the approved list instead of the individual sites it makes redundant', async () => {
    setPaired({
      '<all_urls>': 'allow',
      'https://example.com': 'allow',
    });

    await installOptionsPage();

    const labels = [...document.querySelectorAll('#origins li')]
      .map((row) => {
        return row.textContent;
      });
    expect(labels).toEqual(['All sites']);
  });

  it('says the site in front is covered by all sites, rather than offering to allow it', async () => {
    setPaired({ '<all_urls>': 'allow' });

    await installOptionsPage();

    expect(element('#allowCurrent', HTMLButtonElement).hidden).toBe(true);
    expect(element('#currentHint', HTMLElement).textContent).toContain('allowed all sites');
  });

  it('says whether the site in front can be seen', async () => {
    setPaired();

    await installOptionsPage();
    expect(element('#currentHint', HTMLElement).textContent).toContain('cannot see this site');
    click('#allowCurrent');

    await vi.waitFor(() => {
      expect(element('#currentHint', HTMLElement).textContent).toContain('can read and act on');
    });
  });

  it('moves on by itself once the browser pairs, and ignores unrelated changes', async () => {
    const added = vi.spyOn(browser.storage.onChanged, 'addListener');
    await installOptionsPage();
    const [listener] = added.mock.calls[0] ?? [];
    setPaired();

    const read = vi.spyOn(browser.storage.local, 'get').mockClear();

    listener?.({ port: { newValue: 9123 } }, 'local');
    expect(read).not.toHaveBeenCalled();
    expect(element('#setup', HTMLElement).hidden).toBe(false);

    listener?.({ token: { newValue: 'secret' } }, 'local');

    await vi.waitFor(() => {
      expect(element('#status', HTMLElement).textContent).toBe('Connected.');
    });

    expect(element('#setup', HTMLElement).hidden).toBe(true);

    browserFake.local.delete('token');
    listener?.({ setupState: { newValue: 'no-server' } }, 'local');

    await vi.waitFor(() => {
      expect(element('#setup', HTMLElement).hidden).toBe(false);
    });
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
    setPaired({
      '<all_urls>': 'allow',
      'https://example.com': 'allow',
    });

    browserFake.granted.add('<all_urls>');
    browserFake.granted.add('https://example.com/*');

    await installOptionsPage();
    expect(element('#allowAllSites', HTMLButtonElement).textContent).toBe('Revoke all sites');
    refuseEarlier();
    click('#allowAllSites');

    await vi.waitFor(() => {
      expect(element('#allowAllSites', HTMLButtonElement).textContent).toBe('Allow all sites');
    });

    const isPresent = browserFake.granted.has('<all_urls>');
    expect(isPresent).toBe(false);
    const httpsExampleComHasResult = browserFake.granted.has('https://example.com/*');
    expect(httpsExampleComHasResult).toBe(false);
    const found = browserFake.local.get('originPolicy');
    expect(found).toEqual({});
    expect(element('#origins', HTMLElement).textContent).toContain('None yet.');
    expect(element('#message', HTMLElement).textContent).toBe('');
  });

  it('revokes all sites when the connection is reset', async () => {
    setPaired();
    browserFake.granted.add('<all_urls>');

    await installOptionsPage();
    click('#unpair');

    await vi.waitFor(() => {
      const isPresent = browserFake.granted.has('<all_urls>');
      expect(isPresent).toBe(false);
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

    expect(writeText).toHaveBeenCalledWith(
      'claude mcp add -s user claude-code-browser-bridge -- npx -y claude-code-browser-bridge',
    );
  });

  it('reports when the clipboard is unavailable', async () => {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: vi.fn(() => {
          const error = new Error('blocked');
          return Promise.reject(error);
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

    const isPresent = browserFake.local.has('token');
    expect(isPresent).toBe(false);
    expect(element('#message', HTMLElement).textContent).toContain('connects again by itself');
  });

  it('offers the command again after saying it was copied', async () => {
    vi.useFakeTimers({ toFake: [
      'setInterval',
      'clearInterval',
      'setTimeout',
    ] });

    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: vi.fn(() => {
          return Promise.resolve();
        }),
      },
    });

    await installOptionsPage();
    click('#copyCommand');
    await vi.advanceTimersByTimeAsync(1999);

    const button = element('#copyCommand', HTMLButtonElement);
    expect(button.textContent).toBe('Copied');
    expect(button.dataset.copied).toBe('true');

    await vi.advanceTimersByTimeAsync(1);

    expect(button.textContent).toBe('Copy command');
    expect(button.dataset.copied).toBeUndefined();
  });

  it('sets the scheme of a site apart from its host', async () => {
    setPaired({ 'http://plain.test:8080': 'allow' });
    await installOptionsPage();

    const scheme = element('#origins span small', HTMLElement);
    expect(scheme.textContent).toBe('http://');
    expect(scheme.nextSibling?.textContent).toBe('plain.test:8080');
  });

  it('says all sites are allowed even before pairing', async () => {
    await installOptionsPage();
    click('#allowAllSites');

    await vi.waitFor(() => {
      expect(element('#allowAllSites', HTMLButtonElement).textContent).toBe('Revoke all sites');
    });

    expect(element('#approved', HTMLElement).hidden).toBe(true);
    expect(element('#current', HTMLElement).hidden).toBe(true);
  });

  it('lists the sites without waiting for the connection', async () => {
    setPaired({ 'https://a.test': 'allow' });

    vi.stubGlobal('fetch', vi.fn(() => {
      const { promise } = Promise.withResolvers<Response>();
      return promise;
    }));

    void installOptionsPage();

    await vi.waitFor(() => {
      expect(element('#origins', HTMLElement).textContent).toContain('https://a.test');
    });

    expect(element('#status', HTMLElement).textContent).toBe('Checking…');
  });

  it('changes the list inside a view transition where Firefox has them', async () => {
    setPaired({ 'https://a.test': 'allow' });
    const startViewTransition = vi.fn((change: () => Promise<void>) => {
      const transition = { updateCallbackDone: change() };
      return transition;
    });

    Object.defineProperty(document, 'startViewTransition', {
      configurable: true,
      value: startViewTransition,
    });

    await installOptionsPage();
    expect(startViewTransition).not.toHaveBeenCalled();
    expect(element('#origins li', HTMLElement).style.viewTransitionName).not.toBe('');

    click('#origins button');

    await vi.waitFor(() => {
      expect(element('#origins', HTMLElement).textContent).toContain('None yet.');
    });

    expect(startViewTransition).toHaveBeenCalledOnce();
    Reflect.deleteProperty(document, 'startViewTransition');
  });

  it('clears a refusal once the next change goes through', async () => {
    setPaired({ 'https://a.test': 'allow' });
    await installOptionsPage();
    refuseEarlier();
    click('#origins button');

    await vi.waitFor(() => {
      expect(element('#origins', HTMLElement).textContent).toContain('None yet.');
    });

    expect(element('#message', HTMLElement).textContent).toBe('');
  });

  it('leaves an unchanged status alone, so a screen reader hears it once', async () => {
    setPaired();
    stubHealth({ connected: false });
    await installOptionsPage();

    const written = element('#status', HTMLElement).firstChild;
    await vi.advanceTimersByTimeAsync(2000);

    expect(fetch).toHaveBeenCalledTimes(2);
    expect(element('#status', HTMLElement).firstChild).toBe(written);
  });

  it('says why no site can be used while the administrator blocklist cannot be read', async () => {
    browserFake.managed.set('blockedUrlPatterns', 'bank.test');
    await installOptionsPage();

    const notice = element('#blocklistNotice', HTMLElement);

    expect(notice.hidden).toBe(false);
    expect(notice.textContent).toContain('No site can be used');

    browserFake.managed.set('blockedUrlPatterns', ['bank.test']);
    await installOptionsPage();

    expect(notice.hidden).toBe(true);
  });

  it('fails clearly when required markup is missing', async () => {
    element('#status', HTMLElement).remove();

    const installOptionsPageResult = installOptionsPage();
    await expect(installOptionsPageResult).rejects.toThrow('missing #status');
  });
});

describe('the standalone grant popup', () => {
  const ORIGIN = 'https://example.com';

  let close: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    window.history.pushState({}, '', `?prompt=${encodeURIComponent(ORIGIN)}`);

    close = vi.spyOn(window, 'close')
      .mockImplementation(() => {
        return undefined;
      });
  });

  it('shows only the requested origin, none of the tab or popup chrome', async () => {
    await installOptionsPage();

    expect(element('#prompt', HTMLElement).hidden).toBe(false);
    expect(element('#promptOrigin', HTMLElement).textContent).toBe(ORIGIN);
    expect(element('#promptAllow', HTMLElement).textContent).toBe('Allow this site');
    expect(element('#masthead', HTMLElement).hidden).toBe(true);
    expect(element('#setup', HTMLElement).hidden).toBe(true);
  });

  it('takes Escape as a refusal, and no other key', async () => {
    await installOptionsPage();

    const focused = present(document.activeElement);
    expect(focused.id).toBe('promptDecline');

    const press = (key: string): void => {
      const event = new KeyboardEvent('keydown', {
        bubbles: true,
        key,
      });
      focused.dispatchEvent(event);
    };

    press('a');
    expect(browser.runtime.sendMessage).not.toHaveBeenCalled();
    press('Escape');

    await vi.waitFor(() => {
      expect(close).toHaveBeenCalledOnce();
    });

    expect(browser.runtime.sendMessage).toHaveBeenCalledWith(expect.objectContaining({ allowed: false }));
  });

  it('grants, records the origin and reports back before closing', async () => {
    await installOptionsPage();

    click('#promptAllow');

    await vi.waitFor(() => {
      expect(close).toHaveBeenCalledOnce();
    });

    expect(browser.permissions.request).toHaveBeenCalledWith({ origins: [`${ORIGIN}/*`] });
    const found = browserFake.local.get('originPolicy');
    expect(found).toEqual({ [ORIGIN]: 'allow' });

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

    const isPresent = browserFake.local.has('originPolicy');
    expect(isPresent).toBe(false);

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
    const stored = browserFake.local.get('originPolicy');
    expect(stored).toEqual({ '<all_urls>': 'allow' });

    expect(browser.runtime.sendMessage).toHaveBeenCalledWith({
      allowed: true,
      origin: ORIGIN,
      type: PERMISSION_PROMPT_RESULT,
    });
  });

  it('asks for screenshots without allowing any site', async () => {
    window.history.replaceState(null, '', `?prompt=${encodeURIComponent('<all_urls>')}`);
    await installOptionsPage();

    expect(element('#promptSite', HTMLElement).hidden).toBe(true);
    expect(element('#promptCapture', HTMLElement).hidden).toBe(false);
    expect(element('#promptAllowAll', HTMLElement).hidden).toBe(true);
    expect(element('#promptAllow', HTMLElement).textContent).toBe('Allow screenshots');
    click('#promptAllow');

    await vi.waitFor(() => {
      expect(close).toHaveBeenCalledOnce();
    });

    expect(browser.permissions.request).toHaveBeenCalledWith({ origins: ['<all_urls>'] });
    const stored = browserFake.local.get('originPolicy');
    expect(stored).toBeUndefined();
  });

  it('reports a decline when the browser refuses all sites', async () => {
    browserFake.grantOnRequest = false;

    await installOptionsPage();
    click('#promptAllowAll');

    await vi.waitFor(() => {
      expect(close).toHaveBeenCalledOnce();
    });

    const isStored = browserFake.local.has('originPolicy');
    expect(isStored).toBe(false);

    expect(browser.runtime.sendMessage).toHaveBeenCalledWith({
      allowed: false,
      origin: ORIGIN,
      type: PERMISSION_PROMPT_RESULT,
    });
  });
});
