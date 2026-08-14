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

const withinBudget = (width: number, height: number): boolean => {
  return width <= MAX_TARGET_PX && height <= MAX_TARGET_PX && tokensFor(width, height) <= MAX_TARGET_TOKENS;
};

// Largest size within both bounds, keeping the ratio. Never upscales.
export const fit = (width: number, height: number): [number, number] => {
  if (withinBudget(width, height)) {
    return [width, height];
  }

  // Search along the long edge, so the ratio drives the short one rather than the other way round.
  if (height > width) {
    const [fittedHeight, fittedWidth] = fit(height, width);
    return [fittedWidth, fittedHeight];
  }

  const ratio = width / height;
  let low = 1;
  let high = width;

  // `<` rather than `!==`: the two meet rather than cross, and a degenerate range must still terminate.
  while (low + 1 < high) {
    const candidate = Math.floor((low + high) / 2);
    if (withinBudget(candidate, Math.max(Math.round(candidate / ratio), 1))) {
      low = candidate;
    }
    else {
      high = candidate;
    }
  }

  return [low, Math.max(Math.round(low / ratio), 1)];
};
