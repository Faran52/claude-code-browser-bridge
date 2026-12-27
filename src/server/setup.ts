import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  writeFileSync,
} from 'node:fs';
import { homedir, platform } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { HOST_NAME, messageOf } from '@lib/protocol';

import { stateDir } from './stateDir';

interface Launch {
  args: string[];
  command: string;
}

const OWNER_EXECUTABLE = 0o700;

export const SETUP_COMMAND = 'npx -y claude-code-browser-bridge --setup';

// Predates the rename. Mozilla ties the listing to it, so a new one would strand everybody who installed the add-on.
export const EXTENSION_ID = 'claude-firefox@faran52.github.io';

// Windows has no directory Firefox scans; it reads the manifest path out of a registry key instead.
export const manifestDir = (os: string = platform()): string => {
  switch (os) {
    case 'darwin': {
      const home = homedir();
      return join(home, 'Library', 'Application Support', 'Mozilla', 'NativeMessagingHosts');
    }

    case 'linux': {
      const home = homedir();
      return join(home, '.mozilla', 'native-messaging-hosts');
    }

    default: {
      const home = homedir();
      const appData = process.env.APPDATA ?? join(home, 'AppData', 'Roaming');
      return join(appData, 'claude-code-browser-bridge');
    }
  }
};

// Copied out of the package, because the npx cache it may sit in can be cleared at any time.
const keepBroker = (): string => {
  const dir = stateDir();
  const kept = join(dir, 'broker.mjs');

  mkdirSync(dir, {
    recursive: true,
    mode: 0o700,
  });

  copyFileSync(new URL('broker.js', import.meta.url), kept);
  return kept;
};

// Rewritten every call: the launcher bakes in an absolute interpreter path, which an nvm switch invalidates.
export const installHost = (os: string = platform()): string => {
  const broker = keepBroker();
  const dir = manifestDir(os);

  mkdirSync(dir, {
    recursive: true,
    mode: 0o700,
  });

  const launcher = os === 'win32' ? writeBatLauncher(dir, broker) : writeShLauncher(broker);

  const manifestPath = join(dir, `${HOST_NAME}.json`);

  writeFileSync(manifestPath, `${JSON.stringify({
    allowed_extensions: [EXTENSION_ID],
    description: 'Hands the claude-code-browser-bridge extension its connection token.',
    name: HOST_NAME,
    path: launcher,
    type: 'stdio',
  }, null, 2)}\n`);

  return manifestPath;
};

// Never fatal: a browser that cannot be paired is no reason to refuse to start.
export const ensureHostInstalled = (): void => {
  try {
    installHost();
  }
  catch (error) {
    console.error(
      `[claude-code-browser-bridge] Could not install the native messaging host: ${messageOf(error)}\n`
      + `  Run \`${SETUP_COMMAND}\` to see the full diagnosis.`,
    );
  }
};

// An installed package is named, so that npx keeps it current. A checkout has only its path.
const launchedBy = (): Launch => {
  const entry = fileURLToPath(new URL('index.js', import.meta.url));
  const isInstalled = entry.includes('node_modules');
  const launch: Launch = isInstalled
    ? {
        args: ['-y', 'claude-code-browser-bridge'],
        command: 'npx',
      }
    : {
        args: [entry],
        command: process.execPath,
      };
  return launch;
};

const quoted = (word: string): string => {
  return word.includes(' ') ? `"${word}"` : word;
};

// Prints the registration rather than running it, which would execute a PATH-resolved binary for the user.
export const setup = (): number => {
  const os = platform();
  const windows = os === 'win32';
  const { args, command } = launchedBy();
  const typed = [command, ...args]
    .map(quoted)
    .join(' ');

  console.error(
    '[claude-code-browser-bridge] Register with Claude Code by running:\n\n'
    + `  claude mcp add claude-code-browser-bridge -- ${typed}\n\n`
    + 'or add this to your MCP config by hand:\n\n'
    + `${JSON.stringify(
      {
        mcpServers: {
          'claude-code-browser-bridge': {
            args,
            command,
          },
        },
      },
      null,
      2,
    )}\n`,
  );

  const manifestPath = installHost(os);

  console.error(
    `\n[claude-code-browser-bridge] Native messaging host installed:\n  ${manifestPath}\n`
    + '  The extension takes its token from there. Nothing to type.\n',
  );

  if (windows) {
    console.error(
      '\n[claude-code-browser-bridge] Firefox finds native hosts through the registry on Windows, so run this\n'
      + '  once yourself, because this tool will not write to your registry:\n\n'
      + `  reg add "HKCU\\Software\\Mozilla\\NativeMessagingHosts\\${HOST_NAME}"`
      + ` /ve /t REG_SZ /d "${manifestPath}" /f\n`,
    );
  }

  return 0;
};

// Firefox gives native hosts a minimal environment, so both launchers bake in the interpreter path.

const writeShLauncher = (broker: string): string => {
  const directory = stateDir();
  const path = join(directory, 'broker.sh');
  writeFileSync(path, `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(broker)}\n`);
  chmodSync(path, OWNER_EXECUTABLE);
  return path;
};

// Next to the manifest, because that directory is the one the registry key already points into.
const writeBatLauncher = (dir: string, broker: string): string => {
  const path = join(dir, 'broker.bat');
  // Plain double quotes: cmd has no backslash escape, so JSON quoting would double every separator in the path.
  writeFileSync(path, `@echo off\r\n"${process.execPath}" "${broker}"\r\n`);
  return path;
};
