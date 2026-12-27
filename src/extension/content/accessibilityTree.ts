// Claude in Chrome's exact tree format: the model has been taught to read that shape.
import {
  CommandFailure,
  type JsonObject,
} from '@lib/protocol';

export interface TreeOptions {
  depth?: number | undefined;
  filter?: 'all' | 'interactive' | undefined;
  maxChars?: number | undefined;
  refId?: string | undefined;
}

interface TreeViewport extends JsonObject {
  height: number;
  width: number;
}

export interface Tree extends JsonObject {
  pageContent: string;
  viewport: TreeViewport;
}

interface Walk {
  filter: 'all' | 'interactive';
  focused: boolean;
  maxDepth: number;
}

interface WalkOutcome {
  lines: string[];
  capped: boolean;
}

const MAX_SHOWN_VALUE_CHARS = 50;
const MAX_TEXT_CHARS = 100;
const MIN_TEXT_CHARS = 3;

// A ref survives markup churn; a regenerated CSS selector does not.
const refs = new Map<string, WeakRef<Element>>();
const back = new WeakMap<Element, string>();
let counter = 0;

// The counter never restarts: a reused id would resolve to a different node than the model saw.
export const resetRefs = (): void => {
  refs.clear();
};

export const resolveRef = (ref: string): Element => {
  const element = refs
    .get(ref)
    ?.deref();

  if (!element?.isConnected) {
    throw new CommandFailure(
      'STALE_REF',
      `No element found with reference: "${ref}". The element may have been removed from the page.`,
    );
  }

  return element;
};

export const refFor = (element: Element): string => {
  const existing = back.get(element);

  if (existing !== undefined && refs
    .get(existing)
    ?.deref() === element) {
    return existing;
  }

  counter += 1;
  const ref = `ref_${String(counter)}`;
  refs.set(ref, new WeakRef(element));
  back.set(element, ref);
  return ref;
};

const INPUT_ROLE: Record<string, string> = {
  button: 'button',
  checkbox: 'checkbox',
  file: 'button',
  radio: 'radio',
  submit: 'button',
};

const IMPLICIT_ROLE: Record<string, string> = {
  a: 'link',
  article: 'article',
  aside: 'complementary',
  button: 'button',
  footer: 'contentinfo',
  form: 'form',
  h1: 'heading',
  h2: 'heading',
  h3: 'heading',
  h4: 'heading',
  h5: 'heading',
  h6: 'heading',
  header: 'banner',
  img: 'image',
  label: 'label',
  li: 'listitem',
  main: 'main',
  nav: 'navigation',
  ol: 'list',
  section: 'region',
  select: 'combobox',
  table: 'table',
  textarea: 'textbox',
  ul: 'list',
};

export const roleOf = (element: Element): string => {
  const explicit = element.getAttribute('role');

  if (explicit !== null && explicit.trim() !== '') {
    return explicit.trim();
  }

  const tag = element.tagName.toLowerCase();

  if (tag === 'input') {
    return INPUT_ROLE[(element.getAttribute('type') ?? '').toLowerCase()] ?? 'textbox';
  }

  return IMPLICIT_ROLE[tag] ?? 'generic';
};

const SENSITIVE_AUTOCOMPLETE = [
  'current-password',
  'new-password',
  'one-time-code',
  'cc-number',
  'cc-csc',
  'cc-exp',
  'cc-exp-month',
  'cc-exp-year',
];

const REDACTED = '[value redacted]';

// Values that must never reach the model: passwords, one-time codes, card numbers.
export const isSensitive = (element: Element): boolean => {
  const type = (element.getAttribute('type') ?? '').toLowerCase();

  if (type === 'password' || type === 'hidden') {
    return true;
  }

  const autocomplete = (element.getAttribute('autocomplete') ?? '').toLowerCase();
  return SENSITIVE_AUTOCOMPLETE
    .some((entry) => {
      return autocomplete.includes(entry);
    });
};

// Direct text children only. A container's `textContent` is every descendant's text concatenated.
const directText = (element: Element): string => {
  let text = '';

  for (const node of element.childNodes) {
    if (node instanceof Text) {
      text += node.data;
    }
  }

  return text.trim();
};

const labelText = (element: Element): string => {
  const id = element.getAttribute('id');

  if (id === null || id === '') {
    return '';
  }

  const label = element.ownerDocument.querySelector(`label[for="${CSS.escape(id)}"]`);
  return label === null ? '' : directText(label);
};

const attributeName = (element: Element, attributes: readonly string[]): string => {
  for (const attribute of attributes) {
    const value = element.getAttribute(attribute);

    if (value !== null && value.trim() !== '') {
      return value.trim();
    }
  }

  return '';
};

const AUTHORED = ['aria-label'] as const;
const FALLBACK = [
  'placeholder',
  'title',
  'alt',
] as const;

// HTML-AAM's order: a placeholder is an example of what to type, so a real label outranks it.
const describedName = (element: Element): string => {
  return attributeName(element, AUTHORED) || labelText(element) || attributeName(element, FALLBACK);
};

const selectName = (element: HTMLSelectElement): string => {
  if (isSensitive(element)) {
    return describedName(element) || REDACTED;
  }

  const chosen = element.options[element.selectedIndex];
  return chosen === undefined ? '' : chosen.textContent.trim();
};

const inputName = (element: HTMLInputElement): string => {
  const type = (element.getAttribute('type') ?? '').toLowerCase();
  const attribute = element.getAttribute('value');

  if (type === 'submit' && attribute !== null && attribute.trim() !== '') {
    return attribute.trim();
  }

  if (isSensitive(element)) {
    return element.value === '' ? '' : REDACTED;
  }

  return element.value.length < MAX_SHOWN_VALUE_CHARS && element.value.trim() !== '' ? element.value.trim() : '';
};

const TEXT_OWNERS = new Set([
  'button',
  'a',
  'summary',
]);

export const nameOf = (element: Element): string => {
  const tag = element.tagName.toLowerCase();

  if (element instanceof HTMLSelectElement) {
    const chosen = selectName(element);

    if (chosen !== '') {
      return chosen;
    }
  }

  const described = describedName(element);

  if (described !== '') {
    return described;
  }

  if (element instanceof HTMLInputElement) {
    return inputName(element);
  }

  if (element instanceof HTMLTextAreaElement && isSensitive(element)) {
    return element.value === '' ? '' : REDACTED;
  }

  if (TEXT_OWNERS.has(tag)) {
    return directText(element);
  }

  if (/^h[1-6]$/.test(tag)) {
    // The whole subtree's text: a heading wrapping a span is still named by what it reads as.
    return element.textContent
      .trim()
      .slice(0, MAX_TEXT_CHARS);
  }

  if (tag === 'img') {
    return '';
  }

  const text = directText(element);
  return text.length >= MIN_TEXT_CHARS ? text : '';
};

export const isVisible = (element: Element): boolean => {
  const style = element.ownerDocument.defaultView?.getComputedStyle(element);

  if (style?.display === 'none' || style?.visibility === 'hidden' || style?.opacity === '0') {
    return false;
  }

  const rect = element.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
};

const inViewport = (element: Element): boolean => {
  const view = element.ownerDocument.defaultView;
  const rect = element.getBoundingClientRect();
  const isInRows = rect.bottom > 0 && rect.top < (view?.innerHeight ?? 0);
  const isInColumns = rect.right > 0 && rect.left < (view?.innerWidth ?? 0);
  return isInRows && isInColumns;
};

const INTERACTIVE_TAGS = new Set([
  'a',
  'button',
  'input',
  'select',
  'textarea',
  'details',
  'summary',
]);

export const isInteractive = (element: Element): boolean => {
  const role = element.getAttribute('role');
  const tagName = element.tagName.toLowerCase();
  const hasHandler = element.hasAttribute('onclick') || element.hasAttribute('tabindex');
  const isControl = role === 'button' || role === 'link' || element.getAttribute('contenteditable') === 'true';
  return INTERACTIVE_TAGS.has(tagName) || hasHandler || isControl;
};

const STRUCTURAL_TAGS = new Set([
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'nav',
  'main',
  'header',
  'footer',
  'section',
  'article',
  'aside',
]);

const isStructural = (element: Element): boolean => {
  const tagName = element.tagName.toLowerCase();
  return STRUCTURAL_TAGS.has(tagName) || element.getAttribute('role') !== null;
};

const SKIP = new Set([
  'script',
  'style',
  'meta',
  'link',
  'title',
  'noscript',
]);

const shouldInclude = (element: Element, walk: Walk): boolean => {
  const tagName = element.tagName.toLowerCase();

  if (SKIP.has(tagName)) {
    return false;
  }

  if (walk.filter !== 'all') {
    if (element.getAttribute('aria-hidden') === 'true' || !isVisible(element)) {
      return false;
    }

    // A focused read is explicitly asking for one subtree, wherever it sits relative to the fold.
    if (!walk.focused && !inViewport(element)) {
      return false;
    }
  }

  if (walk.filter === 'interactive') {
    return isInteractive(element);
  }

  if (isInteractive(element) || isStructural(element) || nameOf(element) !== '') {
    return true;
  }

  const role = roleOf(element);
  return role !== 'generic' && role !== 'image';
};

const clean = (text: string): string => {
  return text
    .replace(/\s+/g, ' ')
    .slice(0, MAX_TEXT_CHARS)
    .replace(/"/g, '\\"');
};

const ATTRIBUTES = [
  'href',
  'type',
  'placeholder',
] as const;

const lineFor = (element: Element, depth: number): string => {
  const parts = [' '.repeat(depth) + roleOf(element)];

  const name = nameOf(element);

  if (name !== '') {
    parts.push(` "${clean(name)}"`);
  }

  parts.push(` [${refFor(element)}]`);

  for (const attribute of ATTRIBUTES) {
    const value = element.getAttribute(attribute);

    if (value !== null) {
      parts.push(` ${attribute}="${value.replace(/"/g, '\\"')}"`);
    }
  }

  // Not Chrome's, and additive: a disabled control the model cannot actuate is worth knowing about.
  if (element.hasAttribute('disabled') || element.getAttribute('aria-disabled') === 'true') {
    parts.push(' disabled');
  }

  return parts.join('');
};

const optionLines = (element: HTMLSelectElement, depth: number): string[] => {
  const items: string[] = [...element.options]
    .map((option) => {
      const text = option.textContent.trim();
      const parts = [`${' '.repeat(depth + 1)}option`];

      if (text !== '') {
        parts.push(` "${clean(text)}"`);
      }

      if (option.selected) {
        parts.push(' (selected)');
      }

      if (option.value !== '' && option.value !== text) {
        parts.push(` value="${option.value.replace(/"/g, '\\"')}"`);
      }

      return parts.join('');
    });
  return items;
};

const ELEMENT_CAP = 10_000;

const walkFrom = (root: Element, walk: Walk): WalkOutcome => {
  const lines: string[] = [];

  const visit = (element: Element, depth: number, isRoot: boolean): void => {
    if (lines.length >= ELEMENT_CAP || depth > walk.maxDepth) {
      return;
    }

    // A focused read always emits the element it was pointed at, whatever the filter says.
    const included = shouldInclude(element, walk) || (walk.focused && isRoot);

    if (included) {
      lines.push(lineFor(element, depth));
    }

    // Options are reported as option lines or withheld; walking them again would duplicate them and undo the redaction.
    if (element instanceof HTMLSelectElement) {
      if (included && !isSensitive(element)) {
        lines.push(...optionLines(element, depth));
      }

      return;
    }

    // A skipped wrapper passes its depth down, so depth counts kept nodes rather than DOM nesting.
    for (const child of element.children) {
      visit(child, included ? depth + 1 : depth, false);
    }
  };

  visit(root, 0, true);
  const result: WalkOutcome = {
    capped: lines.length >= ELEMENT_CAP,
    lines,
  };
  return result;
};

const DEFAULT_DEPTH = 15;
const DEFAULT_MAX_CHARS = 50_000;

const truncate = (content: string, maxChars: number, focused: boolean): string => {
  if (content.length <= maxChars) {
    return content;
  }

  const full = content.length;
  const boundary = content.lastIndexOf('\n', maxChars);
  const advice = focused
    ? 'use a smaller depth or focus on a more specific child element'
    : 'use ref_id or a smaller depth to focus';

  return `${content.slice(0, boundary <= 0 ? Math.max(0, maxChars) : boundary)}\n`
    + `[output truncated at ${String(maxChars)} of ${String(full)} characters. `
    + `Pass a larger max_chars (default 50000) to see more, or ${advice}.]`;
};

export const readPage = (doc: Document, options: TreeOptions = {}): Tree => {
  for (const [ref, weak] of refs) {
    if (weak.deref() === undefined) {
      refs.delete(ref);
    }
  }

  const view = doc.defaultView;
  const viewport = {
    height: view?.innerHeight ?? 0,
    width: view?.innerWidth ?? 0,
  };
  const focused = options.refId !== undefined;
  const walk: Walk = {
    filter: options.filter ?? 'all',
    focused,
    maxDepth: options.depth ?? DEFAULT_DEPTH,
  };

  const root = options.refId === undefined ? doc.querySelector('body') : resolveRef(options.refId);

  if (root === null) {
    const tree: Tree = {
      pageContent: '',
      viewport,
    };
    return tree;
  }

  const { capped, lines } = walkFrom(root, walk);
  const advice = focused
    ? 'use a smaller depth or focus on a more specific child element'
    : 'use ref_id or a smaller depth to focus';
  const content = capped
    ? `${lines.join('\n')}\n[truncated at ${String(ELEMENT_CAP)} elements. The page is very large; ${advice}]`
    : lines.join('\n');

  const result: Tree = {
    pageContent: truncate(content, options.maxChars ?? DEFAULT_MAX_CHARS, focused),
    viewport,
  };
  return result;
};
