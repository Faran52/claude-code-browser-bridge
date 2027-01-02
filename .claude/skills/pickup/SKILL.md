---
name: pickup
description: Use at the start of a new claude-code-browser-bridge session or after /clear, to resume the work from git and CI without the user retelling anything.
---

## State, loaded when this skill runs

!`git status -sb | head -5; git log --oneline -6; git worktree list`

!`gh run list --limit 6 2>/dev/null || true`

!`gh issue list --limit 10 2>/dev/null || true`

## Steps

1. Compare the commits, the CI runs and any live agents (ListAgents) with the state above. Where they disagree, the
   commits win: trust the commits.
2. This project is finished and has no ledger. Start only what the user asks for, or a red run on `main`; otherwise say
   that nothing is open.
3. Reply in two lines: what runs now, and what comes next or waits on the user.
