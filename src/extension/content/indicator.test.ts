import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import type { MockInstance } from 'vitest';

let attachShadow: MockInstance<(init: ShadowRootInit) => ShadowRoot>;

const load = async (): Promise<typeof import('./indicator')> => {
  vi.resetModules();
  return await import('./indicator');
};

const shadow = (): ShadowRoot => {
  const attached = attachShadow.mock.results[0];
  if (attached?.type !== 'return') {
    throw new Error('the overlay never attached a shadow root');
  }
  return attached.value;
};

const reducedMotion = (matches: boolean): void => {
  window.matchMedia = vi.fn((media: string) => {
    return {
      addEventListener: () => {
        return undefined;
      },
      addListener: () => {
        return undefined;
      },
      dispatchEvent: () => {
        return false;
      },
      matches,
      media,
      onchange: null,
      removeEventListener: () => {
        return undefined;
      },
      removeListener: () => {
        return undefined;
      },
    };
  });
};

const elementAt = (rect: Partial<DOMRect>): Element => {
  const element = document.createElement('div');
  document.body.appendChild(element);
  vi.spyOn(element, 'getBoundingClientRect').mockReturnValue({
    bottom: 0,
    height: 0,
    left: 0,
    right: 0,
    top: 0,
    width: 0,
    x: 0,
    y: 0,
    ...rect,
    toJSON: () => {
      return {};
    },
  });
  return element;
};

beforeEach(() => {
  if (document.querySelector('body') === null) {
    document.replaceChildren(document.createElement('html'));
    document.documentElement.appendChild(document.createElement('body'));
  }
  document.body.innerHTML = '';
  for (const stale of document.querySelectorAll('#claude-firefox-indicator')) {
    stale.remove();
  }
  attachShadow = vi.spyOn(Element.prototype, 'attachShadow');
  reducedMotion(true);
});

afterEach(() => {
  vi.useRealTimers();
});

describe('the overlay host', () => {
  it('is attached to the document element in a closed shadow root', async () => {
    const { setBusy } = await load();

    setBusy(true);

    const host = document.documentElement.querySelector('#claude-firefox-indicator');
    expect(host).not.toBeNull();
    expect(host?.shadowRoot).toBeNull();
    expect(attachShadow).toHaveBeenCalledWith({ mode: 'closed' });
  });

  it('is built without innerHTML, which AMO review flags', async () => {
    const { setBusy } = await load();

    setBusy(true);

    expect(shadow().querySelector('style')).not.toBeNull();
    expect(shadow().querySelector('.cursor')).not.toBeNull();
    expect(shadow().querySelector('.glow')).not.toBeNull();
  });

  it('is built once and reused', async () => {
    const { ripple, setBusy } = await load();

    setBusy(true);
    setBusy(false);
    ripple(0, 0);

    expect(attachShadow).toHaveBeenCalledOnce();
    expect(document.querySelectorAll('#claude-firefox-indicator')).toHaveLength(1);
  });

  it('does nothing at all before there is a document to attach to', async () => {
    const target = elementAt({});
    document.replaceChildren();

    const {
      pointAt,
      ripple,
      setBusy,
    } = await load();

    setBusy(true);
    ripple(1, 2);
    await pointAt(target);

    expect(attachShadow).not.toHaveBeenCalled();
  });
});

describe('setBusy', () => {
  it('lights the edge glow while a command runs', async () => {
    const { setBusy } = await load();

    setBusy(true);

    expect(shadow().querySelector('.glow')?.classList.contains('on')).toBe(true);
  });

  it('puts the glow out and takes the cursor with it', async () => {
    const { pointAt, setBusy } = await load();
    await pointAt(elementAt({
      height: 10,
      width: 10,
    }));

    setBusy(false);

    expect(shadow().querySelector('.glow')?.classList.contains('on')).toBe(false);
    expect(shadow().querySelector('.cursor')?.classList.contains('on')).toBe(false);
  });
});

describe('pointAt', () => {
  it('shows the cursor at the centre of the target', async () => {
    const { pointAt } = await load();

    await pointAt(elementAt({
      height: 40,
      left: 10,
      top: 20,
      width: 100,
    }));

    const cursor = shadow().querySelector<HTMLElement>('.cursor');
    expect(cursor?.classList.contains('on')).toBe(true);
    expect(cursor?.style.transform).toBe('translate(60px, 40px)');
  });

  it('returns at once when the user asked for reduced motion', async () => {
    vi.useFakeTimers();
    const { pointAt } = await load();

    await expect(pointAt(elementAt({}))).resolves.toBeUndefined();
  });

  it('waits for the travel to finish so the user sees where it went', async () => {
    vi.useFakeTimers();
    reducedMotion(false);
    const { pointAt } = await load();
    let arrived = false;

    const pending = (async (): Promise<void> => {
      await pointAt(elementAt({}));
      arrived = true;
    })();

    await vi.advanceTimersByTimeAsync(100);
    expect(arrived).toBe(false);
    await vi.advanceTimersByTimeAsync(80);
    await pending;

    expect(arrived).toBe(true);
  });
});

describe('ripple', () => {
  it('drops a marker where the click landed and clears it up afterwards', async () => {
    vi.useFakeTimers();
    const { ripple } = await load();

    ripple(60, 40);

    const dot = shadow().querySelector<HTMLElement>('.ripple');
    expect(dot?.style.transform).toBe('translate(60px, 40px)');

    await vi.advanceTimersByTimeAsync(500);
    expect(shadow().querySelector('.ripple')).toBeNull();
  });
});
