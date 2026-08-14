import {
  describe,
  expect,
  it,
} from 'vitest';

import { fit } from './sizing';

describe('fit', () => {
  it('leaves an image that already fits alone', () => {
    expect(fit(800, 600)).toEqual([800, 600]);
  });

  it('never upscales a small image', () => {
    expect(fit(100, 50)).toEqual([100, 50]);
  });

  it('shrinks an image that passes the pixel cap but blows the token budget', () => {
    expect(fit(1568, 1568)).toEqual([1092, 1092]);
  });

  it('shrinks a wide image to the largest size still inside the budget', () => {
    expect(fit(3840, 2160)).toEqual([1456, 819]);
  });

  it('handles a tall image by searching along its long edge', () => {
    expect(fit(2160, 3840)).toEqual([819, 1456]);
  });

  it('shrinks a portrait image that only its height puts over the pixel cap', () => {
    expect(fit(1000, 2000)).toEqual([784, 1568]);
  });

  it('keeps the aspect ratio within a pixel', () => {
    const [width, height] = fit(3000, 2000);
    expect(Math.abs(width / height - 1.5)).toBeLessThan(0.01);
  });

  it('never returns a zero edge for an extreme ratio', () => {
    expect(fit(4000, 2)).toEqual([1568, 1]);
  });
});
