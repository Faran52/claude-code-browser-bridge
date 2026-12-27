---
paths:
  - "**/*.test.ts"
  - "__mocks__/**/*"
  - "vitest.config.ts"
---

# Testing Rules

## Infrastructure

- Use Vitest with happy-dom. Colocate unit tests as `X.test.ts` beside their source.
- Use one Vitest import style consistently within each file.
- Fakes and global setup live in `__mocks__/`, published through its barrel. Import them as
  `@mocks`; never inline a copy.
- A test that needs a browser API happy-dom does not implement stubs it in the test file, never in
  the source. Source that exists to satisfy the test runner is a defect.

## Standard

- Use zero casts. Build real fixtures with DOM APIs and the typed browser fake.
- Test behaviour and integration. Assert text, roles, labels, attributes, and what appears or
  disappears. Do not assert private state or CSS class names.
- Do not put comments in a unit test. The test name says what it protects, and a helper that needs
  explaining wants a better name instead.
- Avoid redundancy. If two tests fail for the same edit, keep the stronger one.
- Keep one test file per source file. A file that declares only types and constants is covered by
  the test of whatever consumes it.
- Break the implementation and watch the relevant test fail before calling the test complete, then
  restore the implementation.
- Require 100 percent coverage on statements, branches, functions and lines.
- An unreachable branch is a finding to delete, not a gap to cover. Narrow the type until the branch
  cannot exist rather than writing a test that fabricates an impossible input.
- Never widen a module's public surface so a test can reach something. If a branch is only reachable
  through an exported-for-testing seam, the branch is the problem.
- Make meaningful state observable through accessible output or a stable attribute instead of
  inspecting implementation details.

## What no test covers

`pnpm check` never loads the extension into Firefox. The `firefox` CI job does, through `e2e/`: pairing,
`permissions.request()` behind a real click, input on a local page and coordinates at twice the pixel
density. Real sites and the look of the prompts are checked by hand before a release, as listed in
`README.md`. The unit suite proves the logic; it proves nothing about the browser.
