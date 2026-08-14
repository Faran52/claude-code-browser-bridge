---
paths:
  - "CLAUDE.md"
  - "AGENTS.md"
  - "CONTRIBUTING.md"
  - "README.md"
  - ".claude/**/*.md"
---

# Documentation Rules

- Keep root `CLAUDE.md` under 200 lines; it is always loaded. It points at sources of truth and
  states project hazards, nothing more.
- Rules live under `.claude/rules/`, once each. `CONTRIBUTING.md` carries build and verification
  steps only, and links to them. Two copies drift.
- Use skills for task-specific workflows and review checklists, not for standards.
- Do not use `@` imports to shrink root context; imports still load at launch.
- `README.md` is the public promise for behavior, limits and privacy. Change it in the same commit as
  the behavior it describes.
