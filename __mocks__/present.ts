/**
 * Narrows away a `null` or `undefined` a test knows cannot happen, by checking rather than asserting.
 *
 * `document.querySelector('button')!` reads as "trust me"; when the selector stops matching, the test fails somewhere
 * later with `Cannot read properties of null`, naming neither the selector nor the line. This throws at the point the
 * assumption breaks and says what was missing, and it satisfies `no-non-null-assertion` honestly rather than by
 * exemption.
 */
export const present = <T>(value: T | null | undefined, what = 'value'): T => {
  if (value === null || value === undefined) {
    throw new Error(`expected ${what} to be present`);
  }

  return value;
};
