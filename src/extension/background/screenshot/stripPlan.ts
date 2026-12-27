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

// Firefox has no full-page capture API, so a tall page is scrolled, captured in strips, stitched.
export const MAX_STRIPS = 20;

// The last offset is clamped to where the page can actually scroll; the browser clamps it anyway.
export const planStrips = (metrics: PageMetrics): StripPlan => {
  const {
    devicePixelRatio: dpr,
    scrollHeight,
    viewportHeight,
    viewportWidth,
  } = metrics;

  const wanted = Math.max(1, Math.ceil(scrollHeight / viewportHeight));
  const count = Math.min(wanted, MAX_STRIPS);
  const furthest = Math.max(0, scrollHeight - viewportHeight);

  const offsets = Array.from({ length: count }, (_unused, index) => {
    return Math.min(index * viewportHeight, furthest);
  });

  const covered = Math.min(scrollHeight, Math.min((count - 1) * viewportHeight, furthest) + viewportHeight);

  const stripPlan: StripPlan = {
    canvasHeight: Math.round(covered * dpr),
    canvasWidth: Math.round(viewportWidth * dpr),
    offsets,
    truncated: wanted > MAX_STRIPS,
  };
  return stripPlan;
};
