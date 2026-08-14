// @vitest-environment node
//
// End-to-end through the built server: a real MCP client on stdio, a real SSE stream standing in
// for the extension, and a real HTTP POST carrying the result back. Everything between Claude Code
// and the browser is exercised; only Firefox itself is simulated.
import { mkdtempSync, rmSync } from 'node:fs';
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

import { TOOL_NAMES } from '@shared';

const PORT = 8799;
let home: string;
let client: Client;
let transport: StdioClientTransport;
let token: string;

/** The server writes its token under $HOME, so a scratch HOME keeps the real one untouched. */
const readToken = async (): Promise<string> => {
  const { readFileSync } = await import('node:fs');
  for (let attempt = 0; attempt < 50; attempt += 1) {
    try {
      const value = readFileSync(join(home, '.claude-firefox', 'token'), 'utf8').trim();
      if (value !== '') {
        return value;
      }
    }
    catch {
      // Not written yet.
    }
    await new Promise((resolve) => {
      setTimeout(resolve, 100);
    });
  }
  throw new Error('server never wrote a token');
};

beforeAll(async () => {
  home = mkdtempSync(join(tmpdir(), 'claude-firefox-e2e-'));
  transport = new StdioClientTransport({
    args: ['dist-server/index.js'],
    command: process.execPath,
    // A short command timeout: the unreachable-extension test asserts that path, and waiting out
    // the 30s production default was the whole runtime of the suite.
    env: {
      ...process.env,
      CLAUDE_FIREFOX_PORT: String(PORT),
      CLAUDE_FIREFOX_TIMEOUT_MS: '1500',
      HOME: home,
    },
  });
  client = new Client({ name: 'test', version: '0' });
  await client.connect(transport);
  token = await readToken();
}, 30_000);

afterAll(async () => {
  await client.close();
  rmSync(home, { force: true, recursive: true });
});

describe('mcp surface', () => {
  it('advertises every tool exactly once', async () => {
    const { tools } = await client.listTools();
    const byName = (a: string, b: string): number => {
      return a.localeCompare(b);
    };
    expect(tools.map((t) => {
      return t.name;
    }).toSorted(byName)).toEqual([...TOOL_NAMES].toSorted(byName));
  });

  it('gives each tool a description and an input schema', async () => {
    const { tools } = await client.listTools();
    for (const tool of tools) {
      expect(tool.description, tool.name).toBeTruthy();
      expect(tool.inputSchema, tool.name).toBeDefined();
    }
  });

  it('reports a tool call as an error when no extension is connected', async () => {
    const result = await client.callTool({ arguments: {}, name: 'browser_tabs' });
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toContain('EXTENSION_UNREACHABLE');
  });
});

describe('full round trip', () => {
  it('carries an MCP call to the extension and its answer back', async () => {
    const stream = await fetch(`http://127.0.0.1:${String(PORT)}/events?token=${token}`);
    const reader = stream.body!.getReader();
    const decoder = new TextDecoder();

    const call = client.callTool({ arguments: { maxDepth: 5 }, name: 'browser_snapshot' });

    let buffer = '';
    let command: {
      args: unknown;
      id: string;
      tool: string;
    }
    | undefined;
    while (command === undefined) {
      const { value } = await reader.read();
      buffer += decoder.decode(value, { stream: true });
      const match = /^data: (.+)$/m.exec(buffer);
      if (match?.[1] !== undefined) {
        command = JSON.parse(match[1]) as {
          args: unknown;
          id: string;
          tool: string;
        };
      }
    }

    // The args the model sent survived the trip intact.
    expect(command.tool).toBe('browser_snapshot');
    expect(command.args).toMatchObject({ maxDepth: 5 });

    await fetch(`http://127.0.0.1:${String(PORT)}/result`, {
      body: JSON.stringify({ data: { snapshot: '- document "Test"' }, id: command.id, ok: true }),
      headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
      method: 'POST',
    });

    const result = await call;
    expect(result.isError).toBeFalsy();
    expect(JSON.stringify(result.content)).toContain('- document');

    await reader.cancel();
  }, 20_000);

  it('rejects a stream opened with the wrong token', async () => {
    const response = await fetch(`http://127.0.0.1:${String(PORT)}/events?token=nonsense`);
    expect(response.status).toBe(401);
    await response.body?.cancel();
  });
});
