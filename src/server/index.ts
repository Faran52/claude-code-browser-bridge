import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';

import {
  COMMAND_TIMEOUT_MS,
  DEFAULT_HOST,
  type JsonObject,
  messageOf,
} from '@lib/protocol';
import {
  TOOL_DESCRIPTIONS,
  TOOL_NAMES,
  TOOL_SCHEMAS,
} from '@lib/tools';

import { version } from '../../package.json';

import {
  createSubmit,
  isBrowserAttached,
  parsePort,
  parseTimeout,
} from './bootstrap';
import { Credential } from './credential';
import { runDemo } from './demo';
import { createFacade, toContent } from './facade';
import { createHttpServer } from './httpServer';
import { CommandQueue } from './queue';
import {
  ensureHostInstalled,
  setup,
  SETUP_COMMAND,
} from './setup';
import { stateDir } from './stateDir';

// Claude Code spawns this over stdio, so stdout is the transport and every diagnostic goes to stderr.

if (process.argv.includes('--setup')) {
  process.exit(setup());
}

// Before anything that can fail: registering the MCP server should be the only step a user takes.
ensureHostInstalled();

let port: number;
let commandTimeoutMs: number;

try {
  port = parsePort(process.env.BROWSER_BRIDGE_PORT);
  commandTimeoutMs = parseTimeout(process.env.BROWSER_BRIDGE_TIMEOUT_MS, COMMAND_TIMEOUT_MS);
}
catch (error) {
  console.error(`[claude-code-browser-bridge] ${messageOf(error)}`);
  process.exit(1);
}

// Every session's own identity, whether it ends up leading the bridge or forwarding through /call to whoever does.
const sessionId = randomUUID();
const queue = new CommandQueue();
const credential = new Credential();
const http = createHttpServer({
  commandTimeoutMs,
  credential,
  port,
  queue,
});
const mcp = new McpServer({
  name: 'claude-code-browser-bridge',
  version,
});

// The bound port, not the requested one: port 0 means "pick one", and the native host has to be told the answer.
const boundPort = (): number => {
  const address = http.server.address();
  return typeof address === 'object' && address !== null ? address.port : port;
};

const publishPort = (): void => {
  const directory = stateDir();

  mkdirSync(directory, {
    recursive: true,
    mode: 0o700,
  });

  const bound = boundPort();
  writeFileSync(join(directory, 'port'), String(bound), { mode: 0o600 });
};

const { role, submit } = await createSubmit({
  commandTimeoutMs,
  credential,
  http,
  onLead: publishPort,
  port,
  queue,
  sessionId,
});
const facade = createFacade(submit);

for (const name of TOOL_NAMES) {
  mcp
    .registerTool(
      name,
      {
        description: TOOL_DESCRIPTIONS[name],
        inputSchema: TOOL_SCHEMAS[name].shape,
      },
      async (args: JsonObject) => {
        const results = await facade.run(name, args);
        return toContent(results);
      },
    );
}

const shutdown = (): void => {
  void (async () => {
    try {
      // Closing drains the queue, so in-flight calls fail fast. For a follower it does nothing.
      await http.close();
    }
    finally {
      process.exit(0);
    }
  })();
};

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

if (role === 'follower') {
  console.error(
    `[claude-code-browser-bridge] joining the session already listening on port ${String(port)}.\n`
    + '[claude-code-browser-bridge] takes over automatically if that session ends first.',
  );
}
else {
  const bound = boundPort();

  console.error(
    `[claude-code-browser-bridge] listening on http://${DEFAULT_HOST}:${String(bound)}\n`
    + '[claude-code-browser-bridge] the extension picks up the connection from the native host; if it does not,\n'
    + `[claude-code-browser-bridge] run: ${SETUP_COMMAND}`,
  );
}

// A reviewer has no Claude Code session to drive the browser with, so `--demo` is one.
if (process.argv.includes('--demo')) {
  const exitCode = await runDemo({
    connected: () => {
      const bound = boundPort();
      return isBrowserAttached(bound, credential);
    },
    run: (tool, args) => {
      return facade.run(tool, args);
    },
    say: (line) => {
      console.error(`[claude-code-browser-bridge] ${line}`);
    },
    sleep: (ms) => {
      return new Promise((resolve) => {
        setTimeout(resolve, ms);
      });
    },
  });
  process.exit(exitCode);
}

// A session that crashes sends no signal, and a server left behind would hold the port against the next one.
process.stdin.on('end', shutdown);
process.stdin.on('close', shutdown);

await mcp.connect(new StdioServerTransport());
