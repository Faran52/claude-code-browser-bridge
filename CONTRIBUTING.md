# Contributing

claude-code-browser-bridge is a Firefox extension and an MCP server with no backend and no accounts. The
extension makes no request of its own except to a loopback server the user started, authenticated by
a token the native messaging host hands it.

## Getting set up

Node 26.8.1 and pnpm 12.1 or newer (the published package itself runs on Node 24); `corepack enable` picks up the pinned version.

```bash
pnpm install
pnpm check                                 # lint, typecheck, production build, tests
pnpm exec vitest run --coverage            # 100 percent on all four metrics
pnpm exec web-ext lint --source-dir dist   # add-on validation
```

CI runs `pnpm check` on every push, and it has to pass before a change is ready.

## Building the artifacts

```bash
pnpm build          # writes dist/ (the extension) and dist-server/ (the MCP server)
pnpm start          # web-ext run, scratch profile
```

`dist/` is what becomes the `.xpi`; `dist-server/` is what Claude Code spawns. CI publishes the
server to npm, with no token: set the version in `package.json` and `public/manifest.json`, describe it in
`CHANGELOG.md`, then push `main` to a branch named after it, such as `v1.2.0`.

## Standards

Code, type and comment rules: [.claude/rules/type-standards.md](.claude/rules/type-standards.md).
Testing rules: [.claude/rules/testing.md](.claude/rules/testing.md).
