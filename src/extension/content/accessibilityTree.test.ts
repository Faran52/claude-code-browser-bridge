import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';

import {
  beforeEach,
  describe,
  expect,
  it,
} from 'vitest';

import { CommandFailure } from '@shared';

import {
  isVisible,
  nameOf,
  resetRefs,
  resolveRef,
  roleOf,
  snapshot,
} from './accessibilityTree';

const render = (html: string): void => {
  document.body.innerHTML = html;
};

/** happy-dom gives every element a zero rect, so visibility has to be judged another way here. */
const givePhysicalSize = (): void => {
  Element.prototype.getBoundingClientRect = function rect(this: Element): DOMRect {
    const style = this.ownerDocument.defaultView?.getComputedStyle(this);
    const hidden = style?.display === 'none' || style?.visibility === 'hidden';
    const box = hidden ? 0 : 20;
    return { bottom: box, height: box, left: 0, right: box, top: 0, width: box, x: 0, y: 0,
      toJSON: () => {
        return {};
      } };
  };
};

beforeEach(() => {
  resetRefs();
  givePhysicalSize();
});

describe('roleOf', () => {
  it('prefers an explicit role over the implicit one', () => {
    render('<button role="tab">Tab</button>');
    expect(roleOf(document.querySelector('button')!)).toBe('tab');
  });

  it('maps input types to their aria roles', () => {
    render('<input type="checkbox"><input type="search"><input type="range"><input>');
    const [checkbox, search, range, bare] = [...document.querySelectorAll('input')];
    expect(roleOf(checkbox!)).toBe('checkbox');
    expect(roleOf(search!)).toBe('searchbox');
    expect(roleOf(range!)).toBe('slider');
    expect(roleOf(bare!)).toBe('textbox');
  });

  it('falls back to textbox for an input type it does not know', () => {
    render('<input type="color"><input type="datetime-local">');
    const [colour, when] = [...document.querySelectorAll('input')];
    expect(roleOf(colour!)).toBe('textbox');
    expect(roleOf(when!)).toBe('textbox');
  });

  it('only calls an anchor a link when it can actually go somewhere', () => {
    render('<a href="/x">go</a><a>inert</a>');
    const [linked, inert] = [...document.querySelectorAll('a')];
    expect(roleOf(linked!)).toBe('link');
    expect(roleOf(inert!)).toBe('generic');
  });
});

describe('nameOf', () => {
  it('follows the precedence order', () => {
    render(`
      <button aria-label="from-aria" title="from-title">from-text</button>
      <span id="lbl">from-labelledby</span><input aria-labelledby="lbl">
      <label for="f">from-label</label><input id="f">
      <img alt="from-alt">
      <button>from-text</button>
    `);
    const name = (selector: string): string => {
      return nameOf(document.querySelector(selector)!);
    };
    expect(name('button[aria-label]')).toBe('from-aria');
    expect(name('input[aria-labelledby]')).toBe('from-labelledby');
    expect(name('#f')).toBe('from-label');
    expect(name('img')).toBe('from-alt');
    expect(name('button:last-of-type')).toBe('from-text');
  });

  /**
   * The test above gives every element exactly one naming mechanism, so it pins the fallbacks but
   * says nothing about precedence. These put two mechanisms on the *same* node.
   */
  describe('when two mechanisms compete on one node', () => {
    const name = (selector: string): string => {
      return nameOf(document.querySelector(selector)!);
    };

    it('prefers aria-label over aria-labelledby', () => {
      render('<span id="lbl">from-labelledby</span><input id="f" aria-label="from-aria" aria-labelledby="lbl">');
      expect(name('#f')).toBe('from-aria');
    });

    it('prefers aria-labelledby over an associated label element', () => {
      render(`<span id="lbl">from-labelledby</span>
        <label for="f">from-label</label><input id="f" aria-labelledby="lbl">`);
      expect(name('#f')).toBe('from-labelledby');
    });

    it('prefers a label element over placeholder, title and value', () => {
      render('<label for="f">from-label</label><input id="f" placeholder="from-placeholder" title="t" value="v">');
      expect(name('#f')).toBe('from-label');
    });

    it('prefers alt over title', () => {
      render('<img id="i" alt="from-alt" title="from-title">');
      expect(name('#i')).toBe('from-alt');
    });

    it('prefers title over placeholder, and placeholder over value', () => {
      render(`<input id="a" title="from-title" placeholder="p" value="v">
        <input id="b" placeholder="from-placeholder" value="v">`);
      expect(name('#a')).toBe('from-title');
      expect(name('#b')).toBe('from-placeholder');
    });

    it('prefers any attribute name over the element text', () => {
      render('<button id="b" title="from-title">from-text</button>');
      expect(name('#b')).toBe('from-title');
    });

    it('skips a whitespace-only aria-label rather than naming the node blank', () => {
      render('<button id="b" aria-label="   ">from-text</button>');
      expect(name('#b')).toBe('from-text');
    });

    it('skips aria-labelledby when none of its ids resolve to text', () => {
      render('<span id="empty">   </span><input id="f" aria-labelledby="empty missing" title="from-title">');
      expect(name('#f')).toBe('from-title');
    });

    it('joins several aria-labelledby targets in the order given', () => {
      render('<span id="one">Billing</span><span id="two">address</span><input id="f" aria-labelledby="one two">');
      expect(name('#f')).toBe('Billing address');
    });

    it('ignores an empty label element and falls through', () => {
      render('<label for="f"> </label><input id="f" title="from-title">');
      expect(name('#f')).toBe('from-title');
    });

    it('escapes an id that would otherwise break the label selector', () => {
      render(String.raw`<label for="a.b">from-label</label><input id="a.b">`);
      expect(name('[id="a.b"]')).toBe('from-label');
    });

    /**
     * GAP, pinned as it stands: a wrapping `<label>` is the second most common way to label a
     * field and `nameOf` does not implement it — only `label[for=id]`. The input below has no
     * accessible name at all, so a snapshot shows a nameless textbox and the model has to guess.
     * Fixing it means walking `element.closest('label')` in `nameOf`.
     */
    it('names a field from a wrapping label element', () => {
      render('<label>Email <input id="f"></label>');
      expect(name('#f')).toBe('Email');
    });

    it('prefers an explicit label[for] over a wrapping one', () => {
      render('<label for="f">Explicit</label><label>Wrapping <input id="f"></label>');
      expect(name('#f')).toBe('Explicit');
    });
  });

  it('collapses whitespace and truncates long text', () => {
    render(`<button>  a\n\n  b  </button><button>${'x'.repeat(200)}</button>`);
    const [short, long] = [...document.querySelectorAll('button')];
    expect(nameOf(short!)).toBe('a b');
    expect(nameOf(long!)).toHaveLength(120);
    expect(nameOf(long!).endsWith('...')).toBe(true);
  });
});

describe('snapshot', () => {
  it('emits roles, names and refs, and marks disabled', () => {
    render('<main><h1>Sign in</h1><input aria-label="Email"><button disabled>Continue</button></main>');
    const tree = snapshot(document);
    expect(tree).toContain('- heading "Sign in" level=1 [ref=');
    expect(tree).toContain('- textbox "Email" [ref=');
    expect(tree).toMatch(/- button "Continue" \[ref=e\d+] disabled/);
  });

  it('skips hidden subtrees', () => {
    render('<div style="display:none"><button>hidden</button></div><button>shown</button>');
    const tree = snapshot(document);
    expect(tree).toContain('shown');
    expect(tree).not.toContain('hidden');
  });

  it('never reports its own overlay', () => {
    render('<div id="claude-firefox-indicator"><button>overlay</button></div><button>real</button>');
    expect(snapshot(document)).not.toContain('overlay');
  });

  it('reuses the same ref for an unchanged node', () => {
    render('<button>Go</button>');
    const first = /\[ref=(e\d+)]/.exec(snapshot(document))?.[1];
    const second = /\[ref=(e\d+)]/.exec(snapshot(document))?.[1];
    expect(first).toBeDefined();
    expect(second).toBe(first);
  });

  it('respects maxDepth', () => {
    render('<div><div><div><button>deep</button></div></div></div>');
    expect(snapshot(document, 1)).not.toContain('deep');
    expect(snapshot(document, 10)).toContain('deep');
  });

  it('reports an empty document when there is no body at all', () => {
    // `snapshot` reads only `body` and `title`, and a document mid-parse has neither.
    expect(snapshot({ body: null, title: '' } as unknown as Document)).toBe('- document (empty)');
  });

  it('titles the document line', () => {
    document.title = '  Sign   in  ';
    render('<button>Go</button>');
    expect(snapshot(document).split('\n')[0]).toBe('- document "Sign in"');
  });

  it('drops a node hidden from assistive technology by aria-hidden', () => {
    render('<button aria-hidden="true">screenreader-hidden</button><button>real</button>');
    const tree = snapshot(document);
    expect(tree).not.toContain('screenreader-hidden');
    expect(tree).toContain('real');
  });

  it('drops a fully transparent node', () => {
    render('<div style="opacity:0"><button>ghost</button></div><button>real</button>');
    expect(snapshot(document)).not.toContain('ghost');
  });

  it('reports a focusable generic node, and skips one taken out of the tab order', () => {
    render('<div id="focusable" tabindex="0"></div><div id="skipped" tabindex="-1"></div>');
    const lines = snapshot(document).split('\n');
    expect(lines).toHaveLength(2);
    expect(lines[1]).toMatch(/^ {2}- generic \[ref=e\d+]$/);
  });

  it('reports a generic node wired to a click handler', () => {
    render('<div onclick="void 0"></div>');
    expect(snapshot(document)).toMatch(/- generic \[ref=e\d+]/);
  });

  it('never emits script, style or template contents', () => {
    render('<style>.a{}</style><script>var secret = 1;</script><template><button>tpl</button></template>');
    const tree = snapshot(document);
    expect(tree).not.toContain('secret');
    expect(tree).not.toContain('tpl');
  });

  it('marks aria-disabled the same as the disabled attribute', () => {
    render('<button aria-disabled="true">Continue</button>');
    expect(snapshot(document)).toMatch(/- button "Continue" \[ref=e\d+] disabled/);
  });

  it('drops a container name once its children are listed in their own right', () => {
    render('<main><button>One</button><button>Two</button></main>');
    const lines = snapshot(document).split('\n');
    expect(lines[1]).toMatch(/^ {2}- main \[ref=e\d+]$/);
  });

  it('keeps the name of an interactive element that has children', () => {
    render('<button><span>Save</span></button>');
    expect(snapshot(document)).toContain('- button "Save" [ref=');
  });
});

/** V8 clears a WeakRef only after a full collection, so the sweep is unreachable without one. */
const collectGarbage = async (): Promise<void> => {
  setFlagsFromString('--expose-gc');
  const gc = runInNewContext('gc') as () => void;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    gc();
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });
  }
};

describe('ref identity', () => {
  const refsIn = (tree: string): string[] => {
    return [...tree.matchAll(/\[ref=(e\d+)]/g)].map((match) => {
      return match[1]!;
    });
  };

  it('never hands a ref that was already used for a different node', () => {
    // The counter deliberately does not restart: a reused id would silently resolve to a node the
    // model never saw, which is the exact failure refs exist to prevent.
    render('<button>First</button>');
    const first = refsIn(snapshot(document));
    resetRefs();

    render('<a href="/second">Second</a>');
    const second = refsIn(snapshot(document));

    expect(first).toHaveLength(1);
    expect(second).toHaveLength(1);
    expect(second[0]).not.toBe(first[0]);
  });

  it('sweeps out refs whose node has been garbage collected', async () => {
    // Refs are held in a WeakRef/WeakMap pair so an SPA churning nodes cannot leak. The sweep at
    // the top of `snapshot` is the only thing that reaps the map keys themselves, and it has to
    // cope with a `deref()` that now returns undefined rather than reading through it.
    render('<button>Doomed</button>');
    const ref = refsIn(snapshot(document))[0]!;
    render('');
    await collectGarbage();

    expect(() => {
      return snapshot(document);
    }).not.toThrow();
    expect(() => {
      return resolveRef(ref);
    }).toThrow(CommandFailure);
  });

  it('mints a new ref for the same node after a reset, and retires the old one', () => {
    render('<button>Go</button>');
    const before = refsIn(snapshot(document))[0]!;
    resetRefs();
    const after = refsIn(snapshot(document))[0]!;

    expect(after).not.toBe(before);
    expect(resolveRef(after)).toBe(document.querySelector('button'));
    expect(() => {
      return resolveRef(before);
    }).toThrow(CommandFailure);
  });
});

describe('isVisible', () => {
  it('calls a zero-sized element invisible', () => {
    render('<div id="d" style="display:none"></div>');
    expect(isVisible(document.querySelector('#d')!)).toBe(false);
  });

  it('calls a laid-out element visible', () => {
    render('<div id="d"></div>');
    expect(isVisible(document.querySelector('#d')!)).toBe(true);
  });

  it('calls an aria-hidden element invisible even when it is laid out', () => {
    render('<div id="d" aria-hidden="true"></div>');
    expect(isVisible(document.querySelector('#d')!)).toBe(false);
  });

  it('counts a sliver with height but no width as visible', () => {
    // A collapsed-width element is still on screen; only a box with neither dimension is not.
    render('<div id="d"></div>');
    const element = document.querySelector('#d')!;
    element.getBoundingClientRect = (): DOMRect => {
      return { bottom: 30, height: 30, left: 0, right: 0, top: 0, width: 0, x: 0, y: 0,
        toJSON: () => {
          return {};
        } };
    };

    expect(isVisible(element)).toBe(true);
  });
});

describe('resolveRef', () => {
  it('returns the element a ref was minted for', () => {
    render('<button>Go</button>');
    const ref = /\[ref=(e\d+)]/.exec(snapshot(document))![1]!;
    expect(resolveRef(ref)).toBe(document.querySelector('button'));
  });

  it('reports STALE_REF once the node leaves the document', () => {
    render('<button>Go</button>');
    const ref = /\[ref=(e\d+)]/.exec(snapshot(document))![1]!;
    document.querySelector('button')!.remove();

    expect(() => {
      return resolveRef(ref);
    }).toThrow(CommandFailure);
    try {
      resolveRef(ref);
    }
    catch (error) {
      expect((error as CommandFailure).code).toBe('STALE_REF');
    }
  });

  it('reports STALE_REF for a ref that never existed', () => {
    expect(() => {
      return resolveRef('e999');
    }).toThrow(/no longer exists/);
  });
});
