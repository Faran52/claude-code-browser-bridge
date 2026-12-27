// @vitest-environment node
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import {
  mkdtempSync,
  readFileSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import {
  afterAll,
  beforeAll,
  describe,
  expect,
  it,
} from 'vitest';

import {
  type Command,
  fieldOf,
  isCommand,
  type JsonValue,
} from '@lib/protocol';
import { TOOL_NAMES } from '@lib/tools';

import { present } from '@mocks/present';

const commandFrom = (json: string): Command => {
  const parsed: unknown = JSON.parse(json);

  if (!isCommand(parsed)) {
    throw new Error(`not a command: ${json}`);
  }

  return parsed;
};

let home: string;
let client: Client;
let port: number;
let transport: StdioClientTransport;
let token: string;

const readState = async (name: 'port' | 'token'): Promise<string> => {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    try {
      const text = join(home, '.claude-code-browser-bridge', name);
      const value = readFileSync(text, 'utf8').trim();

      if (value !== '') {
        return value;
      }
    }
    catch {
    }

    await new Promise((resolve) => {
      setTimeout(resolve, 100);
    });
  }

  throw new Error(`server never wrote ${name}`);
};

beforeAll(async () => {
  const built = spawnSync(process.execPath, ['scripts/buildExtension.ts'], { encoding: 'utf8' });

  if (built.status !== 0) {
    throw new Error(`the server would not build: ${built.stderr}`);
  }

  const tempRoot = tmpdir();
  home = mkdtempSync(join(tempRoot, 'claude-code-browser-bridge-e2e-'));

  transport = new StdioClientTransport({
    args: ['dist-server/index.js'],
    command: process.execPath,
    env: {
      ...process.env,
      BROWSER_BRIDGE_PORT: '0',
      BROWSER_BRIDGE_TIMEOUT_MS: '1500',
      HOME: home,
    },
  });

  client = new Client({
    name: 'test',
    version: '0',
  });

  await client.connect(transport);
  token = await readState('token');
  const state = await readState('port');
  port = Number(state);
}, 30_000);

afterAll(async () => {
  await client.close();

  rmSync(home, {
    force: true,
    recursive: true,
  });
});

describe('mcp surface', () => {
  it('advertises every tool exactly once', async () => {
    const { tools } = await client.listTools();

    const byName = (a: string, b: string): number => {
      return a.localeCompare(b);
    };

    const sorted = tools
      .map((t) => {
        return t.name;
      })
      .toSorted(byName);
    const byNameSorted = [...TOOL_NAMES].toSorted(byName);
    expect(sorted).toEqual(byNameSorted);
  });

  it('gives each tool a description and an input schema', async () => {
    const { tools } = await client.listTools();

    for (const tool of tools) {
      expect(tool.description, tool.name).toBeTruthy();
      expect(tool.inputSchema, tool.name).toBeDefined();
    }
  });

  it('reports a tool call as an error when no extension is connected', async () => {
    const result = await client.callTool({
      arguments: {},
      name: 'tabs_context_mcp',
    });
    expect(result.isError).toBe(true);
    const json = JSON.stringify(result.content);
    expect(json).toContain('EXTENSION_UNREACHABLE');
  });
});

describe('the server process', () => {
  it('ends with its session, even one that crashed without a signal', async () => {
    const server = spawn(process.execPath, ['dist-server/index.js'], {
      env: {
        ...process.env,
        BROWSER_BRIDGE_PORT: String(port),
        HOME: home,
      },
      stdio: [
        'pipe',
        'ignore',
        'pipe',
      ],
    });
    await once(server.stderr, 'data');
    server.stdin.end();

    await once(server, 'exit');
    expect(server.exitCode).toBe(0);
  }, 20_000);

  it('reports the version the add-on carries', () => {
    const text = readFileSync('public/manifest.json', 'utf8');
    const manifest = JSON.parse(text) as JsonValue;
    const version = fieldOf(manifest, 'version');
    const server = client.getServerVersion();
    expect(server?.version).toBe(version);
  });
});

describe('full round trip', () => {
  it('carries an MCP call to the extension and its answer back', async () => {
    const stream = await fetch(`http://127.0.0.1:${String(port)}/events?token=${token}`);
    const reader = present(stream.body).getReader();
    const decoder = new TextDecoder();

    const call = client.callTool({
      arguments: {
        depth: 5,
        tabId: 1,
      },
      name: 'read_page',
    });

    let buffer = '';
    let command: Command | undefined;

    while (command === undefined) {
      const { value } = await reader.read();
      buffer += decoder.decode(value, { stream: true });
      const match = /^data: (.+)$/m.exec(buffer);

      if (match?.[1] !== undefined) {
        command = commandFrom(match[1]);
      }
    }

    expect(command.tool).toBe('read_page');

    expect(command.args).toMatchObject({
      depth: 5,
      tabId: 1,
    });

    await fetch(`http://127.0.0.1:${String(port)}/result`, {
      body: JSON.stringify({
        data: { pageContent: 'button "Save"' },
        id: command.id,
        ok: true,
      }),
      headers: {
        'Authorization': `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      method: 'POST',
    });

    const result = await call;
    expect(result.isError).toBeFalsy();
    const json = JSON.stringify(result.content);
    expect(json).toContain('button');

    await reader.cancel();
  }, 20_000);

  it('rejects a stream opened with the wrong token', async () => {
    const response = await fetch(`http://127.0.0.1:${String(port)}/events?token=nonsense`);
    expect(response.status).toBe(401);
    await response.body?.cancel();
  });
});

describe('a second session on the same port', () => {
  it('joins as a follower instead of failing on the busy port, tagged with its own session', async () => {
    const followerTransport = new StdioClientTransport({
      args: ['dist-server/index.js'],
      command: process.execPath,
      env: {
        ...process.env,
        BROWSER_BRIDGE_PORT: String(port),
        BROWSER_BRIDGE_TIMEOUT_MS: '1500',
        HOME: home,
      },
    });
    const followerClient = new Client({
      name: 'test-follower',
      version: '0',
    });
    await followerClient.connect(followerTransport);

    try {
      const stream = await fetch(`http://127.0.0.1:${String(port)}/events?token=${token}`);
      const reader = present(stream.body).getReader();
      const decoder = new TextDecoder();

      const leaderCall = client.callTool({
        arguments: {
          depth: 1,
          tabId: 1,
        },
        name: 'read_page',
      });
      const followerCall = followerClient.callTool({
        arguments: {
          depth: 1,
          tabId: 2,
        },
        name: 'read_page',
      });

      const seen: Command[] = [];
      let buffer = '';
      let cursor = 0;

      while (seen.length < 2) {
        const { value } = await reader.read();
        buffer += decoder.decode(value, { stream: true });

        for (;;) {
          const match = /^data: (.+)$/m.exec(buffer.slice(cursor));

          if (match?.[1] === undefined) {
            break;
          }

          cursor += match.index + match[0].length;
          seen.push(commandFrom(match[1]));
        }
      }

      const items = seen
        .map((command) => {
          return command.sessionId;
        });
      expect(new Set(items).size).toBe(2);

      for (const command of seen) {
        await fetch(`http://127.0.0.1:${String(port)}/result`, {
          body: JSON.stringify({
            data: { pageContent: 'ok' },
            id: command.id,
            ok: true,
          }),
          headers: {
            'Authorization': `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          method: 'POST',
        });
      }

      const [leaderResult, followerResult] = await Promise.all([leaderCall, followerCall]);
      expect(leaderResult.isError).toBeFalsy();
      expect(followerResult.isError).toBeFalsy();

      await reader.cancel();
    }
    finally {
      await followerClient.close();
    }
  }, 20_000);
});
