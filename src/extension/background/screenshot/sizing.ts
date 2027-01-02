// A vision model bills by 28px tiles, so 1568x1568 clears a longest-edge check and still costs twice the budget.

const MAX_TARGET_PX = 1568;
const MAX_TARGET_TOKENS = 1568;
const PX_PER_TOKEN = 28;

const tiles = (px: number): number => {
  return Math.floor((px - 1) / PX_PER_TOKEN) + 1;
};

const tokensFor = (width: number, height: number): number => {
  return tiles(width) * tiles(height);
};

// Largest size within both bounds, keeping the ratio. Never upscales, and no edge goes under one pixel.
export const fit = (width: number, height: number): [number, number] => {
  const longest = Math.max(width, height, 1);

  const scaled = (px: number, edge: number): number => {
    const rounded = Math.round(px * edge / longest);
    return Math.max(rounded, 1);
  };

  const edges = Array.from({ length: Math.min(longest, MAX_TARGET_PX) }, (_, index) => {
    return index + 1;
  });

  const withinBudget = edges
    .filter((edge) => {
      const tokens = tokensFor(scaled(width, edge), scaled(height, edge));
      return tokens <= MAX_TARGET_TOKENS;
    });

  const edge = Math.max(...withinBudget);
  const size: [number, number] = [scaled(width, edge), scaled(height, edge)];
  return size;
};
