# Plan review, iteration 1: responses

Reviewers: codex (REQUEST_CHANGES), claude (COMMENT). Every point was checked against the code before
acting on it. Plan revised in commit "[Spec 2136] Plan with multi-agent review".

## Codex

1. **Stream limit contradicts R3.8 / SC1.22.** Agreed that the plan may not quietly weaken an approved
   criterion. Changed: it is now **Amendment B** for the plan-approval gate, with the alternative the
   plan builds if the gate declines it (one stream per page, owned by the pane last used; the other
   pane paused with Resume, resuming by cursor), and the files that differ named. The plan holds either
   way; the owner decides.
2. **Light theme waived.** Same treatment: **Amendment A**, with the alternative written out (a light
   palette scoped to the view under `prefers-color-scheme: light`, every scenario and screenshot under
   both schemes, files named). Not waived; put to the gate, since building a light theme for one panel
   of a dark-only dashboard (confirmed by both reviewers) is a product question, not a plan detail.
3. **Cursor semantics.** Taken. Point 3 now defines `cursor` (after the last entry, for reconnect),
   `earliest` (of the first entry, for "Show earlier") and the page's `cursor`; phase 2 adds `after()`,
   a forward catch-up read in one synchronous step to the reader's tail position so no tail tick falls
   between them, bounded by one window's worth, beyond which the route sends `reset` and a window.
4. **Deduplicating items by entry UUID.** Taken, and it was a real bug in the plan. Phase 5 now
   deduplicates entries by `uuid` before expanding them, and every item has a stable compound id
   (uuid and block index, message id and block index, or the tool-use id).
5. **Prefix suite omits most page behaviour.** Taken. Page scenarios are now written once against a
   `ConversationDriver` (phase 6) and run with a stub driver on every PR and with a real-Tower driver
   through the prefix stand-in in phase 9: every scenario file, so SC1.16 covers every step-1 browser
   behaviour, not a selection.
6. **Byte limits.** Taken. The bound is now on encoded bytes (each entry's `JSON.stringify` in UTF-8,
   as sent), entries are never split, the newest entry is always sent even if it alone passes the
   bound, and the bound is 640 KiB (see claude 1).
7. **Phases 5 and 6 too large.** Taken. The page is now four phases: the item model (5), drawing (6),
   the setting, switch and stream (7), the live card, swap and cards (8). Nine phases in all.
8. **Capture scrubbing too narrow.** Taken. Three layers in phase 4: a neutral environment (workspace
   under `/tmp`, neutral repository, branch and git identity, no remote); a scan of every byte and
   every rendered row for the machine's identities, the start screen's account rows, any e-mail-shaped
   string and any `/Users/` or `/home/` path, refusing to save on a hit; and a full human read of every
   distinct rendered row before commit, recorded in the thread.
9. **Optional cuts (CPU, bundle target).** Agreed they are not acceptance requirements: both are now
   listed as measurements recorded in the review, not bounds.

## Claude

1. **SC1.8's 1 MB not measurable / may not hold** (dashboard assets served uncompressed,
   `tower-utils.ts:803-819`, verified: `readFileSync`, no encoding). Taken: the window bound is
   lowered to 640 KiB so the bound holds with the view's chunk counted in, and the phase 9 test
   measures every byte from the switch to the first paint, the chunk included.
2. **Phase 4 blocked on captures that don't exist.** Taken: a "Prerequisite" section records them
   first in the phase, and says what the phase delivers without them and that the builder tells the
   architect it is blocked; the criteria are not weakened.
3. **Nightly Firefox/WebKit not wired; web-browser timeout.** Taken: phase 9 adds the apps/web step
   with `playwright install chromium firefox webkit` (verified the workflow installs only Chromium,
   `:46`); phase 8 measures the web-browser job and raises its 15-minute bound (`test.yml:222`) to 25 if
   the run passes 10 minutes.
4. **Second hardcoded 25.** Taken: `issue-2126-migration-v25.test.ts:145` added (verified).
5. **Downgrade loses the whole report.** Taken: the script resends once without `record` on a 400,
   tested; the risk row is updated.
6. **`apiUrl` not exported.** Taken (verified, `lib/api.ts:25`): exported in phase 7.
7. **Why not reuse `renderMarkdown`.** Taken: phase 6 records why (`html: true` by design, #1042), and
   the module's header will say so.
8. **Builder traps.** Taken: the fixture stub is a pre-middleware in `configureServer` ahead of the
   `/api` proxy, under the fixture page's own base; the mark's `registerMarker` offset is computed
   relative to the cursor from the same parsed frame (typings for `@xterm/headless` 6.0.0 were checked
   in the main checkout's `node_modules`: `registerMarker(cursorYOffset?)`, `IMarker.line`,
   `isDisposed`), with a test for cursor below, on and above the target.
9. **`dropAll()` too blunt.** Taken: `dropAll(pathFilter?)`, so SC1.22 drops the conversation stream
   alone.
10. **Optimistic targets; files if one-stream-per-page is ruled.** Taken: the bundle figure is a
    measurement, and Amendment B names the files that change under its alternative.
