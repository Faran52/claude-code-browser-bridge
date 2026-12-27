import type { JsonObject } from '@lib/protocol';

export interface PageText extends JsonObject {
  error?: string;
  source: string;
  text: string;
  title: string;
  url: string;
}

interface Picked {
  element: HTMLElement;
  source: string;
}

// Chrome's extraction, not Readability: a fixed selector cascade, longest match wins, whitespace flattened.

// Tried in order. The first selector that matches anything decides, and the longest match wins.
const CONTAINERS = [
  'article',
  'main',
  '[class*="articleBody"]',
  '[class*="article-body"]',
  '[class*="post-content"]',
  '[class*="entry-content"]',
  '[class*="content-body"]',
  '[role="main"]',
  '.content',
  '#content',
];

// What the page renders, not what the markup says: `innerText` is what a reader would see.
const textOf = (element: HTMLElement): string => {
  return element.innerText;
};

const pickContainer = (doc: Document): Picked | null => {
  for (const selector of CONTAINERS) {
    const matches = [...doc.querySelectorAll(selector)]
      .filter((match) => {
        return match instanceof HTMLElement;
      });
    const [head] = matches;

    if (head === undefined) {
      continue;
    }

    let best: HTMLElement = head;
    let longest = 0;

    for (const candidate of matches) {
      const { length } = textOf(candidate);

      if (length > longest) {
        longest = length;
        best = candidate;
      }
    }

    const result: Picked | null = {
      element: best,
      source: selector,
    };
    return result;
  }

  return null;
};

// Runs of horizontal whitespace collapse, blank lines cap at one, and every line is trimmed.
const flatten = (text: string): string => {
  return text
    .replace(/[^\S\n]+/g, ' ')
    .replace(/ ?\n ?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
};

const DEFAULT_MAX_CHARS = 50_000;
const MINIMUM_USEFUL = 10;

export const getPageText = (doc: Document, maxChars = DEFAULT_MAX_CHARS): PageText => {
  const picked = pickContainer(doc);
  const container = picked?.element ?? (doc.body);
  const base = {
    source: picked?.source ?? 'body',
    title: doc.title,
    url: doc.defaultView?.location.href ?? '',
  };

  const text = flatten(textOf(container));

  if (text.length < MINIMUM_USEFUL) {
    const pageText: PageText = {
      ...base,
      error: 'No text content found. Page may contain only images, videos, or canvas-based content.',
      source: 'none',
      text: '',
    };
    return pageText;
  }

  if (text.length <= maxChars) {
    const pageText: PageText = {
      ...base,
      text,
    };
    return pageText;
  }

  const boundary = text.lastIndexOf('\n', maxChars);
  const result: PageText = {
    ...base,
    text: `${text.slice(0, boundary <= 0 ? maxChars : boundary)}\n\n`
      + `[output truncated at ${String(maxChars)} of ${String(text.length)} characters. `
      + 'Pass a larger max_chars to see more.]',
  };
  return result;
};
