# claude-firefox

A Firefox extension and MCP server that let Claude Code read and drive pages in your browser.
TypeScript end to end, strict.

Not affiliated with Anthropic or Mozilla.

## Why it is not a port of the Chrome extension

Firefox differs from Chrome in two ways that decide the architecture, both measured on **Firefox
153.0.1** rather than assumed:

| | Chrome | Firefox |
|---|---|---|
| Keeping the background alive | WebSocket activity extends the service worker (116+); `connectNative` keeps it alive (105+) | Neither. The event page dies at **exactly 30s** unless an *extension* event wakes it — DOM activity such as `fetch` does not count |
| `ws://` to a local server | Works | Upgraded to `wss://`, fails TLS, **close code 1015** |

So this uses **SSE down, POST up** — which is MCP's own HTTP+SSE transport — and a **20-second
alarm** as the keepalive.

`EventSource` reconnects and replays `Last-Event-ID` on its own, so resume is the spec's job, not
ours. The server queues commands and the extension drains on reconnect: a suspended event page
delays a command, it never drops one.

## Architecture

```
Claude Code ──stdio(MCP)──> server (Node/TS)
                              │  GET  /events   SSE, commands out
                              │  POST /result   results in
                              │  POST /pair     one-time pairing
                              ▼
                     extension (MV3 event page)
                       EventSource + fetch + 20s alarm
                              │ tabs.sendMessage
                              ▼
                        content script
                    a11y refs, actions, observers, indicator
```

## Install

```sh
pnpm install
pnpm build
```

Register it with Claude Code and install the native messaging host:

```sh
node dist-server/index.js --setup
```

That prints the `claude mcp add` command with paths filled in, and writes a native messaging
manifest so the extension can pair itself.

Load `dist/` in Firefox (`about:debugging` → This Firefox → Load Temporary Add-on → `manifest.json`,
or `pnpm start`).

Then pairing happens by itself. On first run the extension asks the native host for its
connection details and stores them; there is nothing to type.

**If the host is not installed** (Windows, or you skipped `--setup`), the six-digit fallback
applies: the server prints a code to its MCP log and to `~/.claude-firefox/pairing`, and you enter
it from the toolbar button. The code does not expire — five wrong guesses rotate it and shut
pairing for 30 seconds, which is what bounds a brute force over the 10^6 space (~48 days for even
odds).

Either way the token persists, so a server restart does not need re-pairing.

Port lives under **Advanced** in the popup; set `CLAUDE_FIREFOX_PORT` on the server to match.

### What the pairing code is actually for

The token lets its holder impersonate the browser: attach to `/events`, take the command stream,
and `POST /result` with fabricated page content, steering the agent with lies about what is on
screen. What the secret defends against is narrow:

| Attacker                       | Stopped by                                                                         |
|--------------------------------|------------------------------------------------------------------------------------|
| A web page                     | The `Origin` check. Pages cannot forge it, and get no CORS headers back either way |
| A local process running as you | **Nothing here.** It reads `~/.claude-firefox/token` directly                      |
| Another installed extension    | The native host's `allowed_extensions`, or the code where the host is absent       |

`/pair` additionally *requires* an extension origin, so a script cannot ask for a credential at all.
The native host is the strongest guarantee because Firefox enforces it: the manifest names one
extension ID and the host will not spawn for any other.

## Site access

Nothing is granted at install. Approve each origin in the options page — `permissions.request()`
needs a user gesture, which an event page does not have, so a call against an ungranted origin
returns `PERMISSION_REQUIRED` and waits for you.

Administrators can block origins with the managed-storage key `blockedUrlPatterns`; the managed
list overrides any user approval. Firefox reads managed storage from enterprise policy rather than
a bundled schema file, so the shape is:

```json
{ "policies": { "3rdparty": { "Extensions": {
  "claude-firefox@faran52.github.io": { "blockedUrlPatterns": ["bank.example.com", "*.internal.corp"] }
} } } }
```

## Tools

Twenty, and `browser_snapshot` is the one to start with — it returns the page as an accessibility
tree with stable refs:

```
- document "Sign in"
  - main [ref=e4]
    - heading "Sign in" level=1 [ref=e5]
    - textbox "Email" [ref=e6]
    - button "Continue" [ref=e7] disabled
```

Every element-addressing tool takes that `ref`. A ref whose node has gone returns `STALE_REF`, so
the model re-snapshots rather than acting on whatever now sits in that position.

**Read** `browser_snapshot` `browser_screenshot` `browser_page_info`
**Act** `browser_click` `browser_type` `browser_press_key` `browser_hover` `browser_select_option` `browser_scroll` `browser_set_value`
**Navigate** `browser_navigate` `browser_reload` `browser_tabs` `browser_tab_new` `browser_tab_close` `browser_tab_select`
**Wait** `browser_wait_for`
**Observe** `browser_console` `browser_network`
**Escape hatch** `browser_evaluate`

## Development

```sh
pnpm check   # lint + typecheck + build + test
pnpm start   # load dist/ in a scratch Firefox profile
```

Tests run the real server as a subprocess and speak real MCP over stdio against a real SSE stream —
everything between Claude Code and the browser is exercised, with only Firefox simulated.

## Known limitations

- **`browser_evaluate` uses the `Function` constructor**, which AMO flags as `DANGEROUS_EVAL`. That
  is the tool's entire purpose; the gate is the per-origin permission check, not the absence of
  eval. Drop the tool if you want a clean automated review.
- **The name invokes two trademarks.** AMO rejects add-ons implying affiliation, so a listing would
  need a different display name. Local install and self-hosting are unaffected.
- **One server at a time.** Fixed port; a second instance exits on `EADDRINUSE` with a clear message.
- **The keepalive interval is version-observed.** If a future Firefox clamps sub-minute alarms the
  way Chrome does, worst-case latency becomes the clamped period. Correctness is unaffected — the
  queue covers it.
- **No Playwright e2e yet.** The browser half is verified by loading it and by `web-ext lint`.

## Licence
MIT.