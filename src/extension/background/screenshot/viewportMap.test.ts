import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
} from 'vitest';

import { installBrowserFake, uninstallBrowserFake } from '@mocks/index';

import {
  forgetViewport,
  recall,
  rememberViewport,
  toCss,
} from './viewportMap';

beforeEach(() => {
  installBrowserFake();
});

afterEach(() => {
  uninstallBrowserFake();
});

describe('toCss', () => {
  it('is the identity when the screenshot was not scaled', () => {
    const map = {
      screenshotHeight: 800,
      screenshotWidth: 1200,
      viewportHeight: 800,
      viewportWidth: 1200,
    };
    expect(toCss(300, 400, map)).toEqual([300, 400]);
  });

  it('maps back out of a retina capture', () => {
    const map = {
      screenshotHeight: 450,
      screenshotWidth: 720,
      viewportHeight: 900,
      viewportWidth: 1440,
    };
    expect(toCss(360, 225, map)).toEqual([720, 450]);
  });

  it('scales the two axes independently', () => {
    const map = {
      screenshotHeight: 301,
      screenshotWidth: 700,
      viewportHeight: 900,
      viewportWidth: 1400,
    };
    expect(toCss(700, 301, map)).toEqual([1400, 900]);
    expect(toCss(350, 150, map)).toEqual([700, 449]);
  });

  it('rounds to whole pixels', () => {
    const map = {
      screenshotHeight: 3,
      screenshotWidth: 3,
      viewportHeight: 10,
      viewportWidth: 10,
    };
    expect(toCss(1, 1, map)).toEqual([3, 3]);
  });
});

describe('the stored mapping', () => {
  const map = {
    screenshotHeight: 450,
    screenshotWidth: 720,
    viewportHeight: 900,
    viewportWidth: 1440,
  };

  it('survives being read back, which is the point of using session storage', async () => {
    await rememberViewport(7, map);
    expect(await recall(7)).toEqual(map);
  });

  it('is undefined for a tab that has never been captured', async () => {
    expect(await recall(99)).toBeUndefined();
  });

  it('keeps one mapping per tab', async () => {
    await rememberViewport(1, map);
    await rememberViewport(2, {
      ...map,
      screenshotWidth: 360,
    });

    expect((await recall(1))?.screenshotWidth).toBe(720);
    expect((await recall(2))?.screenshotWidth).toBe(360);
  });

  it('is dropped when the page it described is gone', async () => {
    await rememberViewport(1, map);
    await rememberViewport(2, map);
    await forgetViewport(1);

    expect(await recall(1)).toBeUndefined();
    expect(await recall(2)).toEqual(map);
  });

  it('forgets a tab it never knew about without complaint', async () => {
    await expect(forgetViewport(42)).resolves.toBeUndefined();
  });

  it('tolerates storage holding something that is not a map', async () => {
    const controls = installBrowserFake();
    controls.session.set('viewportMaps', 'nonsense');
    expect(await recall(1)).toBeUndefined();
  });

  it('tolerates an entry that is not an object', async () => {
    const controls = installBrowserFake();
    controls.session.set('viewportMaps', ['nonsense']);
    expect(await recall(1)).toBeUndefined();
  });

  it('tolerates an entry whose map is missing or the wrong shape', async () => {
    const controls = installBrowserFake();
    controls.session.set('viewportMaps', [{
      map: null,
      tabId: 1,
    }, {
      map: { viewportWidth: 800 },
      tabId: 2,
    }]);

    expect(await recall(1)).toBeUndefined();
    expect(await recall(2)).toBeUndefined();
  });
});
