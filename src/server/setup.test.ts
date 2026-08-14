// @vitest-environment node
//
// This writes real files, so it needs a real filesystem — with `homedir` pointed at a temp dir so
// it can never touch the developer's own Firefox configuration.
import {
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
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
  EXTENSION_ID,
  HOST_NAME,
  manifestDir,
  setup,
} = await import('./setup');

let printed: string[];

beforeEach(() => {
  os.home = mkdtempSync(join(tmpdir(), 'claude-firefox-setup-'));
  os.platform = 'darwin';
  printed = [];
  vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
    printed.push(args.map(String).join(' '));
  });
});

afterEach(() => {
  rmSync(os.home, { force: true, recursive: true });
});

describe('manifestDir', () => {
  it('uses the per-user location Firefox reads on macOS', () => {
    expect(manifestDir('darwin'))
      .toBe(join(os.home, 'Library', 'Application Support', 'Mozilla', 'NativeMessagingHosts'));
  });

  it('uses the per-user location Firefox reads on Linux', () => {
    expect(manifestDir('linux')).toBe(join(os.home, '.mozilla', 'native-messaging-hosts'));
  });

  it('has nowhere to write on Windows, where the location is a registry key', () => {
    expect(manifestDir('win32')).toBeNull();
  });

  it('defaults to the platform it is running on', () => {
    os.platform = 'linux';

    expect(manifestDir()).toBe(join(os.home, '.mozilla', 'native-messaging-hosts'));
  });
});

describe('setup', () => {
  const manifestPath = (): string => {
    return join(manifestDir()!, `${HOST_NAME}.json`);
  };

  it('prints the MCP registration rather than running it', () => {
    // Running it would mean executing a PATH-resolved binary on the user's behalf.
    expect(setup()).toBe(0);

    const output = printed.join('\n');
    expect(output).toContain('claude mcp add claude-firefox --');
    expect(output).toContain(process.execPath);
    expect(output).toContain('"mcpServers"');
  });

  it('writes a manifest naming exactly one allowed extension', () => {
    // That single entry is the whole security argument: Firefox will not spawn the host for
    // anything else, so no secret travels over a channel another extension could reach.
    setup();

    const manifest = JSON.parse(readFileSync(manifestPath(), 'utf8')) as Record<string, unknown>;
    expect(manifest).toMatchObject({
      allowed_extensions: [EXTENSION_ID],
      name: HOST_NAME,
      type: 'stdio',
    });
  });

  it('points the manifest at a launcher with the interpreter path baked in', () => {
    // Firefox launches native hosts with a minimal environment, so `#!/usr/bin/env node` may not
    // resolve; only an absolute path is dependable.
    setup();

    const manifest = JSON.parse(readFileSync(manifestPath(), 'utf8')) as { path: string };
    const launcher = readFileSync(manifest.path, 'utf8');
    expect(manifest.path).toBe(join(os.home, '.claude-firefox', 'broker.sh'));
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

  it('skips the host on Windows and says the pairing code still works', () => {
    os.platform = 'win32';

    expect(setup()).toBe(0);

    const output = printed.join('\n');
    expect(output).toContain('Silent pairing is not set up on this platform');
    expect(output).toContain('six-digit pairing code works regardless');
    expect(() => {
      return statSync(join(os.home, '.claude-firefox'));
    }).toThrow();
  });
});
