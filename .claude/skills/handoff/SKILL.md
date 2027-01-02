---
name: handoff
description: Use in claude-code-browser-bridge before /clear, a compaction or a task switch, or when the user closes the chat, so the next session resumes without anything being retold.
---

1. Gather the facts: `git status -sb`, `git log --oneline -10`, `git worktree list`, the CI runs, and live agents
   (ListAgents).
2. This project has no ledger. Work that is still open goes to the user in the reply: exact next step, files,
   uncommitted changes.
3. Name every agent that is still running and every question that waits on the user.
4. Agents still running report only to this session, so suggest a compaction, never /clear. With none running, suggest
   /clear, then `/pickup`.
5. Tell the user in one line that it is saved and which of the two fits.
