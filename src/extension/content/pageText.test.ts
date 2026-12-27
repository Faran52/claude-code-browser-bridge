import {
  beforeEach,
  describe,
  expect,
  it,
} from 'vitest';

import { present } from '@mocks/present';

import { getPageText } from './pageText';

beforeEach(() => {
  document.body.innerHTML = '';
  document.title = 'A page';
});

describe('getPageText', () => {
  it('prefers an article over the rest of the page', () => {
    document.body.innerHTML = '<nav>Home About</nav><article>The body of the piece.</article>';
    const result = getPageText(document);

    expect(result.text).toBe('The body of the piece.');
    expect(result.source).toBe('article');
  });

  it('picks the longest match when a selector matches several', () => {
    document.body.innerHTML = '<article>Short</article><article>Much longer body text here.</article>';
    expect(getPageText(document).text).toBe('Much longer body text here.');
  });

  it('works down the cascade in order', () => {
    document.body.innerHTML = '<main>Main content lives here.</main><div class="content">Ignored.</div>';
    expect(getPageText(document).source).toBe('main');
  });

  it('falls back to the body when no container matches', () => {
    document.body.innerHTML = '<div>Just some loose text on the page.</div>';
    const result = getPageText(document);

    expect(result.source).toBe('body');
    expect(result.text).toContain('loose text');
  });

  it('collapses horizontal whitespace but keeps paragraph breaks', () => {
    document.body.innerHTML = '<article>one    two\n\n\n\nthree</article>';
    expect(getPageText(document).text).toBe('one two\n\nthree');
  });

  it('reports a page with nothing readable rather than returning an empty string', () => {
    document.body.innerHTML = '<article>hi</article>';
    const result = getPageText(document);

    expect(result.text).toBe('');
    expect(result.source).toBe('none');
    expect(result.error).toContain('No text content found');
  });

  it('carries the title and url alongside the text', () => {
    document.body.innerHTML = '<article>Enough text to clear the threshold.</article>';
    const result = getPageText(document);

    expect(result.title).toBe('A page');
    expect(result.url).toContain('http');
  });

  it('truncates at a line boundary and says how much was left', () => {
    document.body.innerHTML = `<article>${'line of text\n'.repeat(50)}</article>`;
    const result = getPageText(document, 100);

    expect(result.text).toContain('[output truncated at 100 of');

    const endsWithResult = present(result.text.split('[output')[0])
      .trimEnd()
      .endsWith('line of text');
    expect(endsWithResult).toBe(true);
  });

  it('truncates mid-line when there is no newline to cut at', () => {
    document.body.innerHTML = `<article>${'x'.repeat(500)}</article>`;
    const result = getPageText(document, 100);

    expect(result.text).toContain('[output truncated at 100 of 500 characters');
  });
});

describe('choosing between candidates', () => {
  it('keeps the first when a later match is shorter', () => {
    document.body.innerHTML = '<article>The long one, with plenty of words in it.</article><article>Tiny</article>';
    expect(getPageText(document).text).toContain('plenty of words');
  });

  it('reports an empty url for a document with no window', () => {
    const detached = document.implementation.createHTMLDocument('');
    detached.body.innerHTML = '<p>Some detached text to read.</p>';

    expect(getPageText(detached).url).toBe('');
  });
});
