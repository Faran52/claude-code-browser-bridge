---
name: verify-claude-md
description: 'Review a diff against .claude/rules for violations ESLint and tsc cannot catch. Use when finishing code changes, before a commit or PR, or when the user says "verify claude.md", "check my diff against the rules", or "run the verifier".'
---

# verify-claude-md

The semantic second pass after implementation. ESLint and `tsc` catch syntax and type errors; this
catches rule drift. Report by default; edit only after the user approves.

## Scope

- Review unstaged and staged diffs, not the whole repository.
- Touched files are brought fully into compliance, pre-existing debt included. A file you edited is
  a file you own.
- This does not replace `pnpm check`, which runs in CI on every push. The rules are in
[type-standards.md](../../rules/type-standards.md) and [testing.md](../../rules/testing.md).

## Workflow

1. Scope the diff: `git diff --name-only`, `git diff`, `git diff --staged`.
2. Inspect hunks, following consumers when a change can silently break them.
3. Report findings, bugs first, grouped by file, with `file:line`, rule, problem, concrete fix.
4. Wait for approval. Offer all, selected, or none.
5. After approved edits, run lint, types and the touched tests. CI runs the full check.

## Report format

| # | File | Rule | Finding | Fix |
|---|---|---|---|---|

If clean, say so plainly and name any check that was not run.

## Review map

| Area | What to look for |
|---|---|
| Types | `any`, `unknown`, `Record<string, unknown>`, casts anywhere including tests, inline object type literals, index signatures |
| zod | a `safeParse` result cast back to a shape instead of using the typed `parsed.data` |
| Comments | block comments, JSDoc, multi-line runs, comments restating code, any comment in a test file, em dashes |
| Boundaries | logic in a barrel or entry point, a barrel exporting what only its own folder uses, an export widened so a test can reach it |
| Coverage | a branch that cannot execute, a test fabricating an impossible input, a coverage exclusion hiding real logic |
| Extension | `eval` or `Function` anywhere in `src/extension`, a widened manifest, `<all_urls>` moved out of optional |
| Workarounds | source that exists to satisfy happy-dom rather than a browser, a defensive branch standing in for an unclear contract |
| Hazards | coordinate mapping changed without the retina case considered, an `await` inserted before `permissions.request()` |

## Decision rules

- A violation in a file this diff did not touch is not a required fix; say it exists and move on.
- If a touched change exposes a broken consumer, the consumer is part of the touched surface.
- If the correct fix needs a user decision, ask rather than weakening the rule.
- If a rule seems wrong, say so explicitly. Never suggest `eslint-disable`, `@ts-ignore`, a cast, or
  `--no-verify`.
