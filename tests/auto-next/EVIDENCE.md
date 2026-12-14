# Auto Next — TDD evidence

## Source plan
Derived from the task "RESTORE READER VIEW TTS + IMPLEMENT AUTO NEXT CHAPTER".
Baseline: upstream `rNeomy/reader-view` tag `v0.9.0` = `321687ac…`, restored TTS at `4836a40`.

## User journeys
1. As a reader, I want TTS to keep reading the next chapter automatically when the current chapter ends.
2. As a reader, I want a manual Stop or a manual chapter open to never start TTS by itself.
3. As a reader, I want my voice, rate, pitch and volume preserved across chapters.

## RED → GREEN

RED command: `node --test tests/auto-next/*.test.mjs`
RED result: 3 test files failed to load with
`ENOENT: ... v3\auto-next-shared.js` and `ERR_MODULE_NOT_FOUND` for the plugin.
The failure was caused by the missing implementation, not by broken test setup.

GREEN command: `node --test tests/auto-next/*.test.mjs`
GREEN result: `tests 15 | pass 15 | fail 0 | cancelled 0 | skipped 0 | todo 0`.

## Guarantees

| # | Guarantee | Test | Type | Result |
|---|-----------|------|------|--------|
| 1 | Only http(s) URLs are accepted; fragments stripped; extension/js URLs rejected | `shared.test.mjs:normalizeUrl` | unit | PASS |
| 2 | Advance only on `play -> stop` with exact `End of Document` message | `shared.test.mjs:shouldAdvance` | unit | PASS |
| 3 | Manual stop (`message === ''`) never advances | `shared.test.mjs:shouldAdvance` | unit | PASS |
| 4 | Last chapter (no `chapters.next`) stops normally | `shared.test.mjs:shouldAdvance`, `plugin.test.mjs:EOF watcher` | unit | PASS |
| 5 | One flag per navigation, chain visited/hops guards block loops | `shared.test.mjs:advanceChain` | unit | PASS |
| 6 | Stale flags expire; URL mismatch ignored | `shared.test.mjs:isValidResumeFlag` | unit | PASS |
| 7 | Worker writes flag, arms `lazy`, navigates once | `worker.test.mjs:first EOF message` | integration | PASS |
| 8 | Duplicate messages are ignored in-flight | `worker.test.mjs:duplicate message` | integration | PASS |
| 9 | Invalid/self/visited URLs rejected without flag or navigation | `worker.test.mjs:unsupported…`, `already visited` | integration | PASS |
| 10 | Navigation error clears flag so next page never autoplays | `worker.test.mjs:navigation failure` | integration | PASS |
| 11 | Flag consumed before playback; reload cannot replay | `plugin.test.mjs:resume flag consumed once` | integration | PASS |
| 12 | No flag → no autoplay; manual open → no autoplay | `plugin.test.mjs:no flag`, `stale flag or URL mismatch` | integration | PASS |
| 13 | EOF watcher sends exactly one message; manual Stop sends none | `plugin.test.mjs:EOF watcher` | integration | PASS |
| 14 | Reader View opens only on `status=complete` with the expected article URL, once, and the pending record is consumed | `worker.test.mjs:reader view opens only on complete…` | integration | PASS |
| 15 | Pending navigation state survives a service-worker restart (persisted in `chrome.storage.local`) | `worker.test.mjs:pending state survives…` | integration | PASS |
| 16 | Reader View injection is delayed 3s after page load so Readability sees the chapter body, not the site menu | `worker.test.mjs:Reader View injection is delayed 3s…` | integration | PASS |

Runtime diagnosis (Brave, debug build, window title): the watcher attaches,
`article/ready/add/AutoNextShared` are all available, `previousMode=play`,
`next=https://…/chuong-2/`. The remaining failure was that the generic `lazy()`
watcher opened/closed Reader View while `tab.url` still held the old extension
page; fixed with a dedicated one-shot `onUpdated` watcher above.

## Syntax checks
`node --check` passed for `v3/worker.js`, `v3/auto-next-shared.js`,
`v3/auto-next-worker.js`, `v3/data/reader/plugins/auto-next/core.mjs`.
These are NOT runtime tests.

## Browser runtime harness (real browser engine)
Command: open `tests/auto-next/browser/harness.html` through a local HTTP
server (see `tests/auto-next/browser/README.md`) in Brave.
Result: `module import`, `natural EOF sends one message`, `message has
cmd/url/currentUrl`, `manual Stop sends nothing`, `resume flag consumed`,
`resume clicked speaker once`, `no flag means no autoplay` — **7/7 PASS**,
ending with `DONE`.

This exercises the real plugin module, real `MutationObserver` and real ES
module loading in a browser. It is still not a full extension UAT.

## Preservation
`git diff -- v3/data/reader/plugins/tts/core.mjs` is empty: the upstream TTS
plugin is byte-identical. No manifest permissions were changed.

## Coverage / gaps
- Full UAT (Load unpacked in Brave/Chrome, verify actual chapter transition and
  voice restoration end to end) has NOT been executed in this environment.
  The browse tool refuses to control `chrome-extension://` pages ("Browsers
  don't let extensions control their own pages"), so the Reader View page could
  not be inspected or driven here.
- GitHub Actions on the newly created fork did not produce a run; the package
  was built locally with `Compress-Archive` and attached to a GitHub Release
  with its SHA256.

## Package
`reader-view-auto-next-v0.9.1.zip` — 346415 bytes
SHA256: `d07154aaec87ef0e0ae76d80afdd477699da6a86285cb528f28fabfc2bb13f9c`
Verified: extracts cleanly, `manifest.json` at archive root, contains
`auto-next-shared.js`, `auto-next-worker.js` and the new plugin.
