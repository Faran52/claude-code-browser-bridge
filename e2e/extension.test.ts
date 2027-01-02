import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
} from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js';
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import {
  ADDON_ID,
  type Firefox,
  PIXEL_RATIO,
  startFirefox,
} from './firefox';
import { photographFailure, recordLog } from './results';

import type { JsonObject } from '@lib/protocol';

const ALL_SITES = encodeURIComponent('<all_urls>');
const TARGET_CENTRE = {
  x: 512,
  y: 312,
};

const site = readFileSync('e2e/fixture.html');
const servers: Server[] = [];
const client = new Client({
  name: 'browser-test',
  version: '0',
});

let firefox: Firefox;
let home: string;
let port: number;
let tabId: number;

const portOf = (server: Server): number => {
  const address = server.address();

  if (address === null || typeof address === 'string') {
    throw new Error('the site is not listening on a port');
  }

  return address.port;
};

const serveSite = async (): Promise<Server> => {
  const server = createServer((request, response) => {
    const status = request.url?.startsWith('/missing') === true ? 404 : 200;
    response.writeHead(status, { 'Content-Type': 'text/html' });
    response.end(site);
  });

  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });

  return server;
};

const listen = async (): Promise<number> => {
  const server = await serveSite();
  servers.push(server);
  return portOf(server);
};

const freePort = async (): Promise<number> => {
  const server = await serveSite();
  const found = portOf(server);

  await new Promise((resolve) => {
    server.close(resolve);
  });

  return found;
};

const call = async (name: string, args: JsonObject): Promise<string> => {
  const reply = await client.callTool({
    arguments: args,
    name,
  });
  const { content } = CallToolResultSchema.parse(reply);

  return content
    .map((part) => {
      return part.type === 'text' ? part.text : `<${part.type}>`;
    })
    .join('\n');
};

const onTab = async (name: string, args: JsonObject = {}): Promise<string> => {
  return await call(name, {
    ...args,
    tabId,
  });
};

const answer = async (asked: string, button: string): Promise<void> => {
  await firefox.driver
    .showing((url) => {
      return url.includes('prompt=') && url.includes(asked);
    });

  await firefox.driver.click(button);
};

const refOf = async (name: string): Promise<string> => {
  const page = await onTab('read_page', { filter: 'all' });
  const ref = new RegExp(String.raw`\\"${name}\\"[^\]]*\[(ref_\d+)\]`).exec(page)?.[1];

  if (ref === undefined) {
    throw new Error(`${name} is not on the page: ${page}`);
  }

  return ref;
};

const grantedSites = async (): Promise<string> => {
  const script = 'return WebExtensionPolicy.getByID(arguments[0]).allowedOrigins.patterns.map((p) => p.pattern);';
  const patterns = await firefox.driver.run('chrome', script, [ADDON_ID]);
  return JSON.stringify(patterns);
};

beforeAll(async () => {
  const tempRoot = tmpdir();
  home = mkdtempSync(join(tempRoot, 'browser-bridge-firefox-'));
  mkdirSync(join(home, 'profile'));

  port = await listen();
  const bridgePort = await freePort();
  const driverPort = await freePort();

  await client.connect(new StdioClientTransport({
    args: ['dist-server/index.js'],
    command: process.execPath,
    env: {
      ...process.env,
      BROWSER_BRIDGE_PORT: String(bridgePort),
      HOME: home,
    },
    stderr: recordLog('server.log'),
  }));

  firefox = await startFirefox(home, driverPort);
}, 60_000);

afterAll(async () => {
  await client.close();
  await firefox.close();

  for (const server of servers) {
    server.close();
  }

  rmSync(home, {
    force: true,
    maxRetries: 5,
    recursive: true,
  });
});

beforeEach(({ onTestFailed, task }) => {
  onTestFailed(async () => {
    await photographFailure(firefox.driver, task.name);
  });
});

describe('the add-on in Firefox', () => {
  it('is granted no site by being installed', async () => {
    const granted = await grantedSites();
    expect(granted).not.toMatch(/all_urls|:\/\/\*\/|localhost/);
  });

  it('pairs through the native host and opens a tab', async () => {
    const reply = await call('tabs_context_mcp', { createIfEmpty: true });
    const id = /tabIds?\D+(\d+)/.exec(reply)?.[1];
    expect(id, reply).toBeDefined();
    tabId = Number(id);
  });

  it('shows the tabs of one session as a tab group', async () => {
    const reply = await call('tabs_create_mcp', {});
    const second = Number(/tabId\D+(\d+)/.exec(reply)?.[1]);
    const script = `
      const { extension } = WebExtensionPolicy.getByID(arguments[0]);
      return Array.from(new Set(arguments[1].map((id) => extension.tabManager.get(id).nativeTab.group?.id ?? null)));
    `;
    const groups = await firefox.driver.run('chrome', script, [ADDON_ID, [tabId, second]]);
    await call('tabs_close_mcp', { tabId: second });

    const listed = JSON.stringify(groups);
    expect(groups, listed).toEqual([expect.any(String)]);
  });

  it('refuses a tab it was not given', async () => {
    const script = `
      const { extension } = WebExtensionPolicy.getByID(arguments[0]);
      return Array.from(extension.tabManager.query(), (tab) => tab.id);
    `;
    const open = await firefox.driver.run('chrome', script, [ADDON_ID]);
    const other = Array.isArray(open)
      ? open
          .find((id) => {
            return id !== tabId;
          })
      : undefined;
    const listed = JSON.stringify(open);
    expect(other, listed).toBeTypeOf('number');

    const reply = await call('get_page_text', { tabId: Number(other) });
    expect(reply).toContain('NOT_IN_GROUP');
  });

  it('opens a local site once the user allows it, and is granted only that host', async () => {
    const pending = onTab('navigate', { url: `localhost:${String(port)}` });
    await answer('localhost', '#promptAllow');

    const reply = await pending;
    expect(reply).toContain(`http://localhost:${String(port)}`);
    const granted = await grantedSites();
    expect(granted).toContain('localhost');
    expect(granted).not.toContain('all_urls');
  });

  it('types a decimal into a number field', async () => {
    const ref = await refOf('Amount');

    await onTab('computer', {
      action: 'left_click',
      ref,
    });

    await onTab('computer', {
      action: 'type',
      text: '12.5',
    });

    const text = await onTab('get_page_text');
    expect(text).toContain('amount 12.5');
  });

  it('types into a rich editor without flattening it', async () => {
    const ref = await refOf('Editor');

    await onTab('computer', {
      action: 'left_click',
      ref,
    });

    await onTab('computer', {
      action: 'type',
      text: 'typed',
    });

    const text = await onTab('get_page_text');
    expect(text).toContain('typed');
    expect(text).toContain('bold');
  });

  it('ticks a checkbox through its own click handler', async () => {
    const ref = await refOf('Agree');

    await onTab('form_input', {
      ref,
      value: true,
    });

    const text = await onTab('get_page_text');
    expect(text).toContain('agreed true');
  });

  it('sends a double click a page can hear', async () => {
    const ref = await refOf('Press');

    await onTab('computer', {
      action: 'double_click',
      ref,
    });

    const text = await onTab('get_page_text');
    expect(text).toContain('clicked; clicked; double');
  });

  it('finds a control from a description and clicks it', async () => {
    const found = await onTab('find', { query: 'load report button' });
    const ref = /- (ref_\d+): button "Load the report"/.exec(found)?.[1];
    expect(ref, found).toBeDefined();

    await onTab('computer', {
      action: 'left_click',
      ref: String(ref),
    });

    await vi
      .waitFor(async () => {
        const text = await onTab('get_page_text');
        expect(text).toContain('report 404');
      }, { timeout: 10_000 });
  });

  it('reads what the page logged, and can keep to errors', async () => {
    const everything = await onTab('read_console_messages');
    expect(everything).toContain('loading the report');
    expect(everything).toContain('the report did not load');

    const errors = await onTab('read_console_messages', { onlyErrors: true });
    expect(errors).toContain('the report did not load');
    expect(errors).not.toContain('loading the report');
  });

  it('lists a request the page made, without the credential in its address', async () => {
    const requests = await onTab('read_network_requests', { urlPattern: '/missing' });
    expect(requests).toContain('page=2');
    expect(requests).toMatch(/status\W+404/);
    expect(requests).toContain('token=REDACTED');
    expect(requests).not.toContain('hunter2');
  });

  it('asks separately before the first screenshot', async () => {
    const pending = onTab('computer', { action: 'screenshot' });
    await answer(ALL_SITES, '#promptAllow');

    const reply = await pending;
    expect(reply).toContain('<image>');
  });

  it('lands a click aimed at a screenshot on a dense display', async () => {
    const reply = await onTab('computer', { action: 'screenshot' });
    const width = Number(/Screenshot (\d+)x/.exec(reply)?.[1]);
    const info = await onTab('page_info');
    expect(info).toMatch(new RegExp(String.raw`devicePixelRatio\W+${String(PIXEL_RATIO)}\b`));

    const scale = width / Number(/viewportWidth\W+(\d+)/.exec(info)?.[1]);

    await onTab('computer', {
      action: 'left_click',
      coordinate: [Math.round(TARGET_CENTRE.x * scale), Math.round(TARGET_CENTRE.y * scale)],
    });

    const text = await onTab('get_page_text');
    expect(text).toContain('target hit');
  });

  it('still asks about another port, and takes no for an answer', async () => {
    const other = await listen();
    const pending = onTab('navigate', { url: `http://localhost:${String(other)}` });
    await answer('localhost', '#promptDecline');

    const reply = await pending;
    expect(reply).toContain('PERMISSION_REQUIRED');
  });

  it('records a click and exports it', async () => {
    await onTab('gif_creator', { action: 'start_recording' });
    await onTab('computer', { action: 'screenshot' });

    const ref = await refOf('Press');

    await onTab('computer', {
      action: 'left_click',
      ref,
    });

    const stopped = await onTab('gif_creator', { action: 'stop_recording' });
    expect(stopped).toMatch(/with [2-9] frames/);
    const exported = await onTab('gif_creator', {
      action: 'export',
      download: true,
    });
    expect(exported).toMatch(/Exported [2-9] frames/);
  });

  it('comes back after Firefox suspends its background page', async () => {
    await firefox.driver.run('chrome', `
      const { extension } = WebExtensionPolicy.getByID(arguments[0]);
      return extension.terminateBackground({ ignoreDevToolsAttached: true }).then(() => extension.backgroundState);
    `, [ADDON_ID]);

    const text = await onTab('get_page_text');
    expect(text).toContain('Fixture');
  });
});
