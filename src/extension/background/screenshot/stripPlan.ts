import type { PageMetrics } from '@lib/protocol';

export interface StripPlan {
  canvasHeight: number;
  canvasWidth: number;
  offsets: number[];
  truncated: boolean;
}

// Firefox has no full-page capture API, so a tall page is scrolled, captured in strips, stitched.
export const MAX_STRIPS = 20;

// Firefox draws nothing at all on a canvas with a longer side than this.
const MAX_CANVAS_PX = 32_767;

// The last offset is clamped to where the page can actually scroll; the browser clamps it anyway.
export const planStrips = (metrics: PageMetrics): StripPlan => {
  const {
    devicePixelRatio: dpr,
    scrollHeight,
    viewportHeight,
    viewportWidth,
  } = metrics;

  const wanted = Math.max(1, Math.ceil(scrollHeight / viewportHeight));
  const drawable = Math.max(1, Math.floor(MAX_CANVAS_PX / (viewportHeight * dpr)));
  const count = Math.min(wanted, MAX_STRIPS, drawable);
  const furthest = Math.max(0, scrollHeight - viewportHeight);

  const offsets = Array.from({ length: count }, (_unused, index) => {
    return Math.min(index * viewportHeight, furthest);
  });

  const covered = Math.min(scrollHeight, Math.min((count - 1) * viewportHeight, furthest) + viewportHeight);

  const stripPlan: StripPlan = {
    canvasHeight: Math.round(covered * dpr),
    canvasWidth: Math.round(viewportWidth * dpr),
    offsets,
    truncated: wanted > count,
  };
  return stripPlan;
};
