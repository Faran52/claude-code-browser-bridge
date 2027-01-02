---
name: agent-brief
description: Use whenever an agent is about to be started on claude-code-browser-bridge work. Builds a small, complete brief so the agent does not explore and stays under its context limit.
---

Agents start only when the user allows them, two at most.

## Build the brief

1. Size it: one or two related items that end in one or two commits. Checks and sweeps get an agent of their own.
2. Collect what the user asked for, in full, and the exact files, helpers, tests and commands. Settle shared choices here: the agent makes none.
3. Write it to `/tmp/lanes/<name>.md`, facts first and the task last, with the worktree it works in. Two agents never
   share a worktree.
4. Start it with `subagent_type: "opus-medium"`, never Sonnet. The prompt names the brief file and nothing else.

## Rules to paste into every brief

- The limit is 150K tokens. Keep output small, read no file twice, and near 130K stop at the next green commit.
- Read CLAUDE.md and the files of `.claude/rules/` that match the files touched.
- Checks: `pnpm lint:fix`, `pnpm typecheck` and the touched tests (`pnpm vitest run <files> --maxWorkers=2`), one at a time. The full check, audit and e2e run only in CI.
- Commit each green piece: `git -C <folder> add <paths>`, then `git -C <folder> commit -F <file>` in a call of its own.
  No push, `--amend`, `--no-verify`, `git stash`, `git reset`, `git add -A` or attribution lines.
- No workarounds and no suppressed rules: fix the layer that owns the behaviour. An unsettled point comes back as a
  QUESTION while the rest goes on. Start no agents.
- Report in under 40 lines: commits, checks with their results, questions, and a resume note if work is left.

## After the report

Read the diff before joining it, run the touched tests, report what is left, and start the next batch as a fresh agent.
