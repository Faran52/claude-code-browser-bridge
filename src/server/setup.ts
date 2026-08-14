import {
  chmodSync,
  mkdirSync,
  writeFileSync,
} from 'node:fs';
import { homedir, platform } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const HOST_NAME = 'claude_firefox';
export const EXTENSION_ID = 'claude-firefox@faran52.github.io';

/** Where Firefox looks for per-user native messaging manifests. */
export const manifestDir = (os: string = platform()): string | null => {
  switch (os) {
    case 'darwin': {
      return join(homedir(), 'Library', 'Application Support', 'Mozilla', 'NativeMessagingHosts');
    }
    case 'linux': {
      return join(homedir(), '.mozilla', 'native-messaging-hosts');
    }
    default: {
      // Windows uses a registry key, which this will not write behind the user's back.
      return null;
    }
  }
};

/**
 * Installs the native messaging host, so pairing is silent, and prints the MCP registration rather
 * than running it — running it would mean executing a PATH-resolved binary on the user's behalf.
 */
export const setup = (): number => {
  const entry = fileURLToPath(new URL('index.js', import.meta.url));
  const broker = fileURLToPath(new URL('broker.js', import.meta.url));
  const stateDir = join(homedir(), '.claude-firefox');

  console.error(
    '[claude-firefox] Register with Claude Code by running:\n\n'
    + `  claude mcp add claude-firefox -- ${process.execPath} ${entry}\n\n`
    + 'or add this to your MCP config by hand:\n\n'
    + `${JSON.stringify(
      { mcpServers: { 'claude-firefox': { args: [entry], command: process.execPath } } },
      null,
      2,
    )}\n`,
  );

  const dir = manifestDir();
  if (dir === null) {
    console.error(
      '\n[claude-firefox] Silent pairing is not set up on this platform: Firefox on Windows finds\n'
      + '  native hosts through the registry. The six-digit pairing code works regardless.\n',
    );
    return 0;
  }

  // Firefox launches native hosts with a minimal environment, so `#!/usr/bin/env node` may not
  // resolve; the absolute interpreter path is baked in here instead.
  mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  const launcher = join(stateDir, 'broker.sh');
  writeFileSync(launcher, `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(broker)}\n`);
  chmodSync(launcher, 0o700);

  mkdirSync(dir, { recursive: true });
  const manifestPath = join(dir, `${HOST_NAME}.json`);
  writeFileSync(manifestPath, `${JSON.stringify({
    allowed_extensions: [EXTENSION_ID],
    description: 'Hands the claude-firefox extension its connection token.',
    name: HOST_NAME,
    path: launcher,
    type: 'stdio',
  }, null, 2)}\n`);

  console.error(
    `\n[claude-firefox] Native messaging host installed:\n  ${manifestPath}\n`
    + '  The extension will now pair itself — no code to type.\n',
  );

  return 0;
};
