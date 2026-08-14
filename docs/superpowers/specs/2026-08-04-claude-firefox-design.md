# claude-firefox — design

**Date:** 2026-08-04
**Status:** proposed

A Firefox extension plus MCP server that lets Claude Code drive the browser. Written in strict
TypeScript end to end.

## 1. Goal and non-goals

**Goal.** Claude Code connects to Firefox and drives real pages: read the page, click, type,
navigate, observe console and network. Connection should need no manual steps beyond a one-time
pairing.

**Non-goals.**

- No chat UI. Anthropic's sidepanel is an `<iframe>` onto `https://claude.ai/cic/new`, a page they
  host and gate. It cannot be ported: Firefox partitions third-party iframe cookies under Total
  Cookie Protection, and `moz-extension://` origins get a fresh random UUID per install, so there is
  no stable origin to allowlist. Decided in brainstorming; not revisited here.
- No Anthropic branding, assets, or bundled code.
- No headless mode in v1.

**Reference material.** Two codebases were read, neither is a dependency:

- `fcoeoabgfenejglbffodgkkbkcdhcgfn` — Anthropic's Chrome extension. Proprietary and minified. We
  reimplement observed behaviour from description; we do not transliterate their source.
- `ClaudeCodeBrowser` — a third-party MIT project (Andre Watson / Ligandal). Useful as a checklist
  of what tools to expose. Any logic genuinely derived from it carries its copyright notice in
  `NOTICE`.

## 2. Platform findings that constrain the design

Measured on **Firefox 153.0.1 / macOS**, 2026-08-04. Spike source: throwaway, not retained.

| Finding | Result | Consequence |
|---|---|---|
| `ws://127.0.0.1` from MV3 event page | Refused at +0.1s, **close code 1015** | WebSocket transport unavailable |
| `ws://localhost` (control) | Identical, 1015 | Not host permissions, not loopback — the scheme |
| `http://` fetch to loopback | Works | HTTP family is viable |
| `EventSource` over `http://` loopback | Works, open 70s+, `lastEventId` populated | **SSE is the transport** |
| Event page, DOM activity only | **Dead at exactly 30.0s** | `fetch`/`setTimeout` do not reset the idle timer |
| Event page + `alarms` @ `periodInMinutes: 0.34` | Alive indefinitely (130s+, no reboot) | One alarm is the whole keepalive |

Close code 1015 is a TLS handshake failure: Firefox upgrades `ws://` to `wss://` from an MV3
extension page, then fails TLS against a plain-TCP server.

Two further platform facts, from documentation rather than measurement:

- Firefox MV3 has **no `service_worker`**; background is `background.scripts`, an event page. The
  idle timer defaults to 30s (`extensions.background.idle.timeout`, min 0.1s, max 300s) and resets
  only on *extension* events.
- Firefox 127+ grants `host_permissions` at install and lets users revoke per-site at any time.
  Every host access must therefore be checked at call time, never assumed.

Chrome needs none of this: since Chrome 116 WebSocket activity extends service worker lifetime, and
since Chrome 105 `connectNative` keeps it alive outright. Anthropic's extension pins
`"minimum_chrome_version": "116"` and carries no keepalive code at all. That divergence is the
single biggest reason this is a reimplementation and not a port.

## 3. Architecture

```
Claude Code
    │ stdio (MCP)
    ▼
┌──────────────────────────────────────────┐
│ claude-firefox server  (Node, TS)        │
│   @modelcontextprotocol/sdk              │
│   http.Server on 127.0.0.1:8765          │
│     GET  /events   SSE — commands out    │
│     POST /result   results in            │
│     POST /pair     pairing handshake     │
│   command queue (bounded by tool timeout)│
└──────────────────────────────────────────┘
    ▲ SSE + fetch
    │
┌──────────────────────────────────────────┐
│ extension (MV3 event page)               │
│   EventSource + fetch + 20s alarm        │
│   command router, permission gate        │
└──────────────────────────────────────────┘
    │ tabs.sendMessage
    ▼
┌──────────────────────────────────────────┐
│ content script (IIFE, all frames)        │
│   a11y ref map, actions, observers,      │
│   visual indicator                       │
└──────────────────────────────────────────┘
```

Two processes, one language. Claude Code spawns the server; the extension dials in and
`EventSource` reconnects on its own.

The server binds loopback only. Where an `Origin` header is present it must be `moz-extension://`,
but that check is defence in depth, not authentication: the UUID cannot be pinned (Firefox
randomises it per install) and the header's presence on extension-originated requests is not
guaranteed. **The token authenticates; the origin check only rejects the obviously wrong.**

### Lifecycle

The event page is expected to die and come back. Nothing may assume continuity:

- All state lives in `browser.storage.session` (survives event-page unload, cleared on browser
  restart) or `storage.local` (settings, token, permissions).
- `browser.alarms.create('keepalive', { periodInMinutes: 0.34 })` holds the page open while the
  extension is meant to be live. Measured to work indefinitely; Firefox honours sub-minute periods
  where Chrome clamps them.
- The server queues commands and the extension drains on (re)connect, so a suspended extension
  delays a command rather than dropping it.

### Queue bounds

The queue is bounded by the MCP tool timeout, not by memory. Claude Code awaits each tool call
synchronously, so a command undeliverable within the timeout is already worthless: the server fails
it with `EXTENSION_UNREACHABLE` and discards it. No unbounded buffer, no persistence across browser
restarts.

`// ponytail: replay window = tool timeout. Persistent queue only if offline queuing becomes real.`

### Single instance

Fixed port, no discovery. A second concurrent server hits `EADDRINUSE`, logs one clear line to
stderr (which surfaces in Claude Code's MCP log) and exits.

`// ponytail: single instance, fixed port. Add discovery if multi-session becomes real.`

## 4. Protocol

SSE carries commands down; `POST /result` carries results up. This is MCP's own HTTP+SSE transport
shape, not an invention.

```ts
// src/shared/protocol.ts — imported by both sides. A mismatch is a compile error.
export interface Command {
  id: string;
  tool: ToolName;
  args: ToolArgs[ToolName];
}

export type Result =
  | { id: string; ok: true; data: unknown }
  | { id: string; ok: false; error: { code: ErrorCode; message: string } };

export type ErrorCode =
  | 'STALE_REF'
  | 'NOT_FOUND'
  | 'TIMEOUT'
  | 'PERMISSION_REQUIRED'
  | 'EXTENSION_UNREACHABLE'
  | 'TAB_GONE'
  | 'SCRIPT_ERROR';
```

Each SSE event carries the command's monotonic sequence as its `id:` field. On reconnect the
browser replays `Last-Event-ID` automatically and the server resumes after it — replay and
reconnect are both spec behaviour, so neither is implemented here.

The extension keeps executed command ids in `storage.session` and skips duplicates, so a replayed
command cannot click twice.

### Auth

`EventSource` has no header API, so `/events` takes the token as a query parameter; `POST` routes
use `Authorization: Bearer`. Loopback-only makes the query parameter acceptable — there is no
referrer, proxy, or log to leak it to.

`// ponytail: token in query for SSE only. EventSource has no header API and loopback bounds it.`

**Pairing.** The server prints a six-digit code to stderr on startup (visible in Claude Code's MCP
log) and writes it to `~/.claude-firefox/pairing`. The user enters it once in the extension's
options page; `POST /pair` exchanges it for a long-lived token stored in `storage.local`. The code
expires after five minutes or first use.

## 5. Tool surface

Nineteen tools, consolidated from the reference's thirty-eight. Every element-addressing tool takes
`ref` (preferred) or `selector` (escape hatch).

**Read** — `browser_snapshot` (a11y tree with refs), `browser_screenshot` (visible / full page /
element), `browser_page_info`.

**Act** — `browser_click`, `browser_type`, `browser_press_key`, `browser_hover`,
`browser_select_option`, `browser_scroll`, `browser_set_value`.

**Navigate** — `browser_navigate`, `browser_reload` (with `bypassCache`), `browser_tabs`,
`browser_tab_new`, `browser_tab_close`, `browser_tab_select`.

**Wait** — `browser_wait_for` — one tool taking `{ element?, text?, gone?, networkIdle?, timeout }`.

**Observe** — `browser_console`, `browser_network` — both read always-on bounded ring buffers.

**Escape hatch** — `browser_evaluate`.

Consolidations worth naming: the reference's five refresh tools collapse into `browser_reload`; its
four wait tools into `browser_wait_for`; and its `startLogging`/`stopLogging`/`clearLogs` disappear
in favour of always-on ring buffers.

`// ponytail: always-on bounded ring buffer beats start/stop state the caller must remember.`

## 6. Accessibility ref map

The single biggest reliability win, and the reason not to address elements by CSS selector. A
selector regenerated from a DOM node is guesswork that breaks on the next render; a ref is a handle
to the node the model actually saw.

```ts
const refs = new Map<string, WeakRef<Element>>();
const back = new WeakMap<Element, string>();
```

`browser_snapshot` walks the document (and same-origin frames), keeps nodes that are interactive,
named, landmarks, or text-bearing leaves, and emits indented text:

```
- document [ref=e1]
  - navigation [ref=e2]
    - link "Home" [ref=e3]
  - main [ref=e4]
    - heading "Sign in" level=1 [ref=e5]
    - textbox "Email" [ref=e6]
    - button "Continue" [ref=e7] disabled
```

- **Role** — explicit `role` attribute, else inferred from tag name and `type`.
- **Name** — `aria-label`, `aria-labelledby`, associated `<label>`, `alt`, `title`, then trimmed
  text content.
- **Identity** — `back` returns the existing ref for a node already seen, so refs stay stable
  across snapshots of an unchanged page.
- **Staleness** — resolving a ref whose `WeakRef` is dead or whose node is disconnected returns
  `STALE_REF`, telling the model to re-snapshot rather than acting on the wrong element.

`WeakRef`/`WeakMap` mean an SPA churning nodes does not leak. Refs reset on `pagehide`.

This module is pure DOM-in / string-out, so it is the best-tested part of the codebase.

## 7. Visual indicator

A shadow-DOM overlay on `documentElement`, `pointer-events: none`, showing what the automation is
touching: a cursor that travels to the target before an action, a ripple on click, and an edge glow
while a command is in flight. Honours `prefers-reduced-motion` and a settings toggle.

Cosmetic, but it is the difference between "the browser is possessed" and "I can see what it is
doing". Kept to roughly 150 lines.

## 8. Permission gating

Today's reference extension runs on `<all_urls>` with no gate. This one grants nothing at install:

```json
"optional_host_permissions": ["<all_urls>"]
```

Resolution order for a target origin:

1. **Managed blocklist** — `browser.storage.managed` `blockedUrlPatterns`, matching the reference's
   semantics: matched against hostname plus path, `*` wildcard, case-insensitive, leading
   `http://`/`https://`/`www.` ignored, bare domain treated as `<domain>/*`.
2. **User deny** — `storage.local`.
3. **User allow** — `storage.local`.
4. **Session allow** — `storage.session`, cleared on browser restart.
5. Otherwise **prompt**.

`browser.permissions.request()` requires a user gesture, so an event page cannot raise a prompt on
its own. A tool call against an ungranted origin therefore returns `PERMISSION_REQUIRED`, the
toolbar badge lights up, and the user approves from the popup. Claude Code retries.

`// ponytail: badge + popup approval, no in-page modal. permissions.request needs a gesture.`

## 9. Repo and toolchain

Mirrors compatlens: pnpm, Vite 8, TypeScript 6, Vitest, ESLint flat config with
`strictTypeChecked` + `stylisticTypeChecked`, sonarjs, stylistic, check-file, import-x,
simple-import-sort, unused-imports. The JSX-specific rules are dropped — there is no JSX here.
`eslint.config.ts` rather than compatlens' `.js`, since ESLint 10 reads TS config natively.

```
src/
  shared/        protocol types, error codes, tool schemas — imported by both sides
  server/        MCP wiring, tool definitions, http/SSE server, pairing, queue
  extension/
    background/  SSE client, command router, permission gate, keepalive alarm
    content/     a11y ref map, actions, observers, visual indicator
    options/     pairing + settings UI
manifest.json
eslint.config.ts  vite.config.ts  vitest.config.ts  tsconfig.json
```

**Build wrinkles to handle in `vite.config.ts`:**

- Content scripts cannot be ES modules in Firefox. The content entry builds as `iife`; background
  and options build as modules.
- Flat output, no content hashes, so a reviewer can diff the built extension.

## 10. Testing

Vitest with happy-dom, following compatlens:

- **a11y ref map** — role inference, accessible-name precedence, tree shape, ref stability across
  snapshots, `STALE_REF` on a detached node.
- **permission matcher** — the `blockedUrlPatterns` grammar, including the wildcard, the bare-domain
  rule, and case-insensitivity.
- **queue** — replay after `Last-Event-ID`, duplicate suppression, timeout eviction.
- **protocol** — a round-trip through the shared types.
- **server integration** — start the server, drive it with the MCP SDK client, assert the tool list
  and one full command round-trip against a stub extension.

`// ponytail: manual web-ext loop for now. Add Playwright-Firefox e2e when the tool surface settles.`

## 11. Risks and open questions

- **Keepalive is version-observed.** The 0.34-minute alarm was measured on Firefox 153.0.1. If a
  future release clamps sub-minute periods the way Chrome does, worst-case command latency becomes
  the clamped period. The queue means correctness is unaffected — only latency.
- **Host permission revoked mid-session.** Every call re-checks; a revocation surfaces as
  `PERMISSION_REQUIRED` rather than a crash.
- **Naming.** "Claude Firefox" invokes two trademarks. AMO rejects add-ons implying affiliation, so
  a listing would need a different display name. Local install and self-hosting are unaffected. The
  display name lives in one constant.
- **`background.scripts` with `"type": "module"`** needs confirming on 153 before the build config
  is fixed.

## 12. Deliberate simplifications

Every `ponytail:` marker above, collected:

| Simplification | Add when |
|---|---|
| Replay window = tool timeout | Offline queuing becomes a real requirement |
| Single instance, fixed port | Multi-session becomes real |
| Token in query string for SSE | Never — `EventSource` has no header API |
| Always-on ring buffers, no start/stop | Buffer cost shows up in profiling |
| Badge + popup approval, no in-page modal | The round-trip proves annoying in practice |
| No Playwright e2e yet | The tool surface stops moving |
