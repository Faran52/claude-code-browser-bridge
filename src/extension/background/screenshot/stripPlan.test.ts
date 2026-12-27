import {
  describe,
  expect,
  it,
} from 'vitest';

import { present } from '@mocks/present';

import { MAX_STRIPS, planStrips } from './stripPlan';

import type { PageMetrics } from '@lib/protocol';

const page = (overrides: Partial<PageMetrics> = {}): PageMetrics => {
  const pageMetrics: PageMetrics = {
    devicePixelRatio: 1,
    scrollHeight: 2000,
    scrollY: 0,
    viewportHeight: 800,
    viewportWidth: 1000,
    ...overrides,
  };
  return pageMetrics;
};

describe('planStrips', () => {
  it('clamps the last offset to the furthest the page can scroll', () => {
    const pageResult = page();

    expect(planStrips(pageResult).offsets).toEqual([
      0,
      800,
      1200,
    ]);
  });

  it('covers the page exactly, with no clipped tail', () => {
    const plan = planStrips(page());
    const last = present(plan.offsets.at(-1));

    expect(last + 800).toBe(2000);
    expect(plan.canvasHeight).toBe(2000);
  });

  it('needs no clamping when the height is a whole number of viewports', () => {
    const pageResult = page({ scrollHeight: 1600 });
    expect(planStrips(pageResult).offsets).toEqual([0, 800]);
  });

  it('returns a single offset for a page that fits in the viewport', () => {
    const plan = planStrips(page({ scrollHeight: 500 }));

    expect(plan.offsets).toEqual([0]);
    expect(plan.canvasHeight).toBe(500);
  });

  it('handles a page exactly one viewport tall', () => {
    const pageResult = page({ scrollHeight: 800 });
    expect(planStrips(pageResult).offsets).toEqual([0]);
  });

  it('scales the canvas by the device pixel ratio', () => {
    const plan = planStrips(page({
      devicePixelRatio: 2,
      scrollHeight: 1600,
    }));

    expect(plan.canvasWidth).toBe(2000);
    expect(plan.canvasHeight).toBe(3200);
  });

  it('reports truncation rather than silently cropping a very long page', () => {
    const plan = planStrips(page({ scrollHeight: 800 * 50 }));

    expect(plan.offsets).toHaveLength(MAX_STRIPS);
    expect(plan.truncated).toBe(true);
  });

  it('does not claim truncation when everything fits', () => {
    const pageResult = page();
    expect(planStrips(pageResult).truncated).toBe(false);
  });

  it('never plans zero strips', () => {
    const pageResult = page({ scrollHeight: 0 });
    expect(planStrips(pageResult).offsets).toEqual([0]);
  });

  it('stops short of a canvas Firefox would leave blank', () => {
    const plan = planStrips(page({
      devicePixelRatio: 2,
      scrollHeight: 100_000,
      viewportHeight: 1500,
    }));

    expect(plan.canvasHeight).toBeLessThanOrEqual(32_767);
    expect(plan.truncated).toBe(true);
  });
});
