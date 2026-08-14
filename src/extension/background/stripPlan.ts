export interface PageMetrics {
  devicePixelRatio: number;
  scrollHeight: number;
  scrollY: number;
  viewportHeight: number;
  viewportWidth: number;
}

export interface StripPlan {
  canvasHeight: number;
  canvasWidth: number;
  offsets: number[];
  truncated: boolean;
}

/** Firefox has no full-page capture API, so a tall page is scrolled, captured in strips, stitched. */
export const MAX_STRIPS = 20;

/**
 * Where to scroll for each strip, and how big the canvas has to be.
 *
 * The last offset is clamped to the furthest the page can actually scroll. Asking for
 * `strips * viewportHeight` would overshoot on any page that is not an exact multiple of the
 * viewport: the browser clamps the scroll, the capture shows a region lower than requested, and
 * drawing it at the requested offset duplicates a band and clips the tail.
 */
export const planStrips = (metrics: PageMetrics, maxStrips = MAX_STRIPS): StripPlan => {
  const {
    devicePixelRatio: dpr,
    scrollHeight,
    viewportHeight,
    viewportWidth,
  } = metrics;

  const wanted = Math.max(1, Math.ceil(scrollHeight / viewportHeight));
  const count = Math.min(wanted, maxStrips);
  const furthest = Math.max(0, scrollHeight - viewportHeight);

  const offsets = Array.from({ length: count }, (_unused, index) => {
    return Math.min(index * viewportHeight, furthest);
  });

  const covered = Math.min(scrollHeight, (offsets.at(-1) ?? 0) + viewportHeight);

  return {
    canvasHeight: Math.round(covered * dpr),
    canvasWidth: Math.round(viewportWidth * dpr),
    offsets,
    truncated: wanted > maxStrips,
  };
};
