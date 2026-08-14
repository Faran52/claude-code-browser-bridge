import { CommandFailure } from '@shared/protocol';

interface Node {
  children: Node[];
  disabled: boolean;
  level: string | null;
  name: string;
  ref: string;
  role: string;
}

// A ref is a handle to the node the model actually saw; a CSS selector regenerated from a node is
// a guess that survives only as long as the markup around it. Held weakly, and swept at the top of
// every snapshot, so an SPA churning nodes does not grow the map without bound.
const refs = new Map<string, WeakRef<Element>>();
const back = new WeakMap<Element, string>();
let counter = 0;

// The counter never restarts: a reused id would silently resolve to a different node than the
// model saw, which is the exact failure refs exist to prevent.
export const resetRefs = (): void => {
  refs.clear();
};

export const resolveRef = (ref: string): Element => {
  const element = refs.get(ref)?.deref();
  if (!element?.isConnected) {
    throw new CommandFailure(
      'STALE_REF',
      `${ref} no longer exists on this page. Take a fresh browser_snapshot and use the new ref.`,
    );
  }
  return element;
};

const refFor = (element: Element): string => {
  const existing = back.get(element);
  if (existing !== undefined && refs.get(existing)?.deref() === element) {
    return existing;
  }
  counter += 1;
  const ref = `e${String(counter)}`;
  refs.set(ref, new WeakRef(element));
  back.set(element, ref);
  return ref;
};

const INTERACTIVE = new Set(['a', 'button', 'input', 'select', 'summary', 'textarea']);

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

const INPUT_ROLE: Record<string, string> = {
  button: 'button',
  checkbox: 'checkbox',
  email: 'textbox',
  number: 'spinbutton',
  password: 'textbox',
  radio: 'radio',
  range: 'slider',
  reset: 'button',
  search: 'searchbox',
  submit: 'button',
  tel: 'textbox',
  text: 'textbox',
  url: 'textbox',
};

export const roleOf = (element: Element): string => {
  const explicit = element.getAttribute('role');
  if (explicit !== null && explicit.trim() !== '') {
    return explicit.trim().toLowerCase();
  }

  const tag = element.tagName.toLowerCase();
  if (tag === 'input') {
    const type = (element.getAttribute('type') ?? 'text').toLowerCase();
    return INPUT_ROLE[type] ?? 'textbox';
  }
  if (tag === 'a') {
    return element.hasAttribute('href') ? 'link' : 'generic';
  }
  return IMPLICIT_ROLE[tag] ?? 'generic';
};

/** aria-label, aria-labelledby, an associated <label>, alt, title, then trimmed text. */
export const nameOf = (element: Element): string => {
  const aria = element.getAttribute('aria-label');
  if (aria !== null && aria.trim() !== '') {
    return clean(aria);
  }

  const labelledBy = element.getAttribute('aria-labelledby');
  if (labelledBy !== null) {
    const parts = labelledBy.split(/\s+/)
      .map((id) => {
        return element.ownerDocument.getElementById(id)?.textContent ?? '';
      })
      .filter((text) => {
        return text.trim() !== '';
      });
    if (parts.length > 0) {
      return clean(parts.join(' '));
    }
  }

  const id = element.getAttribute('id');
  if (id !== null && id !== '') {
    const label = element.ownerDocument.querySelector(`label[for="${CSS.escape(id)}"]`)
      ?? element.closest('label');
    if (label?.textContent != null && label.textContent.trim() !== '') {
      return clean(label.textContent);
    }
  }

  for (const attribute of ['alt', 'title', 'placeholder', 'value'] as const) {
    const value = element.getAttribute(attribute);
    if (value !== null && value.trim() !== '') {
      return clean(value);
    }
  }

  return clean(element.textContent);
};

const clean = (text: string): string => {
  const collapsed = text.replace(/\s+/g, ' ').trim();
  return collapsed.length > 120 ? `${collapsed.slice(0, 117)}...` : collapsed;
};

export const isVisible = (element: Element): boolean => {
  const style = element.ownerDocument.defaultView?.getComputedStyle(element);
  if (style !== undefined && (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0')) {
    return false;
  }
  if (element.getAttribute('aria-hidden') === 'true') {
    return false;
  }
  const rect = element.getBoundingClientRect();
  return rect.width > 0 || rect.height > 0;
};

const isInteresting = (element: Element, role: string, name: string): boolean => {
  const tag = element.tagName.toLowerCase();
  if (INTERACTIVE.has(tag) || element.hasAttribute('onclick')) {
    return true;
  }
  if (element.getAttribute('tabindex') !== null && element.getAttribute('tabindex') !== '-1') {
    return true;
  }
  if (role !== 'generic') {
    return true;
  }
  // A generic node with its own text and no element children is a text leaf worth reporting.
  return name !== '' && element.children.length === 0;
};

const SKIP = new Set(['noscript', 'script', 'style', 'template']);

const walk = (element: Element, depth: number, maxDepth: number): Node[] => {
  if (depth > maxDepth || SKIP.has(element.tagName.toLowerCase())) {
    return [];
  }
  // The indicator's own overlay must never appear in a snapshot of the page.
  if (element.id === 'claude-firefox-indicator') {
    return [];
  }
  if (!isVisible(element)) {
    return [];
  }

  const role = roleOf(element);
  const name = nameOf(element);
  const children = [...element.children].flatMap((child) => {
    return walk(child, depth + 1, maxDepth);
  });

  if (!isInteresting(element, role, name)) {
    return children;
  }

  return [{
    children,
    disabled: element.hasAttribute('disabled') || element.getAttribute('aria-disabled') === 'true',
    level: role === 'heading' ? element.tagName.toLowerCase().replace('h', '') : null,
    // A container's name is the concatenation of its descendants', which is noise once those
    // descendants are listed in their own right.
    name: children.length > 0 && !INTERACTIVE.has(element.tagName.toLowerCase()) ? '' : name,
    ref: refFor(element),
    role,
  }];
};

const render = (nodes: Node[], indent: string): string[] => {
  return nodes.flatMap((node) => {
    const parts = [`${indent}- ${node.role}`];
    if (node.name !== '') {
      parts.push(` "${node.name}"`);
    }
    if (node.level !== null) {
      parts.push(` level=${node.level}`);
    }
    parts.push(` [ref=${node.ref}]`);
    if (node.disabled) {
      parts.push(' disabled');
    }
    return [parts.join(''), ...render(node.children, `${indent}  `)];
  });
};

export const snapshot = (doc: Document, maxDepth = 25): string => {
  for (const [ref, weak] of refs) {
    if (weak.deref() === undefined) {
      refs.delete(ref);
    }
  }

  const body = doc.body as Element | null;
  if (body === null) {
    return '- document (empty)';
  }
  const lines = render(walk(body, 0, maxDepth), '  ');
  return [`- document "${clean(doc.title)}"`, ...lines].join('\n');
};
