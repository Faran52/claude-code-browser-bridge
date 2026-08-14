import {
  describe,
  expect,
  it,
} from 'vitest';

import { MAX_STRIPS, planStrips } from './stripPlan';

import type { PageMetrics } from './stripPlan';

const page = (overrides: Partial<PageMetrics> = {}): PageMetrics => {
  return {
    devicePixelRatio: 1,
    scrollHeight: 2000,
    scrollY: 0,
    viewportHeight: 800,
    viewportWidth: 1000,
    ...overrides,
  };
};

describe('planStrips', () => {
  it('clamps the last offset to the furthest the page can scroll', () => {
    // 2000/800 needs three strips, but the page stops scrolling at 1200. Asking for 1600 would
    // capture rows 1200-2000 and paint them at 1600 — a duplicated band and a clipped tail.
    expect(planStrips(page()).offsets).toEqual([0, 800, 1200]);
  });

  it('covers the page exactly, with no clipped tail', () => {
    const plan = planStrips(page());
    const last = plan.offsets.at(-1)!;

    expect(last + 800).toBe(2000);
    expect(plan.canvasHeight).toBe(2000);
  });

  it('needs no clamping when the height is a whole number of viewports', () => {
    expect(planStrips(page({ scrollHeight: 1600 })).offsets).toEqual([0, 800]);
  });

  it('returns a single offset for a page that fits in the viewport', () => {
    const plan = planStrips(page({ scrollHeight: 500 }));

    expect(plan.offsets).toEqual([0]);
    expect(plan.canvasHeight).toBe(500);
  });

  it('handles a page exactly one viewport tall', () => {
    expect(planStrips(page({ scrollHeight: 800 })).offsets).toEqual([0]);
  });

  it('scales the canvas by the device pixel ratio', () => {
    const plan = planStrips(page({ devicePixelRatio: 2, scrollHeight: 1600 }));

    expect(plan.canvasWidth).toBe(2000);
    expect(plan.canvasHeight).toBe(3200);
  });

  it('reports truncation rather than silently cropping a very long page', () => {
    const plan = planStrips(page({ scrollHeight: 800 * 50 }));

    expect(plan.offsets).toHaveLength(MAX_STRIPS);
    expect(plan.truncated).toBe(true);
  });

  it('does not claim truncation when everything fits', () => {
    expect(planStrips(page()).truncated).toBe(false);
  });

  it('never plans zero strips', () => {
    expect(planStrips(page({ scrollHeight: 0 })).offsets).toEqual([0]);
  });

  it('sizes the canvas from the viewport alone when a caller allows no strips', () => {
    // Only reachable by passing maxStrips explicitly, which the screenshot path never does — but
    // an empty offsets list must not make the canvas height NaN.
    const plan = planStrips(page({ devicePixelRatio: 2 }), 0);

    expect(plan.offsets).toEqual([]);
    expect(plan.canvasHeight).toBe(1600);
    expect(plan.truncated).toBe(true);
  });
});
