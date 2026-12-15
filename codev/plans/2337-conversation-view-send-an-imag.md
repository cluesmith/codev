# Plan: Conversation view: send an image by paste or upload

**Specification**: [codev/specs/2337-conversation-view-send-an-imag.md](../specs/2337-conversation-view-send-an-imag.md)

## Executive Summary

The spec's Approach 1, as measured: the page uploads each image through the terminal view's route as it
is attached; the `line` frame names the returned paths; Tower, in the line's one hold of the
per-terminal lock, pastes each path alone, waits for Claude Code's `[Image #N]` placeholder, types the
text and presses Enter. The route is hardened first (types, an owner-only folder in Tower's state folder,
a daily sweep) because every later phase uploads through it. Tower's writing comes next, then the page in
two phases (attaching; drawing), then Stop's cancel, which spans both sides, then the browser suites that
run all of it end to end, and last the contract-check item and the real-session harness.

Every phase is a commit on `builder/aspir-2337`; one pull request at the end. Whole-suite runs wait for
a 1-minute load under 30; each phase runs its focused tests meanwhile.

## Phases (Machine Readable)

```json
{
  "phases": [
    {"id": "upload_route", "title": "The upload route: image types, Tower's own folder, the daily sweep"},
    {"id": "tower_line_images", "title": "Tower writes a line with images as one prompt"},
    {"id": "page_attach", "title": "The box attaches, uploads and sends images"},
    {"id": "page_draw", "title": "Images drawn in the conversation, and lines with images matched"},
    {"id": "stop_cancels", "title": "Stop cancels the page's own line while it attaches"},
    {"id": "browser_suites", "title": "Browser suites: stand-in, drivers and scenarios, phone width first"},
    {"id": "contract_and_session", "title": "Contract-check image item and the real-session harness"}
  ]
}
```

## Phase Breakdown

### Phase 1: The upload route: image types, Tower's own folder, the daily sweep

**Dependencies**: None

#### Objective

Spec R1 and E5: the shared route takes only PNG, JPEG, GIF and WebP, writes owner-only files to
`<AGENT_FARM_DIR>/paste-images`, and removes its files a day old; the terminal view's notice names the
route's reason. The terminal view and VS Code keep working (the architect's ask).

#### Files to Create / Modify

- **Create** `packages/codev/src/agent-farm/servers/paste-images.ts`: `imageKind(bytes)` (the four
  signatures of R1.2, else null), `pasteImageDir()` (`join(AGENT_FARM_DIR, 'paste-images')`, read at
  call time so a test's `CODEV_AGENT_FARM_DIR` applies), `ensurePasteImageDir()` (mkdir 0700; on POSIX
  `lstat` refuses a link or another owner's folder and `chmod` 0700; on Windows no mode or owner check),
  `writePasteImage(bytes)` (sniff, then `writeFileSync(..., { mode: 0o600, flag: 'wx' })` as
  `paste-<uuid>.<ext>`), `PASTE_IMAGE_NAME` (the name pattern), `sweepPasteImages(now, log)` (removes
  only files matching the pattern whose `mtimeMs` is more than 24 h old; nothing else), and
  `ownPasteImage(path)` for phase 2 (resolves the folder with `realpathSync`, checks the entry is directly
  inside it, matches the pattern, `lstat` a regular file at most `PASTE_IMAGE_MAX_BYTES`, re-sniffs its
  first 12 bytes; answers `'own' | 'missing' | 'not-own'`).
- **Modify** `packages/codev/src/agent-farm/servers/tower-routes.ts` (the `paste-image` branch, around
  line 4690): body collected as today (same `refuseOversizedBody` for over-limit), then
  `writePasteImage`; 415 `{ error: 'Not an image: PNG, JPEG, GIF or WebP only' }` when the sniff fails
  (empty body included); 500 naming the folder when `ensurePasteImageDir` refuses. The extension comes
  from the sniff, not `Content-Type`.
- **Modify** `packages/codev/src/agent-farm/servers/tower-server.ts`: after the session-log sweep (around
  line 1106, same shape: run once, then `setInterval(..., 60 * 60_000).unref()`, cleared on shutdown with
  the other intervals), `sweepPasteImages`.
- **Modify** `apps/web/src/lib/api.ts` `uploadPasteImage(blob, signal?)`: on a non-OK answer, the error
  carries the route's `error` when the body is JSON with one (`PasteImageUploadError`), else the status;
  the optional `AbortSignal` is for phase 3's remove.
- **Modify** `apps/web/src/lib/paste-image.ts`: `pasteImageFailureNotice` shows
  `Image upload failed: <reason>` when the error carries one (the terminal view's notice, R1.2).
- **Tests**: `packages/codev/src/agent-farm/__tests__/paste-images.test.ts` (new);
  `apps/web/__tests__/uploadPasteImage.test.ts` and `apps/web/__tests__/Terminal.clipboard.test.tsx`
  (extended); `packages/codev/src/agent-farm/__tests__/e2e/bugfix-2161-paste-limit.test.ts` (extended,
  real Tower: the terminal view's paste lands in the new folder).

#### Deliverables

- [ ] `paste-images.ts` and the route using it; the sweep at start and hourly.
- [ ] The terminal view's notice names the route's reason.
- [ ] Tests below.

#### Acceptance Criteria (SC7, SC7a)

- [ ] Each of PNG, JPEG, GIF, WebP is stored with its own extension in `<state>/paste-images`; text, an
      empty body, a BMP and a PNG-named text file get 415 and nothing is written.
- [ ] POSIX: the folder is 0700 and each file 0600; a pre-existing folder at 0755 is set to 0700; a link
      in its place, and a folder of another owner (simulated by injecting `getuid`), make the upload fail
      with 500 and write nothing. These cases are skipped on Windows (`process.platform === 'win32'`).
- [ ] The sweep removes a route file whose mtime is 25 h old, leaves one uploaded a moment ago and one 23 h
      old, and leaves a file of another name (`notes.txt`, `paste-x.png`) of any age.
- [ ] The terminal view's paste (the page's `uploadPasteImage` with a PNG blob, against a real Tower) gets
      a path in the new folder; a non-image shows `Image upload failed: Not an image: …` in the terminal.
- [ ] VS Code's upload, as the extension sends it (`TowerClient.pasteImage`, PNG bytes,
      `Content-Type: image/png`), gets a path in the new folder: the real-Tower test above sends that exact
      request through the SDK's `pasteImage`, and a non-image's refusal comes back as its `error`.
- [ ] Build and the package's tests pass.

#### Test Plan

Unit tests on a temporary `CODEV_AGENT_FARM_DIR` (never `~/.agent-farm`); the sweep on an injected clock
and `utimesSync`. The real-Tower case reuses the bugfix-2161 harness (its own state and socket folders and
port). No live Tower is touched.

### Phase 2: Tower writes a line with images as one prompt

**Dependencies**: Phase 1 (`ownPasteImage`, `imageKind`)

#### Objective

Spec R2, R4.1–R4.7 and R5.7 on Tower: a `line` with `attachments` is validated, pasted path by path with
the placeholder awaited, then typed and entered, in one hold; Press Enter and the hand-back know a line's
images.

#### Files to Create / Modify

- **Modify** `packages/types/src/conversation-input.ts`: `LINE_IMAGES_MAX = 4`,
  `IMAGE_ATTACH_WAIT_MS = 5_000`; `LineStatus` gains `image-missing`, `image-not-attached`, `cancelled`
  (the last answered only from phase 5); `KeyResultPayload.cancelled?: true` (phase 5);
  `InputReadyPayload { drafts?: true; images?: true }` documented; `LinePayload.attachments` documented;
  `IMAGE_PLACEHOLDER` (global, for counting), `leadingImagePlaceholders(text, n)` (takes off exactly `n`
  leading placeholders, white space aside, or null when there are fewer), and `lineCommandText(text)`
  (as `cleanLine` leaves it, trimmed, starts with `/`) shared by page and Tower.
- **Modify** `packages/codev/src/agent-farm/servers/conversation/input/line-channel.ts`: `input-ready`
  says `images: true` when `isClaudeCode()`; `refusal()` takes attachments (array of at most
  `LINE_IMAGES_MAX` strings; not on a command line; each `ownPasteImage` not `'not-own'`), and a line
  whose text is empty or white space is taken when it has at least one attachment; a `'missing'` entry
  answers `image-missing` with nothing written; `lastLine` keeps `images`; the log line adds `images=N`,
  never a path.
- **Modify** `.../input/deliver-line.ts`: `deliverLine(session, text, { images })`. Inside the hold, on the
  settled empty box (as today): each path as `BRACKETED_PASTE` framing of the path alone, then
  `lookForSettledBox` until the box's text with white space removed holds one more placeholder, up to
  `IMAGE_ATTACH_WAIT_MS` from the paste (no early exit on a path drawn as text); after each image, before
  the text and before Enter, `bypasses.raced()` stops the line (`interrupted`); then the text as today
  (`frameLine`), then Enter. A text of white space alone with images writes no text. Answers
  `image-not-attached` with nothing more written.
- **Modify** `.../input/composer.ts`: `countImagePlaceholders(boxText)` (white space removed first),
  `LastLine.images`, `holdsLine` takes off exactly `images` leading placeholders before comparing.
- **Modify** `.../input/keys.ts`: Press Enter and `watchHandBack` use `holdsLine` with images (no other
  change).
- **Tests** (extended): `.../input/__tests__/deliver-line.test.ts`, `line-channel.test.ts`,
  `composer.test.ts`, `keys.test.ts`; the `codev-types` helpers tested where `cleanLine` is, in a new
  `.../input/__tests__/image-placeholders.test.ts` (`packages/types` has no tests of its own).

#### Deliverables

- [ ] The line channel takes attachments; the writer pastes, awaits, types, enters; new statuses.
- [ ] Press Enter and the hand-back with images.
- [ ] Tests below.

#### Acceptance Criteria (SC5, SC6, Tower half of SC8)

- [ ] On a fake session and controlled clock (the existing `deliver-line.test.ts` harness, its screen fed
      from the stand-in drawer): two images then text: writes are paste 1, paste 2, the text pieces,
      Enter, in one hold, each paste after the previous placeholder showed.
- [ ] A path that stays as text: `image-not-attached` at exactly `IMAGE_ATTACH_WAIT_MS`, no text and no
      Enter written; a path drawn as text for 2.5 s then attached: written.
- [ ] Four placeholders wrapped over two rows of a 40-column box count as four.
- [ ] An operator passing the lock between images: `interrupted`, nothing more written.
- [ ] `rejected`, nothing written: an entry outside the folder, a link inside it, a name not the route's,
      five entries, a non-string, attachments on ` /model foo`; `image-missing` for a removed upload.
- [ ] `input-ready` carries `images: true` for a Claude Code terminal and not for a codex one.
- [ ] Press Enter: written when the box holds `[Image #3] [Image #4] text` for a line of `text` with two
      images; refused for one image, or for `text` alone; the hand-back watch reports `handedBack` for
      the first.
- [ ] Hold and answer bounds: with four images each taking `IMAGE_ATTACH_WAIT_MS`, Tower answers within
      2 + 1 + 4 × 5 + 0.8 s, below the page's 10 + 4 × 5 s.
- [ ] Build and the package's tests pass.

#### Test Plan

Unit tests over the existing fakes (`BoxSession` screen mirror fed bytes, `BoxClock`); placeholders drawn
as Claude Code draws them (rows taken from the measurement's boxes). Real Tower writes come in phase 6.

### Phase 3: The box attaches, uploads and sends images

**Dependencies**: Phase 1 (route, `uploadPasteImage` with reason and signal), Phase 2 (types, statuses,
`images` capability)

#### Objective

Spec R3, R5.1, R5.3–R5.5, R5.8 and R7 on the page: paste, the attach button, drop; checks on the device;
upload at once with states; thumbnails in the box; Send with attachments; lines that come back bring their
images; the capability per connection.

#### Files to Create / Modify

- **Create** `apps/web/src/conversation/input/attachments.ts`: the box's attachments as a pure model (each
  `{ id, file, name, type, size, preview, state: 'uploading' | 'ready' | 'failed', path?, reason? }`),
  `checkImageFile(file)` (type among the four, size within `PASTE_IMAGE_MAX_BYTES`, messages of R3.4),
  `addFiles(list, files)` (up to `LINE_IMAGES_MAX`, the rest named in R3.5's notice), `canSend`.
- **Create** `apps/web/src/conversation/input/Attachments.tsx`: the thumbnail strip above the textarea
  (each at most 64 px, "Image N of M", a remove control 44 px, "Uploading", "Not uploaded" with reason and
  Try again) and `AttachButton` (a hidden `<input type="file" accept="image/png,image/jpeg,image/gif,image/webp" multiple>`
  opened by a 44 px icon button, "Attach an image", disabled with R3.8's descriptions).
- **Modify** `apps/web/src/conversation/input/InputBox.tsx`: the attach button first in the row; `paste`
  and `drop` handlers on the textarea (images attached; a paste's plain text inserted at the caret with
  `setRangeText`, so the textarea's own value and history stay right); upload on attach with an
  `AbortController` per image (remove aborts); `send()` sends `{ text, attachments }`; Send enabled by text
  or a ready image, disabled while any is uploading or failed; a command with images refused (R3.7); lines
  that come back return their attachments (R5.3) to the box from the page's copy; R5.4's `image-missing`
  marks those images failed; drafts: no `put` while images are attached (R5.8).
- **Modify** `apps/web/src/conversation/input/lineChannel.ts`: `send(text, attachments?)` (a `PageLine`
  carries its attachments: paths for the frame, and the page's copies for drawing and coming back);
  `images` from each `input-ready` (the last answer kept while a new connection has not answered; a new
  answer replaces it); `LINE_STATUSES` gains the three new ones; the answer wait is
  `LINE_ANSWER_WAIT_MS + IMAGE_ATTACH_WAIT_MS × images`.
- **Modify** `apps/web/src/conversation/input/notices.ts` and `drafts.ts`: the notices of R3.4, R3.5,
  R3.7, R3.8, R5.4, R5.5, R5.8.
- **Modify** `apps/web/src/conversation/conversation.css`: the strip, thumbnails, states; phone first.
- **Tests**: `apps/web/__tests__/conversation/input/attachments.test.ts` (new),
  `apps/web/__tests__/conversation/lineChannel.test.ts`, `input/notices.test.ts`,
  `input/drafts.test.ts` (extended).

#### Deliverables

- [ ] Paste, button, drop; checks; uploads with states; Send with images; come-back with images;
      capability per connection; images never in history or the saved draft.
- [ ] Tests below.

#### Acceptance Criteria (unit level; the browser half is phase 6)

- [ ] `addFiles`: a HEIC and an 11 MiB PNG refused with their messages, the others attached; a fifth image
      named in the limit notice, never dropped silently.
- [ ] `lineChannel`: a line with two attachments sends one `line` frame with both paths in order; its
      answer wait is 20 s; a `line-result` of `image-missing`, `image-not-attached` returns the line with its
      attachments; `images` follows each connection's `input-ready` (true, then an older Tower's answer
      without it: false at once).
- [ ] Notices for each new case read as the spec words them.
- [ ] `history` and the saved draft hold text only after a line with images (the stored keys checked).
- [ ] Build (`apps/web`) and its tests pass.

#### Test Plan

Vitest with the existing fake link (`lineChannel.test.ts`), pure-model tests for attachments; the box's
behaviour in a real browser in phase 6.

### Phase 4: Images drawn in the conversation, and lines with images matched

**Dependencies**: Phase 3 (a `PageLine` carries its attachments)

#### Objective

Spec R5.2, R6: the sent line shows its thumbnails from Sending to Sent and keeps them when the record's
prompt takes its place; other prompts with images draw numbered notes; leading placeholders taken off;
taken-matching counts images.

#### Files to Create / Modify

- **Modify** `apps/web/src/conversation/input/pending.ts`: a sent line with `images > 0` matches a prompt
  or `enqueue` by `leadingImagePlaceholders(text, images)` then `comparable`; a prompt must hold that many
  `image` parts.
- **Modify** `apps/web/src/conversation/input/SentLine.tsx` and `boxPrompts.tsx`: the context maps a
  recorded prompt's uuid to `{ removed, images }` (the page's copies); thumbnails (at most 96 px) above the
  text.
- **Modify** `apps/web/src/conversation/items/Prompt.tsx`, `items/Message.tsx` (`PartNote` numbered:
  "Image 1: shown only in the terminal"), `apps/web/src/conversation/model/items.ts` (the prompt's text
  without as many leading placeholders as it has `image` parts; others stay text).
- **Modify** `apps/web/src/conversation/ConversationView.tsx`: passes the sent lines' attachments into the
  context.
- **Tests**: `apps/web/__tests__/conversation/input/pending.test.ts`, `items.test.ts`,
  `tools.test.tsx` or a new `apps/web/__tests__/conversation/Prompt.images.test.tsx`.

#### Acceptance Criteria (SC3's drawing, SC11's notes)

- [ ] `pending`: a line `text` with two images is taken by `[Image #5] [Image #6] text` with two image
      parts, and by its `enqueue` string; not by one placeholder, nor by `text` alone; a person's literal
      `[Image #1]` after the leading ones stays text and must match.
- [ ] A recorded prompt the page sent draws the page's thumbnails and no placeholder text; after a reload
      (no copies) the same prompt draws "Image 1: …", "Image 2: …" and the text.
- [ ] Build and tests pass.

#### Test Plan

Vitest over recorded entries shaped as the measurement recorded them (`results.json`).

### Phase 5: Stop cancels the page's own line while it attaches

**Dependencies**: Phases 2 and 3

#### Objective

Spec R4.8, E6, R5.1's Stop and R5.5's `cancelled`.

#### Files to Create / Modify

- **Modify** `.../input/line-channel.ts`: a `key` `escape` while this connection's pending line has images
  and no Enter yet: not queued for the lock; sets the line's cancel signal and answers the key `written`,
  `cancelled: true`, once the line is answered. Otherwise as today.
- **Modify** `.../input/deliver-line.ts`: `DeliverLineOptions.cancelled()` checked at each placeholder
  reading, before the text and before Enter; on cancel: nothing more; if anything was written,
  `clearKeys(rows)` (from `keys.ts`) and a settled reading of an empty box within `BOX_LOOK_MS`; answers
  `cancelled`, or `dropped` when not seen empty; before the first byte, `cancelled` with nothing written.
- **Modify** `apps/web/src/conversation/input/InputBox.tsx`, `StopButton.tsx`: Stop enabled while the agent
  works or while this page's line with images is Sending; its answer `cancelled: true` ends Stopping at
  once.
- **Modify** `apps/web/src/conversation/input/lineChannel.ts`: `KeyAnswer` carries `cancelled`.
- **Tests**: `deliver-line.test.ts`, `line-channel.test.ts`, `apps/web/__tests__/conversation/lineChannel.test.ts`.

#### Acceptance Criteria (SC14, Tower and unit halves)

- [ ] Cancel while waiting for the second placeholder: no text, no Enter, no Esc; Clear it's keys written;
      the box seen empty; the line `cancelled`, the key `written` with `cancelled: true`.
- [ ] Cancel before the first byte (still waiting for the lock): `cancelled`, nothing written.
- [ ] Box not seen empty after the keys: `dropped`.
- [ ] A Stop after the Enter: an ordinary Stop (C3). A Stop from another connection: `busy` after 2 s, the
      line unaffected. A line without images: Stop is not enabled by sending it.
- [ ] Build and tests pass.

#### Test Plan

Unit tests on the controlled clock; the browser half in phase 6.

### Phase 6: Browser suites: stand-in, drivers and scenarios, phone width first

**Dependencies**: Phases 1–5

#### Objective

SC1–SC4, SC8–SC11 and SC14 in real browsers, at 390×844 with touch first, then desktop, on the stub Tower
(every PR) and on a real Tower with Claude Code's stand-in, all through the prefix stand-in (SC10);
screenshots for the gate.

#### Files to Create / Modify

- **Modify** `packages/codev/src/agent-farm/__tests__/e2e/claude-stand-in.ts`: a bracketed paste holding
  only a path to an existing PNG/JPEG/GIF/WebP shows `[Image #N] ` after a delay (`{ op: 'image-delay', ms }`,
  default 30 ms); `{ op: 'refuse-images' }` leaves such a path as text; Enter records the images it
  took (`took: { text, images }` in its state file); Ctrl+U clears placeholders as text.
- **Modify** `packages/codev/src/agent-farm/__tests__/e2e/conversation-input-driver.ts` and
  `apps/web/playwright/conversation/fixture-driver.ts`, `driver.ts`: `InputDriver` gains `attach(files)`
  (the file chooser), `pasteImages(files, text?)`, `dropImages(files)`, `uploads()` (what the route got),
  `failUploads(next: number | string)` (an error status or a refusal), `sentAttachments()`, and
  `LineScript.takesImages`.
- **Modify** `apps/web/playwright/fixture/stub-tower.ts`: `POST api/paste-image` (scripted: a path, 413,
  415, 500), and `input-ready` with `images` as scripted.
- **Create** `apps/web/playwright/conversation/images.scenarios.ts` (written once against `InputDriver`),
  wired into `apps/web/playwright/conversation-input.spec.ts` (stub) and
  `packages/codev/src/agent-farm/__tests__/e2e/spec-2141-input.test.ts` (real Tower, through the prefix
  stand-in).
- **Modify** `apps/web/playwright/conversation-screenshots.spec.ts` (Issue #2258's, written only with
  `CONVERSATION_SCREENSHOTS=<dir>`): phone width first, then desktop: one image attached, two attached, a
  refusal, the sent prompt; saved under `codev/reviews/2337-conversation-view-send-an-imag/`.

#### Acceptance Criteria

- [ ] Scenarios, each at 390×844 with touch then desktop: paste with text (SC1); button, two files, remove,
      drop (SC2); send with two images, one frame, stand-in took one prompt with two images, thumbnails from
      Sending to Sent and after the record (SC3); too large, not an image, upload failed then Try again,
      a fifth image (SC4); queued, `composer-busy` come-back, hand-back and Clear it, Press Enter (SC8);
      an older Tower (SC9); reload and history (SC11); Stop cancels while attaching (SC14).
- [ ] The real-Tower run passes through the prefix stand-in with zero requests outside the prefix and
      zero content-policy violations (SC10).
- [ ] The dashboard browser suite dispatched on the branch (`gh workflow run dashboard-e2e.yml --ref
      builder/aspir-2337`) passes; the run is named in the thread and the PR.
- [ ] The four screenshots exist, phone width first.

#### Test Plan

Playwright: `apps/web` stub suite locally (Chromium, then the workflow's three browsers), the real-Tower
suite (`playwright.conversation.config.ts`) locally when the load allows, both in the workflow.

### Phase 7: Contract-check image item and the real-session harness

**Dependencies**: Phase 6

#### Objective

SC13 (R4.7) and SC12: the release contract check sends a line with an image; a harness sends an image from
the page to a real Claude Code and records the reply.

#### Files to Create / Modify

- **Modify** `packages/codev/scripts/claude-contract-check.mts`: an `input-line-image` item after
  `input-line-midturn`: upload a small PNG through the scratch Tower's route, send `{ text, attachments }`
  on the session's socket (`ClaudeSession.line` gains `attachments`), expect `written` and one prompt with
  one `image` block whose text begins `[Image #`. (`packages/codev/scripts/lib/claude-session.mts`.)
- **Create** `packages/codev/scripts/claude-image-session.mts`: the SC12 harness: a scratch Tower (the
  helper; never 4100; its own state and socket folders), the real dashboard in Playwright at phone width
  through the prefix stand-in, the view turned on, an image attached with the button and sent with a
  question, and the reply read from the record; writes a short report and a screenshot of the sent
  prompt and the reply.

#### Acceptance Criteria

- [ ] The contract item passes in the stand-in pass of the contract check (no real session) and is
      listed in its report.
- [ ] The SC12 harness runs against the stand-in end to end (no real session).
- [ ] **Before any real run**, the commands, model (`--model haiku`), folders and cost are proposed to the
      architect; the real SC12 run and the contract item on real Claude Code run only on their word. The
      result is written up in the review and the thread.

#### Test Plan

Stand-in passes locally; the real runs on the architect's word.

## Risks and Mitigation

| Risk | Probability | Impact | Mitigation |
|------|-------------|--------|------------|
| The stand-in's image placeholder differs from Claude Code's | Medium | Medium | Drawn from the measurement's boxes; the contract item and SC12 on the real one |
| Moving the folder breaks a caller that assumed `os.tmpdir()` | Low | Medium | No caller reads the folder; the path is opaque to all three (grep: `codev-paste` only in the route and tests); phase 1's tests for each |
| Paste of an image plus text in Safari or Firefox differs | Medium | Medium | Scenarios in all three browsers in the workflow; text inserted with `setRangeText` |
| Long holds slow the browser suites | Low | Low | The stand-in's delay is short by default; bounds tested on the controlled clock |
| Machine load delays whole-suite runs | High | Low | Focused tests per phase; whole suites when the load is under 30; the workflow for the rest |

## Documentation Updates

- `codev/resources/arch.md`: the paste route's folder (`<state>/paste-images`), its types and the daily
  sweep; the line with images in the conversation view's input section (Review phase, routed by tier).
- No `codev-skeleton/` change: no framework file is touched.
