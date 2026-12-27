// Global test setup, wired from `vitest.config.ts`. Every global mock belongs here.

// happy-dom leaves this undefined where a browser answers null for a page that is not in a frame.
if (typeof window !== 'undefined') {
  Object.defineProperty(window, 'frameElement', {
    configurable: true,
    value: null,
  });
}

export {};
