import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';

import {
  beforeEach,
  describe,
  expect,
  it,
} from 'vitest';

import { CommandFailure } from '@lib/protocol';

import { present } from '@mocks/present';

import {
  isInteractive,
  isSensitive,
  isVisible,
  nameOf,
  readPage,
  refFor,
  resetRefs,
  resolveRef,
  roleOf,
} from './accessibilityTree';

const render = (html: string): void => {
  document.body.innerHTML = html;
};

const givePhysicalSize = (): void => {
  Element.prototype.getBoundingClientRect = function rect(this: Element): DOMRect {
    const style = this.ownerDocument.defaultView?.getComputedStyle(this);
    const hidden = style?.display === 'none' || style?.visibility === 'hidden';
    const box = hidden ? 0 : 20;
    return {
      bottom: box,
      height: box,
      left: 0,
      right: box,
      top: 0,
      width: box,
      x: 0,
      y: 0,
      toJSON: () => {
        return {};
      },
    };
  };
};

beforeEach(() => {
  resetRefs();
  givePhysicalSize();
  document.title = 'Test';
});

describe('roleOf', () => {
  it('prefers an explicit role over the implicit one', () => {
    render('<div role="alert">!</div>');
    expect(roleOf(present(document.querySelector('div')))).toBe('alert');
  });

  it('maps input types the way Chrome does', () => {
    render('<input type="checkbox"><input type="file"><input type="submit"><input type="email">');
    const [checkbox, file, submit, email] = [...document.querySelectorAll('input')];

    expect(roleOf(present(checkbox))).toBe('checkbox');
    expect(roleOf(present(file))).toBe('button');
    expect(roleOf(present(submit))).toBe('button');
    expect(roleOf(present(email))).toBe('textbox');
  });

  it('falls back to generic for an unremarkable element', () => {
    render('<span>hi</span>');
    expect(roleOf(present(document.querySelector('span')))).toBe('generic');
  });
});

describe('isSensitive', () => {
  it('catches password and hidden fields', () => {
    render('<input type="password"><input type="hidden"><input type="text">');
    const [password, hidden, text] = [...document.querySelectorAll('input')];

    expect(isSensitive(present(password))).toBe(true);
    expect(isSensitive(present(hidden))).toBe(true);
    expect(isSensitive(present(text))).toBe(false);
  });

  it('catches the autocomplete hints that name a secret', () => {
    for (const hint of ['current-password', 'new-password', 'one-time-code', 'cc-number', 'cc-csc', 'cc-exp-year']) {
      render(`<input autocomplete="${hint}">`);
      expect(isSensitive(present(document.querySelector('input')))).toBe(true);
    }
  });

  it('leaves ordinary autocomplete hints alone', () => {
    render('<input autocomplete="email">');
    expect(isSensitive(present(document.querySelector('input')))).toBe(false);
  });
});

describe('nameOf', () => {
  it('reads aria-label before anything else', () => {
    render('<button aria-label="Close" title="Nope">x</button>');
    expect(nameOf(present(document.querySelector('button')))).toBe('Close');
  });

  it('falls through placeholder, title and alt in order', () => {
    render('<input placeholder="Search"><img title="A title"><img alt="Alt text">');
    expect(nameOf(present(document.querySelector('input')))).toBe('Search');
    expect(nameOf(present(document.querySelectorAll('img')[0]))).toBe('A title');
    expect(nameOf(present(document.querySelectorAll('img')[1]))).toBe('Alt text');
  });

  it('uses an associated label', () => {
    render('<label for="e">Email address</label><input id="e">');
    expect(nameOf(present(document.querySelector('input')))).toBe('Email address');
  });

  it('prefers the label over the example sitting in the placeholder', () => {
    render('<label for="e">Email address</label><input id="e" placeholder="you@example.com">');
    expect(nameOf(present(document.querySelector('input')))).toBe('Email address');
  });

  it('takes only direct text, not every descendant', () => {
    render('<div>outer<span>inner</span></div>');
    expect(nameOf(present(document.querySelector('div')))).toBe('outer');
  });

  it('ignores stray text shorter than three characters', () => {
    render('<div>ab</div>');
    expect(nameOf(present(document.querySelector('div')))).toBe('');
  });

  it('names a submit button by its value', () => {
    render('<input type="submit" value="Send it">');
    expect(nameOf(present(document.querySelector('input')))).toBe('Send it');
  });

  it('names a text input by its value when it is short', () => {
    render('<input>');
    const input = present(document.querySelector('input'));
    input.value = 'typed so far';
    expect(nameOf(input)).toBe('typed so far');
  });

  it('does not name a text input by a very long value', () => {
    render('<input>');
    const input = present(document.querySelector('input'));
    input.value = 'x'.repeat(60);
    expect(nameOf(input)).toBe('');
  });

  it('redacts the value of a password field', () => {
    render('<input type="password">');
    const input = present(document.querySelector('input'));
    input.value = 'hunter2';

    expect(nameOf(input)).toBe('[value redacted]');
    expect(nameOf(input)).not.toContain('hunter2');
  });

  it('says nothing at all about an empty password field', () => {
    render('<input type="password">');
    expect(nameOf(present(document.querySelector('input')))).toBe('');
  });

  it('redacts a card number field named only by autocomplete', () => {
    render('<input autocomplete="cc-number">');
    const input = present(document.querySelector('input'));
    input.value = '4111111111111111';
    expect(nameOf(input)).toBe('[value redacted]');
  });

  it('redacts a sensitive textarea', () => {
    render('<textarea autocomplete="one-time-code"></textarea>');
    const area = present(document.querySelector('textarea'));
    area.value = '123456';

    expect(nameOf(area)).toBe('[value redacted]');
    area.value = '';
    expect(nameOf(area)).toBe('');
  });

  it('names a select by its selected option', () => {
    render('<select><option value="a">Apple</option><option value="b" selected>Banana</option></select>');
    expect(nameOf(present(document.querySelector('select')))).toBe('Banana');
  });

  it('redacts a sensitive select with no other name', () => {
    render('<select autocomplete="cc-exp-month"><option selected>07</option></select>');
    expect(nameOf(present(document.querySelector('select')))).toBe('[value redacted]');
  });

  it('prefers a label over redaction for a sensitive select', () => {
    render('<label for="m">Expiry</label>'
      + '<select id="m" autocomplete="cc-exp-month"><option selected>07</option></select>');
    expect(nameOf(present(document.querySelector('select')))).toBe('Expiry');
  });

  it('names a heading by its whole subtree, capped', () => {
    render(`<h1>Head <em>line</em></h1><h2>${'y'.repeat(200)}</h2>`);
    expect(nameOf(present(document.querySelector('h1')))).toBe('Head line');
    expect(nameOf(present(document.querySelector('h2')))).toHaveLength(100);
  });

  it('leaves an unlabelled image nameless', () => {
    render('<img src="x.png">');
    expect(nameOf(present(document.querySelector('img')))).toBe('');
  });
});

describe('isInteractive', () => {
  it('recognises tags, roles, handlers, tabindex and contenteditable', () => {
    render(`<a href="#">a</a><button>b</button><details></details><summary>s</summary>
      <div onclick="x">c</div><div tabindex="-1">t</div><div role="link">r</div>
      <div contenteditable="true">e</div><p>plain</p>`);

    const selectors = ['a', 'button', 'details', 'summary', '[onclick]', '[tabindex]', '[role]', '[contenteditable]'];
    for (const selector of selectors) {
      expect(isInteractive(present(document.querySelector(selector)))).toBe(true);
    }
    expect(isInteractive(present(document.querySelector('p')))).toBe(false);
  });
});

describe('isVisible', () => {
  it('rejects display:none, visibility:hidden and opacity:0', () => {
    render('<div style="display:none">a</div><div style="visibility:hidden">b</div>'
      + '<div style="opacity:0">c</div><div>d</div>');
    const [none, hidden, transparent, shown] = [...document.querySelectorAll('div')];

    expect(isVisible(present(none))).toBe(false);
    expect(isVisible(present(hidden))).toBe(false);
    expect(isVisible(present(transparent))).toBe(false);
    expect(isVisible(present(shown))).toBe(true);
  });
});

describe('readPage', () => {
  it('renders role, name and ref in Chrome\'s shape', () => {
    render('<button>Save</button>');
    expect(readPage(document).pageContent).toContain('button "Save" [ref_1]');
  });

  it('appends href, type and placeholder', () => {
    render('<a href="/x">go</a><input type="email" placeholder="you@example.com">');
    const { pageContent } = readPage(document);

    expect(pageContent).toContain('href="/x"');
    expect(pageContent).toContain('type="email"');
    expect(pageContent).toContain('placeholder="you@example.com"');
  });

  it('marks a disabled control', () => {
    render('<button disabled>Save</button><button aria-disabled="true">Other</button>');
    const lines = readPage(document).pageContent.split('\n');

    expect(lines.every((line) => {
      return line.endsWith('disabled');
    })).toBe(true);
  });

  it('indents by one space per kept level', () => {
    render('<nav><a href="#">link</a></nav>');
    const lines = readPage(document).pageContent.split('\n');

    expect(lines[0]).toMatch(/^navigation/);
    expect(lines[1]).toMatch(/^ link/);
  });

  it('counts depth in kept nodes, not DOM nesting', () => {
    render('<div><div><div><div><div><div><button>Deep</button></div></div></div></div></div></div>');
    expect(readPage(document, { depth: 2 }).pageContent).toContain('Deep');
  });

  it('stops at the depth it was given', () => {
    render('<nav><section><article><button>Deep</button></article></section></nav>');
    expect(readPage(document, { depth: 1 }).pageContent).not.toContain('Deep');
  });

  it('expands the options of a select inline', () => {
    render('<select><option value="a">Apple</option><option value="b" selected>Banana</option></select>');
    const { pageContent } = readPage(document);

    expect(pageContent).toContain(' option "Apple" value="a"');
    expect(pageContent).toContain(' option "Banana" (selected) value="b"');
  });

  it('omits the value when it matches the label', () => {
    render('<select><option value="Apple">Apple</option></select>');
    expect(readPage(document).pageContent).not.toContain('value="Apple"');
  });

  it('never lists the options of a sensitive select', () => {
    render('<select autocomplete="cc-exp-year"><option selected>2031</option></select>');
    const { pageContent } = readPage(document);

    expect(pageContent).toContain('[value redacted]');
    expect(pageContent).not.toContain('2031');
  });

  it('includes invisible elements by default', () => {
    render('<div style="display:none"><button>Hidden</button></div>');
    expect(readPage(document).pageContent).toContain('Hidden');
  });

  it('drops invisible and aria-hidden elements when filtering', () => {
    render('<button style="display:none">Gone</button><button aria-hidden="true">Also</button><button>Here</button>');
    const { pageContent } = readPage(document, { filter: 'interactive' });

    expect(pageContent).toContain('Here');
    expect(pageContent).not.toContain('Gone');
    expect(pageContent).not.toContain('Also');
  });

  it('keeps only interactive elements when asked', () => {
    render('<h1>A heading</h1><button>Press</button>');
    const { pageContent } = readPage(document, { filter: 'interactive' });

    expect(pageContent).toContain('Press');
    expect(pageContent).not.toContain('A heading');
  });

  it('drops elements outside the viewport when filtering', () => {
    render('<button>Below</button>');
    present(document.querySelector('button')).getBoundingClientRect = () => {
      return {
        bottom: 9000,
        height: 20,
        left: 0,
        right: 20,
        toJSON: () => {
          return {};
        },
        top: 8980,
        width: 20,
        x: 0,
        y: 8980,
      };
    };

    expect(readPage(document, { filter: 'interactive' }).pageContent).not.toContain('Below');
  });

  it('reads one subtree when given a ref, wherever it sits', () => {
    render('<main><section id="s"><button>Inside</button></section><button>Outside</button></main>');
    const first = readPage(document).pageContent;
    const ref = /region \[(ref_\d+)\]/.exec(first)?.[1] ?? '';

    const focused = readPage(document, { refId: ref }).pageContent;
    expect(focused).toContain('Inside');
    expect(focused).not.toContain('Outside');
  });

  it('reports the viewport it measured', () => {
    render('<p>hello there</p>');
    expect(readPage(document).viewport).toEqual({
      height: window.innerHeight,
      width: window.innerWidth,
    });
  });

  it('truncates at a line boundary with the full size named', () => {
    render('<button>A button</button>'.repeat(50));
    const { pageContent } = readPage(document, { maxChars: 200 });

    expect(pageContent).toContain('[output truncated at 200 of');
    expect(pageContent).toContain('use ref_id or a smaller depth to focus');
  });

  it('advises differently when the read was already focused', () => {
    render('<main>' + '<button>A button</button>'.repeat(50) + '</main>');
    const ref = /main \[(ref_\d+)\]/.exec(readPage(document).pageContent)?.[1] ?? '';
    const { pageContent } = readPage(document, {
      maxChars: 200,
      refId: ref,
    });

    expect(pageContent).toContain('focus on a more specific child element');
  });

  it('truncates without a line boundary to cut on', () => {
    render(`<button>${'x'.repeat(400)}</button>`);
    expect(readPage(document, { maxChars: 50 }).pageContent).toContain('[output truncated at 50 of');
  });

  it('caps the number of elements it will report', () => {
    const many = document.createElement('div');
    for (let i = 0; i < 10_050; i += 1) {
      const child = document.createElement('span');
      child.textContent = `item ${String(i)}`;
      many.append(child);
    }
    document.body.replaceChildren(many);

    const { pageContent } = readPage(document, { maxChars: 5_000_000 });
    expect(pageContent).toContain('[truncated at 10000 elements');
  });

  it('returns nothing for a document with no body', () => {
    const empty = document.implementation.createHTMLDocument('');
    empty.documentElement.replaceChildren();
    expect(readPage(empty).pageContent).toBe('');
  });
});

describe('refs', () => {
  it('gives the same element the same ref twice', () => {
    render('<button>Save</button>');
    const first = readPage(document).pageContent;
    const second = readPage(document).pageContent;

    expect(first).toBe(second);
  });

  it('resolves a ref back to its element', () => {
    render('<button>Save</button>');
    const ref = present(present(/\[(ref_\d+)\]/.exec(readPage(document).pageContent))[1]);
    expect(resolveRef(ref)).toBe(document.querySelector('button'));
  });

  it('refuses a ref whose element has gone, in Chrome\'s words', () => {
    render('<button>Save</button>');
    const ref = present(present(/\[(ref_\d+)\]/.exec(readPage(document).pageContent))[1]);
    render('<p>replaced</p>');

    expect(() => {
      return resolveRef(ref);
    }).toThrow(CommandFailure);
    expect(() => {
      return resolveRef(ref);
    }).toThrow('may have been removed from the page');
  });

  it('refuses a ref that never existed', () => {
    expect(() => {
      return resolveRef('ref_9999');
    }).toThrow(CommandFailure);
  });

  it('never reuses a number after a reset', () => {
    render('<button>One</button>');
    const first = present(present(/\[ref_(\d+)\]/.exec(readPage(document).pageContent))[1]);
    resetRefs();
    render('<button>Two</button>');
    const second = present(present(/\[ref_(\d+)\]/.exec(readPage(document).pageContent))[1]);

    expect(Number(second)).toBeGreaterThan(Number(first));
  });
});

describe('what the tree refuses to read', () => {
  it('never reports a script or a style element', () => {
    render('<script>const secret = 1;</script><style>.a{}</style><button>Real</button>');
    const { pageContent } = readPage(document);

    expect(pageContent).toContain('Real');
    expect(pageContent).not.toContain('secret');
    expect(pageContent).not.toContain('.a{}');
  });
});

const collectGarbage = async (): Promise<void> => {
  setFlagsFromString('--expose-gc');

  // `--expose-gc` either installs the collector on the new context or it does not, which is the whole of what can
  // come back here; the check below is that the flag actually took.
  const collect = runInNewContext('gc') as (() => void)
    | undefined;

  if (collect === undefined) {
    throw new Error('--expose-gc did not hand back a collector');
  }
  for (let attempt = 0; attempt < 5; attempt += 1) {
    collect();
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });
  }
};

describe('the ref table', () => {
  it('sweeps out refs whose node has been garbage collected', async () => {
    render('<button>Doomed</button>');
    const ref = present(present(/\[(ref_\d+)]/.exec(readPage(document).pageContent))[1]);
    render('');
    await collectGarbage();

    expect(() => {
      return readPage(document);
    }).not.toThrow();
    expect(() => {
      return resolveRef(ref);
    }).toThrow(CommandFailure);
  });
});

describe('what earns a line of its own', () => {
  it('leaves out an image nobody named', () => {
    render('<img src="cat.png"><li>An item</li>');
    const { pageContent } = readPage(document);

    expect(pageContent).toContain('listitem');
    expect(pageContent).not.toContain('image');
  });

  it('lists an option with no label at all', () => {
    render('<select><option value="a"></option></select>');
    const line = readPage(document).pageContent.split('\n').find((entry) => {
      return entry.includes('option');
    });

    expect(line).toBe(' option (selected) value="a"');
  });

  it('emits the element a focused read was pointed at, even one it would otherwise skip', () => {
    render('<div id="wrapper"><button>Inside</button></div>');
    const wrapper = present(document.querySelector('#wrapper'));
    expect(readPage(document).pageContent).not.toContain('generic');

    const ref = refFor(wrapper);
    const focused = readPage(document, { refId: ref }).pageContent;

    expect(focused.split('\n')[0]).toBe(`generic [${ref}]`);
    expect(focused).toContain('Inside');
  });
});

describe('a select the model has changed', () => {
  it('is named by the option that is selected now, not the one the markup shipped with', () => {
    render('<select><option value="a" selected>Apple</option><option value="b">Banana</option></select>');
    const select = present(document.querySelector('select'));
    present(select.options[1]).selected = true;

    expect(nameOf(select)).toBe('Banana');
    expect(readPage(document).pageContent).toContain('combobox "Banana"');
  });
});
