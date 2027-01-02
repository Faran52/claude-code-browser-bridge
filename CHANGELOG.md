# Changelog

## 1.2.0

The add-on and the server now share one version. Version 1.1.0 of either still works with 1.2.0 of the other.

### Changed
- The settings page is redesigned, and its changes are animated.
- Every site is refused when the blocklist an administrator set cannot be read.

### Fixed
- The tabs of a session show as a tab group.
- An entry in an administrator's blocklist that is not text no longer drops the whole list.
- Credentials are hidden in an address nested inside another request's address.
- Waiting for a quiet network ends when the browser refuses to send a request.
- `wait_for` succeeds when its condition is met in the last pause.
- A page whose content script starts just after its load is waited for.
- The plus key can be pressed, and a long press counts as a real one does.

## 1.1.0

First release on npm. See the [release notes](https://github.com/Faran52/claude-code-browser-bridge/releases/tag/v1.1.0).
