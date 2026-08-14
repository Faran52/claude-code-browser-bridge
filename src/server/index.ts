import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';

import {
  COMMAND_TIMEOUT_MS,
  DEFAULT_HOST,
  DEFAULT_PORT,
  TOOL_DESCRIPTIONS,
  TOOL_NAMES,
  TOOL_SCHEMAS,
} from '@shared';

import { createHttpServer } from './httpServer';
import { Pairing, stateDir } from './pairing';
import { CommandQueue } from './queue';
import { setup } from './setup';

import type { Result } from '@shared';

// Entry point. Claude Code spawns this over stdio; the extension dials in over loopback HTTP.
// stdout belongs to the MCP stdio transport, so every diagnostic goes to stderr.

if (process.argv.includes('--setup')) {
  process.exit(setup());
}

const requestedPort = process.env.CLAUDE_FIREFOX_PORT;
const port = requestedPort === undefined || requestedPort === '' ? DEFAULT_PORT : Number(requestedPort);
if (!Number.isInteger(port) || port < 0 || port > 65_535) {
  console.error(`[claude-firefox] CLAUDE_FIREFOX_PORT must be a port number, got "${String(requestedPort)}".`);
  process.exit(1);
}
const commandTimeoutMs = Number(process.env.CLAUDE_FIREFOX_TIMEOUT_MS ?? COMMAND_TIMEOUT_MS);
const queue = new CommandQueue();
const pairing = new Pairing();
const http = createHttpServer({ pairing, port, queue });
const mcp = new McpServer({ name: 'claude-firefox', version: '0.1.0' });

const toContent = (result: Result): { content: { text: string; type: 'text' }[]; isError?: boolean } => {
  if (!result.ok) {
    return {
      content: [{ text: `${result.error.code}: ${result.error.message}`, type: 'text' }],
      isError: true,
    };
  }
  const text = typeof result.data === 'string' ? result.data : JSON.stringify(result.data, null, 2);
  return { content: [{ text, type: 'text' }] };
};

for (const name of TOOL_NAMES) {
  mcp.registerTool(
    name,
    { description: TOOL_DESCRIPTIONS[name], inputSchema: TOOL_SCHEMAS[name].shape },
    async (args: unknown) => {
      return toContent(await queue.submit(name, args, commandTimeoutMs));
    },
  );
}

const shutdown = (): void => {
  void (async () => {
    try {
      // Closing drains the queue, so in-flight MCP calls fail fast rather than hang.
      await http.close();
    }
    finally {
      process.exit(0);
    }
  })();
};

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

try {
  await http.listen();
}
catch (error) {
  const code = (error as NodeJS.ErrnoException).code;
  if (code === 'EADDRINUSE') {
    console.error(
      `[claude-firefox] Port ${String(port)} is already in use — another instance is probably running.\n`
      + '  Only one server can own the browser connection. Close the other one, or set '
      + 'CLAUDE_FIREFOX_PORT to a free port in both the MCP config and the extension options.',
    );
    process.exit(1);
  }
  throw error;
}

// The bound port, not the requested one: port 0 means "pick one", and the native host has to be
// told the answer.
const address = http.server.address();
const boundPort = typeof address === 'object' && address !== null ? address.port : port;

mkdirSync(stateDir(), { recursive: true, mode: 0o700 });
writeFileSync(join(stateDir(), 'port'), String(boundPort), { mode: 0o600 });

const code = pairing.issueCode();
console.error(
  `[claude-firefox] listening on http://${DEFAULT_HOST}:${String(boundPort)}\n`
  + `[claude-firefox] pairing code: ${code}\n`
  + '[claude-firefox] enter it from the extension\'s toolbar button to connect this browser.\n'
  + '[claude-firefox] also readable at ~/.claude-firefox/pairing until it is used.',
);

await mcp.connect(new StdioServerTransport());
