// @vitest-environment node
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import {
  fieldOf,
  HOST_NAME,
  type JsonValue,
} from '@lib/protocol';

const os = vi.hoisted(() => {
  const result = {
    home: '',
    platform: 'darwin',
  };
  return result;
});

vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:os')>();
  const result = {
    ...actual,
    default: actual,
    homedir: () => {
      return os.home;
    },
    platform: () => {
      return os.platform;
    },
  };
  return result;
});

const url = vi.hoisted(() => {
  const real = { entry: '' };
  return real;
});

vi.mock('node:url', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:url')>();
  const patched = {
    ...actual,
    fileURLToPath: (from: URL) => {
      return url.entry === '' ? actual.fileURLToPath(from) : url.entry;
    },
  };
  return patched;
});

const copied = vi.hoisted((): string[][] => {
  return [];
});

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  const patched = {
    ...actual,
    copyFileSync: (from: URL, to: string) => {
      copied.push([from.href, to]);
    },
  };
  return patched;
});

const {
  ensureHostInstalled,
  EXTENSION_ID,
  installHost,
  manifestDir,
  setup,
} = await import('./setup');

let printed: string[];
let appData: string | undefined;

beforeEach(() => {
  const tempRoot = tmpdir();
  os.home = mkdtempSync(join(tempRoot, 'claude-code-browser-bridge-setup-'));
  os.platform = 'darwin';
  url.entry = '';
  appData = process.env.APPDATA;
  printed = [];

  vi.spyOn(console, 'error')
    .mockImplementation((...args: Parameters<typeof console.error>) => {
      printed.push(args
        .map(String)
        .join(' '));
    });
});

afterEach(() => {
  if (appData === undefined) {
    delete process.env.APPDATA;
  }
  else {
    process.env.APPDATA = appData;
  }

  rmSync(os.home, {
    force: true,
    recursive: true,
  });
});

const manifest = (path: string): JsonValue => {
  const contents = readFileSync(path, 'utf8');
  return JSON.parse(contents) as JsonValue;
};

const launcherPath = (path: string): string => {
  const launcher = fieldOf(manifest(path), 'path');

  if (typeof launcher !== 'string') {
    throw new Error('the manifest names no launcher');
  }

  return launcher;
};

describe('EXTENSION_ID', () => {
  it('is the id the add-on is published under, the only one Firefox hands the token to', () => {
    const extension = manifest('public/manifest.json');

    expect(extension).toMatchObject({
      browser_specific_settings: {
        gecko: { id: EXTENSION_ID },
      },
    });
  });
});

describe('manifestDir', () => {
  it('uses the per-user location Firefox reads on macOS', () => {
    const directory = manifestDir('darwin');

    expect(directory)
      .toBe(join(os.home, 'Library', 'Application Support', 'Mozilla', 'NativeMessagingHosts'));
  });

  it('uses the per-user location Firefox reads on Linux', () => {
    const directory = manifestDir('linux');
    expect(directory).toBe(join(os.home, '.mozilla', 'native-messaging-hosts'));
  });

  it('uses the roaming profile on Windows, where Firefox scans no directory at all', () => {
    process.env.APPDATA = join(os.home, 'Roaming');

    const directory = manifestDir('win32');
    expect(directory).toBe(join(os.home, 'Roaming', 'claude-code-browser-bridge'));
  });

  it('falls back to the standard roaming path when APPDATA is not set', () => {
    delete process.env.APPDATA;

    const directory = manifestDir('win32');
    expect(directory).toBe(join(os.home, 'AppData', 'Roaming', 'claude-code-browser-bridge'));
  });

  it('defaults to the platform it is running on', () => {
    os.platform = 'linux';

    const directory = manifestDir();
    expect(directory).toBe(join(os.home, '.mozilla', 'native-messaging-hosts'));
  });
});

describe('setup', () => {
  const manifestPath = (): string => {
    const directory = manifestDir();
    return join(directory, `${HOST_NAME}.json`);
  };

  it('prints the MCP registration rather than running it', () => {
    const nextOutput = setup();
    expect(nextOutput).toBe(0);

    const entry = fileURLToPath(new URL('index.js', import.meta.url));

    const config = JSON.stringify({
      mcpServers: {
        'claude-code-browser-bridge': {
          args: [entry],
          command: process.execPath,
        },
      },
    }, null, 2);

    expect(printed).toEqual([
      '[claude-code-browser-bridge] Register with Claude Code by running:\n\n'
      + `  claude mcp add claude-code-browser-bridge -- ${process.execPath} ${entry}\n\n`
      + `or add this to your MCP config by hand:\n\n${config}\n`,
      `\n[claude-code-browser-bridge] Native messaging host installed:\n  ${manifestPath()}\n`
      + '  The extension takes its token from there. Nothing to type.\n',
    ]);
  });

  it('registers an installed package by name, so clearing the npx cache breaks nothing', () => {
    url.entry = '/home/me/.npm/_npx/ab12/node_modules/claude-code-browser-bridge/dist-server/index.js';
    setup();

    const output = printed.join('\n');
    expect(output).toContain('-- npx -y claude-code-browser-bridge\n');
    expect(output).not.toContain('_npx');
    const [from, kept] = copied.at(-1) ?? [];
    expect(from).toMatch(/\/broker\.js$/);
    expect(kept).toBe(join(os.home, '.claude-code-browser-bridge', 'broker.mjs'));
  });

  it('quotes a checkout path with a space in it', () => {
    url.entry = '/my code/dist-server/index.js';
    setup();

    const output = printed.join('\n');
    expect(output).toContain(`-- ${process.execPath} "/my code/dist-server/index.js"\n`);
  });

  it('writes a manifest naming exactly one allowed extension', () => {
    setup();

    const manifestResult = manifest(manifestPath());

    expect(manifestResult).toEqual({
      allowed_extensions: [EXTENSION_ID],
      description: 'Hands the claude-code-browser-bridge extension its connection token.',
      name: HOST_NAME,
      path: join(os.home, '.claude-code-browser-bridge', 'broker.sh'),
      type: 'stdio',
    });
  });

  it('points the manifest at a launcher with the interpreter path baked in', () => {
    setup();

    const nextManifest = manifestPath();
    const launcher = readFileSync(launcherPath(nextManifest), 'utf8');
    const launcherPathResult = launcherPath(manifestPath());
    expect(launcherPathResult).toBe(join(os.home, '.claude-code-browser-bridge', 'broker.sh'));
    expect(launcher).toContain(`exec ${JSON.stringify(process.execPath)}`);
    expect(launcher).toContain('broker.mjs');
    const startsWithResult = launcher.startsWith('#!/bin/sh\n');
    expect(startsWithResult).toBe(true);
  });

  it('keeps the launcher and the state directory private to the user', () => {
    setup();

    const text = join(os.home, '.claude-code-browser-bridge');
    expect(statSync(text).mode & 0o777).toBe(0o700);
    const homeText = join(os.home, '.claude-code-browser-bridge', 'broker.sh');
    expect(statSync(homeText).mode & 0o777).toBe(0o700);
  });

  it('reports success and says so', () => {
    const output = setup();
    expect(output).toBe(0);

    const text = printed.join('\n');
    expect(text).toContain('Native messaging host installed');
  });

  it('is idempotent', () => {
    setup();
    setup();

    const nextManifest = manifestPath();
    const written = manifest(nextManifest);
    expect(written).toMatchObject({ name: HOST_NAME });
  });

  it('says nothing about a registry on a platform that has none', () => {
    setup();

    const text = printed.join('\n');
    expect(text).not.toContain('reg add');
  });
});

describe('setup on Windows', () => {
  beforeEach(() => {
    os.platform = 'win32';
    process.env.APPDATA = join(os.home, 'Roaming');
  });

  const manifestPath = (): string => {
    return join(os.home, 'Roaming', 'claude-code-browser-bridge', `${HOST_NAME}.json`);
  };

  it('writes the manifest under the roaming profile, since there is no directory to scan', () => {
    const output = setup();
    expect(output).toBe(0);

    const manifestResult = manifest(manifestPath());

    expect(manifestResult).toEqual({
      allowed_extensions: [EXTENSION_ID],
      description: 'Hands the claude-code-browser-bridge extension its connection token.',
      name: HOST_NAME,
      path: join(os.home, 'Roaming', 'claude-code-browser-bridge', 'broker.bat'),
      type: 'stdio',
    });
  });

  it('points the manifest at a .bat launcher with the interpreter path baked in', () => {
    setup();

    const launcherPathResult = launcherPath(manifestPath());
    expect(launcherPathResult).toBe(join(os.home, 'Roaming', 'claude-code-browser-bridge', 'broker.bat'));

    const nextManifest = manifestPath();
    const launcher = readFileSync(launcherPath(nextManifest), 'utf8');
    const startsWithResult = launcher.startsWith('@echo off\r\n');
    expect(startsWithResult).toBe(true);
    expect(launcher).toContain(`"${process.execPath}"`);
    expect(launcher).toContain('broker.mjs');
    expect(launcher).not.toContain('\\\\');
  });

  it('prints the registry command for the user to run rather than running it', () => {
    setup();

    const last = printed.at(-1);

    expect(last).toBe(
      '\n[claude-code-browser-bridge] Firefox finds native hosts through the registry on Windows, so run this\n'
      + '  once yourself, because this tool will not write to your registry:\n\n'
      + `  reg add "HKCU\\Software\\Mozilla\\NativeMessagingHosts\\${HOST_NAME}" `
      + `/ve /t REG_SZ /d "${manifestPath()}" /f\n`,
    );
  });

  it('leaves the POSIX launcher unwritten', () => {
    setup();

    expect(() => {
      const text = join(os.home, '.claude-code-browser-bridge', 'broker.sh');
      return statSync(text);
    }).toThrow();
  });
});

describe('ensureHostInstalled', () => {
  it('installs the host without being asked, which is what removes the setup step', () => {
    ensureHostInstalled();

    const directory = manifestDir();
    const existsSyncResult = existsSync(join(directory, `${HOST_NAME}.json`));
    expect(existsSyncResult).toBe(true);
  });

  it('rewrites a stale launcher rather than trusting the one already there', () => {
    installHost('darwin');
    const launcher = join(os.home, '.claude-code-browser-bridge', 'broker.sh');
    writeFileSync(launcher, '#!/bin/sh\nexec /nonexistent/node stale.js\n');

    installHost('darwin');

    const contents = readFileSync(launcher, 'utf8');
    expect(contents).toContain(process.execPath);
  });

  it('complains on stderr rather than refusing to start the server', () => {
    os.home = join(os.home, 'not-a-directory');
    writeFileSync(os.home, 'this is a file');

    expect(() => {
      ensureHostInstalled();
    }).not.toThrow();

    const [text] = printed;
    expect(text).toMatch(/^\[claude-code-browser-bridge\] Could not install the native messaging host: E\w+/);
    expect(text).toContain('\n  Run `npx -y claude-code-browser-bridge --setup` to see the full diagnosis.');
  });
});
