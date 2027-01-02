import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  type MockInstance,
  vi,
} from 'vitest';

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
    const result = {
      addEventListener: () => {
        return undefined;
      },
      addListener: () => {
        return undefined;
      },
      dispatchEvent: () => {
        return false;
      },
      matches: matches && media === '(prefers-reduced-motion: reduce)',
      media,
      onchange: null,
      removeEventListener: () => {
        return undefined;
      },
      removeListener: () => {
        return undefined;
      },
    };
    return result;
  });
};

beforeEach(() => {
  if (document.querySelector('body') === null) {
    document.replaceChildren(document.createElement('html'));
    document.documentElement.appendChild(document.createElement('body'));
  }

  document.body.innerHTML = '';

  for (const stale of document.querySelectorAll('#claude-code-browser-bridge-indicator')) {
    stale.remove();
  }

  attachShadow = vi.spyOn(Element.prototype, 'attachShadow');
  reducedMotion(true);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('the overlay host', () => {
  it('is attached to the document element in a closed shadow root', async () => {
    const { begin } = await load();

    begin();

    const host = document.documentElement.querySelector('#claude-code-browser-bridge-indicator');
    expect(host).not.toBeNull();
    expect(host?.shadowRoot).toBeNull();
    expect(attachShadow).toHaveBeenCalledWith({ mode: 'closed' });
  });

  it('is built without innerHTML, which AMO review flags', async () => {
    const { begin } = await load();

    begin();

    const styleElement = shadow().querySelector('style');
    expect(styleElement).not.toBeNull();
    const cursorElement = shadow().querySelector('.cursor');
    expect(cursorElement).not.toBeNull();
    const glowElement = shadow().querySelector('.glow');
    expect(glowElement).not.toBeNull();
  });

  it('covers the page without taking a click meant for it', async () => {
    const { prime } = await load();

    prime();

    const host = document.querySelector<HTMLElement>('#claude-code-browser-bridge-indicator');
    expect(host?.style.pointerEvents).toBe('none');
    expect(host?.style.position).toBe('fixed');
    expect(host?.style.zIndex).toBe('2147483647');
  });

  it('draws the cursor as an svg path, its tip at the origin', async () => {
    const { prime } = await load();

    prime();

    const svg = shadow().querySelector('.cursor > svg');
    expect(svg?.namespaceURI).toBe('http://www.w3.org/2000/svg');
    expect(svg?.getAttribute('viewBox')).toBe('-2 -2 20 22');
    const shape = svg?.firstElementChild;
    expect(shape?.namespaceURI).toBe('http://www.w3.org/2000/svg');
    expect(shape?.getAttribute('d')).toMatch(/^M0 0 L/);
  });

  it('keeps every part out of sight until a command starts', async () => {
    const { begin, prime } = await load();

    prime();
    const cursor = shadow().querySelector('.cursor');

    if (cursor === null) {
      throw new Error('the overlay has no cursor');
    }

    expect(window.getComputedStyle(cursor).opacity).toBe('0');
    begin();
    expect(window.getComputedStyle(cursor).opacity).toBe('1');
  });

  it('is built once and reused', async () => {
    const {
      begin,
      end,
      ripple,
    } = await load();

    begin();
    end();
    ripple(0, 0);

    expect(attachShadow).toHaveBeenCalledOnce();
    const elements = document.querySelectorAll('#claude-code-browser-bridge-indicator');
    expect(elements).toHaveLength(1);
  });

  it('does nothing at all before there is a document to attach to', async () => {
    vi.useFakeTimers();
    document.replaceChildren();

    const {
      begin,
      conceal,
      end,
      pointAt,
      ripple,
    } = await load();

    begin('Typing');
    end();
    await vi.advanceTimersByTimeAsync(6000);
    ripple(1, 2);
    const concealed = conceal(false);
    expect(concealed).toEqual({ indicator: 'hidden' });

    await pointAt({
      x: 1,
      y: 2,
    });

    expect(attachShadow).not.toHaveBeenCalled();
  });
});

const BOTH = ['.glow', '.cursor'];

const partsShown = (): string[] => {
  return BOTH
    .filter((selector) => {
      const found = shadow().querySelector(selector);
      return found?.classList.contains('on') === true;
    });
};

describe('prime', () => {
  it('builds the overlay without showing it', async () => {
    const { prime } = await load();

    prime();

    const shown = partsShown();
    expect(shown).toEqual([]);
  });
});

describe('begin and end', () => {
  it('shows the border and the cursor for every command, one that never points included', async () => {
    const { begin } = await load();

    begin();

    const shown = partsShown();
    expect(shown).toEqual(BOTH);
    const cursor = shadow().querySelector<HTMLElement>('.cursor');
    const centre = `translate(${String(window.innerWidth / 2)}px, ${String(window.innerHeight / 2)}px)`;
    expect(cursor?.style.transform).toBe(centre);
  });

  it('says who is acting and on what, without telling a screen reader about it on every page', async () => {
    const { begin } = await load();

    begin('Typing');
    begin();

    const title = shadow().querySelector('.tag > strong');
    expect(title?.textContent).toBe('Claude Code is working here');
    const step = shadow().querySelector('.tag > span');
    expect(step?.textContent).toBe('Typing');
    const host = document.querySelector('#claude-code-browser-bridge-indicator');
    expect(host?.getAttribute('aria-hidden')).toBe('true');
  });

  it('outlasts a command too quick to be painted, then goes away', async () => {
    vi.useFakeTimers();
    const { begin, end } = await load();

    begin();
    end();
    await vi.advanceTimersByTimeAsync(5000);
    const shown = partsShown();
    expect(shown).toEqual(BOTH);

    await vi.advanceTimersByTimeAsync(1000);
    const later = partsShown();
    expect(later).toEqual([]);
  });

  it('counts from the last command to end, not the first', async () => {
    vi.useFakeTimers();
    const { begin, end } = await load();

    begin();
    end();
    await vi.advanceTimersByTimeAsync(5000);
    end();
    await vi.advanceTimersByTimeAsync(5000);
    const shown = partsShown();
    expect(shown).toEqual(BOTH);

    await vi.advanceTimersByTimeAsync(1000);
    const later = partsShown();
    expect(later).toEqual([]);
  });

  it('stays up through a command that starts while the last one is fading', async () => {
    vi.useFakeTimers();
    const { begin, end } = await load();

    begin();
    end();
    await vi.advanceTimersByTimeAsync(5000);
    begin();
    await vi.advanceTimersByTimeAsync(9000);

    const shown = partsShown();
    expect(shown).toEqual(BOTH);
  });
});

describe('pointAt', () => {
  const somewhere = {
    x: 60,
    y: 40,
  };

  it('puts the tip of the cursor on the point', async () => {
    const { pointAt } = await load();

    await pointAt(somewhere);

    const cursor = shadow().querySelector<HTMLElement>('.cursor');
    expect(cursor?.classList.contains('on')).toBe(true);
    expect(cursor?.style.transform).toBe('translate(60px, 40px)');
  });

  it('returns at once when the user asked for reduced motion', async () => {
    vi.useFakeTimers();
    const { pointAt } = await load();

    const pointAtResult = pointAt(somewhere);
    await expect(pointAtResult).resolves.toBeUndefined();
  });

  it('returns at once in a hidden tab, where nobody sees the travel', async () => {
    vi.useFakeTimers();
    reducedMotion(false);
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    const { pointAt } = await load();

    const pointAtResult = pointAt(somewhere);
    await expect(pointAtResult).resolves.toBeUndefined();
  });

  it('waits for the travel to finish so the user sees where it went', async () => {
    vi.useFakeTimers();
    reducedMotion(false);
    const { pointAt } = await load();
    let arrived = false;

    const pending = (async (): Promise<void> => {
      await pointAt(somewhere);
      arrived = true;
    })();

    await vi.advanceTimersByTimeAsync(200);
    expect(arrived).toBe(false);
    await vi.advanceTimersByTimeAsync(40);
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
    expect(dot?.style.left).toBe('60px');
    expect(dot?.style.top).toBe('40px');

    await vi.advanceTimersByTimeAsync(500);
    const rippleElement = shadow().querySelector('.ripple');
    expect(rippleElement).toBeNull();
  });
});

describe('conceal', () => {
  it('hides the whole overlay for a screenshot, then shows it again', async () => {
    const { conceal } = await load();

    const hidden = conceal(false);
    expect(hidden).toEqual({ indicator: 'hidden' });
    const host = document.querySelector<HTMLElement>('#claude-code-browser-bridge-indicator');
    expect(host?.style.visibility).toBe('hidden');

    const visible = conceal(true);
    expect(visible).toEqual({ indicator: 'visible' });
    expect(host?.style.visibility).toBe('visible');
  });
});
