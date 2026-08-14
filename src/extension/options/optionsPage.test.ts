import { readFileSync } from 'node:fs';

import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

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

const finishTransition = (target: HTMLElement, propertyName: string): void => {
  const event = new Event('transitionend');
  Object.defineProperty(event, 'propertyName', { value: propertyName });
  target.dispatchEvent(event);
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
});

describe('installOptionsPage', () => {
  it('shows setup instructions when the browser has not paired', async () => {
    await installOptionsPage();

    expect(element('#setup', HTMLElement).hidden).toBe(false);
    expect(element('#status', HTMLElement).textContent).toBe('Not connected.');
    expect(element('#setupLead', HTMLElement).textContent).toBe('Run this once, in a terminal:');
    expect(element('#current', HTMLElement).hidden).toBe(true);
  });

  it('waits for a session when the connector is already installed', async () => {
    browserFake.local.set('setupState', 'no-server');

    await installOptionsPage();

    expect(element('#status', HTMLElement).textContent).toBe('Waiting for a Claude Code session.');
    expect(element('#setupLead', HTMLElement).textContent).toContain('connector is installed');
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
    setPaired({ 'https://z.test': 'allow', 'https://a.test': 'allow' });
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

  it('opens and closes Advanced without animation when reduced motion is preferred', async () => {
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: vi.fn(() => {
        return { matches: true };
      }),
    });
    await installOptionsPage();

    click('#advancedToggle');
    expect(element('#advancedToggle', HTMLButtonElement).getAttribute('aria-expanded')).toBe('true');
    expect(element('#advancedPanel', HTMLElement).style.height).toBe('auto');

    click('#advancedToggle');
    expect(element('#advancedPanel', HTMLElement).style.height).toBe('0px');
  });

  it('animates Advanced and settles its open height after the transition', async () => {
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: vi.fn(() => {
        return { matches: false };
      }),
    });
    vi.stubGlobal('requestAnimationFrame', vi.fn((callback: FrameRequestCallback) => {
      callback(0);
      return 1;
    }));
    await installOptionsPage();

    click('#advancedToggle');
    const panel = element('#advancedPanel', HTMLElement);
    finishTransition(panel, 'opacity');
    expect(panel.style.height).not.toBe('auto');
    finishTransition(panel, 'height');
    expect(panel.style.height).toBe('auto');

    click('#advancedToggle');
    finishTransition(panel, 'height');
    expect(panel.style.height).toBe('0px');
  });

  it('copies the setup command and reports success', async () => {
    const writeText = vi.fn(() => {
      return Promise.resolve();
    });
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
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
      value: { writeText: vi.fn(() => {
        return Promise.reject(new Error('blocked'));
      }) },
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
