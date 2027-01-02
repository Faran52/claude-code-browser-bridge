import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';

import {
  beforeEach,
  describe,
  expect,
  it,
  vi,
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

const pick = (selector: string): Element => {
  const found = document.querySelector(selector);
  return present(found);
};

const place = (selector: string, box: DOMRect): void => {
  const element = pick(selector);

  element.getBoundingClientRect = () => {
    return box;
  };
};

const linesOf = (html: string): string[] => {
  render(html);
  const { pageContent } = readPage(document);
  return pageContent
    .replace(/ref_\d+/g, 'ref')
    .split('\n');
};

const nameIn = (html: string, selector: string): string => {
  render(html);
  const subject = pick(selector);
  return nameOf(subject);
};

const givePhysicalSize = (): void => {
  Element.prototype.getBoundingClientRect = function rect(this: Element): DOMRect {
    const style = this.ownerDocument.defaultView?.getComputedStyle(this);
    const box = style?.display === 'none' ? 0 : 20;
    const rect: DOMRect = {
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
    return rect;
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
    const divElement = document.querySelector('div');
    const divElementRole = roleOf(present(divElement));
    expect(divElementRole).toBe('alert');
  });

  it('maps input types the way Chrome does', () => {
    render('<input type="checkbox"><input type="file"><input type="submit"><input type="email">');
    const [
      checkbox,
      file,
      submit,
      email,
    ] = [...document.querySelectorAll('input')];

    const valueRole = roleOf(present(checkbox));
    expect(valueRole).toBe('checkbox');
    const nextValueRole = roleOf(present(file));
    expect(nextValueRole).toBe('button');
    const laterValueRole = roleOf(present(submit));
    expect(laterValueRole).toBe('button');
    const lastValueRole = roleOf(present(email));
    expect(lastValueRole).toBe('textbox');
  });

  it.each([
    ['<a href="#">x</a>', 'link'],
    ['<article></article>', 'article'],
    ['<aside></aside>', 'complementary'],
    ['<button></button>', 'button'],
    ['<footer></footer>', 'contentinfo'],
    ['<form></form>', 'form'],
    ['<h1></h1>', 'heading'],
    ['<h2></h2>', 'heading'],
    ['<h3></h3>', 'heading'],
    ['<h4></h4>', 'heading'],
    ['<h5></h5>', 'heading'],
    ['<h6></h6>', 'heading'],
    ['<header></header>', 'banner'],
    ['<img alt="Cat">', 'image'],
    ['<label></label>', 'label'],
    ['<li></li>', 'listitem'],
    ['<main></main>', 'main'],
    ['<nav></nav>', 'navigation'],
    ['<ol></ol>', 'list'],
    ['<section></section>', 'region'],
    ['<select></select>', 'combobox'],
    ['<table></table>', 'table'],
    ['<textarea></textarea>', 'textbox'],
    ['<ul></ul>', 'list'],
    ['<input>', 'textbox'],
    ['<input type="BUTTON">', 'button'],
    ['<input type="radio">', 'radio'],
    ['<div role=" tab ">', 'tab'],
    ['<button role=" "></button>', 'button'],
  ])('lists %s as %s', (html, role) => {
    const [line] = linesOf(html);
    expect(line).toMatch(new RegExp(`^${role} `));
  });

  it('falls back to generic for an unremarkable element', () => {
    render('<span>hi</span>');
    const spanElement = document.querySelector('span');
    const spanElementRole = roleOf(present(spanElement));
    expect(spanElementRole).toBe('generic');
  });
});

describe('isSensitive', () => {
  it('catches password and hidden fields', () => {
    render('<input type="password"><input type="hidden"><input type="text">');
    const [
      password,
      hidden,
      text,
    ] = [...document.querySelectorAll('input')];

    const valueIsSensitive = isSensitive(present(password));
    expect(valueIsSensitive).toBe(true);
    const nextValueIsSensitive = isSensitive(present(hidden));
    expect(nextValueIsSensitive).toBe(true);
    const laterValueIsSensitive = isSensitive(present(text));
    expect(laterValueIsSensitive).toBe(false);
  });

  it('catches the autocomplete hints that name a secret', () => {
    const items = [
      'current-password',
      'new-password',
      'one-time-code',
      'cc-number',
      'cc-csc',
      'cc-exp-year',
    ];

    for (const hint of items) {
      render(`<input autocomplete="${hint}">`);
      const inputElement = document.querySelector('input');
      const inputElementIsSensitive = isSensitive(present(inputElement));
      expect(inputElementIsSensitive).toBe(true);
    }
  });

  it('leaves ordinary autocomplete hints alone', () => {
    render('<input autocomplete="email">');
    const inputElement = document.querySelector('input');
    const inputElementIsSensitive = isSensitive(present(inputElement));
    expect(inputElementIsSensitive).toBe(false);
  });
});

describe('nameOf', () => {
  it('reads aria-label before anything else', () => {
    render('<button aria-label="Close" title="Nope">x</button>');
    const buttonElement = document.querySelector('button');
    const buttonElementName = nameOf(present(buttonElement));
    expect(buttonElementName).toBe('Close');
  });

  it('falls through placeholder, title and alt in order', () => {
    render('<input placeholder="Search"><img title="A title"><img alt="Alt text">');
    const inputElement = document.querySelector('input');
    const inputElementName = nameOf(present(inputElement));
    expect(inputElementName).toBe('Search');
    const valueName = nameOf(present(document.querySelectorAll('img')[0]));
    expect(valueName).toBe('A title');
    const nextValueName = nameOf(present(document.querySelectorAll('img')[1]));
    expect(nextValueName).toBe('Alt text');
  });

  it.each([
    [
      'uses an associated label',
      'Email address',
      '<label for="e">Email address</label><input id="e">',
    ],
    [
      'prefers the label over the example sitting in the placeholder',
      'Email address',
      '<label for="e">Email address</label><input id="e" placeholder="you@example.com">',
    ],
    [
      'takes only direct text, not every descendant',
      'outer',
      '<div>outer<span>inner</span></div>',
    ],
    [
      'ignores stray text shorter than three characters',
      '',
      '<div>ab</div>',
    ],
    [
      'names a submit button by its value',
      'Send it',
      '<input type="submit" value="Send it">',
    ],
  ])('%s', (_title, expected, html) => {
    render(html);
    const subject = document.querySelector('input, div');
    const subjectName = nameOf(present(subject));
    expect(subjectName).toBe(expected);
  });

  it('names a text input by its value when it is short', () => {
    render('<input>');
    const input = present(document.querySelector('input'));
    input.value = 'typed so far';
    const inputName = nameOf(input);
    expect(inputName).toBe('typed so far');
  });

  it('does not name a text input by a very long value', () => {
    render('<input>');
    const input = present(document.querySelector('input'));
    input.value = 'x'.repeat(60);
    const inputName = nameOf(input);
    expect(inputName).toBe('');
  });

  it('redacts the value of a password field', () => {
    render('<input type="password">');
    const input = present(document.querySelector('input'));
    input.value = 'hunter2';

    const inputName = nameOf(input);
    expect(inputName).toBe('[value redacted]');
    const nextInputName = nameOf(input);
    expect(nextInputName).not.toContain('hunter2');
  });

  it('says nothing at all about an empty password field', () => {
    render('<input type="password">');
    const inputElement = document.querySelector('input');
    const inputElementName = nameOf(present(inputElement));
    expect(inputElementName).toBe('');
  });

  it('redacts a card number field named only by autocomplete', () => {
    render('<input autocomplete="cc-number">');
    const input = present(document.querySelector('input'));
    input.value = '4111111111111111';
    const inputName = nameOf(input);
    expect(inputName).toBe('[value redacted]');
  });

  it('redacts a sensitive textarea', () => {
    render('<textarea autocomplete="one-time-code"></textarea>');
    const area = present(document.querySelector('textarea'));
    area.value = '123456';

    const areaName = nameOf(area);
    expect(areaName).toBe('[value redacted]');
    area.value = '';
    const nextAreaName = nameOf(area);
    expect(nextAreaName).toBe('');
  });

  it('names a select by its selected option', () => {
    render('<select><option value="a">Apple</option><option value="b" selected>Banana</option></select>');
    const selectElement = document.querySelector('select');
    const selectElementName = nameOf(present(selectElement));
    expect(selectElementName).toBe('Banana');
  });

  it('redacts a sensitive select with no other name', () => {
    render('<select autocomplete="cc-exp-month"><option selected>07</option></select>');
    const selectElement = document.querySelector('select');
    const selectElementName = nameOf(present(selectElement));
    expect(selectElementName).toBe('[value redacted]');
  });

  it('prefers a label over redaction for a sensitive select', () => {
    render('<label for="m">Expiry</label>'
      + '<select id="m" autocomplete="cc-exp-month"><option selected>07</option></select>');

    const selectElement = document.querySelector('select');
    const selectElementName = nameOf(present(selectElement));
    expect(selectElementName).toBe('Expiry');
  });

  it('names a heading by its whole subtree, capped', () => {
    render(`<h1>Head <em>line</em></h1><h2>${'y'.repeat(200)}</h2>`);
    const h1Element = document.querySelector('h1');
    const h1ElementName = nameOf(present(h1Element));
    expect(h1ElementName).toBe('Head line');
    const h2Element = document.querySelector('h2');
    const h2ElementName = nameOf(present(h2Element));
    expect(h2ElementName).toHaveLength(100);
  });

  it.each([
    [
      'trims the text an element holds itself',
      'Hello there',
      '<p> Hello there </p>',
    ],
    [
      'trims an authored name',
      'Close',
      '<p aria-label=" Close ">x</p>',
    ],
    [
      'skips a blank authored name',
      'Tip',
      '<p aria-label=" " title="Tip">x</p>',
    ],
    [
      'ignores a label meant for a missing id',
      '',
      '<label for="null">Stray</label><input class="p">',
    ],
    [
      'ignores a label meant for an empty id',
      '',
      '<label for="">Stray</label><input class="p" id="">',
    ],
    [
      'reads a label past a name of blanks',
      'Email',
      '<label for="e"> Email </label><input class="p" id="e">',
    ],
    [
      'trims the chosen option',
      'Apple',
      '<select class="p"><option> Apple </option></select>',
    ],
    [
      'names a select with nothing chosen by its label',
      'Fruit',
      '<select class="p" aria-label="Fruit"></select>',
    ],
    [
      'leaves an empty select nameless',
      '',
      '<select class="p"></select>',
    ],
    [
      'trims the words on a submit button',
      'Send',
      '<input type="SUBMIT" value=" Send ">',
    ],
    [
      'leaves a wordless submit button nameless',
      '',
      '<input type="submit">',
    ],
    [
      'shows the whole of a long submit button',
      'Send this message to everybody on the distribution list',
      '<input type="submit" value="Send this message to everybody on the distribution list">',
    ],
    [
      'trims a typed value',
      'typed',
      '<input value=" typed ">',
    ],
    [
      'leaves an empty input nameless',
      '',
      '<input>',
    ],
    [
      'names a short value',
      'x'.repeat(49),
      `<input value="${'x'.repeat(49)}">`,
    ],
    [
      'leaves out a value of fifty characters',
      '',
      `<input value="${'x'.repeat(50)}">`,
    ],
    [
      'keeps a short button',
      'OK',
      '<button>OK</button>',
    ],
    [
      'keeps a short link',
      'Go',
      '<a href="#">Go</a>',
    ],
    [
      'keeps a short summary',
      'Up',
      '<summary>Up</summary>',
    ],
    [
      'names an ordinary textarea by the text it shipped with',
      'A note',
      '<textarea>A note</textarea>',
    ],
    [
      'trims a heading',
      'Title',
      '<h3> Title </h3>',
    ],
    [
      'keeps text of three characters',
      'abc',
      '<div>abc</div>',
    ],
  ])('%s', (_title, expected, html) => {
    const subjectName = nameIn(html, html.includes('class="p"') ? '.p' : 'body > *');
    expect(subjectName).toBe(expected);
  });

  it('leaves an unlabelled image nameless', () => {
    render('<img src="x.png">');
    const imgElement = document.querySelector('img');
    const imgElementName = nameOf(present(imgElement));
    expect(imgElementName).toBe('');
  });
});

describe('isInteractive', () => {
  it('recognises tags, roles, handlers, tabindex and contenteditable', () => {
    render(`<a href="#">a</a><button>b</button><details></details><summary>s</summary>
      <div onclick="x">c</div><div tabindex="-1">t</div><div role="link">r</div>
      <div contenteditable="true">e</div><p>plain</p>`);

    const selectors = [
      'a',
      'button',
      'details',
      'summary',
      '[onclick]',
      '[tabindex]',
      '[role]',
      '[contenteditable]',
    ];

    for (const selector of selectors) {
      const selectorElement = document.querySelector(selector);
      const selectorElementIsInteractive = isInteractive(present(selectorElement));
      expect(selectorElementIsInteractive).toBe(true);
    }

    const pElement = document.querySelector('p');
    const pElementIsInteractive = isInteractive(present(pElement));
    expect(pElementIsInteractive).toBe(false);
  });
});

describe('isInteractive by tag and role', () => {
  it.each([
    'a',
    'button',
    'input',
    'select',
    'textarea',
    'details',
    'summary',
  ])('counts a bare %s', (tag) => {
    const bare = document.createElement(tag);
    const counts = isInteractive(bare);
    expect(counts).toBe(true);
  });

  it('counts a role of button', () => {
    render('<div role="button"></div>');
    const countsElement = pick('div');
    const counts = isInteractive(countsElement);
    expect(counts).toBe(true);
  });
});

describe('isVisible', () => {
  it('rejects display:none, visibility:hidden and opacity:0', () => {
    render('<div style="display:none">a</div><div style="visibility:hidden">b</div>'
      + '<div style="opacity:0">c</div><div>d</div>');

    const [
      none,
      hidden,
      transparent,
      shown,
    ] = [...document.querySelectorAll('div')];

    const valueIsVisible = isVisible(present(none));
    expect(valueIsVisible).toBe(false);
    const nextValueIsVisible = isVisible(present(hidden));
    expect(nextValueIsVisible).toBe(false);
    const laterValueIsVisible = isVisible(present(transparent));
    expect(laterValueIsVisible).toBe(false);
    const lastValueIsVisible = isVisible(present(shown));
    expect(lastValueIsVisible).toBe(true);
  });

  it.each([
    ['no width', new DOMRect(0, 0, 0, 20)],
    ['no height', new DOMRect(0, 0, 20, 0)],
  ])('rejects an element with %s', (_title, box) => {
    render('<div>flat</div>');
    const flat = pick('div');
    place('div', box);
    const isShown = isVisible(flat);
    expect(isShown).toBe(false);
  });
});

describe('readPage', () => {
  it('renders role, name and ref in Chrome\'s shape', () => {
    render('<button>Save</button>');
    expect(readPage(document).pageContent).toMatch(/^button "Save" \[ref_\d+\]$/);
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

    const everyResult = lines
      .every((line) => {
        return line.endsWith('disabled');
      });
    expect(everyResult).toBe(true);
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

    const buttonElement = document.querySelector('button');

    present(buttonElement).getBoundingClientRect = () => {
      const result = {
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
      return result;
    };

    expect(readPage(document, { filter: 'interactive' }).pageContent).not.toContain('Below');
  });

  it.each([
    ['above', new DOMRect(0, -20, 20, 20)],
    ['below', new DOMRect(0, window.innerHeight, 20, 20)],
    ['left of', new DOMRect(-20, 0, 20, 20)],
    ['right of', new DOMRect(window.innerWidth, 0, 20, 20)],
  ])('drops an element resting just %s the viewport when filtering', (_title, box) => {
    render('<button>Edge</button>');
    place('button', box);
    expect(readPage(document, { filter: 'interactive' }).pageContent).toBe('');
  });

  it('keeps an off-screen element of the subtree it was pointed at', () => {
    render('<main><button>Below</button></main>');
    const below = new DOMRect(0, 9000, 20, 20);
    place('button', below);
    const refIdElement = pick('main');
    const refId = refFor(refIdElement);
    const { pageContent } = readPage(document, {
      filter: 'interactive',
      refId,
    });
    expect(pageContent).toContain('Below');
  });

  it('adds only the element it was pointed at, not the plain wrappers under it', () => {
    render('<div><div><button>Inside</button></div></div>');
    const refIdElement = pick('div');
    const refId = refFor(refIdElement);
    const { pageContent } = readPage(document, { refId });
    const lines = pageContent.split('\n');
    expect(lines).toHaveLength(2);
  });

  it('includes the element at the last level of depth', () => {
    render('<nav><section><button>Deep</button></section></nav>');
    expect(readPage(document, { depth: 2 }).pageContent).toContain('Deep');
  });

  it('includes a button that is itself invisible unless asked to filter', () => {
    const lines = linesOf('<button style="visibility:hidden">Hidden</button>');
    expect(lines).toEqual(['button "Hidden" [ref]']);
  });

  it('reads one subtree when given a ref, wherever it sits', () => {
    render('<main><section id="s"><button>Inside</button></section><button>Outside</button></main>');
    const first = readPage(document).pageContent;
    const ref = /region \[(ref_\d+)\]/.exec(first)?.[1] ?? '';

    const focused = readPage(document, { refId: ref }).pageContent;
    expect(focused).toContain('Inside');
    expect(focused).not.toContain('Outside');
  });

  it('treats everything as off screen in a document with no window', () => {
    const detached = document.implementation.createHTMLDocument('Detached');
    detached.body.innerHTML = '<button>Unseen</button>';
    const button = present(detached.querySelector('button'));

    button.getBoundingClientRect = () => {
      return new DOMRect(0, 0, 20, 20);
    };

    const { pageContent } = readPage(detached, { filter: 'interactive' });

    expect(pageContent).not.toContain('Unseen');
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

    const whole = readPage(document).pageContent;
    const at = pageContent.lastIndexOf('\n');
    const kept = pageContent.slice(0, at);
    const isWholeLines = whole.startsWith(`${kept}\n`);
    expect(isWholeLines).toBe(true);
    expect(kept.length).toBeGreaterThan(160);

    const note = pageContent.slice(at + 1);

    expect(note).toBe(`[output truncated at 200 of ${String(whole.length)} characters. `
      + 'Pass a larger max_chars (default 50000) to see more, or use ref_id or a smaller depth to focus.]');
  });

  it('leaves a page that fits exactly alone', () => {
    render('<button>A button</button>');
    const whole = readPage(document).pageContent;
    expect(readPage(document, { maxChars: whole.length }).pageContent).toBe(whole);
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
    const [kept, note] = readPage(document, { maxChars: 50 }).pageContent.split('\n');
    expect(kept).toBe(`button "${'x'.repeat(42)}`);
    expect(note).toContain('[output truncated at 50 of');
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
    const lines = pageContent.split('\n');
    expect(lines).toHaveLength(10_001);

    const last = lines.at(-1);

    expect(last).toBe('[truncated at 10000 elements. The page is very large; '
      + 'use ref_id or a smaller depth to focus]');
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
    const execution = /\[(ref_\d+)\]/.exec(readPage(document).pageContent);
    const ref = present(present(execution)[1]);
    const nextRef = resolveRef(ref);
    expect(nextRef).toBe(document.querySelector('button'));
  });

  it('refuses a ref whose element has gone, in Chrome\'s words', () => {
    render('<button>Save</button>');
    const execution = /\[(ref_\d+)\]/.exec(readPage(document).pageContent);
    const ref = present(present(execution)[1]);
    render('<p>replaced</p>');

    expect(() => {
      return resolveRef(ref);
    }).toThrow(CommandFailure);

    expect(() => {
      return resolveRef(ref);
    }).toThrow(`No element found with reference: "${ref}". The element may have been removed from the page.`);
  });

  it('refuses a ref that never existed', () => {
    expect(() => {
      return resolveRef('ref_9999');
    }).toThrow(expect.objectContaining({ code: 'STALE_REF' }));
  });

  it('forgets every ref on a reset, and hands the same element a new one', () => {
    render('<button>One</button>');
    const button = present(document.querySelector('button'));
    const before = refFor(button);
    resetRefs();

    expect(() => {
      return resolveRef(before);
    }).toThrow(CommandFailure);

    const after = refFor(button);
    const found = resolveRef(after);
    expect(after).not.toBe(before);
    expect(found).toBe(button);
  });

  it('never reuses a number after a reset', () => {
    render('<button>One</button>');
    const execution = /\[ref_(\d+)\]/.exec(readPage(document).pageContent);
    const first = present(present(execution)[1]);
    resetRefs();
    render('<button>Two</button>');
    const pageContentExecResult = /\[ref_(\d+)\]/.exec(readPage(document).pageContent);
    const second = present(present(pageContentExecResult)[1]);

    const number = Number(second);
    expect(number).toBeGreaterThan(Number(first));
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

  it.each([
    'script',
    'style',
    'meta',
    'link',
    'title',
    'noscript',
  ])('never reports a %s element, even a titled one', (tag) => {
    const hidden = document.createElement(tag);
    hidden.setAttribute('title', 'Not content');
    document.body.replaceChildren(hidden);
    expect(readPage(document).pageContent).toBe('');
  });
});

const collectGarbage = async (): Promise<void> => {
  setFlagsFromString('--expose-gc');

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
    const execution = /\[(ref_\d+)]/.exec(readPage(document).pageContent);
    const ref = present(present(execution)[1]);
    render('<button>Alive</button>');
    const aliveElement = pick('button');
    const alive = refFor(aliveElement);
    await collectGarbage();
    const dropped = vi.spyOn(Map.prototype, 'delete');
    readPage(document);
    const keys = dropped.mock.calls
      .map(([key]) => {
        return String(key);
      });

    expect(keys).toContain(ref);
    expect(keys).not.toContain(alive);

    expect(() => {
      return resolveRef(ref);
    }).toThrow(CommandFailure);
  });
});

describe('what earns a line of its own', () => {
  it.each([
    ['<a></a>', 'link [ref]'],
    ['<details></details>', 'generic [ref]'],
    ['<summary></summary>', 'generic [ref]'],
    ['<div tabindex="0"></div>', 'generic [ref]'],
    ['<div role="generic"></div>', 'generic [ref]'],
    ['<p>Some text</p>', 'generic "Some text" [ref]'],
    ['<ul></ul>', 'list [ref]'],
    ['<p>A   spaced\n  name</p>', 'generic "A spaced name" [ref]'],
    ['<p>Say "hi" now</p>', 'generic "Say \\"hi\\" now" [ref]'],
    [`<p>${'z'.repeat(150)}</p>`, `generic "${'z'.repeat(100)}" [ref]`],
    ['<input type="text" placeholder=\'a "b"\'>', 'textbox "a \\"b\\"" [ref] type="text" placeholder="a \\"b\\""'],
    ['<button disabled>Save</button>', 'button "Save" [ref] disabled'],
    ['<p></p><div></div>', ''],
  ])('writes %s as %s', (html, line) => {
    const lines = linesOf(html);
    expect(lines).toEqual([line]);
  });

  it.each([
    ['<option value=""> Choose </option>', ' option "Choose" (selected)'],
    ['<option value="a &quot;b&quot;">Both</option>', ' option "Both" (selected) value="a \\"b\\""'],
  ])('writes %s as %s under its select', (option, line) => {
    const [, written] = linesOf(`<select>${option}</select>`);
    expect(written).toBe(line);
  });

  it('leaves out an image nobody named', () => {
    render('<img src="cat.png"><li>An item</li>');
    const { pageContent } = readPage(document);

    expect(pageContent).toContain('listitem');
    expect(pageContent).not.toContain('image');
  });

  it('lists an option with no label at all', () => {
    render('<select><option value="a"></option></select>');
    const line = readPage(document).pageContent
      .split('\n')
      .find((entry) => {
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

    const selectName = nameOf(select);
    expect(selectName).toBe('Banana');
    expect(readPage(document).pageContent).toContain('combobox "Banana"');
  });
});
