# claude-code-browser-bridge

A Firefox MV3 extension plus an MCP server that let Claude Code read and drive pages. No backend,
no accounts, no telemetry. The extension talks only to a server on loopback that the user started.

## Source of truth

- What the tool does, its limits and its real-browser validation status: `README.md`
- Type, code and comment rules: `.claude/rules/type-standards.md`
- Testing rules: `.claude/rules/testing.md`
- Build and verification steps: `CONTRIBUTING.md`
- Dependency versions and scripts: root `package.json`

Read both rule files before implementation. If documentation and code disagree, stop and resolve the
disagreement rather than inventing a third behavior.

## Engineering constraints

- Use pnpm only and Node 26 to develop. The published package has to run on Node 24.
- Keep TypeScript pinned to the version declared in `package.json`.
- Use arrow functions. TypeScript files are camelCase; source folders are kebab-case.
- One package, no workspace. Keep `src/lib` free of browser and Node APIs, `src/extension` the only
  WebExtension-aware layer, and `src/server` the only Node-aware layer.
- Tool and parameter names mirror Claude in Chrome's exactly, including snake_case `ref_id` and
  `max_chars`. Do not tidy them. Descriptions are written in our own words, never copied.
- No code execution in the extension. No `eval`, no `Function`, no remotely supplied script.
- Keep everything local. No telemetry, accounts, backend or remote runtime code. `<all_urls>` stays
  in `optional_host_permissions`, requested per site or, via Allow all sites, all at once — always
  inside the click's own task, never silently at install.
- A commit runs the quick checks on the staged files. The full `pnpm check` runs in CI on every push, so do not run it before a commit.
- e2e runs in CI on every push. The mutation audit runs only in CI, by hand: `gh workflow run audit`. A miss is a
  missing test or code to improve, never an exception.
- Pushing a `v*` branch publishes to npm, so push one only when the user asks for a release.
- Stage only files you changed, by explicit path.
- Touched files are brought fully into compliance, pre-existing debt included. A file you edited is
  a file you own. Untouched files are accepted debt, not a template.

## Git safety

Do not use `git stash`, `--no-verify`, `--amend`, `git add -A`, `git add --all`, or `git add .`.
Do not overwrite unrelated work. Use a throwaway worktree for baseline comparisons when needed.

## Things that will bite

- Screenshots are captured in device pixels and downscaled under a token budget. Coordinates arrive
  in screenshot pixels and are mapped back per tab in `background/screenshot/viewportMap.ts`. Wrong
  here means every click is wrong by a constant factor, and only on retina displays.
- Two independent gates guard every tab: it must be in this session's tab group, and its origin must
  be one the user approved.
- Input is synthetic DOM events. Firefox has no debugger API, so `isTrusted` is always false.
- `permissions.request()` only works inside a click's own task. One `await` before it breaks site
  approval, and no unit test can catch that.
