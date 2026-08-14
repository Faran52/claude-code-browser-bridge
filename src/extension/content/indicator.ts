import type { JsonObject } from '@lib/protocol';

// Automation overlay in a closed shadow root, so page CSS cannot reach it.

export interface Concealed extends JsonObject {
  indicator: 'hidden' | 'visible';
}

const HOST_ID = 'claude-firefox-indicator';
const TRAVEL_MS = 180;

let root: ShadowRoot | null = null;
let host: HTMLElement | null = null;
let cursor: HTMLElement | null = null;
let glow: HTMLElement | null = null;

const reducedMotion = (): boolean => {
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
};

const ensure = (): ShadowRoot | null => {
  if (root !== null) {
    return root;
  }
  const html = document.querySelector('html');
  if (html === null) {
    return null;
  }

  host = document.createElement('div');
  host.id = HOST_ID;
  host.style.cssText = 'all:initial;position:fixed;inset:0;pointer-events:none;z-index:2147483647;';
  html.appendChild(host);

  root = host.attachShadow({ mode: 'closed' });

  // Node by node rather than innerHTML: AMO's reviewer tooling flags any innerHTML assignment.
  const style = document.createElement('style');
  style.textContent = STYLE;
  cursor = document.createElement('div');
  cursor.className = 'cursor';
  glow = document.createElement('div');
  glow.className = 'glow';
  root.append(style, cursor, glow);

  return root;
};

const STYLE = `
  .cursor {
    position: fixed; width: 18px; height: 18px; margin: -9px 0 0 -9px;
    border-radius: 50%; border: 2px solid #d97757; background: rgba(217,119,87,.25);
    opacity: 0; transition: opacity .12s ease, transform ${String(TRAVEL_MS)}ms ease;
  }
  .cursor.on { opacity: 1; }
  .ripple {
    position: fixed; width: 12px; height: 12px; margin: -6px 0 0 -6px;
    border-radius: 50%; border: 2px solid #d97757; animation: pop .45s ease-out forwards;
  }
  @keyframes pop {
    from { transform: scale(.4); opacity: .9; }
    to   { transform: scale(3.2); opacity: 0; }
  }
  .glow {
    position: fixed; inset: 0; opacity: 0; transition: opacity .2s ease;
    box-shadow: inset 0 0 0 3px rgba(217,119,87,.55);
  }
  .glow.on { opacity: 1; }
  @media (prefers-reduced-motion: reduce) {
    .cursor { transition: none; }
    .ripple { animation-duration: .01ms; }
  }
`;

export const setBusy = (busy: boolean): void => {
  ensure();
  glow?.classList.toggle('on', busy);
  if (!busy) {
    cursor?.classList.remove('on');
  }
};

// Move the cursor onto an element and resolve once it has arrived, so the user sees the travel.
export const pointAt = async (element: Element): Promise<void> => {
  const shadow = ensure();
  if (shadow === null || cursor === null) {
    return;
  }

  const rect = element.getBoundingClientRect();
  const x = rect.left + rect.width / 2;
  const y = rect.top + rect.height / 2;

  cursor.classList.add('on');
  cursor.style.transform = `translate(${String(x)}px, ${String(y)}px)`;

  if (!reducedMotion()) {
    await new Promise((resolve) => {
      setTimeout(resolve, TRAVEL_MS);
    });
  }
};

// Hidden before a capture: otherwise the model can aim at the marker showing where it last aimed.
export const conceal = (visible: boolean): Concealed => {
  ensure();
  host?.style.setProperty('visibility', visible ? 'visible' : 'hidden');
  return { indicator: visible ? 'visible' : 'hidden' };
};

export const ripple = (x: number, y: number): void => {
  const shadow = ensure();
  if (shadow === null) {
    return;
  }
  const dot = document.createElement('div');
  dot.className = 'ripple';
  dot.style.transform = `translate(${String(x)}px, ${String(y)}px)`;
  shadow.appendChild(dot);
  setTimeout(() => {
    dot.remove();
  }, 500);
};
