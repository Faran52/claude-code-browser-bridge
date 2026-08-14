import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';

import {
  COMMAND_TIMEOUT_MS,
  DEFAULT_HOST,
  DEFAULT_PORT,
} from '@lib/protocol';
import {
  TOOL_DESCRIPTIONS,
  TOOL_NAMES,
  TOOL_SCHEMAS,
} from '@lib/tools';

import { Credential, stateDir } from './credential';
import { runDemo } from './demo';
import { createFacade, toContent } from './facade';
import { createHttpServer } from './httpServer';
import { CommandQueue } from './queue';
import { ensureHostInstalled, setup } from './setup';

import type { JsonObject } from '@lib/protocol';

// Claude Code spawns this over stdio, so stdout is the transport and every diagnostic goes to stderr.

if (process.argv.includes('--setup')) {
  process.exit(setup());
}

// Before anything that can fail: registering the MCP server should be the only step a user takes.
ensureHostInstalled();

const requestedPort = process.env.CLAUDE_FIREFOX_PORT;
const port = requestedPort === undefined || requestedPort === '' ? DEFAULT_PORT : Number(requestedPort);
if (!Number.isInteger(port) || port < 0 || port > 65_535) {
  console.error(`[claude-firefox] CLAUDE_FIREFOX_PORT must be a port number, got "${String(requestedPort)}".`);
  process.exit(1);
}
const commandTimeoutMs = Number(process.env.CLAUDE_FIREFOX_TIMEOUT_MS ?? COMMAND_TIMEOUT_MS);
if (!Number.isInteger(commandTimeoutMs) || commandTimeoutMs <= 0) {
  console.error('[claude-firefox] CLAUDE_FIREFOX_TIMEOUT_MS must be a positive whole number of milliseconds.');
  process.exit(1);
}
const queue = new CommandQueue();
const credential = new Credential();
const http = createHttpServer({ credential, port, queue });
const mcp = new McpServer({ name: 'claude-firefox', version: '0.1.0' });

const facade = createFacade(queue, commandTimeoutMs);

for (const name of TOOL_NAMES) {
  mcp.registerTool(
    name,
    { description: TOOL_DESCRIPTIONS[name], inputSchema: TOOL_SCHEMAS[name].shape },
    async (args: JsonObject) => {
      return toContent(await facade.run(name, args));
    },
  );
}

// The parameter is what a `catch` binds, which TypeScript types as `unknown` by language rule; spelled as a guard so
// the narrowing is the signature rather than something the body does silently.
const isAddressInUse = (error: unknown): error is Error => {
  return error instanceof Error && 'code' in error && error.code === 'EADDRINUSE';
};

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
  if (isAddressInUse(error)) {
    console.error(
      `[claude-firefox] Port ${String(port)} is already in use. Another instance is probably running.\n`
      + '  Only one server can own the browser connection. Close the other one, or set '
      + 'CLAUDE_FIREFOX_PORT to a free port in both the MCP config and the extension options.',
    );
    process.exit(1);
  }
  throw error;
}

// The bound port, not the requested one: port 0 means "pick one", and the native host has to be told the answer.
const address = http.server.address();
const boundPort = typeof address === 'object' && address !== null ? address.port : port;

mkdirSync(stateDir(), { recursive: true, mode: 0o700 });
writeFileSync(join(stateDir(), 'port'), String(boundPort), { mode: 0o600 });

console.error(
  `[claude-firefox] listening on http://${DEFAULT_HOST}:${String(boundPort)}\n`
  + '[claude-firefox] the extension picks up the connection from the native host; if it does not,\n'
  + '[claude-firefox] run: node dist-server/index.js --setup',
);

// A reviewer has no Claude Code session to drive the browser with, so `--demo` is one.
if (process.argv.includes('--demo')) {
  process.exit(await runDemo({
    connected: () => {
      return queue.connected;
    },
    run: (tool, args) => {
      return facade.run(tool, args);
    },
    say: (line) => {
      console.error(`[claude-firefox] ${line}`);
    },
    sleep: (ms) => {
      return new Promise((resolve) => {
        setTimeout(resolve, ms);
      });
    },
  }));
}

await mcp.connect(new StdioServerTransport());
