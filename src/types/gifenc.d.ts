// gifenc ships no types. Only the four entry points this project uses are described.
declare module 'gifenc' {
  export interface GifEncoder {
    bytes: () => Uint8Array;
    finish: () => void;
    writeFrame: (
      index: Uint8Array,
      width: number,
      height: number,
      options: { delay?: number;
        palette: number[][]; },
    ) => void;
  }

  export const GIFEncoder: () => GifEncoder;
  export const quantize: (rgba: Uint8ClampedArray, maxColors: number) => number[][];
  export const applyPalette: (rgba: Uint8ClampedArray, palette: number[][]) => Uint8Array;
}
