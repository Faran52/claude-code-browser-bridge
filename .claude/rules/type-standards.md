# Type, Code, and Comment Standards

Load this file before any type tracing, code authoring, or test work. Build and verification steps
live in [CONTRIBUTING.md](../../CONTRIBUTING.md).

Enforced by `pnpm lint` wherever a rule can express it, and by review where none can.

## What will get a change rejected

- Anything that sends data anywhere, stores it outside the extension's own storage, or widens the
  manifest. `<all_urls>` stays optional and per-site.
- Any code execution in the extension. No `eval`, no `Function`, no remotely supplied script. The
  add-on store forbids it and the tool that needed it was removed.
- Suppression comments. No `eslint-disable`, no `@ts-ignore`, no `@ts-expect-error`, no
  `/* v8 ignore */`. Where a rule genuinely cannot be met, the exemption goes in `eslint.config.mjs`
  or `vitest.config.ts` with its reason written beside it, so there is one place to review.
- Documentation that no longer matches the code. If the two disagree, fix the disagreement rather
  than picking a third behaviour.

## Code

- Arrow functions only.
- Max line length 120. No `console` except `warn` and `error`, and only `error` in `src/server`.
- One exported concern per file, named after the file.
- Respect `prefers-color-scheme` and `prefers-reduced-motion`.
- Never communicate state through colour alone.

## Types

- Never use `any`, `unknown`, or `Record<string, unknown>`.
  - `unknown` is allowed only as the input of a narrowing type guard at a genuinely dynamic boundary
    with no upstream type: the SSE payload, a `postMessage` event, a native host reply. It must be
    narrowed before use. zod already returns typed data from `safeParse`; use it rather than casting
    the result back to a shape.
- Do not use casts to satisfy a type, including in tests. No `as X`, `as unknown as X`, `as never`.
- Trace a type through its consumers instead of assuming it.
- Name object shapes with an `interface` or `type` declaration after imports. No inline object type
  literals, no index signatures.
- A folder may publish a barrel `index.ts`. Import across a boundary through the barrel, and within a
  folder by relative path. A barrel publishes what crosses its boundary and nothing else.
- No logic in a barrel or an entry point. Those are excluded from coverage, so logic there is
  unproven.
- Keep the WebExtension APIs behind narrow interfaces where the shape differs by browser, rather
  than casting.

## Comments

- One line, never more. No block comments, no JSDoc, no paragraph above a declaration. If it takes a
  paragraph, the code needs a better name.
- Put it inline at the end of the line it explains where it fits inside the 120 column limit, and on
  the line directly above where it does not. Never split one comment across two lines.
- A comment explains why: the constraint, measurement, or bug behind the code. Delete comments that
  merely restate it, and comments a good name replaces. A comment that only labels a section goes.
- No em dashes, in comments or in user-facing strings.
- Do not put comments in test files. Test names carry the meaning.

## Tests

Load [testing.md](testing.md) before touching tests, mocks, or test setup.
