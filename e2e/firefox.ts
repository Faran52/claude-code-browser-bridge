// A throwaway Firefox with a home of its own, so pairing runs exactly as it does on a new machine.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { Marionette } from './marionette';
import { recordLog } from './results';

export interface Firefox {
  close: () => Promise<void>;
  driver: Marionette;
}

export const ADDON_ID = 'claude-firefox@faran52.github.io';

// Twice the density, because a wrong coordinate scale shows only where the two kinds of pixel differ.
export const PIXEL_RATIO = 2;

const preferences = (port: number): string => {
  const values = {
    'app.update.enabled': false,
    'browser.aboutwelcome.enabled': false,
    'browser.shell.checkDefaultBrowser': false,
    'datareporting.policy.dataSubmissionEnabled': false,
    // The click on our own prompt is what is under test; Firefox's doorhanger after it cannot be reached.
    'extensions.webextOptionalPermissionPrompts': false,
    'layout.css.devPixelsPerPx': String(PIXEL_RATIO),
    'marionette.port': port,
  };

  return Object.entries(values)
    .map(([name, value]) => {
      return `user_pref(${JSON.stringify(name)}, ${JSON.stringify(value)});`;
    })
    .join('\n');
};

export const startFirefox = async (home: string, port: number): Promise<Firefox> => {
  const profile = join(home, 'profile');
  writeFileSync(join(profile, 'user.js'), preferences(port));

  const log = recordLog('firefox.log');

  const browser = spawn(process.env.FIREFOX_BINARY ?? 'firefox', [
    '--headless',
    '--marionette',
    '--no-remote',
    '--profile',
    profile,
  ], {
    env: {
      ...process.env,
      HOME: home,
      MOZ_HEADLESS_HEIGHT: '1800',
      MOZ_HEADLESS_WIDTH: '2400',
      // Reading which sites were granted, and suspending the background page, are privileged.
      MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: '1',
    },
    stdio: [
      'ignore',
      log,
      log,
    ],
  });

  const driver = await Marionette.attach(port);

  await driver.send('Addon:Install', {
    path: resolve('dist'),
    temporary: true,
  });

  const close = async (): Promise<void> => {
    driver.close();
    browser.kill();
    await once(browser, 'exit');
  };

  const firefox: Firefox = {
    close,
    driver,
  };
  return firefox;
};
