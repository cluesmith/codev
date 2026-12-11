# Plan: A conversation view for agent terminals (Claude Code first), step 1: read the conversation

**Specification**: [codev/specs/2136-a-conversation-view-for-agent-.md](../specs/2136-a-conversation-view-for-agent-.md)
(approved 2026-12-09 as Option B: this project builds **step 1 only**; steps 2, 3 and 4 are issues
#2141, #2142 and #2143). Acceptance of this project is the spec's [S1] criteria, SC1.1–SC1.28.

## Executive Summary

Step 1 draws a Claude Code agent's conversation in the dashboard, read-only, behind one setting per
Tower that is off by default. The spec's chosen design is followed as approved: Claude Code runs
unmodified in its terminal; Tower reads the session record Claude Code already writes, passes the page
an allowlist of it, and draws the reply in progress from its own screen mirror (the live card); the
terminal stays mounted under the view, one click away.

The work splits along the one boundary the code already has, Tower and the page, which share only the
types package (#1189):

- **Tower** (phases 1–4): the setting and its table, the reporter's new `record` field, a record
  reader that applies the allowlist and pages from the end of the file, the conversation stream, and
  the live card.
- **The page** (phases 5–8): the item model; drawing (markdown, per-tool renderers, one column); the
  setting, switch and stream inside the dashboard; then the live card, the swap and the cards.
- **Across both** (phase 9): every page scenario again on a real scratch Tower through the Codev Cloud
  prefix stand-in, and the release contract check for what step 1 relies on.

Page scenarios are written once against a small driver interface and run twice: against a stub Tower
in apps/web's fixture browser suite (every PR) and against a real scratch Tower through the prefix
stand-in (phase 9: nightly, and by the builder before the PR). Tower behaviour is tested in vitest
(unit, and integration on a scratch Tower; both on every PR). Evidence criteria (real Claude Code on a
scratch Tower) are collected in the review phase with scripts built here.

## Points for the plan-approval gate

**Ruled by the owner, 2026-12-09 04:24 UTC (main-178): the plan approved with both amendments, A (test
and photograph the dashboard's one dark theme) and B (one conversation stream per pane).** The
alternatives below are therefore not built; they stay as the record of what was decided against.

Found in the code while planning, after the spec was approved. Points 1 and 2 change what an approved
criterion literally says, so each is a proposed **amendment**: the plan builds the amendment if the
gate accepts it, and otherwise the alternative named under it (with the files that differ). Points 3
and 4 are additive or informative.

1. **Amendment A: the dashboard has one theme, dark; test and photograph that one.** `apps/web/src/index.css`
   defines its colours once, on `:root`; nothing in apps/web or packages reads `prefers-color-scheme`
   or a `data-theme` (both reviewers confirmed). SC1.18, SC1.24 and SC1.26 say "light and dark".
   Proposed: the view takes every colour from the dashboard's CSS variables (adding three for the
   person's prompts, the agent's text and messages) and is tested and photographed in the one theme
   there is; the light half of those criteria applies when the dashboard gains a light theme, which
   is not step 1's work.
   *If not accepted:* the view gets its own light palette under `@media (prefers-color-scheme: light)`,
   scoped to the view (`cv/conversation.css`), while the rest of the dashboard stays dark; every
   scenario and the screenshots run under both emulated colour schemes (`scenarios/*.ts`, the two
   drivers, SC1.26's screenshot list).
2. **Amendment B: at most one conversation stream per pane, not per page.** On desktop the architect
   sits in the left pane and a builder in the right (`App.tsx:316-398`), both on screen. R3.8 and
   SC1.22 say a page holds at most one stream. Proposed: one per pane (two on desktop's split layout,
   one on a phone); ten Conversation tabs still hold at most two, so R3.8's purpose (never reaching a
   browser's per-origin connection limit by opening many tabs) holds.
   *If not accepted:* one stream per page, owned by the pane the person last scrolled, clicked or
   focused; the other pane's view freezes with "Paused while the other pane is live" and a Resume
   button that moves the stream to it, resuming by cursor. Files that differ: `cv/streams.ts`,
   `cv/ConversationView.tsx` (the paused bar), `streams.test.ts`, and SC1.22's scenario (asserting one).
3. **Additive wire details** (R13 is unchanged otherwise):
   - `hello` gains `version` (Claude Code's version, from the record), so the menu can say "Not yet
     checked against Claude Code 2.1.341" (R11.5): `verified` alone cannot name it.
   - `/api/state`'s architects and builders gain `harness` (`claude`, `codex`, `agy` or null), filled
     only while the setting is on: the page cannot tell a Claude Code agent from any other today, and
     must, to show the switch only where R2.1 says.
   - Cursors: every `entries` event carries `cursor`, the position **after** its last entry (where a
     reconnect resumes); an initial window also carries `earliest`, the position **of** its first entry
     (where "Show earlier" pages back from); an `entries?before=` page answers with `cursor`, the
     position of its own first entry, for the next page back.
   - Windows are bounded by **encoded bytes** as well as items: at most 300 items and at most
     640 KiB of the JSON actually sent, whichever comes first, so SC1.8's "at most 1 MB before first
     paint" holds with the view's code chunk (served uncompressed, `tower-utils.ts:803-819`) counted in
     (see phase 2).
   - A cut inside a tool call's input is marked on the block (`cuts: [{ path, cut }]`), so the input's
     strings stay strings for the renderers; a cut tool-result text part carries `cut` beside its
     `text`. Both are "beside the value" as R4.3 asks.
4. **Two mismatches with the spec's Current State; no requirement affected.** After a Tower restart
   the mirror is seeded from the whole shellper replay (up to 8 MB), not the last 1 MiB (only the ring
   is capped; `tower-terminals.ts:991`, `:1405`); the live card falls back after a seed either way
   (R6.2). Resume's record lookup (`findSessionFile`) ignores `CLAUDE_CONFIG_DIR`; the view honours it
   as R3.1 says through a new option, and resume is left untouched, as the issue requires. The review
   names the resume gap.

## Phases (Machine Readable)

```json
{
  "phases": [
    {"id": "setting_and_wire", "title": "The setting, the wire types and the reporter's record field"},
    {"id": "record_reader", "title": "Reading the record through the allowlist"},
    {"id": "conversation_stream", "title": "The conversation stream and paging routes"},
    {"id": "live_card", "title": "The live card from Tower's screen mirror"},
    {"id": "page_model", "title": "The conversation's item model"},
    {"id": "page_drawing", "title": "Drawing the conversation: markdown, renderers, one column"},
    {"id": "page_stream_and_switch", "title": "The setting, the switch and the stream in the dashboard"},
    {"id": "page_live_and_cards", "title": "The live card, the swap and the cards in the page"},
    {"id": "prefix_e2e_and_contract", "title": "End to end through the prefix, and the release contract check"}
  ]
}
```

## Phase Breakdown

Paths are relative to the repository root. `conversation/` means
`packages/codev/src/agent-farm/servers/conversation/` (new); `cv/` means `apps/web/src/conversation/`
(new); `scenarios/` means `apps/web/playwright/conversation/` (new).

### Phase 1: The setting, the wire types and the reporter's record field

**Dependencies**: None

#### Objective

The owner's setting exists, is held by Tower and reaches every open page; the wire types every later
phase builds on exist; and Claude Code's hooks tell Tower where the session record is. Nothing is drawn
yet, and with the setting off nothing changes.

#### Files to Create / Modify

- `packages/types/src/conversation.ts` (new): the step-1 wire types of R13 with Point 3's details:
  the setting body; the stream events as one union on `type` (`hello`, `session`, `entries`, `reset`,
  `state`, `live`, `live-end`, `misfit`, `ping`); `ConversationEntry` and its content blocks (`text`,
  `thinking`, `redacted_thinking`, `image`, `tool_use` with `cuts`, `tool_result` with per-part `cut`,
  `unknown`); the entries page shape; constants (`CONVERSATION_PROTOCOL = 1`, 300 items, 640 KiB,
  cut limits 64 KiB and 16 KiB); and `conversationItemCount(entry)`, the one rule both sides count
  items by (phase 2 bounds windows with it; phase 5's item model is tested to agree with it). It sits
  in the types package beside the runtime helpers already there (`judgeTowerPath`, `peer-path.ts`).
  Step-2 shapes (`ask`, `line`, `key`) belong to #2141 and are not added.
- `packages/types/src/index.ts`: re-export. `packages/types/src/sse.ts`: `'conversation-view-setting'`
  in `SSEEventType` and a `ConversationViewSettingPayload` (`{ conversationView }`), carried
  JSON-stringified in the envelope's `body` as `builder-spawned` and `mailbox-escalation` already are.
  `packages/types/src/agent-state.ts`: optional `record?: string` on `AgentLifecycleEvent`.
- `packages/types/type-tests/conversation.type-test.ts` (new): the union narrows on `type`.
- `packages/codev/src/agent-farm/db/schema.ts`: `OWNER_SETTINGS_SCHEMA`
  (`owner_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL)`),
  embedded in `GLOBAL_SCHEMA` (`:371`).
- `packages/codev/src/agent-farm/db/migrations.ts`: step v26 runs `OWNER_SETTINGS_SCHEMA` in a
  transaction and stamps marker 26, the pattern of v23 (`:680-690`); `GLOBAL_CURRENT_VERSION = 26`.
- Tests that pin version 25, updated to 26 (the complete set, grepped by a reviewer):
  `__tests__/issue-2126-migration-v25.test.ts:73` and `:145`, `__tests__/spec-2093-migration-v23.test.ts:50`,
  `__tests__/spec-2041-migration-v22.test.ts:138`, `__tests__/send-architect-identity.test.ts:256` (all
  under `packages/codev/src/agent-farm/`).
- `conversation/setting.ts` (new): read (no row means `off`) and write (one upsert) of key
  `conversation-view`, an in-memory value refreshed on write, and the route handler: `GET` returns
  `{ conversationView }`; `PUT` takes exactly that body (400 otherwise; 405 for other methods), writes,
  and on a change broadcasts `conversation-view-setting` through `broadcastNotification`
  (`tower-server.ts:328`, Tower-wide).
- `packages/codev/src/agent-farm/servers/tower-routes.ts`: `GET` and `PUT /api/conversation-view/setting`
  in `ROUTES` (`:319`), and `conversation-view/setting` in `handleWorkspaceRoutes` (`:3917` on), one
  handler for both. `tower-server.ts`: hands the handler its broadcast.
- `packages/codev/src/agent-farm/utils/lifecycle-reporter.ts`: the script adds
  `record: input.transcript_path` to `session-started` and `turn-started` reports when it is a string
  of at most 4,096 characters; if Tower answers 400, it sends the same report once more without
  `record`, inside its existing deadline, so a Tower older than the script (which rejects unknown keys,
  `agent-state/route.ts:112`) still gets the turn state. It still never writes to stdout.
- `packages/codev/src/agent-farm/servers/agent-state/route.ts`: `parseLifecycleEvent` (`:111`) accepts
  `record` on those two events only: a string of 1–4,096 characters, absolute, no control characters;
  anything else is the existing `INVALID_EVENT`.
- `packages/codev/src/agent-farm/servers/agent-state/store.ts`: `StoredAgentActivity` keeps
  `record: string | null` for its session (set by those two events, cleared when the session changes
  without one); the store also emits a new `AGENT_LIFECYCLE_EVENT` with
  `{ workspacePath, agentId, event, outcome }` for every report it applies (not for `stale` or
  `future`), which phases 3 and 4 use to follow sessions and to mark a turn's start.

#### Deliverables

- [ ] The types, the table and migration, the setting route at the root and under every workspace,
      the broadcast, the reporter's `record` field with its retry and its validation, the lifecycle
      event.
- [ ] Tests for this phase (below).

#### Acceptance Criteria

- [ ] SC1.2, Tower half: a `PUT` at one workspace's base is read back at another workspace's base and
      at the root; an `api/events` client receives `conversation-view-setting` with the value; the
      value is a row in `owner_settings`; no `.codev/config.json` and no `~/.codev/config.json` is
      written.
- [ ] No row means off, and a fresh database and a migrated one have the same table.
- [ ] The reporter's async path still never prints (Spec 1595's tests unchanged and passing); a 400
      leads to exactly one resend without `record`, and no other failure is retried.
- [ ] `npm run build` and `npm test` green (SC1.21).

#### Test Plan

- `packages/codev/src/agent-farm/__tests__/spec-2136-migration-v26.test.ts` (new, the v23 test's
  pattern): a v25 database migrates to the fresh schema's `owner_settings` (`pragma_table_info`), and a
  second run is a no-op.
- `conversation/__tests__/setting.test.ts` (new): no row → `off`; `PUT on` then `off`; bodies with extra
  keys, other values or no body → 400; other methods → 405; one broadcast per change and none for a
  `PUT` of the current value.
- `packages/codev/src/__tests__/lifecycle-reporter.test.ts`: the script, run with fixture stdin carrying
  `transcript_path` against a stub Tower, posts `record` on `session-started` and `turn-started` and on
  no other event; with no `transcript_path` it posts no `record`; a stub answering 400 receives a
  second post without `record`; a stub answering 500 or timing out receives one; stdout stays empty.
- `servers/agent-state/__tests__/route.test.ts`: `record` accepted on the two events; rejected on
  others, relative, too long, or with a control character. `store.test.ts`: `record` kept per session
  and cleared on a session change; `AGENT_LIFECYCLE_EVENT` emitted for applied reports only.
- `packages/codev/src/agent-farm/__tests__/spec-2136-setting.e2e.test.ts` (new, vitest scratch Tower
  from `helpers/tower-test-utils.ts:208` `startTower`, run by CI's integration job on every PR): two
  workspaces; `PUT` at A's base; `GET` at B's base and at the root; an `api/events` reader receives the
  event; both workspaces' `.codev/config.json` and the scratch HOME's `~/.codev/config.json` are
  byte-for-byte unchanged (or still absent).

### Phase 2: Reading the record through the allowlist

**Dependencies**: Phase 1 (types, `conversationItemCount`, `record` in the store)

#### Objective

Tower can find an agent's session record safely, read its latest window from the end, page back and
forward by cursor, tail it, notice it shrink or be replaced, and turn every entry into exactly what may
leave Tower. This is the privacy boundary of the feature, so it is built and tested on its own before
any route exposes it.

#### Files to Create / Modify

- `conversation/record-location.ts` (new): `claudeHome(env)` (`CLAUDE_CONFIG_DIR` when set, else
  `~/.claude`); `acceptReportedRecord(path, sessionId, home)`: after `realpath`, a regular file named
  `<session id>.jsonl` directly inside a directory directly inside `realpath(<home>/projects)`, anything
  else ignored and counted; `discoverRecord(cwd, sessionId, home)`: the resume lookup, then the same
  check.
- `packages/codev/src/agent-farm/utils/claude-session-discovery.ts`: `findSessionFile` (`:150`) gains an
  optional `claudeDir` option; without it, behaviour is unchanged, so resume is untouched.
- `conversation/allowlist.ts` (new): `allowEntry(raw)` → `{ entry }`, `{ drop }` or `{ misfit, reason }`,
  exactly R4.1–R4.4: the entry types and queue operations; `isMeta` dropped; the three `system`
  subtypes; the field allowlist; content blocks with cuts measured in UTF-8 bytes and cut on a
  code-point boundary, marked with the bytes not sent; unknown blocks as `{ type: 'unknown' }`;
  `<system-reminder>` spans removed by the balanced scan of R4.4, the whole text withheld (with a
  `withheld: 'system-reminder'` mark the page draws as R4.4's sentence) when the tags do not balance;
  a misfit for the shapes R11.2 names (content neither text nor a list of blocks, a block missing a
  required field, an unknown queue operation).
- `conversation/record-reader.ts` (new): one reader per record file, shared by every subscriber
  (registry keyed by real path), with:
  - `window()`: reads backward from the end in 256 KiB chunks to whole lines, adding allowlisted
    entries newest first while the total stays within 300 items (by `conversationItemCount`) and
    640 KiB of encoded output (each entry's `JSON.stringify` in UTF-8, as it will be sent). An entry is
    never split: the window stops before the entry that would pass either bound, except that the
    newest entry is always sent even if it alone passes them (R4.3 cuts tool inputs and results but
    not text, so one huge pasted prompt can). Returns the entries, `earliest`, `cursor` and
    `hasEarlier`;
  - `before(cursor)`: the same, ending at the cursor;
  - `after(cursor)`: reads forward from the cursor to the reader's current tail position in one
    synchronous read, so no tail tick can fall between the catch-up and the subscriber joining the
    tail (no entry lost or sent twice); when more than one window's worth (300 items or 640 KiB) lies
    after the cursor, it answers "too far" and the route sends `reset` and a fresh window instead of an
    unbounded catch-up;
  - tailing: the file's size checked at least every 150 ms while it has subscribers; only complete
    lines are parsed and the rest kept; a complete line that is not a JSON object skipped, counted and
    logged once per session without its text;
  - identity from `fs.stat(path, { bigint: true })` (device, inode): a smaller size or a new identity
    raises `reset`;
  - cursors: base64url of `{ v: 1, s: sessionId, d: dev, i: ino, o: offset }` with `o` on a line
    boundary; a cursor for another session or identity is reported stale (the route's 409, phase 3);
  - the newest entry's `version` (read for Tower, never sent as an entry field), for `hello.version`;
  - stopping 30 s after its last subscriber leaves.
- `conversation/__tests__/fixtures/marker-record.jsonl` (new): invented text, one distinct marker
  string per thing that must not leave Tower, as SC1.5 lists.
- `conversation/__tests__/fixtures/large-record.ts` (new): writes a 50 MB record of invented entries
  to a temporary directory at test time, never committed. Its mix (prompts, text, tool calls with
  results of varied size) is set from the average allowlisted item size of real records on this
  machine, measured once in this phase as numbers only (nothing of their content is read into the
  repository), and recorded in the review.

#### Deliverables

- [ ] Location and containment, the allowlist and reminder stripping, the reader with windows,
      cursors both ways, tailing and reset.
- [ ] Tests for this phase (below).

#### Acceptance Criteria

- [ ] SC1.5 at the module level: over the marker fixture, no marker string appears in any output byte;
      every conversation item does; the malformed reminder cases are withheld whole; each cut is
      marked with its size.
- [ ] SC1.17, reader cases: an unknown entry type is dropped and counted; an unknown block becomes
      `unknown`; a misshapen conversation entry is a misfit; a read ending mid-line waits for the line;
      a complete non-JSON line is skipped and counted; truncation and replacement give `reset`; a
      stale cursor is reported stale; a `record` outside `<Claude home>/projects/`, or reaching it
      through a symbolic link that leads outside, is ignored.
- [ ] SC1.8, Tower half: the window of the 50 MB fixture is read from its end, holds the latest 300
      items within 640 KiB encoded, and takes under 200 ms on this machine (recorded in the review);
      paging back by cursor reaches the start, and `after` from any cursor catches up, with no entry
      twice or missing.
- [ ] Build and tests green.

#### Test Plan

- `conversation/__tests__/allowlist.test.ts`: the marker fixture through `allowEntry`, with
  `JSON.stringify` of all output searched for every marker; each R4.1 type; `isMeta`; reminders well
  formed, nested, unterminated and stray, in a prompt and in a tool result; unknown fields and blocks;
  cut sizes at, under and over the limits, with multi-byte characters at the edge.
- `conversation/__tests__/record-location.test.ts`: containment cases with real files and symbolic
  links in a temporary directory (inside to inside, inside to outside, a symlinked home, the wrong
  name, a directory, one level too deep); `CLAUDE_CONFIG_DIR` honoured; the discovery fallback.
- `conversation/__tests__/record-reader.test.ts`: window from the end of the 50 MB file (time, bytes
  read and encoded bytes asserted); the newest-entry exception with a 2 MB prompt; `before` back to
  the start; `after` interleaved with appends (no loss, no duplicate) and "too far"; a write that ends
  mid-line; non-JSON lines; truncate and replace; stale cursors; two subscribers sharing one reader;
  the 30 s stop (fake timers). Temporary files are removed (`scripts/tmp-residue-check.mjs` passes).

### Phase 3: The conversation stream and paging routes

**Dependencies**: Phases 1 and 2

#### Objective

A page can open `api/conversation/{terminalId}/stream` and receive the conversation of a Claude Code
agent's current session as R13.1 describes: who it is, the session, the latest window, new entries as
they are written, the agent's turn state, session changes, resets and misfits; and page back with
`entries`. With the setting off Tower does none of this work.

#### Files to Create / Modify

- `conversation/agents.ts` (new): from a terminal id under a workspace, the agent: kind and id from
  `getWorkspaceTerminals()` (`tower-terminals.ts:269`); whether it is Claude Code by the mailbox's own
  identification, `resolveProfileForSession` (`mailbox-wiring.ts:191`) returning `CLAUDE_PROFILE`
  (`gate-profiles.ts:91`); its state key from `resolveAgentIdentity` (`agent-state/identity.ts:111`); its
  working directory; its launch session id (the architect's row via `getArchitectByName`, `state.ts:562`;
  a builder's `.builder-session-id`, read with the id rule of `lib/builder-activity.ts:145`). A 5 s memo
  per terminal keeps the launch-script read off the hot path.
- `conversation/stream.ts` (new): the stream route.
  - Setting off: `hello { supported: false, reason: 'setting-off' }`, then the response ends. A
    terminal that is not an agent's, or not Claude Code's: `hello` with that reason, then the end.
  - Otherwise: `hello` (with `agent`, `verified` and `version`), `session`, then an initial `entries`
    (or `session { recordFound: false }` while there is no record, checked every second, R3.9), then
    entries as the reader tails, `state` on every change of the agent's stored activity
    (`agentStateStore`, `store.ts:130`, `AGENT_STATE_CHANGED`) and once at connect, `ping` every 15 s.
  - Following the session: on `AGENT_LIFECYCLE_EVENT` `session-started` with a new session id, or a
    change of the stored session id, within 2 s: a `session` event, the reader swapped, a new window.
  - `?after=`: the same session and file identity → `after(cursor)`'s entries, then the tail;
    otherwise, or "too far", `reset` and a window.
  - A misfit: `misfit { reason, version }`, and one warning per Claude Code version and reason in
    Tower's log, with no conversation text.
  - The setting turned off while streams are open: each gets `hello { supported: false, reason:
    'setting-off' }` and ends.
  - Headers as `handleSSEEvents` (`tower-routes.ts:2155`); streams are held in their own set, capped at
    64, not in `api/events`' client list.
- `conversation/entries-route.ts` (new): `GET api/conversation/{terminalId}/entries?before=&limit=`
  (limit ≤ 300) → R13.2's page with Point 3's `cursor`, or 409 for a stale cursor.
- `conversation/counters.ts` (new): in-process counters (records opened, record reads, mirror reads,
  streams opened) for SC1.1's Tower test.
- `conversation/claude-contract-versions.ts` (new): the Claude Code versions the release contract check
  has passed, empty until phase 9 runs it; `hello.verified` reads it.
- `packages/codev/src/agent-farm/servers/tower-routes.ts`: `conversation/{terminalId}/stream` and
  `conversation/{terminalId}/entries` in `handleWorkspaceRoutes`; a terminal of another workspace is a
  404.
- `packages/types/src/api.ts`: `harness?: string | null` on `ArchitectState` (`:21`) and `Builder`
  (`:46`). `packages/codev/src/agent-farm/servers/live-agents.ts` and `handleWorkspaceState`
  (`tower-routes.ts:4165`): filled from the same identification while the setting is on, absent while
  it is off.
- `packages/codev/src/terminal/pty-session.ts`: `resizeCount` in `PtySessionInfo` (`:129`), counting
  committed resizes (`resize()`, `:782`, and the reassert in `attachShellper`, `:422`), served by the
  existing `GET /api/terminals/:id`. SC1.3 asserts the switch never resizes the terminal with it.

#### Deliverables

- [ ] The stream and entries routes, agent lookup and identification, session following, state
      events, reconnect by cursor, misfit, the `harness` field, `resizeCount`.
- [ ] Tests for this phase (below).

#### Acceptance Criteria

- [ ] SC1.1, Tower half: with no setting row, lifecycle reports and page requests leave every counter
      at zero (no record opened or read, no mirror read), and `/api/state` carries no `harness`.
- [ ] SC1.4, Tower half: a Claude Code architect, a second named architect and a builder report
      `harness: 'claude'`; a shell has none; an agent identified as another harness reports it, and
      its stream says `not-claude-code`.
- [ ] SC1.5 over the wire: no marker string in any byte the stream and entries routes send.
- [ ] SC1.17, route cases: a misshapen entry gives `misfit` and one warning without text; a stale
      cursor gives 409; truncation and replacement give `reset` and a window with no duplicate `uuid`.
- [ ] SC1.9's mechanism (the evidence run is in the review): a `session-started` with a new session id
      moves the stream within 2 s.
- [ ] SC1.22, Tower half: reconnecting with `after=` sends exactly the entries after the cursor, also
      while entries are being appended.
- [ ] Build and tests green.

#### Test Plan

- `conversation/__tests__/stream.test.ts` (in-process, the route with a stubbed terminal table and the
  real store and reader over temporary records): each `hello` variant; the order of first events; state
  events on store changes; session following within 2 s (fake timers); `after=` with matching and stale
  identity, and while appending; ping every 15 s; misfit and its single warning (log captured, asserted
  free of fixture text); the setting turned off mid-stream; SC1.1's counters with the setting off.
- `packages/codev/src/agent-farm/__tests__/spec-2136-stream.e2e.test.ts` (new, scratch Tower, CI's
  integration job): a fixture workspace whose `.codev/config.json` names `claude` as
  `shell.architectHarness` and `shell.builderHarness` (the third tier of the identification,
  `gate-profiles.ts:297`, since a stub runs as `node`); its architect an echo stub (the pattern of
  `bugfix-2083-wrapper-architect.e2e.test.ts`); a second architect added through
  `POST /api/workspaces/<encoded>/architects`; a builder terminal registered through
  `POST /api/terminals` (the pattern of `send-integration.e2e.test.ts:164`); a shell; a second workspace
  configured for `codex`. Fixture records are written under the scratch HOME's
  `.claude/projects/<encoded>/`, and lifecycle reports are posted with each agent's launch identity.
  Asserts: SC1.4 through `/api/state` and `hello`; SC1.5 over the raw bytes of the stream and of every
  entries page; 409; `reset`; session following; `resizeCount` served.
- `packages/codev/src/terminal/__tests__/pty-session-resize.test.ts`: `resizeCount` counts committed
  resizes only.

### Phase 4: The live card from Tower's screen mirror

**Dependencies**: Phases 1 (lifecycle event), 3 (the stream)

#### Objective

While a long reply streams into the terminal and the record holds nothing of it, the stream carries a
live card: the reply's text from its first word, extended only by overlap, or the fallback; and the
card is swapped for the recorded reply when it arrives (R6). Built Tower-side, tested against real
captured screens.

#### Prerequisite, and what happens without it

The captures SC1.10 and SC1.11 are decided against do not exist yet (the spec's measurement folder
holds scripts and metrics only, by design: its raw frames held the start screen and were deleted). They
are recorded **first in this phase**, by `claude-live-captures` below, on a scratch Tower with
`--model haiku` and a handful of turns on the person's own sign-in. If that run cannot happen (no
sign-in, no network), the phase still delivers everything decided without captures (extraction and the
held text over hand-built rows, the synthesized alternate-screen capture, the fallback, the swap), the
two capture tests stay pending, and the builder tells the architect that phase 4 is blocked on the
recording run; the criteria are not weakened.

#### Files to Create / Modify

- `conversation/live/contract.ts` (new): the screen facts R11.1 lists for Claude Code 2.1.340, in one
  place: the reply bullet and two-space indent, tool-call labels (a bullet, a tool name, `(`), Claude
  Code's own labels (for example "Answered Claude's questions:"), the spinner and status line with
  `thinking` and `↓ N tokens`, the composer's rule (the render gate's `REGION_END_PATTERNS`,
  `gate-profiles.ts:52`), the queued line (`❯ ` at column 0), the dialog markers.
- `packages/codev/src/agent-farm/servers/render-gate.ts`: `locateComposerRegion` (`:407`) exported, its
  behaviour unchanged; the gate itself is not touched.
- `packages/codev/src/terminal/session-screen.ts`: an optional scrollback argument (default
  `SCREEN_SCROLLBACK`, 1,000) so a test can replay a reply longer than the scrollback with a short
  capture; and a `seedGeneration` counter that `pty-session.ts`'s `attachShellper` (`:323`) advances when
  it seeds the mirror, so a mark never survives a seed.
- `conversation/live/mark.ts` (new): on `AGENT_LIFECYCLE_EVENT` `turn-started` for a Claude Code agent,
  while the setting is on (one mirror read per turn, so a page opened mid-turn can still anchor), the
  mirror is read (`gateScreen.read()`, `session-screen.ts:161`, which returns once parsing has caught
  up), the composer found with `locateComposerRegion`, its top rule found as the nearest rule row above
  its marker row, and the row above that rule marked with `@xterm/headless`'s `registerMarker`
  (6.0.0: `registerMarker(cursorYOffset)`, `IMarker.line` follows scrolling, `isDisposed` once
  trimmed). The marker's argument is **relative to the cursor**, so the offset is the target row minus
  the cursor's absolute row (`baseY + cursorY`), both taken from the same parsed frame the rule was
  found in, with no output fed between. No input box found, the alternate screen, or a seed since the
  mark: no mark.
- `conversation/live/extract.ts` (new): pure. From the buffer's rows (`bufferLines`,
  `render-gate.ts:228`), the mark's line, the buffer type and the width: the turn's rows; the last
  bullet row that is not a tool label or an own label; the reply rows to the first row that is neither
  empty nor indented; unwrapping (R6.5's rule); control characters removed; the status line's
  activity and token count.
- `conversation/live/hold.ts` (new): the held text: set by the first anchored reading; extended only
  when a reading overlaps its last three non-empty rows (or all of it); the last row replaceable; a
  reading that does not continue it adds nothing and sets `more`; never anything after that; 64 KiB
  cap.
- `conversation/live/tracker.ts` (new): per streamed agent while `working`: a read at most every
  500 ms, a `live` event only when the card changed; a new card when a different reply's bullet is
  anchored after a tool call; the swap (`live-end recorded`) when the reader delivers an assistant text
  block of this turn whose normalised text starts with the card's first 200 normalised characters, or
  any text when the card shows only the fallback; `live-end not-recorded` 5 s after the turn ends with
  no match; the fallback's activity, elapsed time (from the turn's start) and tokens; the test switch
  `CODEV_CONVERSATION_LIVE_EXTRACTION=off`, read at Tower start, which forces the fallback (SC1.12).
- `conversation/stream.ts`: `live` and `live-end` events; the current card re-sent whole to a stream
  that (re)connects.
- `packages/codev/scripts/lib/scratch-claude-tower.mts` (new): the scratch Tower of this spec's
  measurements as a module, reused in phase 9: a short run folder under `/tmp`, its own HOME, state,
  socket directory and port (refuses 4100), Tower given `CLAUDE_CONFIG_DIR=<the person's ~/.claude>`
  to read records, Claude Code started through a wrapper on the person's HOME with
  `env -u CLAUDE_CONFIG_DIR`, `--model` on its command line (never `/model`), `DISABLE_AUTOUPDATER=1`;
  `~/.claude/settings.json`'s `model` key read before and after and the run failed if it changed.
- `packages/codev/scripts/claude-live-captures.mts` (new) and a script `claude-live-captures` in
  `packages/codev/package.json` (`tsx scripts/claude-live-captures.mts`): drives a handful of `haiku`
  turns from invented prompts on that scratch Tower and saves, per turn, the raw output frames with
  their times, the lifecycle reports' times, and the record's text for each reply block. Privacy, in
  three layers, any failure refusing to save:
  1. **A neutral environment**: the workspace at a short neutral path under `/tmp` (never under a
     home directory), a fresh git repository with a neutral name, branch `main` and a neutral git
     identity set in the repository itself, no remote.
  2. **A scan of every byte and every rendered row** (each capture replayed into an emulator and
     every row of every frame read): none of this machine's user name, full name, host name, home
     path, the repository's path, the git identities configured on the machine, or the account and
     organisation Claude Code's start screen shows (whose rows are replaced with same-length
     placeholders before the scan); and no e-mail-shaped string and no `/Users/` or `/home/` path at
     all. The values scanned for are read during the run and never written down.
  3. **A human read**: every distinct rendered row is written to a text file in the run folder, which
     the builder reads in full before committing; the thread records that it was read.
  Captures are gzipped.
- `conversation/live/__tests__/captures/` (new, committed): `*.ptylog.gz` and `*.expected.json`, all
  model-written text from invented prompts: a long prose reply at 110 columns and one at 40; a reply
  with a markdown table and a fenced code block; text, a Read, then more text; a reply with a line
  queued at the terminal and a message delivered through `/api/send` mid-reply; a permission dialog
  mid-turn. Marker variants for SC1.11 are made from these by same-length substitution in the spinner
  line, the status line, the composer, the queued line, the dialog, the delivered message and the rows
  above the mark, plus one synthesized alternate-screen capture with markers on every row; a forced
  redraw variant inserts a clear mid-reply.

#### Deliverables

- [ ] The captures and the script that records them; mark, extraction, the held text, the tracker and
      its events, the fallback, the swap and not-recorded, the test switch.
- [ ] Tests for this phase (below).

#### Acceptance Criteria

- [ ] SC1.10: replaying each capture into a `SessionScreen` at its recorded size, with the turn's start
      reported at its recorded moment and a reading every 500 ms of capture time, the card's text
      equals a prefix of the reply's recorded text, normalised, at every reading; wrapped rows are
      joined and kept breaks kept; a reply longer than the scrollback keeps its start; the table is
      kept; the forced redraw adds nothing and sets the closing line, with nothing added after it.
- [ ] SC1.11: no marker string in any `live` event; the alternate-screen capture gives only the
      fallback.
- [ ] SC1.12, Tower half: with extraction off, the events are the fallback, elapsed time advancing,
      tokens present when the status line parses and absent when it is altered; a mirror seeded
      mid-turn gives the fallback.
- [ ] At most two `live` events a second, and none while the card is unchanged; with the setting off,
      no mark is set and no mirror read (counters).
- [ ] Build and tests green.

#### Test Plan

- `live/__tests__/extract.test.ts`, `hold.test.ts`: the pure functions over hand-built row arrays
  (boundary rows of each kind, labels skipped, unwrapping at two widths, the 64 KiB cap, continuation
  and non-continuation).
- `live/__tests__/mark.test.ts`: a mark set on a frame where the cursor is below, on and above the
  target row lands on the target row, and follows it as output scrolls.
- `live/__tests__/live-captures.test.ts`: SC1.10 over every capture, and the 40-column long reply
  replayed into a `SessionScreen` with a 100-row scrollback for the "longer than the scrollback" case.
- `live/__tests__/live-privacy.test.ts`: SC1.11 over every marker variant.
- `live/__tests__/live-fallback.test.ts`: SC1.12 and the seeded mirror (a `seedGeneration` change).
- `live/__tests__/tracker.test.ts`: event rate, the swap's prefix rule, `not-recorded` at 5 s after the
  turn's end (fake timers), a new card after a tool call, the card re-sent whole on reconnect.

### Phase 5: The conversation's item model

**Dependencies**: Phase 1 (types and the item-count rule). Independent of phases 2–4.

#### Objective

The page can turn allowlisted entries into the items of R5, with their open and closed defaults, the
fold position, messages and the teamwork word, as pure, unit-tested modules with no drawing. Everything
later in the page builds on this model.

#### Files to Create / Modify

- `cv/model/items.ts` (new): entries to items. Entries are deduplicated by `uuid` **before** expansion
  (an entry already held is ignored, whichever route it came by), then entries with the same
  `message.id` merged, then one item per prompt, injected message, text block (consecutive ones
  joined), "Thought for N s", tool call (its result attached by `tool_use_id`), sub-agent, slash command
  with its output, "Compacted", "Interrupted", API error, queued line (enqueue adds, dequeue removes the
  oldest, popAll removes all with R8.10's note), session divider, time line (gaps over 10 minutes),
  "Shown only in the terminal". Each item has a stable id derived from its source: `<uuid>:<block
  index>` for a block's item, the `message.id` and block index for a merged message, the
  `tool_use_id` for a call with its result. Its item count over any entries equals
  `conversationItemCount`'s sum (tested).
- `cv/model/messages.ts` (new): Tower's message frame inside `<pasted_content>`, task notifications with
  their `<summary>`, and the agent's own `afx send` from its Bash call with the verdict read from the
  result (the strings `afx send` prints: `commands/send.ts:781` for delivered, and its held path);
  injected prompts by origin as R5.8.
- `cv/model/defaults.ts` (new): R5.14's table as data (kind, default, closed summary, can close), the
  one source the components and tests read. `cv/model/fold.ts` (new): Default / Expand all / Collapse
  all with per-item overrides keyed by item id. `cv/model/teamwork.ts` (new): R7.1's twenty words and
  the choice by a hash of the agent's id and the turn's start.
- `cv/storage.ts` (new): per-device keys under `codev.conversationView.v1.` (`hideMessages`, `fold`, and
  phase 7's per-tab key), failing to the defaults when storage throws.

#### Deliverables

- [ ] Item model, message parsing, defaults and folding, teamwork word, storage.
- [ ] Unit tests (below).

#### Acceptance Criteria

- [ ] Every item kind of R5.1 from fixture entries; entries arriving twice (by the initial window and
      by a reconnect) give each item once; one entry with several blocks gives several items, none
      lost.
- [ ] The defaults module matches R5.14 row by row; Collapse all leaves exactly the kinds the table
      says cannot close open.
- [ ] SC1.25, model half: the word is from the list, the same for the same agent and turn start, and
      may differ for a new turn.
- [ ] SC1.15, model half: queued lines from enqueue, dequeue and popAll.
- [ ] Build and tests green; nothing here is imported by the dashboard's main bundle yet.

#### Test Plan

- jsdom unit tests in `apps/web/__tests__/conversation/`: `items.test.ts` (every R5.1 kind, ids spanning
  entries, deduplication, item ids stable across rebuilds, the count agreement with
  `conversationItemCount` over every fixture), `messages.test.ts` (frames, notifications, sends with
  each verdict, a message recorded as `origin.kind: human`), `fold.test.ts`, `teamwork.test.ts`,
  `storage.test.ts` (throwing storage).

### Phase 6: Drawing the conversation: markdown, renderers, one column

**Dependencies**: Phase 5

#### Objective

The items are drawn in one column with the three looks, markdown and the per-tool renderers, closed
and open as the table says, with Hide messages and the fold control; and the scenario harness the
rest of the page's browser tests use exists.

#### Files to Create / Modify

- `cv/markdown.ts` (new): `markdown-it` with raw HTML off (shown as text), tables and fenced code on;
  links validated to `http`, `https` and `mailto` (others shown as text) and opened in a new tab with
  `rel="noopener noreferrer"`; markdown images rendered as links, never loaded; the output then passed
  through DOMPurify with a tag and attribute allowlist (the pattern of
  `packages/workspace-views/src/components/decisions/DecisionsMarkdown.tsx:62`), a second guard. No
  `eval` anywhere. **Not** artifact-canvas's `renderMarkdown`, although apps/web already depends on that
  package: it sets `html: true` on purpose (`packages/artifact-canvas/src/renderer/renderer.ts:7-11`,
  `:28`, #1042, DOMPurify as its only guard) and stamps the canvas's review attributes, while R5.4
  forbids interpreting raw HTML. The module's header says so, so the two are not merged later.
- `cv/render/diff.ts` (new): a line diff for Edit and MultiEdit (`old_string` → `new_string`), falling
  back to the two texts whole above a size bound.
- `cv/items/*.tsx` (new): one component per item kind; `cv/tools/*.tsx` (new): Edit/MultiEdit, Write,
  Bash, Read, Grep/Glob, TodoWrite, WebFetch/WebSearch, AskUserQuestion, ExitPlanMode and the generic
  renderer, each with its closed line (the tool and its primary argument, by the reporter's rule; an
  error marked); `cv/Foldable.tsx` (a button with `aria-expanded`, Enter and Space) and the 20-line
  size rule; `cv/ConversationList.tsx` (one column, a `log` region, Hide messages and the fold control
  from phase 5's model); `cv/conversation.css` (the dashboard's variables, three new ones for prompt,
  agent text and message looks, wide content scrolling in its own box, `prefers-reduced-motion`
  honoured).
- `apps/web/package.json`: `markdown-it`, `dompurify` (both already in the lockfile, at the versions
  artifact-canvas and workspace-views use) and `@types/markdown-it`; `pnpm-lock.yaml` updated.
- `scenarios/driver.ts` (new): the `ConversationDriver` interface every page scenario is written against
  (open a conversation from fixture entries; append entries; set the agent's state; start a live card
  from a capture; record the reply; drop the stream; set the viewport and touch), and
  `scenarios/fixture-driver.ts` (new), its stub-Tower implementation. Phase 9 adds the real-Tower one.
- `scenarios/items.scenarios.ts` (new): SC1.6, SC1.7, SC1.23, SC1.24 as scenarios.
- `apps/web/vite.config.ts`: only when Playwright starts the dev server (`CODEV_WEB_FIXTURES=1`, set in
  `apps/web/playwright.config.ts`) and only in `serve` mode, a fixture plugin registered as a
  **pre-middleware** in `configureServer` (so it answers before the existing `/api` → `:4200` proxy,
  `vite.config.ts:6-15`) serves a stub Tower for the conversation routes under the fixture page's own
  base (the page's relative URLs resolve under `/playwright/fixture/`): a controllable stream (push
  events, drop the connection), the setting, entries pages. Never part of a build.
- `apps/web/playwright/fixture/conversation.html` and `.tsx` (new): mounts the conversation over the
  stub, chosen by the URL. `apps/web/playwright/conversation-items.spec.ts` (new): runs
  `items.scenarios.ts` with the fixture driver.

#### Deliverables

- [ ] Markdown, diff, renderers, item components, one-column styles; the driver interface, the fixture
      driver and stub, the items scenarios.
- [ ] Tests for this phase (below).

#### Acceptance Criteria

- [ ] SC1.6: three `afx` messages, a task notification and an outgoing `afx send` are each one closed
      line with sender or recipient (and the verdict); a click opens and closes each; Hide messages is
      off by default and, on, removes every message item and its gap, shows "Messages hidden (N)" and
      keeps the agent's replies; remembered per device across a reload.
- [ ] SC1.7: each tool closed with its primary argument and errors marked; opened, each renders (Edit
      as a diff, Bash with output, Read with path and range, an unknown tool by name and argument);
      21 lines show 20 and "Show all (1 more line)", 20 show whole; markdown headings, lists, tables,
      code and links; raw HTML shown as text; a `javascript:` link not a link; a markdown image a link
      and never fetched (asserted on the network).
- [ ] SC1.23: every R5.14 kind drawn open or closed as the table says; Expand all, Collapse all and
      Default as specified; remembered across a reload; a single item opens and closes in every
      position.
- [ ] SC1.24: at 1280×800 and 390×844 every item's left edge within 1 px and none right-aligned; the
      three looks distinct, each meeting 4.5:1; a prompt's accessible name starts "You"; an `afx`
      message recorded as `origin.kind: human` drawn with the message look (in the dashboard's one
      theme, under Amendment A).
- [ ] Build and tests green.

#### Test Plan

- jsdom unit tests: `markdown.test.ts` (each safety rule), `tools.test.tsx` (each renderer's closed
  and open form), `diff.test.ts`.
- `conversation-items.spec.ts` (Chromium, CI's web-browser job on every PR): the items scenarios, with
  geometry from bounding boxes, computed colours for contrast, and a route that fails the test if a
  markdown image is requested.

### Phase 7: The setting, the switch and the stream in the dashboard

**Dependencies**: Phases 1 and 3 (the setting and the stream), 6 (drawing, the scenario harness)

#### Objective

The person turns the view on from any Claude Code tab and switches each tab between Conversation and
Terminal; the view streams the conversation with reconnects that lose nothing; and with the setting
off the dashboard is as today.

#### Files to Create / Modify

- `apps/web/src/hooks/useSSE.ts`: listeners also receive the parsed payload of each `data:` frame
  (existing listeners ignore it).
- `apps/web/src/lib/api.ts`: `apiUrl` (`:25`) exported (it is module-private today).
- `cv/api.ts` (new): the setting's `GET` and `PUT` and the conversation URLs, all through `apiUrl`
  (relative to the page) with `getAuthHeaders()`.
- `cv/useConversationSetting.ts` (new): the setting read once at page load, updated by
  `conversation-view-setting` events, re-read when the event stream reconnects (it is closed while the
  document is hidden, `useSSE.ts:105`).
- `cv/streams.ts` (new): the stream manager: SSE read with `fetch` and the key in a header; at most one
  stream per pane (left and right on desktop, one on a phone; Amendment B, or its alternative); another
  tab taking the pane closes the previous stream at once; nothing in view or the document hidden
  closes it after 30 s; reconnecting with backoff from 1 s doubling to 15 s and `after=` the last
  `cursor`; entries passed to phase 5's model, which deduplicates by `uuid`; `reset` handled as R3.5;
  `hello { supported: false }` closes the view for that tab.
- `cv/ConversationView.tsx` (new, loaded with `React.lazy`, so a page with the setting off never fetches
  it): the header with the Conversation | Terminal switch and the menu (Default / Expand all / Collapse
  all, Hide messages, "Not yet checked against Claude Code <version>" when not verified, turn the view
  off); the list; "New below ↓"; "Show earlier" from `earliest`.
- `apps/web/src/components/AgentPane.tsx` (new): an agent's terminal with the view as an overlay over
  the whole terminal area (the terminal and, on a phone, its virtual keyboard), so the terminal keeps
  its size and connection (R2.6); in Conversation mode the terminal is blurred and takes no keys; the
  per-tab key `codev.conversationView.v1.tab:<tower path>|<workspace>|<tab id>`, `<tower path>` being
  the page's path up to its workspace segment.
- `apps/web/src/components/Terminal.tsx`: `TerminalControls` (`:25`) takes an optional Conversation
  control, drawn beside Refresh and Scroll to bottom.
- `apps/web/src/components/App.tsx` (`:125`, `:155`, `:316-398`) and `MobileLayout.tsx`: architect and
  builder tabs whose `harness` is `claude` render through `AgentPane` while the setting is on; shells
  and other harnesses unchanged. `apps/web/src/hooks/useTabs.ts`: `harness` carried from state onto the
  architect and builder tabs.
- `apps/web/playwright/fixture/fake-pty-socket.ts` (new): the fake socket moved out of `terminal.tsx`
  (which then imports it) and given a count of resize frames. `apps/web/playwright/fixture/conversation-pane.html`
  and `.tsx` (new): two `AgentPane`s, left and right, over fake sockets and the stub stream.
- `scenarios/view.scenarios.ts` (new): SC1.1, SC1.3, SC1.8 (paging and following), SC1.22 as
  scenarios; `apps/web/playwright/conversation-view.spec.ts` (new) runs them with the fixture driver.

#### Deliverables

- [ ] The setting hook, the stream manager, the switch, the overlay, the lazy chunk, the view's frame
      and menu, the pane fixture, the view scenarios.
- [ ] Tests for this phase (below).

#### Acceptance Criteria

- [ ] SC1.1, page half: with the setting off, no switch, no stream, the view's chunk never fetched, and
      the setting read once.
- [ ] SC1.3, page half: the per-tab choice remembered per device and per Tower path (two paths do not
      share it); switching keeps the terminal's screen and the conversation's scroll position and sends
      no resize frame.
- [ ] SC1.8, page half: "Show earlier" pages back to the start; a reader at the bottom follows new
      items; a reader scrolled up is not moved and gets "New below ↓".
- [ ] SC1.22, page half: a dropped stream reconnects by cursor with no item lost or drawn twice; ten
      Conversation tabs hold at most two streams (Amendment B; one under its alternative).
- [ ] Build and tests green. The dashboard's main bundle size before and after, and the view chunk's
      size, are measured and recorded in the review (a measurement, not an acceptance bound).

#### Test Plan

- jsdom unit tests: `streams.test.ts` (one stream per pane, the 30 s linger, backoff, `after=`, reset),
  `useConversationSetting.test.ts`, `useSSE.payload.test.ts` (payloads passed, old listeners
  unaffected), `AgentPane.test.tsx` (the switch, storage keys per Tower path).
- `conversation-view.spec.ts` (Chromium on every PR): the view scenarios.

### Phase 8: The live card, the swap and the cards in the page

**Dependencies**: Phases 4 (live events) and 7 (the view)

#### Objective

While the agent works the person sees the teamwork word and the reply arriving, and the swap to the
formatted reply never moves their place; before there is a record they see the start-up card, an ask
waiting in the terminal shows as a card, and a session the view cannot read hands them to the
terminal; all of it by keyboard, by screen reader and on a phone.

#### Files to Create / Modify

- `cv/StateLine.tsx` (new): R7.1's line (the teamwork word and elapsed time, "Needs you: …", "Idle",
  "State not known yet"), its accessible name.
- `cv/LiveCard.tsx` (new): the card's text and closing line, "Live from the terminal, formatting
  follows", the fallback (elapsed time ticking every second from the last event's `elapsedMs`, tokens
  when sent, Open terminal), the not-recorded mark.
- `cv/anchoring.ts` (new): the swap's three reader positions (R6.8) as pure functions over measured
  positions, applied with `overflow-anchor: none`, so Chromium, Firefox and Safari behave alike (Safari
  has no CSS scroll anchoring).
- `cv/cards/StartupCard.tsx`, `WaitingCard.tsx` (from `state.needsInput`), `MisfitBanner.tsx` (switches
  the tab to the terminal; "Try the conversation view again"), and the session divider (new).
- `cv/ConversationView.tsx`: places them; announces "Reply complete" at a swap and new items politely;
  live-card updates not announced.
- `apps/web/package.json`: `@axe-core/playwright` (dev; new to the lockfile, no native code).
- `apps/web/playwright.config.ts`: Firefox and WebKit projects for the conversation specs when
  `CONVERSATION_ALL_BROWSERS=1`.
- `scenarios/live.scenarios.ts` and `scenarios/cards.scenarios.ts` (new): SC1.12, SC1.13, SC1.15,
  SC1.17, SC1.18, SC1.19, SC1.25 (and SC1.22's live-card half) as scenarios;
  `apps/web/playwright/conversation-live.spec.ts` (new) runs them with the fixture driver.
- `.github/workflows/test.yml`: the `web-browser` job's `timeout-minutes` (15 today, `:222`) raised to 25
  if the measured run of the three new specs takes it past 10 minutes; the time is recorded in the PR.

#### Deliverables

- [ ] State line, live card and fallback, anchoring, the cards and banner, announcements, the live and
      cards scenarios, axe.
- [ ] Tests for this phase (below).

#### Acceptance Criteria

- [ ] SC1.12, page half: the fallback alone shows "Claude Code is writing", elapsed time changing at
      least every second, tokens when sent, and Open terminal, which switches the tab.
- [ ] SC1.13: at 1280×800 and 390×844 (touch), for a reader at the bottom, above the card and inside
      it: the bottom kept, the first visible item unmoved, the top paragraph within one line.
- [ ] SC1.15, page half: the start-up card before any record; the waiting card within 1 s of a
      needs-input state, with tool and summary; queued lines appear and go.
- [ ] SC1.17, page half: a `misfit` switches the tab to the terminal with the banner.
- [ ] SC1.18: no serious or critical axe violations in the view; every control reachable by keyboard;
      the log region polite, live-card updates not announced, "Reply complete" announced at the swap
      (in the dashboard's one theme, under Amendment A).
- [ ] SC1.19: at 390×844 no sideways page scroll with a wide diff, a wide table and a long command in
      view; the switch and Open terminal reachable; buttons at least 44 px high.
- [ ] SC1.22, live half: after a drop the live card comes back whole.
- [ ] SC1.25: the same turn keeps its word across re-renders, a reconnect and a second page; the
      accessible name reads "Working"; needs-input and idle show their plain words.
- [ ] Build and tests green.

#### Test Plan

- jsdom unit tests: `anchoring.test.ts`, `StateLine.test.tsx`, `LiveCard.test.tsx` (the fallback's tick).
- `conversation-live.spec.ts` (Chromium on every PR): the live and cards scenarios, with axe.
- All three conversation specs under Firefox and WebKit with `CONVERSATION_ALL_BROWSERS=1`: run once by
  the builder before the PR and nightly (phase 9), recorded in the review.

### Phase 9: End to end through the prefix, and the release contract check

**Dependencies**: Phases 1–8

#### Objective

Every page scenario of phases 6–8 runs again on a real Tower through the Codev Cloud prefix stand-in,
with zero requests outside the prefix and zero content-policy violations, together with the criteria
that only a real Tower can decide; and a maintainer can check a Claude Code release against everything
step 1 relies on before a Codev release.

#### Files to Create / Modify

- `packages/codev/playwright.conversation.config.ts` (new, the pattern of
  `playwright.machine-manager.config.ts`): two fresh Towers, one on `TOWER_TEST_PORT` (refusing 4100)
  and one on the next port with `CODEV_CONVERSATION_LIVE_EXTRACTION=off` (for the fallback scenarios),
  each with its own HOME, agent-farm and socket directories under a short `/tmp` run root, the Machine
  Manager off, architects as echo stubs, one worker.
- `scenarios/tower-driver.ts` (new): the `ConversationDriver` for a real Tower: fixture workspaces
  (`machine-manager-page.ts:42` `makeWorkspaces`) with `claude` configured; fixture records written into
  the scratch HOME's Claude directory; lifecycle reports posted with each agent's launch identity;
  capture bytes written into an architect's echo terminal for the live card; the dashboard opened
  through the stand-in, the tab selected and switched to Conversation.
- `packages/codev/src/agent-farm/__tests__/e2e/prefix-stand-in.ts`: `dropAll(pathFilter?)`, destroying
  the open connections whose request path matches (recorded at connection) and keeping the listener;
  SC1.22 drops only the conversation stream, so terminal and event-stream sockets are not disturbed and
  "nothing lost or doubled" is about the conversation alone.
- `packages/codev/src/agent-farm/__tests__/e2e/spec-2136-conversation.test.ts` (new): every scenario
  file of phases 6–8 run with the Tower driver through `startPrefixStandIn` (`prefix-stand-in.ts:98`),
  plus the real-Tower criteria: SC1.1 (off: no switch, no stream, one setting read); SC1.2 (turned on
  in one workspace's page, applied in another workspace's page in a second browser context within
  2 s); SC1.3 (`resizeCount` unchanged across switches); SC1.4 (the switch on a Claude Code architect,
  a second architect and a builder; none on a shell or a `codex` agent); SC1.8 (a 50 MB record's
  latest 300 items drawn within 2 s of switching, and at most 1 MB transferred from the switch to the
  first paint, the view's code chunk included); SC1.17 (one warning in Tower's log for a misfit);
  SC1.22 (`dropAll` on the stream while entries and a live card arrive). Every test ends with
  `refused` empty, no status ≥ 400 other than 499, and no `securitypolicyviolation`. With
  `CONVERSATION_SCREENSHOTS=<dir>` it also writes SC1.26's screenshots (1280×800 and 390×844, invented
  text).
- `.github/workflows/dashboard-e2e.yml`: a step running the new config on ports 14104–14105, and an
  apps/web step that installs Firefox and WebKit (`pnpm exec playwright install chromium firefox
  webkit`; the workflow installs only Chromium today, `:46`) and runs the three conversation specs with
  `CONVERSATION_ALL_BROWSERS=1`; both nightly beside the four existing configs.
- `packages/codev/scripts/claude-contract-check.mts` (new) and a script `claude-contract-check` in
  `packages/codev/package.json`: on the scratch Tower of `scripts/lib/scratch-claude-tower.mts`, a
  scripted session of a handful of `haiku` turns asserting every R11.1 item step 1 relies on: the
  record's location and that `transcript_path` names it; the entry types, fields and subtypes of R4
  (`message.id` across entries, `origin.kind` for a typed prompt and for a delivered message,
  `thinkingDurationMs`); the conventions in user text (a local slash command's tags, `<pasted_content>`
  around a delivered message, `<task-notification>` with `<summary>`, the interrupt markers);
  `queue-operation` enqueue, dequeue and popAll; a `tool_result` that carries `content` in each case
  where it is most likely absent or empty: a command with no output, a tool call that errors, one
  interrupted with Esc, and an image-only result (architect's ruling, 2026-12-09 07:26 UTC, keeping a
  `tool_result` without `content` a misfit: if any of these has none in real Claude Code, stop and tell
  the architect before going on, since the rule must then change); a sub-agent's call and result; compaction's boundary
  and summary; the screen facts of `live/contract.ts` (bullet and indent, a tool label, the status line
  with `thinking` and tokens, the composer's rule, the reply on the normal screen and below the turn's
  mark). It prints pass or fail per item with the version, writes the report to its run folder, and on
  a full pass adds the version to `conversation/claude-contract-versions.ts`. `--evidence` adds the
  review's runs: `/clear` followed within 2 s (SC1.9), the live card's latency on `haiku` (SC1.14), a
  line queued at the terminal and a permission waiting (SC1.15), and with `--model opus` one long reply
  (SC1.27).
- `codev/protocols/release/protocol.md`: a pre-release step: run `claude-contract-check` against the
  current Claude Code and keep its report with the release's evidence (R11.4). The release protocol is
  this repository's own; `codev-skeleton/` has none, so there is nothing to mirror.
- `codev/resources/arch.md`: the conversation view (data flow, the allowlist boundary, the live card's
  reading of the mirror, the setting), the new routes in the route table, `conversation-view-setting`
  in the SSE event table (`:790`), `owner_settings` among global.db's tables.
  `codev/resources/testing-guide.md`: the scenario harness, its two drivers and the conversation
  Playwright config.

#### Deliverables

- [ ] The Tower driver, the prefix suite and its config, `dropAll`, the nightly workflow steps, the
      contract check and its evidence mode, the release step, the docs.
- [ ] Tests for this phase (below).

#### Acceptance Criteria

- [ ] SC1.16: every page scenario of phases 6–8 passes through the stand-in with zero requests outside
      `/t/<tower>/` and zero content-policy violations, the live card included.
- [ ] SC1.1–SC1.4, SC1.8, SC1.17 and SC1.22 pass end to end on a real Tower, as listed.
- [ ] SC1.20: the contract check runs against the current Claude Code and passes (its report goes into
      the review).
- [ ] SC1.21: every existing unit, Tower and Playwright suite passes; `npm run build` and `npm test`
      green.

#### Test Plan

- `TOWER_TEST_PORT=<free, not 4100> npx playwright test --config playwright.conversation.config.ts`,
  run by the builder before the PR (results in the PR) and nightly in CI.
- The contract check run once on a scratch Tower with `haiku`; its run log shows the `model` key
  unchanged and port 4100 untouched.

## Success criteria → tests

| Criterion | Kind | Phase(s) | Where it is decided |
|---|---|---|---|
| SC1.1 off by default | auto | 3, 7, 9 | `conversation/__tests__/stream.test.ts` (counters); `view.scenarios.ts`; `spec-2136-conversation.test.ts` |
| SC1.2 one setting | auto | 1, 9 | `spec-2136-setting.e2e.test.ts`; `spec-2136-conversation.test.ts` |
| SC1.3 per-tab switch | auto | 3, 7, 9 | `pty-session-resize.test.ts`; `view.scenarios.ts`; `spec-2136-conversation.test.ts` (`resizeCount`) |
| SC1.4 Claude Code only | auto | 3, 9 | `spec-2136-stream.e2e.test.ts`; `spec-2136-conversation.test.ts` |
| SC1.5 allowlist | auto | 2, 3 | `allowlist.test.ts`; `spec-2136-stream.e2e.test.ts` (raw bytes) |
| SC1.6 messages | auto | 5, 6, 9 | `messages.test.ts`; `items.scenarios.ts` (both drivers) |
| SC1.7 renderers, markdown | auto | 6, 9 | `markdown.test.ts`, `tools.test.tsx`; `items.scenarios.ts` (both drivers) |
| SC1.8 long sessions | auto | 2, 7, 9 | `record-reader.test.ts`; `view.scenarios.ts`; `spec-2136-conversation.test.ts` (50 MB, 1 MB) |
| SC1.9 sessions follow | evidence | 3 (mechanism), review | `claude-contract-check --evidence` |
| SC1.10 live card text | auto | 4 | `live-captures.test.ts` |
| SC1.11 live card privacy | auto | 4 | `live-privacy.test.ts` |
| SC1.12 fallback alone | auto | 4, 8, 9 | `live-fallback.test.ts`; `live.scenarios.ts` (both drivers) |
| SC1.13 swap does not jump | auto | 8, 9 | `anchoring.test.ts`; `live.scenarios.ts` (both drivers) |
| SC1.14 live latency | evidence | review | `claude-contract-check --evidence` |
| SC1.15 start-up, asks, queued | auto + evidence | 5, 8, 9, review | `items.test.ts`; `cards.scenarios.ts` (both drivers); `--evidence` |
| SC1.16 through the prefix | auto | 9 | `spec-2136-conversation.test.ts` (every scenario file) |
| SC1.17 fit check, edge cases | auto | 2, 3, 8, 9 | `record-reader.test.ts`, `record-location.test.ts`; `stream.test.ts`; `cards.scenarios.ts`; `spec-2136-conversation.test.ts` |
| SC1.18 accessibility | auto | 8, 9 | `cards.scenarios.ts` and `live.scenarios.ts` with axe (both drivers; Amendment A) |
| SC1.19 phone | auto | 8, 9 | `cards.scenarios.ts` (both drivers) |
| SC1.20 contract check | evidence | 9, review | `claude-contract-check` report |
| SC1.21 suites green | auto | every phase | build, `npm test`, CI |
| SC1.22 reconnecting | auto | 2, 3, 7, 8, 9 | `record-reader.test.ts`, `stream.test.ts`; `streams.test.ts`; `view.scenarios.ts`, `live.scenarios.ts`; `spec-2136-conversation.test.ts` (Amendment B) |
| SC1.23 defaults, fold | auto | 5, 6, 9 | `fold.test.ts`; `items.scenarios.ts` (both drivers) |
| SC1.24 one column | auto | 6, 9 | `items.scenarios.ts` (both drivers; Amendment A) |
| SC1.25 teamwork word | auto | 5, 8, 9 | `teamwork.test.ts`; `live.scenarios.ts` (both drivers) |
| SC1.26 screenshots | evidence | 9, review | `spec-2136-conversation.test.ts` with `CONVERSATION_SCREENSHOTS` (Amendment A) |
| SC1.27 large-model run | evidence | review | `claude-contract-check --evidence --model opus` |
| SC1.28 a scratch Tower for the owner | evidence | review | the PR's build on a scratch Tower on its own port, its own state directory, the view on, a fixture workspace; the architect told how to open it |

## Build, packaging and CI

- **Install**: the worktree has no `node_modules` yet; implementation starts with `pnpm install` in it.
- **Types**: `packages/types` builds first as today; the new module is re-exported from its index.
  Tower and the page both import it, nothing else crosses (#1189's boundary tests unchanged and
  passing; apps/web has no boundary test of its own, and the view imports only types, sdk and its own
  modules).
- **Dashboard**: `markdown-it` and `dompurify` are added to apps/web at the versions already locked for
  artifact-canvas and workspace-views; `@types/markdown-it` and `@axe-core/playwright` as dev
  dependencies. `pnpm-lock.yaml` is updated with `pnpm install`. The view is a lazy chunk; Vite's
  `base: './'` (`vite.config.ts:17`) keeps the chunk's URL relative, so it loads under the prefix. The
  build still reaches the package through `copy-dashboard` unchanged. The fixture stub is added to the
  dev server only, never to a build.
- **Tower**: the new modules compile with `tsc`; the contract versions are a `.ts` module so they ship
  without copying a JSON file. The scripts under `packages/codev/scripts/` are maintainer tools run
  with `tsx` and are not in the package's `files`.
- **CI on every PR**: unit (`pnpm test` in packages/codev, apps/web's vitest), integration (the two new
  `*.e2e.test.ts` files), web-browser (the three conversation specs, Chromium; its timeout reviewed in
  phase 8). **Nightly** (`dashboard-e2e.yml`): the conversation Playwright config through the prefix,
  and the three specs under Firefox and WebKit.
- **Windows**: the record's containment is path code (realpath, symbolic links, file identity), so
  the PR dispatches `windows.yml` with `-f suites=true` and links the run (CLAUDE.md's rule).

## Costs measured (recorded in the review; measurements, not acceptance bounds)

- Dashboard bundle: the main chunk's size before and after, and the view chunk's size.
- Tower while streaming: tail reads at most every 150 ms per record and mirror reads at most every
  500 ms per streamed agent while it works; CPU of the scratch Tower over a minute with two streams and
  a live card.
- The initial window's encoded bytes and time on the 50 MB record, and the bytes from the switch to the
  first paint (SC1.8 bounds that one).

## What is atomic, and what survives a restart

- The setting is one row written by one upsert; it survives restarts and is the only state the feature
  writes. The per-tab choice, Hide messages and the fold position live in the browser's storage.
- Everything else is in memory and rebuilt: after a Tower restart, streams reconnect by cursor (the
  cursor names the file's identity and offset, which survive); the session is found again from the
  launch session id until the reporter's next report; the mark and the live card are gone, so the card
  shows the fallback until the next turn starts (R6.2); state reads "State not known yet" until the
  agent next reports (R7.1).
- A reconnect's catch-up and the tail are joined in one synchronous step (phase 2's `after`), so no
  entry falls between them.
- Tower never writes, moves or deletes anything in Claude Code's directory.

## Risks and Mitigation

| Risk | Probability | Impact | Mitigation |
|------|-------------|--------|------------|
| The capture recording run cannot happen (sign-in, network) | Low | Medium (SC1.10/SC1.11 undecided) | Recorded first in phase 4; the rest of phase 4 is decided without captures; the architect is told at once; criteria not weakened |
| A capture holds something private | Low | High | Neutral environment, a scan of every byte and rendered row with a refusal to save, and a full human read before commit (phase 4) |
| Captured screens drift from what a later Claude Code draws | High over time | Low for tests, Medium for users | The contract check asserts the same screen facts per release; the runtime falls back when they are not found |
| A Tower older than the reporter script rejects reports carrying `record` | Low (only a downgrade mixes them) | Low | The script resends once without `record` on a 400 (phase 1) |
| The 2 s window on a 50 MB record is slow on a loaded machine | Low | Medium | Reading from the end with item and byte bounds; asserted with headroom in the unit test and measured in the review |
| The overlay lets keys reach the terminal underneath | Low | Medium | The terminal is blurred and takes no keys in Conversation mode; tested in the view scenarios |
| Firefox or Safari scroll differently at the swap | Medium | Medium | Manual anchoring with `overflow-anchor: none`; the live scenarios run under Firefox and WebKit nightly and once before the PR |
| The nightly-only prefix suite breaks unnoticed after merge | Medium | Medium | Every scenario also runs on every PR with the fixture driver; the Tower half of each criterion runs in the PR's integration job; the prefix suite is run before the PR |
| The gate does not accept Amendment A or B | Low | Low | Each has its alternative and the files that differ written above, so the plan holds either way |

## Documentation Updates

- `codev/resources/arch.md` and `codev/resources/testing-guide.md` (phase 9).
- `codev/protocols/release/protocol.md`: the contract check as a pre-release step (phase 9).
- Lessons and any hot-tier facts are routed at the review, by the `update-arch-docs` rules.
- Nothing in `codev-skeleton/`: no protocol, role, template or prompt changes. CLAUDE.md and AGENTS.md
  unchanged.
