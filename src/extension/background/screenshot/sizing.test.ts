import {
  describe,
  expect,
  it,
} from 'vitest';

import { fit } from './sizing';

describe('fit', () => {
  it('leaves an image that already fits alone', () => {
    const fitted = fit(800, 600);
    expect(fitted).toEqual([800, 600]);
  });

  it('never upscales a small image', () => {
    const fitted = fit(100, 50);
    expect(fitted).toEqual([100, 50]);
  });

  it('shrinks an image that passes the pixel cap but blows the token budget', () => {
    const fitted = fit(1568, 1568);
    expect(fitted).toEqual([1092, 1092]);
  });

  it('shrinks a wide image to the largest size still inside the budget', () => {
    const fitted = fit(3840, 2160);
    expect(fitted).toEqual([1456, 819]);
  });

  it('handles a tall image by searching along its long edge', () => {
    const fitted = fit(2160, 3840);
    expect(fitted).toEqual([819, 1456]);
  });

  it('shrinks a portrait image that only its height puts over the pixel cap', () => {
    const fitted = fit(1000, 2000);
    expect(fitted).toEqual([784, 1568]);
  });

  it('shrinks a sliver that is over the pixel cap on its long edge alone', () => {
    const upright = fit(28, 2000);
    expect(upright).toEqual([22, 1568]);
    const lying = fit(2000, 28);
    expect(lying).toEqual([1568, 22]);
  });

  it('gives a tall image the same size as the wide one it is on its side', () => {
    const upright = fit(703, 1569);
    expect(upright).toEqual([703, 1568]);
    const lying = fit(1569, 703);
    expect(lying).toEqual([1568, 703]);
  });

  it('keeps the aspect ratio within a pixel', () => {
    const [width, height] = fit(3000, 2000);
    const absResult = Math.abs(width / height - 1.5);
    expect(absResult).toBeLessThan(0.01);
  });

  it('never returns a zero edge for an extreme ratio', () => {
    const fitted = fit(4000, 2);
    expect(fitted).toEqual([1568, 1]);
  });

  it('gives a region thinner than a pixel one pixel', () => {
    const line = fit(0, 600);
    expect(line).toEqual([1, 600]);
    const point = fit(0, 0);
    expect(point).toEqual([1, 1]);
  });
});
