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
    const css = toCss(300, 400, map);
    expect(css).toEqual([300, 400]);
  });

  it('maps back out of a retina capture', () => {
    const map = {
      screenshotHeight: 450,
      screenshotWidth: 720,
      viewportHeight: 900,
      viewportWidth: 1440,
    };
    const css = toCss(360, 225, map);
    expect(css).toEqual([720, 450]);
  });

  it('scales the two axes independently', () => {
    const map = {
      screenshotHeight: 301,
      screenshotWidth: 700,
      viewportHeight: 900,
      viewportWidth: 1400,
    };
    const css = toCss(700, 301, map);
    expect(css).toEqual([1400, 900]);
    const nextCss = toCss(350, 150, map);
    expect(nextCss).toEqual([700, 449]);
  });

  it('rounds to whole pixels', () => {
    const map = {
      screenshotHeight: 3,
      screenshotWidth: 3,
      viewportHeight: 10,
      viewportWidth: 10,
    };
    const css = toCss(1, 1, map);
    expect(css).toEqual([3, 3]);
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
    const recalled = await recall(7);
    expect(recalled).toEqual(map);
  });

  it('is undefined for a tab that has never been captured', async () => {
    const recalled = await recall(99);
    expect(recalled).toBeUndefined();
  });

  it('keeps one mapping per tab', async () => {
    await rememberViewport(1, map);

    await rememberViewport(2, {
      ...map,
      screenshotWidth: 360,
    });

    const recalled = await recall(1);
    expect((recalled)?.screenshotWidth).toBe(720);
    const nextRecalled = await recall(2);
    expect((nextRecalled)?.screenshotWidth).toBe(360);
  });

  it('is dropped when the page it described is gone', async () => {
    await rememberViewport(1, map);
    await rememberViewport(2, map);
    await forgetViewport(1);

    const recalled = await recall(1);
    expect(recalled).toBeUndefined();
    const nextRecalled = await recall(2);
    expect(nextRecalled).toEqual(map);
  });

  it('forgets a tab it never knew about without complaint', async () => {
    const forgetViewportResult = forgetViewport(42);
    await expect(forgetViewportResult).resolves.toBeUndefined();
  });

  it('tolerates storage holding something that is not a map', async () => {
    const controls = installBrowserFake();
    controls.session.set('viewportMaps', 'nonsense');
    const recalled = await recall(1);
    expect(recalled).toBeUndefined();
  });

  it('is kept under a name the next version can find', async () => {
    const controls = installBrowserFake();
    await rememberViewport(1, map);
    const stored = controls.session.get('viewportMaps');

    expect(stored).toEqual([{
      map,
      tabId: 1,
    }]);
  });

  it('is replaced by the next capture of the same tab', async () => {
    await rememberViewport(1, map);

    await rememberViewport(1, {
      ...map,
      screenshotWidth: 360,
    });

    const recalled = await recall(1);
    expect(recalled?.screenshotWidth).toBe(360);
  });

  it('trusts nothing in a store that holds one bad entry', async () => {
    const controls = installBrowserFake();
    const good = {
      map,
      tabId: 1,
    };
    const bad = [
      null,
      'nonsense',
      { map },
      {
        map,
        tabId: '2',
      },
      {
        map: null,
        tabId: 2,
      },
      {
        map: 'nonsense',
        tabId: 2,
      },
      {
        map: { viewportWidth: 800 },
        tabId: 2,
      },
      {
        map: {
          ...map,
          viewportWidth: '800',
        },
        tabId: 2,
      },
    ];

    for (const entry of bad) {
      controls.session.set('viewportMaps', [good, entry]);
      const recalled = await recall(1);
      expect(recalled).toBeUndefined();
    }

    controls.session.set('viewportMaps', [good]);
    const trusted = await recall(1);
    expect(trusted).toEqual(map);
  });
});
