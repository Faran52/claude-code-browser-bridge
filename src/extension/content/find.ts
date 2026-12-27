// Chrome asks a small model; this project has no credentials of its own, so ranking is local token overlap.
import {
  isInteractive,
  isSensitive,
  isVisible,
  nameOf,
  refFor,
  roleOf,
} from './accessibilityTree';

import type { JsonObject } from '@lib/protocol';

interface Candidate {
  element: Element;
  name: string;
  role: string;
  type: string;
}

interface Scored {
  candidate: Candidate;
  matched: string[];
  score: number;
}

export interface FindResult extends JsonObject {
  error?: string;
  output?: string;
}

const MAX_NAME_CHARS = 100;

// Words that carry no signal in a query like "the search bar at the top".
const STOPWORDS = new Set([
  'a',
  'an',
  'and',
  'at',
  'button',
  'element',
  'field',
  'for',
  'in',
  'my',
  'of',
  'on',
  'or',
  'that',
  'the',
  'to',
  'with',
]);

const tokenise = (text: string): string[] => {
  return text
    .toLowerCase()
    .split(/[^a-z0-9]+/i)
    .filter((token) => {
      return token !== '';
    });
};

const queryTokens = (query: string): string[] => {
  const all = tokenise(query);
  const meaningful = all
    .filter((token) => {
      return !STOPWORDS.has(token);
    });
  // A query made entirely of stopwords ("the button") still has to search for something.
  return meaningful.length > 0 ? meaningful : all;
};

const DESCRIBING_ATTRIBUTES = [
  'placeholder',
  'aria-label',
  'title',
  'alt',
] as const;

const describedBy = (element: Element): string => {
  return DESCRIBING_ATTRIBUTES
    .map((attribute) => {
      return element.getAttribute(attribute) ?? '';
    })
    .join(' ');
};

const SKIP = new Set([
  'script',
  'style',
  'meta',
  'link',
  'title',
  'noscript',
  'head',
]);

const collect = (doc: Document): Candidate[] => {
  const found: Candidate[] = [];
  const body = doc.querySelector('body');

  if (body === null) {
    return found;
  }

  const visit = (element: Element): void => {
    const tagName = element.tagName.toLowerCase();

    if (SKIP.has(tagName)) {
      return;
    }

    if (isSensitive(element)) {
      return;
    }

    const name = nameOf(element);

    // Something has to be addressable and describable to be worth returning as a match.
    if ((isInteractive(element) || name !== '') && isVisible(element)) {
      found.push({
        element,
        name,
        role: roleOf(element),
        type: element.getAttribute('type') ?? '',
      });
    }

    for (const child of element.children) {
      visit(child);
    }
  };

  visit(body);
  return found;
};

const NAME_HIT = 3;
const ROLE_HIT = 2;
const ATTRIBUTE_HIT = 1;
const PHRASE_HIT = 5;
const INTERACTIVE_BONUS = 2;

// Separators dropped, so "Log in" and "login" are one word.
const squash = (text: string): string => {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '');
};

const score = (candidate: Candidate, tokens: string[], phrase: string): Scored => {
  const name = squash(candidate.name);
  const role = candidate.role.toLowerCase();
  const attributes = squash(describedBy(candidate.element));

  let total = 0;
  const matched: string[] = [];

  for (const token of tokens) {
    let hit = 0;

    if (name.includes(token)) {
      hit += NAME_HIT;
    }

    if (role.includes(token)) {
      hit += ROLE_HIT;
    }

    if (attributes.includes(token)) {
      hit += ATTRIBUTE_HIT;
    }

    if (hit > 0) {
      total += hit;
      matched.push(token);
    }
  }

  // The whole query appearing verbatim beats any amount of incidental token overlap.
  if (total > 0 && phrase !== '' && (name.includes(phrase) || attributes.includes(phrase))) {
    total += PHRASE_HIT;
  }

  if (total > 0 && isInteractive(candidate.element)) {
    total += INTERACTIVE_BONUS;
  }

  const scored: Scored = {
    candidate,
    matched,
    score: total,
  };
  return scored;
};

const LIMIT = 20;

const render = (hits: Scored[], total: number): string => {
  const header = total === 1
    ? 'Found 1 matching element'
    : `Found ${String(total)} matching elements`;
  const notice = total > hits.length
    ? ` (showing first ${String(hits.length)}, use a more specific query to narrow results)`
    : '';

  const lines = hits
    .map(({ candidate, matched }) => {
      const parts = [`- ${refFor(candidate.element)}: ${candidate.role}`];

      if (candidate.name !== '') {
        parts.push(` "${candidate.name
          .replace(/\s+/g, ' ')
          .slice(0, MAX_NAME_CHARS)}"`);
      }

      if (candidate.type !== '') {
        parts.push(` (${candidate.type})`);
      }

      parts.push(` - matches ${matched.join(', ')}`);
      return parts.join('');
    });

  return `${header}${notice}\n\n${lines.join('\n')}`;
};

export const find = (doc: Document, query: string): FindResult => {
  const tokens = queryTokens(query);

  if (tokens.length === 0) {
    const findResult: FindResult = { error: 'No matching elements found' };
    return findResult;
  }

  const phrase = tokens.join('');
  const ranked = collect(doc)
    .map((candidate) => {
      return score(candidate, tokens, phrase);
    })
    .filter((entry) => {
      return entry.score > 0;
    })
    .sort((left, right) => {
      return right.score - left.score;
    });

  if (ranked.length === 0) {
    const findResult: FindResult = { error: 'No matching elements found' };
    return findResult;
  }

  const part = ranked.slice(0, LIMIT);
  const result: FindResult = { output: render(part, ranked.length) };
  return result;
};
