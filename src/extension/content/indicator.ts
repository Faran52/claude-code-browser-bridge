import type { JsonObject } from '@lib/protocol';
import type { Point } from './types';

// Automation overlay in a closed shadow root, so page CSS cannot reach it.

export interface Concealed extends JsonObject {
  indicator: 'hidden' | 'visible';
}

const FADE_MS = 500;

const HOST_ID = 'claude-code-browser-bridge-indicator';
const SVG = 'http://www.w3.org/2000/svg';
const TRAVEL_MS = 240;

// Quick commands start and end between two paints, and Claude thinks between them, so the overlay outlasts each one.
const HOLD_MS = 6000;

let root: ShadowRoot | null = null;
let host: HTMLElement | null = null;
let cursor: HTMLElement | null = null;
let glow: HTMLElement | null = null;
let stepLabel: HTMLElement | null = null;
let leaving: ReturnType<typeof setTimeout> | undefined;

const reducedMotion = (): boolean => {
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
};

const moveTo = (pointer: HTMLElement, { x, y }: Point): void => {
  pointer.style.transform = `translate(${String(x)}px, ${String(y)}px)`;
};

// The tip sits at the origin of the drawing, so that it lands exactly on the point.
const drawPointer = (): SVGSVGElement => {
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', '-2 -2 20 22');
  const shape = document.createElementNS(SVG, 'path');
  shape.setAttribute('d', 'M0 0 L16 8.5 L8.8 10.6 L5.6 17.4 Z');
  svg.append(shape);
  return svg;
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
  host.setAttribute('aria-hidden', 'true');
  host.style.cssText = 'all:initial;position:fixed;inset:0;pointer-events:none;z-index:2147483647;';
  html.appendChild(host);

  root = host.attachShadow({ mode: 'closed' });

  // Node by node rather than innerHTML: AMO's reviewer tooling flags any innerHTML assignment.
  const style = document.createElement('style');
  style.textContent = STYLE;
  cursor = document.createElement('div');
  cursor.className = 'cursor';
  cursor.append(drawPointer());

  // In view from the first command, before there is anything to point at.
  moveTo(cursor, {
    x: window.innerWidth / 2,
    y: window.innerHeight / 2,
  });

  glow = document.createElement('div');
  glow.className = 'glow';
  const tag = document.createElement('div');
  tag.className = 'tag';
  const title = document.createElement('strong');
  title.textContent = 'Claude Code is working here';
  stepLabel = document.createElement('span');
  tag.append(title, stepLabel);
  root.append(style, glow, tag, cursor);

  return root;
};

const STYLE = `
  .cursor {
    position: fixed; top: 0; left: 0; opacity: 0;
    transition: opacity .2s ease, transform ${String(TRAVEL_MS)}ms ease;
  }
  .cursor.on { opacity: 1; }
  .cursor svg {
    display: block; width: 30px; height: 33px; margin: -3px 0 0 -3px;
    overflow: visible; filter: drop-shadow(0 1px 2px rgba(0,0,0,.45));
  }
  .cursor path { fill: #d97757; stroke: #fff; stroke-width: 1.4; stroke-linejoin: round; }
  .ripple {
    position: fixed; width: 12px; height: 12px; margin: -6px 0 0 -6px;
    border-radius: 50%; border: 2px solid #d97757; animation: pop .45s ease-out forwards;
  }
  @keyframes pop {
    from { transform: scale(.4); opacity: .9; }
    to   { transform: scale(3.2); opacity: 0; }
  }
  .glow {
    position: fixed; inset: 0;
    box-shadow: inset 0 0 0 3px #d97757, inset 0 0 22px rgba(217,119,87,.45);
  }
  .tag {
    position: fixed; bottom: 16px; left: 50%; transform: translateX(-50%);
    display: flex; gap: 8px; padding: 7px 14px; border-radius: 999px; border: 1px solid #d97757;
    background: #1f1e1c; color: #f0efea; white-space: nowrap;
    font: 13px/1.4 system-ui, sans-serif; box-shadow: 0 3px 12px rgba(0,0,0,.3);
  }
  .tag strong { font-weight: 600; }
  .tag span { color: #c9c8c1; }
  .tag span:empty { display: none; }
  .glow, .tag { opacity: 0; transition: opacity .2s ease; }
  .glow.on, .glow.on + .tag { opacity: 1; }
  @media (prefers-reduced-motion: reduce) {
    .cursor, .glow, .tag { transition: none; }
    .ripple { animation-duration: .01ms; }
  }
`;

const leave = (): void => {
  glow?.classList.remove('on');
  cursor?.classList.remove('on');
};

export const prime = (): void => {
  ensure();
};

// A command with nothing worth naming keeps the last step on show.
export const begin = (step?: string): void => {
  ensure();
  clearTimeout(leaving);
  glow?.classList.add('on');
  cursor?.classList.add('on');

  if (stepLabel !== null && step !== undefined) {
    stepLabel.textContent = step;
  }
};

export const end = (): void => {
  clearTimeout(leaving);
  leaving = setTimeout(leave, HOLD_MS);
};

// Resolves once the cursor has arrived, so the user sees the travel. Nobody sees it in a hidden tab.
export const pointAt = async (point: Point): Promise<void> => {
  ensure();

  if (cursor === null) {
    return;
  }

  cursor.classList.add('on');
  moveTo(cursor, point);

  if (!reducedMotion() && document.visibilityState === 'visible') {
    await new Promise((resolve) => {
      setTimeout(resolve, TRAVEL_MS);
    });
  }
};

// Hidden before a capture: otherwise the model can aim at the marker showing where it last aimed.
export const conceal = (visible: boolean): Concealed => {
  ensure();
  host?.style.setProperty('visibility', visible ? 'visible' : 'hidden');
  const concealed: Concealed = { indicator: visible ? 'visible' : 'hidden' };
  return concealed;
};

export const ripple = (x: number, y: number): void => {
  const shadow = ensure();

  if (shadow === null) {
    return;
  }

  const dot = document.createElement('div');
  dot.className = 'ripple';
  // Not a transform: the animation sets that, and would play in the corner of the page.
  dot.style.left = `${String(x)}px`;
  dot.style.top = `${String(y)}px`;
  shadow.appendChild(dot);

  setTimeout(() => {
    dot.remove();
  }, FADE_MS);
};
