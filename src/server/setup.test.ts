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

import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import { HOST_NAME } from '@protocol';

const os = vi.hoisted(() => {
  return { home: '', platform: 'darwin' };
});

vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:os')>();
  return {
    ...actual,
    default: actual,
    homedir: () => {
      return os.home;
    },
    platform: () => {
      return os.platform;
    },
  };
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
  os.home = mkdtempSync(join(tmpdir(), 'claude-firefox-setup-'));
  os.platform = 'darwin';
  appData = process.env.APPDATA;
  printed = [];
  vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
    printed.push(args.map(String).join(' '));
  });
});

afterEach(() => {
  if (appData === undefined) {
    delete process.env.APPDATA;
  }
  else {
    process.env.APPDATA = appData;
  }
  rmSync(os.home, { force: true, recursive: true });
});

const manifest = (path: string): unknown => {
  const parsed: unknown = JSON.parse(readFileSync(path, 'utf8'));
  return parsed;
};

const launcherPath = (path: string): string => {
  const parsed = manifest(path);
  const launcher: unknown = typeof parsed === 'object' && parsed !== null ? Reflect.get(parsed, 'path') : undefined;
  if (typeof launcher !== 'string') {
    throw new Error('the manifest names no launcher');
  }
  return launcher;
};

describe('manifestDir', () => {
  it('uses the per-user location Firefox reads on macOS', () => {
    expect(manifestDir('darwin'))
      .toBe(join(os.home, 'Library', 'Application Support', 'Mozilla', 'NativeMessagingHosts'));
  });

  it('uses the per-user location Firefox reads on Linux', () => {
    expect(manifestDir('linux')).toBe(join(os.home, '.mozilla', 'native-messaging-hosts'));
  });

  it('uses the roaming profile on Windows, where Firefox scans no directory at all', () => {
    process.env.APPDATA = join(os.home, 'Roaming');

    expect(manifestDir('win32')).toBe(join(os.home, 'Roaming', 'claude-firefox'));
  });

  it('falls back to the standard roaming path when APPDATA is not set', () => {
    delete process.env.APPDATA;

    expect(manifestDir('win32')).toBe(join(os.home, 'AppData', 'Roaming', 'claude-firefox'));
  });

  it('defaults to the platform it is running on', () => {
    os.platform = 'linux';

    expect(manifestDir()).toBe(join(os.home, '.mozilla', 'native-messaging-hosts'));
  });
});

describe('setup', () => {
  const manifestPath = (): string => {
    return join(manifestDir(), `${HOST_NAME}.json`);
  };

  it('prints the MCP registration rather than running it', () => {
    expect(setup()).toBe(0);

    const output = printed.join('\n');
    expect(output).toContain('claude mcp add claude-firefox --');
    expect(output).toContain(process.execPath);
    expect(output).toContain('"mcpServers"');
  });

  it('writes a manifest naming exactly one allowed extension', () => {
    setup();

    expect(manifest(manifestPath())).toMatchObject({
      allowed_extensions: [EXTENSION_ID],
      name: HOST_NAME,
      type: 'stdio',
    });
  });

  it('points the manifest at a launcher with the interpreter path baked in', () => {
    setup();

    const launcher = readFileSync(launcherPath(manifestPath()), 'utf8');
    expect(launcherPath(manifestPath())).toBe(join(os.home, '.claude-firefox', 'broker.sh'));
    expect(launcher).toContain(`exec ${JSON.stringify(process.execPath)}`);
    expect(launcher).toContain('broker.js');
    expect(launcher.startsWith('#!/bin/sh\n')).toBe(true);
  });

  it('keeps the launcher and the state directory private to the user', () => {
    setup();

    expect(statSync(join(os.home, '.claude-firefox')).mode & 0o777).toBe(0o700);
    expect(statSync(join(os.home, '.claude-firefox', 'broker.sh')).mode & 0o777).toBe(0o700);
  });

  it('reports success and says so', () => {
    expect(setup()).toBe(0);

    expect(printed.join('\n')).toContain('Native messaging host installed');
  });

  it('is idempotent', () => {
    setup();
    setup();

    expect(JSON.parse(readFileSync(manifestPath(), 'utf8'))).toMatchObject({ name: HOST_NAME });
  });

  it('says nothing about a registry on a platform that has none', () => {
    setup();

    expect(printed.join('\n')).not.toContain('reg add');
  });
});

describe('setup on Windows', () => {
  beforeEach(() => {
    os.platform = 'win32';
    process.env.APPDATA = join(os.home, 'Roaming');
  });

  const manifestPath = (): string => {
    return join(os.home, 'Roaming', 'claude-firefox', `${HOST_NAME}.json`);
  };

  it('writes the manifest under the roaming profile, since there is no directory to scan', () => {
    expect(setup()).toBe(0);

    expect(manifest(manifestPath())).toMatchObject({
      allowed_extensions: [EXTENSION_ID],
      name: HOST_NAME,
      type: 'stdio',
    });
  });

  it('points the manifest at a .bat launcher with the interpreter path baked in', () => {
    setup();

    expect(launcherPath(manifestPath())).toBe(join(os.home, 'Roaming', 'claude-firefox', 'broker.bat'));

    const launcher = readFileSync(launcherPath(manifestPath()), 'utf8');
    expect(launcher.startsWith('@echo off\r\n')).toBe(true);
    expect(launcher).toContain(`"${process.execPath}"`);
    expect(launcher).toContain('broker.js');
    expect(launcher).not.toContain('\\\\');
  });

  it('prints the registry command for the user to run rather than running it', () => {
    setup();

    expect(printed.join('\n')).toContain(
      `reg add "HKCU\\Software\\Mozilla\\NativeMessagingHosts\\${HOST_NAME}" `
      + `/ve /t REG_SZ /d "${manifestPath()}" /f`,
    );
  });

  it('leaves the POSIX launcher unwritten', () => {
    setup();

    expect(() => {
      return statSync(join(os.home, '.claude-firefox', 'broker.sh'));
    }).toThrow();
  });
});

describe('ensureHostInstalled', () => {
  it('installs the host without being asked, which is what removes the setup step', () => {
    ensureHostInstalled();

    expect(existsSync(join(manifestDir(), `${HOST_NAME}.json`))).toBe(true);
  });

  it('rewrites a stale launcher rather than trusting the one already there', () => {
    installHost('darwin');
    const launcher = join(os.home, '.claude-firefox', 'broker.sh');
    writeFileSync(launcher, '#!/bin/sh\nexec /nonexistent/node stale.js\n');

    installHost('darwin');

    expect(readFileSync(launcher, 'utf8')).toContain(process.execPath);
  });

  it('complains on stderr rather than refusing to start the server', () => {
    os.home = join(os.home, 'not-a-directory');
    writeFileSync(os.home, 'this is a file');

    expect(() => {
      ensureHostInstalled();
    }).not.toThrow();
    expect(printed.join(' ')).toContain('Could not install the native messaging host');
  });
});
