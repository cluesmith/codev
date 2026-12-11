# spir-2136 thread: a conversation view for agent terminals (Claude Code first)

## 2026-12-08 — Specify, start

- No spec existed; writing it from issue #2136, the experiment-2122 write-up
  (`origin/builder/experiment-2122:codev/experiments/2122-chat-wrapper/notes.md`) and the held input-line spec
  (`origin/builder/spir-2120:codev/specs/2120-local-input-line-for-tower-s-w.md`).
- Architect's instructions on arrival: read the experiment by `git show`, don't copy the prototype wholesale;
  experiment-2122 builder answers questions; measure a long reply on a large model on a scratch Tower
  (own port/state/HOME-independent hooks, `--model` only, never `/model`, a handful of turns, nothing under
  `~/.claude` edited, never port 4100); Codev Cloud path prefix is a hard requirement; Machine Manager naming.
- Measurement harness (scratchpad, not committed): a scratch Tower on port 14336 from the installed package's
  `tower-server.js`, run folder `/tmp/c2136-14336` (shellper socket paths must stay under 104 bytes), Claude Code
  2.1.340 `--model opus --setting-sources project,local`, hooks = Tower's lifecycle reporter only (injected with
  `--settings` from the scratch state dir). `~/.claude/settings.json` model key was `"opus"` before the run.

## 2026-12-08 — Specify, measurements and the draft

- Long reply on `claude-opus-5-5` (runs 1–2): the record has nothing of a reply until its message completes;
  1,976 words came 35–37 s after the first text was on screen, 3,728 words at 81.7 s. Hence the live card from
  Tower's screen mirror, in step 1 (R6), with a fallback that stands alone.
- Runs 3–4 on `haiku` (scratch Tower :14337, a hold hook in the scratch workspace's own `.claude/`):
  the reply sits in the mirror's scrollback once and contiguous; **during a PermissionRequest hold the
  terminal's own dialog is already drawn** and either side may answer (first wins, a late hook decision is
  ignored); Esc ends the hook in 86 ms; a PreToolUse hold hides the dialog and the question then comes again on
  PermissionRequest; a PermissionRequest hook can answer a question; `queue-operation` also has `popAll`.
  So asks are held at PermissionRequest only, for every ask while the setting is on (R9). Told the architect.
- Porch: several PRs per SPIR project are possible (`pr_history`), but only one `pr` gate and one review phase.
  Recommended to the owner (C1): this project = step 1; steps 2–4 their own issues citing the spec.
- Left on the machine by Claude Code's own normal use (the owner's to remove): records under
  `~/.claude/projects/-private-tmp-c2136-14336-ws/` and `-14337-ws/`, and those two folders' trust entries.
  `~/.claude/settings.json` model key still `"opus"`; port 4100 untouched.

## 2026-12-08 — Specify, review round 1 and the gate

- Codex and Claude both REQUEST_CHANGES; all points taken except two cuts (rebuttal in
  `codev/projects/2136-…/2136-specify-iter1-rebuttals.md`). Biggest changes: the live card now anchors on a
  mark Tower sets at the turn's start (row above the input box) and holds the reply's text itself, extended
  only by overlap; alternate screen / unmarked mirror → fallback, never text. Asks: release signals that
  exclude the ask's own async report; a hold is released 2 s in when no dialog is on screen. A line from
  the box is written only when the render gate's composer check finds the input box empty (so it never
  merges with a handed-back prompt or answers a dialog); Tower never clears that box on its own.
- Self-review catch: mail is typed into the PTY by Tower, so Claude Code records it as `origin.kind: human`;
  mail is told by Tower's frame, not origin (R5.8).
- At `spec-approval`. Open for the owner: C1 (recommended: this project = step 1; steps 2–4 own issues).

## 2026-12-08 (2026-12-09 UTC) — spec-approval approved by the owner (main-174)

- Owner's four requirements added before his ruling (commit 6516b8b00): markdown required; teamwork word on
  the state line ("Coordinating · 12 s", one per turn, stable across pages); one left-aligned column with his
  prompts on their own background, mail a third look; and a default about what is shown.
- At his ruling he corrected that last one: everything is present, but what is not critical is drawn closed
  ("our messages should be collapsed"). One table in R5.14 now holds the open/closed default per item kind;
  Default / Expand all / Collapse all per device (commit d25ea862b).
- C1 decided: Option B. This project = step 1. Step 2 = #2141, step 3 = #2142, step 4 = #2143.
- Architect's two additions: step 2 first measures which asks reach PermissionRequest under
  `--dangerously-skip-permissions` (R9.0); step 1's PR carries screenshots through the prefix stand-in
  (invented text), one live-card run on a large model, and a scratch Tower on a local port for the owner
  (SC1.26–SC1.28).
- Gate approved with `porch approve` on the architect's relay of his ruling. Next: the plan for step 1.

## 2026-12-09 — Plan, iteration 1

- Context refreshed at the plan boundary. Owner's terminology ruling relayed by the architect (03:28 UTC):
  inter-agent communication is **messages**, never mail. Applied to the spec in one commit (ac589784c):
  "Hide messages", "Messages hidden (N)", `codev.conversationView.v1.hideMessages`; mailbox module and
  `afx inbox` names unchanged; a Terminology note under Constraints. Everything from here uses it.
- Plan written for step 1 in seven phases (commit b8285f942): setting and wire → record reader and
  allowlist → stream routes → live card → page items → the view in the dashboard → prefix end-to-end and
  the release contract check.
- Found in the code while planning, put to the gate as "Points": the dashboard has **one theme (dark)**,
  so the "light and dark" halves of SC1.18/24/26 apply only once it gains a light theme; on desktop an
  architect and a builder are on screen at once, so the plan holds **one stream per pane** (two max),
  not one per page; small additive wire changes (`hello.version`, `harness` on `/api/state`, a 768 KiB
  cap beside 300 items, cut marks on blocks); the mirror is seeded from the full shellper replay (not
  1 MiB) and resume's lookup ignores `CLAUDE_CONFIG_DIR` (resume left untouched).
- Facts that shaped it: the page cannot tell an agent's harness today; `useSSE` passes no payloads;
  the lifecycle route rejects unknown keys; no resize counter, no seeded flag, no delay proxy, no axe;
  markdown-it and DOMPurify are already in the lockfile; the Tower+browser Playwright suites are
  nightly-only, so page behaviour goes into apps/web's fixture suite (every PR).

## 2026-12-09 — Plan review round 1 and the gate

- Codex REQUEST_CHANGES, Claude COMMENT; every point taken (rebuttal in
  `codev/projects/2136-…/2136-plan-iter1-rebuttals.md`). Biggest changes: nine phases (the page split
  into model / drawing / stream and switch / live and cards); page scenarios written once against a
  driver and run on a stub every PR and on a real Tower through the prefix in phase 9 (SC1.16 covers
  every scenario); cursors defined both ways with a bounded, race-free `after()`; entries deduplicated
  before item expansion; window bound 640 KiB of encoded bytes so SC1.8's 1 MB holds with the
  uncompressed view chunk counted; captures recorded first in phase 4 with three privacy layers;
  the reporter resends without `record` on a 400.
- The dark-only theme and two-agents-on-screen findings are now **Amendments A and B** for the owner,
  each with the alternative the plan builds if declined and the files that differ.
- At `plan-approval`.

## 2026-12-09 — plan-approval approved by the owner (main-178)

- Ruled 04:24 UTC: approve, with both amendments (A: dark theme only; B: one stream per pane). Approved
  with `porch approve` on the architect's relay. Standing points from the architect: the Mac's load is
  high (about 23), so full suites one at a time, never two in parallel, and tell the architect before
  any run expected to take over ten minutes of full CPU; captures and real Claude Code turns on a
  scratch Tower only, `--model` on the command line, never `/model`, nothing under `~/.claude` edited;
  everything a person reads says messages, not mail.

## 2026-12-09 — Phase 1 (setting_and_wire) under way

- Built: `owner_settings` (schema + migration v26; six tests that pinned 25 moved to 26, including
  `issue-2126-upgrade.e2e.test.ts`, which the plan's list missed); the wire types in
  `packages/types/src/conversation.ts`; the setting store and route (`conversation/setting.ts`) at
  the root and under every workspace, broadcast as `conversation-view-setting`; the reporter's
  `record` (from `transcript_path`, on session-started and turn-started) with one resend without it
  on a 400; the route's validation; the store keeps `record` per session and emits
  `AGENT_LIFECYCLE_EVENT` for every applied report.
- Decided in the types: content always arrives as blocks (a string becomes one text block); text
  withheld for an unbalanced reminder is its own block `{ type: 'withheld' }`; tool-result parts
  other than text and image (such as `tool_reference`) become `unknown`; queue entries carry a
  Tower-given `uuid` (the record gives them none). the item count (first an upper bound per entry)
  became `ConversationItemCounter` on codex's review: exact, joining one message's text blocks and
  thinking blocks across entries, the same in either order of adding; phase 5's model must agree
  with it, except a queued line that has left the queue (counted, no longer drawn).
- Spec gap raised with the architect (answer pending, needed in phase 2): a line queued at the
  terminal and taken in mid-turn is recorded as queue-operation `remove` (reason
  `absorbed_mid_turn`) plus an `attachment` of type `queued_command`, both outside R4.1; as written,
  mid-turn prompts and notifications would vanish and every such session would be a misfit.
- Architect's ruling (04:34 UTC): build it in phase 2 with five conditions: a `queued_command`
  with origin `human` is the person's prompt, drawn where it was taken in, through the same message
  parsing (one code path); `remove` passes operation and content only, and a queued line is never
  drawn twice (tested, including a reconnect between enqueue and attachment); every other attachment
  type stays dropped and the allowlist test names `queued_command` as the only one passed; the
  release contract check asserts both facts; R4.1 and R11.2 amended in this PR, marked as found while
  building, and listed in the PR as additions the architect accepted.
- Sampling rule from the architect: Claude Code records of OTHER workspaces are private to them,
  even for structure and counts. Sample only this workspace's records (the codev folder and its
  builder folders) or scratch-Tower records. The format facts above were re-checked on this
  workspace's records alone, which also show `remove` with reasons `delivered_to_agent` and none,
  and `queued_command` attachments with no origin.
- Phase 1 checks: the first full unit run (644 s) failed one test the plan's list missed,
  `peer-storage-migration.test.ts`, which pins the migration log lines; fixed. The rerun passed
  (build 30 s, tests 499 s). The architect was told the full suite runs past ten minutes. Phase 1
  is now in its two-way review (codex, claude).
- Second allowlist gap, ruled by the architect at 05:02 UTC: a slash command's output is a `system`
  `local_command` entry with a top-level `content` string, which R4.2 did not pass. Build in phase 2
  with conditions: `content` passes on `local_command` system entries ONLY (string, same reminder
  stripping and cut), and the allowlist test shows another subtype's `content` still dropped; drawn
  closed by default (R5.14's slash-output row); fixtures invented only (real output can carry
  account names and usage figures); the contract check asserts the entry's shape; listed in the PR
  beside the queued-line one, in the same R4.1/R4.2 amendment.
- Phase 1 review rounds: codex asked twice for an exact item count (first the merging of one
  message's blocks, then queued lines); both done, the second with a forward/backward property
  test. Claude approved both rounds; its notes applied (system `content` type, the cache comment,
  405 at the root). Lesson for later phases: after a REQUEST_CHANGES, run `porch next` BEFORE
  `porch done`, or porch asks for the full checks twice (about 8 minutes of load each).
- Phase 1 closed by porch after three review rounds (claude APPROVE each round; codex
  REQUEST_CHANGES each round, all about the shared item count). Codex's third point (a slash command
  and its output, a compaction's boundary and summary, each one item; "Thought" also from
  `thinkingDurationMs`) was fixed in 51b96c195 AFTER the third review, so no reviewer has seen that
  commit; phase 2's review will. Now at phase 2, record_reader.

## 2026-12-09 ~05:40 UTC — Standing orders carried in full (before the architect-directed refresh)

The architect directed a refresh at the start of phase 2 (05:36 UTC); porch's own refresh at the
record_reader boundary was consumed by a second `porch next` before I ran it. Everything below binds
phase 2 onward.

1. **Queued-line amendment (architect, 04:34 UTC), five conditions:**
   1. An `attachment` entry of `attachment.type: 'queued_command'` passes as a user entry marked
      `queued: true`. With `origin.kind: 'human'` it is his prompt: prompt look, open by default, at the
      attachment's position. Delivered agent-message text in it goes through the same message parsing
      (closed by default). A `task-notification` one follows R5.14's task-notification row. One rule, no
      second code path.
   2. Queue `remove` passes, with `operation` and string `content` only. The queued line leaves the
      queue card when taken in and is never drawn twice. The item model's tests include that case,
      including a reconnect between the enqueue and the attachment.
   3. Every other attachment type stays dropped; the allowlist test names `queued_command` as the only
      one passed.
   4. The release contract check asserts both facts (the remove/enqueue shapes and queued_command).
   5. R4.1 and R11.2 amended in the spec in this PR, marked "found while building", and listed in the PR
      under additions the architect accepted. `popAll` is kept.
2. **Slash-output amendment (architect, 05:02 UTC), five conditions:**
   1. `content` passes on `system` entries of subtype `local_command` ONLY, as a string, through the
      same reminder stripping and cut. The allowlist test shows a `system` entry of any other subtype
      with a `content` field still has it dropped.
   2. Drawn closed by default, as R5.14's slash-output row says.
   3. Fixtures use invented output only: real slash output can carry account names and usage figures,
      so nothing is copied from a real record.
   4. The contract check asserts the entry's shape.
   5. Listed in the PR beside the queued-line one (same R4.1/R4.2 amendment).
3. **Sampling rule (architect, 04:34 UTC):** Claude Code records of OTHER workspaces on this machine are
   private to them, even for structure and counts. Sample only this workspace's records (glob
   `~/.claude/projects/*cluesmith-codev*/*.jsonl`: the codev folder and its builder folders) or records
   made on a scratch Tower. Nothing derived from the 30 other-workspace records I read before the rule
   goes anywhere (fixtures, thread, review, PR).
4. **The owner's rules for the view** (spec R5.4, R5.12, R5.14, R7.1, the Terminology note):
   everything is present, and what is not critical to him is drawn closed ("our messages", between
   agents, first among them; one R5.14 table holds each kind's open/closed default, with Default /
   Expand all / Collapse all per device); his prompts open, inline on the left with their own
   background, one left-aligned column; markdown required; a teamwork word with the elapsed time on
   the state line ("Coordinating · 12 s", one per turn, the same on every page) shows his message was
   taken; inter-agent communication is **messages**, never mail, in anything a person reads, and in
   unshipped keys and wire names (`hideMessages`); existing code names (mailbox module, `afx inbox`) stay.
5. **The plan gate's two amendments (owner, main-178, 04:24 UTC):** A: test and photograph the
   dashboard's one dark theme only (no light theme work); B: one conversation stream per pane.
6. **Load rule (architect, 04:24 UTC):** this Mac's load is high. Full suites run one at a time, never
   two in parallel, and the architect is told before any run expected to take more than ten minutes of
   full CPU (porch's unit run is 7–11 min: announce every one). Real Claude Code turns and capture
   recordings: scratch Tower only, model by `--model` on the command line, never `/model`, nothing
   under `~/.claude` edited.
7. **Commit 51b96c195 is unreviewed.** Porch force-advanced phase 1 at its three-round ceiling
   (7ee696316); codex's third request (slash command + output and a compaction's boundary + summary
   each one item; "Thought" also from `thinkingDurationMs`) was fixed in 51b96c195 after that round.
   Phase 2's review must see it; the review file must say so; the architect checks at the PR.

Facts measured from this workspace's records only (structure and counts, no content), for phase 2:
2393 `queued_command` attachments; each entry has `uuid`, `timestamp`, `isSidechain`; `origin.kind`
`human` 1219, `task-notification` 1157, absent 17; `commandMode` `prompt` 1219 / `task-notification`
1174; `prompt` a string (2386) or a list of text and image blocks (7).

## 2026-12-09 ~06:00 UTC — Phase 2 (record_reader) built

- Re-entered after the architect-directed refresh; `porch next` gave the record_reader build tasks.
- Built (95b263fe2): `record-location.ts` (containment after resolving links; `findSessionFile` gains
  `claudeDir`), `allowlist.ts` (entries built afresh from R4.2's fields; balanced reminder scan, whole
  text withheld otherwise; UTF-8 cuts on a character boundary, marked), `record-reader.ts` (one reader
  per record, windows backward in 256 KiB chunks within 300 items / 640 KiB, newest entry always sent;
  `before`/`follow` by cursor; `follow` catches up and joins the tail in one synchronous step; reset on
  shrink or replacement; 30 s stop after the last lease).
- Both architect amendments built: queue `remove` passes; a `queued_command` attachment passes as a
  user entry marked `queued` through the same user-entry code, the only attachment type passed (named
  test); `local_command` `content` passes on that subtype only (test shows `compact_boundary`'s and
  `turn_duration`'s dropped); spec R4.1, R4.2, R8.10, R11.1, R11.2 amended, marked "found while
  building". Fixtures invented only.
- My own addition, to list in the PR: a conversation entry without its `uuid` or `timestamp` is a misfit
  (the page relies on `uuid`; none of this workspace's records lacks either).
- Measured once, this workspace's records only, numbers only (for the review): 13.7 KB of record per
  item, 2.1 KB per item as sent, 1.66 entries per item, 57% of record bytes in conversation lines. The
  50 MB fixture matches (13.8 KB, 2.4 KB, 1.65, 57%). Its window: 261 items, 654,706 bytes sent (the
  byte bound is hit first), 4 MiB read of 52.6 MB, 9.5–12.3 ms over three runs (load average ~6).
- Bug caught in self-review: a window's cursors took the reader's identity at return time, which a
  replacement during the async read could change; cursors now carry the identity the read was checked
  against (test fails without the fix).

## 2026-12-09 ~06:20 UTC — Phase 2 review, iteration 1

- Checks passed (build 25 s, unit suite 376 s, alone). Reviews run with porch's commands plus a
  `--context` file asking both lanes to review 51b96c195 too (phase 1's unreviewed last commit).
- codex REQUEST_CHANGES, four points, all taken: a replacement reset now settles on the new file before
  telling followers (a follower that re-reads at once leaked a descriptor; test counts open
  descriptors); `version` cleared on reset; a `local_command` without `content` is a misfit; the
  non-JSON line latch moved to the registry, once per session across readers.
- claude APPROVE, notes taken: `before(cursor, limit)` for R13.2's `limit`; signed `dev` in cursors;
  counts documented as per line read; `attachment` out of `NOT_CONVERSATION_TYPES`. Reviewed 51b96c195:
  sound, two theoretical corners (summary before boundary; assistant entry without id) — neither in this
  workspace's records (329/329 summaries after their boundary; 133,679/133,679 assistant entries with an id).
- Measured (counts only): all 11,429 queue lines carry `timestamp` and none a `uuid`; all 166
  `local_command` entries carry string `content`. **For phase 9's contract check:** assert a queue
  entry carries `timestamp` and no `uuid`, beside the queued_command and local_command facts.

## 2026-12-09 ~06:35 UTC — Phase 2 review, iteration 2

- Checks passed again (build 30 s, unit suite 362 s). claude APPROVE; codex REQUEST_CHANGES on one real
  gap: the reader trusted the accepted path on every reopen, so a record (or its project folder)
  replaced by a link leading outside `<Claude home>/projects` would have been read. Fixed: every open is
  followed by the containment check and an identity match against the open file (no check-then-open
  race); the registry takes `claudeHome`. Six tests, all failing without the check.
- Known corners for the PR: a truncate-and-regrow inside one 150 ms poll is not detected (R3.5's
  signals are size and identity; Claude Code only appends). For phase 9's contract check: which entry
  types carry `permissionMode` (step 3's mode relies on it), beside the queue-entry and
  queued_command/local_command facts.

## 2026-12-09 ~06:45 UTC — Phase 2 review, iteration 3 (porch's last round for the phase)

- Checks passed (build 29 s, unit suite 404 s). claude APPROVE; codex REQUEST_CHANGES: a tool result
  without `content` was read as empty; now a misfit (measured: all 65,470 tool results in this
  workspace's records carry `content`). Claude's note taken: only a window learns `version`, never a
  page back. Both fixed AFTER the third review round, in the commit after this entry: **phase 3's
  review must see it**, as phase 2's saw 51b96c195.

## 2026-12-09 ~07:00 UTC — Phase 3 (conversation_stream) built

- Re-entered after porch's refresh at the plan-phase boundary; `porch next` gave the build tasks.
- Built: `agents.ts` (terminal → agent by the mailbox's identification, launch session read lazily, 5 s
  memo), `session-record.ts` (one function for the stream and the entries route: served session else
  launch; reported record under R3.1's check else where resume looks), `stream.ts` (R13.1), `entries-route.ts`
  (R13.2), `counters.ts`, `claude-contract-versions.ts` (empty), `tower.ts` (wiring, made on first use);
  routes in `handleWorkspaceRoutes`; `harness` on `/api/state` while the setting is on; `resizeCount` in
  `PtySessionInfo`; record opens and reads counted.
- Wire additions (additive, for the PR): `session` carries `verified`/`version` (a record found after
  `hello`, or a new session, may name another version); `ConversationEntriesPage.misfit`; an unreadable
  record (or launch session) is `misfit { reason: 'record-unreadable' }` and the end of the stream, never an
  empty conversation; the entries route's error codes.
- Tests: in-process stream/entries suite (41, real store + reader over HTTP, stable over 5 runs), agent
  directory (7), resize count (3), scratch-Tower e2e `spec-2136-stream.e2e.test.ts` (7 tests, 15 s, stable).
- Phase 3's review context names c2d47f9ab (phase 2's unreviewed last commit).

## 2026-12-09 ~07:30 UTC — Phase 3 review, iteration 1

- codex REQUEST_CHANGES: a record deleted or unreadable while followed left the stream open on a frozen
  tail. Fixed (36df05c3f): the reader tells followers `failed` and drops them; gone → `session
  {recordFound:false}` and the check keeps looking; unreadable → misfit `record-unreadable` and the end.
  claude APPROVE; taken from it: one store listener pair for all streams, the version read as the record
  opens (reconnects name it), `CONVERSATION_RECORD_UNREADABLE` exported from codev-types.
- Correction (architect, 07:26 UTC): my rebuttal and my message said the architect had accepted
  c2d47f9ab's "a `tool_result` without `content` is a misfit". The architect had not answered: silence is
  never acceptance, and "the architect accepted" is written only for what the architect answered in words.
  Rebuttal reworded. The architect then ruled in words, 07:26 UTC: it stays a misfit (spec makes `content`
  part of the block; fail loudly on drift). Conditions: (1) phase 9's contract check asserts `content` is
  present for a command with no output, an erroring tool call, one interrupted with Esc, and an image-only
  result; if any lacks it in real Claude Code, stop and tell the architect (added to plan phase 9);
  (2) the PR lists it under choices a reviewer questioned, with Claude's argument stated fairly.
- The other two "architect accepted" records (queued-line 04:34 UTC, slash output 05:02 UTC) were rulings
  in words and stand.
- Iteration 2 (36df05c3f): codex APPROVE (no issues), claude APPROVE. Claude's non-blocking notes, carried
  forward (to be done inside a later reviewed phase, not as an unreviewed commit):
  (a) `harnessOfTerminal` runs unguarded on `/api/state` while the setting is on; a throw would fail the
      whole workspace's state. Handle it by phase 7 (where the page starts to depend on `harness`), with a
      logged warning, not a silent null.
  (b) `loggedPollFailure` is cleared only by a successful poll, so a second failure episode on the same
      reader logs nothing; clear it when followers are failed.
  (c) PR: list `session`'s `version`/`verified` in the wire-contract diff (already among the additions).
  (d) The tail's `entries` event has no item/byte bound (windows do); noted for the page side.
  (e) Claude's `versionAtTail` no-newline note does not apply: the chunk ends at the tail, a line boundary.

## 2026-12-09 07:45 UTC — Architect's conditions for phase 4's capture recordings (real Claude Code)

Received before starting phase 4; binding for every real Claude Code run in this project:
1. This Mac's Claude Code login changed accounts at about 01:35 UTC today; older builders are stopped at
   a "This session belongs to another account" dialog. If the recording session shows that dialog, an
   update prompt, a sign-in screen, or ANY screen the driver does not positively identify: send no key,
   stop, and tell the architect. Choosing there is the owner's.
2. The driver sends a key only after it has positively identified the screen it is on (the composer, or
   the folder-trust question in my own scratch folder); never a blind Enter.
3. `--model haiku` on the command line. After the run, confirm the `model` key in the machine's Claude
   settings file is unchanged, and say so in this thread.
4. Scratch Tower on its own port and state directory, scratch workspace; nothing under the real Claude
   home edited by me. The records my session writes there are mine to read.
5. Only the few turns the plan names. Tell the architect when the captures are recorded or if anything
   stops me.

## 2026-12-09 ~08:10 UTC — Phase 4 (live_card) started; capture recording, before the run

- Re-entered after porch's refresh at the plan-phase boundary; `porch next` gave the live_card build tasks.
- Built first, as the plan orders: `packages/codev/scripts/lib/scratch-claude-tower.mts` (the measurements'
  scratch Tower as a module: `/tmp/c2136-<port>`, own HOME/state/sockets/port, refuses 4100, Tower given
  `CLAUDE_CONFIG_DIR=~/.claude`, Claude Code via a wrapper with `env -u CLAUDE_CONFIG_DIR`, `--model` on the
  command line, `--setting-sources project,local`, `--strict-mcp-config` (no MCP servers; checked the flag
  exists in 2.1.340), `DISABLE_AUTOUPDATER=1`; neutral repo `sample-project`, branch main, identity set in
  the repo, no remote) and `packages/codev/scripts/claude-live-captures.mts` (`pnpm claude-live-captures`).
- **`~/.claude/settings.json` `model` key BEFORE the run: `opus`** (architect condition 3). The script
  reads it again after the run and fails if it changed.
- Turns (six, all `--model haiku`, invented prompts): long prose at 110 columns; table + fenced code;
  text, a Read, more text; a line queued at the terminal and a message through `/api/send` mid-reply (the
  queued line asks for a one-word follow-up, so Claude Code runs one short extra turn on its own); a Bash
  permission dialog mid-turn; long prose at 40 columns.
- Keys only on identified screens: the empty composer (render gate's own classifier, clean), the
  folder-trust question naming this run's scratch folder with Yes selected, and in the permission turn
  Claude Code's "Do you want to proceed?" dialog with "1. Yes" selected. Anything else: no key, stop.
- Each capture: the visible screen before the turn (serialized, account values replaced by same-length
  placeholders), every frame after it with its time, the turn states from Tower's conversation stream,
  and the recorded blocks through the stream's allowlist.

## 2026-12-09 ~08:15 UTC — Phase 4 captures recorded (real Claude Code, scratch Tower 14338)

- Runs: (1) Tower refused the old `siteManager` setting name: nothing started; fixed. (2) Stopped at the
  folder-trust question, **no key sent**: 2.1.340 draws it with "❯ No, exit" selected and unnumbered
  options, which my identification did not accept. Identification tightened (the "Accessing workspace:"
  header, this run's exact folder path on its own row, the question, both options); then Down only while
  "No, exit" is selected (at most two), Enter only once "Yes, I trust this folder" is selected.
  (3) All six turns recorded. (4) `queued-and-message` re-recorded alone: in run 3 my "reply visible"
  check saw the previous turn's reply, so the line went in before this reply began; fixed to count rows
  under this turn's own prompt. In run 4 the line was queued 3.9 s in and the message (held first,
  `composer-redraw`, then delivered by the mailbox's retry) landed by 5.5 s, both while the reply streamed.
- **`~/.claude/settings.json` `model` key: `opus` before every run and `opus` after every run (unchanged).**
  Nothing under `~/.claude` edited by me; Claude Code wrote its own session records and the folder trust
  for `/private/tmp/c2136-14338/sample-project` in normal use. Run folders removed after each run.
- Privacy: the scan was clean on every run. **I read both rows files in full** (run 3: 971 distinct rows;
  run 4: 117). The one account fact on screen was the plan's name on the start screen's model row; the
  account's e-mail and organisation are not drawn by 2.1.340. The script now reads that plan name off
  the start screen and replaces it like the account values; I applied the same same-length replacement
  to the two first-turn captures (long-110, queued-and-message) and checked it is gone. The serializer
  writes spaces as cursor-forward, so a multi-word value never appeared verbatim in a prelude: the
  replacement now accepts a space or a cursor-forward between words.
- Claude Code 2.1.340, `haiku` (Haiku 5.5). The stream never sent a version for a brand-new session (the
  record held no version line when first found, and no later `session` event carries one); the captures
  take it from `claude --version`. **Carried forward (e)**: a new session's `hello`/`session` may lack the
  version until a reconnect; the page's "not yet checked" note needs it (phase 7/8).

### What the captures show about 2.1.340's screen (for the contract and the mark)

- At the turn's start (the reporter's `working`, ~90 ms after Enter) the screen reads: the prompt echo
  (`❯ ` at column 0, wrapped rows indented), an empty row, the spinner (`✢ Bunning…`), sometimes a
  `  ⎿  Tip: …` row, an empty row, then the input box's top rule. **The row just above the top rule is
  an empty row, and the reply's bullet is later drawn on the spinner's row, above it.** A mark on the
  plan's literal row would sit below the reply and never find it. The spec's own words for the marked
  row are "the turn's prompt, or the spinner below it": I mark the turn's prompt echo (the nearest row
  above the top rule that is the composer marker at column 0). Told to the architect.
- While text streams the spinner is hidden: below the reply is one empty row, then the input box. So
  tokens/thinking parse only before the text starts and between blocks; the fallback then shows no
  token count, as R6.6 allows.
- The reply bullet is drawn alone first (`⏺`), then filled. Text arrives one whole wrapped row at a time;
  tables arrive whole, box-drawn; code blocks are indented with no fences.
- **A running tool's bullet blinks**: in the off frame its label row starts with two spaces, and grouped
  tool rows ("Read 1 file (ctrl+o to expand)") stay indented with no bullet once done. By the plan's rule
  ("continues over rows that are empty or start with two spaces") such a row would join the reply above
  it. The reply also ends at a `  ⎿` row, and at a tool label or one of Claude Code's own labels whose
  bullet is off (both in the contract).
- Queued lines and a delivered message are drawn below the reply as `❯ …` at column 0, with
  `  ⎿  Queued · ctrl+x ctrl+s to send now` under them: the reply ends at the first of them.

**08:07 UTC, architect:** both findings are within the spec's intent and the builder's to decide; not ruled
on. They go in the PR as **my own choices**, each with the capture that shows why. Asked: the blink case
gets a test from a real capture **in both bullet states** (a rule that depends on a blinking character
passes on one frame and fails on the next). Done in `live-captures.test.ts` (read-between and permission).

## 2026-12-09 ~09:40 UTC — Phase 4 (live_card) built

Built: `live/contract.ts` (2.1.340's screen facts), `extract.ts` (pure), `hold.ts`, `mark.ts`, `normalize.ts`,
`tracker.ts` (`LiveCards`, one tracker per agent), the stream's `live`/`live-end`, Tower wiring
(`startConversationLive` at boot, after `initTerminals`; stopped with the view), `SessionScreen`'s scrollback
argument, `seedGeneration` and a new `redrawGeneration`, the scratch Tower module and the capture script.
Tests: 6 real captures replayed through the tracker (SC1.10), 24 privacy variants + a synthesized alternate
screen (SC1.11), extraction off and seeded mirrors (SC1.12), tracker, extract, hold, mark, mirror counters,
`findByStateKey`, a stream wiring test.

My own choices (architect, 08:07: "yours to decide; record them in the PR as your own, with the capture"):
1. **The mark is on the turn's prompt echo**, not "the row just above the input box": in every capture that
   row is empty at the turn's start and the bullet is later drawn above it (e.g. `read-between` at 494 ms:
   prompt, empty, `· Computing…`, Tip, empty, rule). Guard: only what a turn's start draws may sit between
   the echo and the rule, else no mark (an earlier turn's prompt is never marked).
2. **The reply also ends at a `  ⎿` row, at a tool or own label with its bullet off (after an empty row),
   and at the mode line.** `read-between` ("Reading 1 file…") and `permission` ("Bash(echo hello >
   greeting.txt)") replayed frame by frame give the same reply rows with the bullet on and off
   (architect's ask). Mutation check: dropping these rules fails exactly those two tests; the general
   replay tests alone would not have caught it.
3. **Unwrapping joins a row when the next word would reach or exceed the edge**, where R6.5 says "exceeds":
   2.1.340 wraps 7 of the 248 wraps in the captures with the word fitting exactly (and also fills rows to
   the last column); no line break the reply made came within three columns of the edge. With "exceeds",
   the 40-column capture kept "flat. A\ncanal" inside a paragraph; the paragraph test now checks this.
4. **A reading is used only when it shows a whole frame**: Claude Code draws every frame between
   `CSI ?25l` and `CSI ?25h` (all frames of all captures), and the PTY hands output over in pieces of at
   most ~1 KiB, so ~40% of chunk ends fall inside a frame. A read with the cursor hidden is retried
   (40 ms, 3 times), never used. (No synchronized-output markers in 2.1.340's output.)
5. **`redrawGeneration`** on the mirror (an erase of the screen or scrollback, a reset, a resize) voids the
   mark like a seed does: an erase disposes xterm markers, which would otherwise read as "the mark left the
   scrollback" and make every row the turn's (an old reply could become the card). The forced-redraw test
   covers it.
6. **`live-end recorded` reaches each stream after that stream has sent the replacing entry**, never before
   (two streams of one agent read the tail in turn). A reply recorded before any reading found it (it
   replaced the fallback) is remembered for the turn, so its rows never start a card later.
7. After a swap, the fallback card returns only after 2 s with no new reply (no empty card flashed at a
   turn's end). Readings are spaced 500 ms from the last *used* one (≤ 2 events/s strictly).

Carried forward to phase 8 (the page): a `not-recorded` card that never held text (fallback only) is
nothing to keep; the page drops it rather than freezing "Claude Code is writing". Tokens are absent while
text streams (Claude Code hides the spinner then), so the text card's tokens are usually absent.

## 2026-12-09 ~10:40 UTC — Phase 4 review, iteration 1

Codex REQUEST_CHANGES (3), Claude COMMENT (5). All taken; none rebutted (`2136-live_card-iter1-rebuttals.md`).
- R6.1 read rate: one read loop per agent; every read (the mark's or the card's, whole frame or not) ≥ 500 ms
  after the one before. The mark gets 4 readings (~2 s), then the fallback. Captures pass unchanged.
- Tool labels fail closed: any first word running into `(`, or `server - tool (MCP)(`. Mutation check: the old
  rule fails 5 of the new tests.
- A reconnecting stream is sent the open cards only after its window went through the swap (`ready()`);
  `release()` is now strictly FIFO. Real-stream test; mutation check fails it.
- Crash containment: every async/timer path and the LiveCards listeners are guarded; a failure logs once per
  place (no screen text) and turns extraction off for that agent (fallback), Tower stays up.
- Fallback vs text card by `held === null`, not an empty key; `seen` pruned per turn; a window flushes a
  stream's pending ends; `COMPOSER_RULE_PATTERN` named export; direct grace test.
- Found: the package type check excludes `__tests__`, so test type errors go unseen. Fixed the ones in files
  this branch touched (stream.test.ts, screens.ts); pre-existing ones elsewhere left as on main.
- Lesson for me: the "tree changed" warning in both reviews was my own `.builder-state.md` append during the
  lanes. Write nothing, not even untracked notes, while a lane runs.

## 2026-12-09 ~11:35 UTC — Phase 4 review, iteration 2

Codex REQUEST_CHANGES (1), Claude APPROVE (4 non-blocking comments). All taken (`2136-live_card-iter2-rebuttals.md`).
- The swap key now grows with the card until it holds 200 normalised characters (R6.8); it had frozen at the
  first reading, so a card first read as "I" could be ended by any block starting with "I". Same cause: the
  "recorded before any reading" check no longer counts blocks a text card already took.
- A page whose stream throws is logged once and only that page is affected (`deliver`); `guard` is for the live
  card's own faults, which turn extraction off for the agent.
- Found by a new test: a reading that threw before scheduling the next stopped all readings for the agent; the
  read timer now always schedules after a reading.
- `no-prompt` retries within the mark's budget; `CSI ? 2 J` advances the redraw generation; a non-MCP tool name
  with a space is documented as an unmatched shape (no capture draws one).
- Mutation checks: each of the three rule changes fails exactly its new test when reverted.

## 2026-12-09 ~12:20 UTC — Phase 4 review, iteration 3

Codex REQUEST_CHANGES (1), Claude REQUEST_CHANGES (1 + 2 minor). All taken (`2136-live_card-iter3-rebuttals.md`).
- R4.6: the live card's failure logs carried `err.message`, which a stream's or parser's error can fill with
  the text it was handling. Logs now name the error's class and a plain-identifier code only; a test throws
  errors whose messages are the reply and asserts none of it reaches the log.
- A turn whose start Tower did not see (setting turned on mid-turn — it is off by default, so this is the owner's
  first action — or Tower restarted mid-turn) gave no card at all. Now a page open on a working agent with no
  known turn opens an unmarked turn: the fallback until the next turn starts (R6.2, R6.3). One test per trigger.
- Kept on purpose: any failure in the live card's own work (the swap included) turns extraction off for the agent.
- Mutation checks: both fixes fail their tests when reverted.

## 2026-12-09 ~12:35 UTC — Phase 4 closed by porch's force-advance

Porch's checks passed on 76151dba9 (build 23 s, tests 342 s), then porch force-advanced at its safety ceiling
(REQUEST_CHANGES in iteration 3) to `page_model`. So the iteration-3 fixes (logs without error messages; the
fallback for a turn whose start was unseen) are tested and mutation-checked but were NOT re-reviewed by a
consult round. Reported to the architect; whether to have them reviewed is the architect's decision.

## 2026-12-09 09:45 UTC (relayed) — architect on phase 4's unreviewed round-3 fixes

"continue. No separate review round now; do as you did before: step 5's context file asks both reviewers to also
cover step 4's round-3 fixes (the log lines carrying only class and code; the fallback for a turn whose start
Tower never saw), naming the commits, and you tell me what they said. If step 5's reviewers do not address them,
say so and I cover them in my own review of the whole PR." Acknowledged. Phase 5's first review context will
name 76151dba9, as phase 3's named c2d47f9ab.

## 2026-12-09 ~10:05 UTC — Phase 5 (page_model) built

- Re-entered after porch's refresh at the page_model boundary. Built 01b5230da: `apps/web/src/conversation/`
  `model/items.ts` (entries → items, `EntryLog` dedup by uuid, `layoutConversation` for the divider, time
  lines and Hide messages), `model/messages.ts` (Tower's frames in or out of `<pasted_content>`, every header
  form in `message-format.ts`; task notifications; injected origins; the agent's own `afx send` with its
  printed verdict), `model/defaults.ts` (R5.14 as data, closed lines), `model/fold.ts`, `model/teamwork.ts`,
  `storage.ts`. 97 jsdom tests; mutation-checked (breaking the queue's remove, or the per-message text join,
  fails the count-agreement property test).
- My own choices (for the PR, with the others the architect left to me): one user entry is one item, so an
  entry carrying several messages is one message item headed by its first ("and N more"); one message's text
  blocks join wherever they fall (the counter's rule); popAll's "Returned to Claude Code's input box" is model
  state, not an item (the counter counts none), cleared at the next prompt or enqueue; a prompt with no
  origin is the person's; moving the fold control clears per-item overrides; queued lines sit after every
  other item, oldest first.
- Local test environment: this Mac's Node is 26.3.1, which defines its own `globalThis.localStorage`
  (undefined without `--localstorage-file`) and shadows jsdom's; 108 existing apps/web tests (Terminal*,
  VirtualKeyboard, architect-toolbar, …) fail locally for that reason alone. With
  `NODE_OPTIONS=--localstorage-file=<file>` all 75 files, 1132 tests pass. CI runs Node 22. Not touched here.
- Review context `2136-page_model-iter1-context.md` asks both lanes to review 76151dba9 too (phase 4's
  unreviewed round-3 fixes), per the architect's order of 09:45 UTC.

## 2026-12-09 ~10:40 UTC — Phase 5 review, iteration 1

- Checks for 01b5230da passed (build 24 s, unit suite 350 s, alone). Reviews ran with porch's commands
  plus `--context 2136-page_model-iter1-context.md` (also 76151dba9).
- codex REQUEST_CHANGES: (1) `afx send --all`'s outcome lines unread; (2) the first `########` line in a
  body taken as the frame's footer; (3) on 76151dba9, `openUnseenTurn`: a reply already in the window read
  before the turn opened, so the fallback spanning it could only be ended by a later reply (R6.1).
  claude COMMENT: the `--all` gap; one "Messages hidden (N)" row per run, in place; nits (results in a pair
  half's entry; a whitespace-only prompt has no parts); 76151dba9 sound, nothing to change.
- Told the architect what each said about 76151dba9 (order 9) right after the round.
- All fixed in this round (rebuttal file has each): broadcast verdict with counts; a pasted block that is
  one frame is taken whole, elsewhere only the exact 31-`#` footer closes a frame, quoted frames counted,
  frames split before notifications; `hidden-messages` rows per run; results collected from every user
  entry; the tracker's `lastReplyAt` makes an unseen turn's already-read reply a swap (fallback after the
  grace, span after that reply). Mutation-checked each.
- For phase 6 (drawing): a prompt whose text is only whitespace has `parts: []` — draw no empty box; one
  message's text after a tool call is drawn with its first text, deliberately (the counter's rule).

## 2026-12-09 ~11:20 UTC — Phase 5 review, iteration 2; phase 5 closed

- Porch asked for its checks a second time at iteration 2 (no change since cbe958ca5): build 23 s, tests
  344 s. Round-2 context = porch's file plus a builder note naming cbe958ca5 and the tracker change.
- codex APPROVE (no issues; the unseen-turn fix resolves its 76151dba9 finding). claude APPROVE: all four
  round-1 findings fixed with biting tests; codex's 76151dba9 point resolved (checked against the store's
  `activitySince`, which stays at the start of the working stretch). Architect told what both said.
- Carried to phase 6 (do inside that reviewed phase): a comment in `messages.ts` `wholeFrame` that a paste
  holding two frames end-to-end would read as one (no real path: Tower pastes one frame per delivery);
  judge where a time line sits beside a `hidden-messages` row (now `[hidden, time, item]`, pinned by test);
  plus the two drawing notes above (no empty box for a whitespace-only prompt; text after a tool call).
- Carried to phase 8: a fallback-only card that ends `not-recorded` (also after a swap, or in an unseen turn
  whose later work was all tools): the page drops it (already noted for phase 8).
- Porch advanced to page_drawing (cc8afef58) with a context-refresh boundary.

## 2026-12-09 ~11:00 UTC — Phase 6 (page_drawing) built

- Re-entered after porch's refresh at the page_drawing boundary. Built the drawing in `apps/web/src/conversation/`:
  `markdown.ts` (markdown-it, raw HTML as text, links only for http/https/mailto in a new tab without opener,
  images drawn as links and never loaded, linkify off, then DOMPurify with markdown's own tags and a last pass
  over classes and link schemes; NOT artifact-canvas's `renderMarkdown`, which turns HTML on), `render/diff.ts`
  (line diff; both texts whole above 1,000,000 comparisons), `Foldable.tsx` (the fold button and the 20-line
  size rule), `items/*` (a component per kind), `tools/*` (Edit/MultiEdit, Write, Bash, Read, Grep/Glob,
  TodoWrite, WebFetch/WebSearch, AskUserQuestion, ExitPlanMode, sub-agent, generic), `ConversationList.tsx`
  (one column in a `log` region, the fold control and Hide messages), `usePrefs.ts`, `conversation.css`.
  Colours are `--conversation-*` variables added to index.css (dark theme only, Amendment A).
- Scenario harness: `playwright/conversation/driver.ts` (the interface), `fixture-driver.ts`, `checks.ts`,
  `items.scenarios.ts` (SC1.6, SC1.7, SC1.23, SC1.24), run by `conversation-items.spec.ts` against the stub Tower
  (`playwright/fixture/stub-tower.ts`), a vite pre-middleware loaded only in serve mode with
  `CODEV_WEB_FIXTURES=1` (set by playwright.config.ts). The fixture page reads the stub's stream with a plain
  EventSource until phase 7's stream manager replaces it.
- My own choices (for the PR): a single line break inside a paragraph is kept as a break (`breaks`, which
  CommonMark leaves to the renderer): the terminal shows each line, messages are written in lines, and the
  live card's plain text gives way to it without lines joining. A closed reply's line is its first line as
  it reads ("Summary", not "## Summary"). Messages' bodies are drawn as markdown; an opened message's line
  carries the sender, so the body names only recipient and time. Task notifications open to their fields
  by name. Slash commands and "Compacted" have the quiet look. Sub-agent results are markdown under the size
  rule. Grep's closed line shows its `path` when given: the reporter's rule puts path before pattern (R5.5).
- Judged (carried from phase 5): a time line after a "Messages hidden (N)" row stays `[hidden, time, item]`:
  it dates the item right below it. A whitespace-only prompt draws nothing. One message's text after a tool
  call stays drawn with its first text (the counter's rule).
- Tests: 3 new jsdom files, 84 tests (markdown 33 incl. the second guard on hostile HTML, diff 10 incl. a 200-round
  random round-trip, tools/items 41); apps/web conversation 189 pass; whole apps/web 78 files, 1224 pass (with
  the local Node 26 localStorage flag); Playwright 24 pass (6 new). Mutation checks: `html: true`, removing the
  link-scheme pass, counting a closing line break, and `more < 0` each fail exactly their tests.
- Screenshots looked at (desktop and phone; not committed): fixed a repeated heading in opened messages, raw XML
  in notifications, `## ` on closed replies, lost line breaks, and the error mark drifting to the row's edge.
- Main bundle: the view's code is not in it (grep of dist); phase 7 loads it lazily.

## 2026-12-09 ~12:00 UTC — Phase 6 review round 1

- Codex REQUEST_CHANGES (the 20-line rule missed AskUserQuestion's question/answer, ExitPlanMode's plan,
  WebFetch's prompt, Bash's description); Claude APPROVE with comments. Rebuttal:
  `codev/projects/2136-…/2136-page_drawing-iter1-rebuttals.md`.
- Fixed: the size rule there (`ClippedPlain`, `ClippedMarkdown`); **Open terminal** beside every cut mark,
  withheld text, image/unknown block and the sub-agent steps note (`OpenTerminal.tsx`), with R4.3's and
  R4.4's sentences word for word; a compacted summary with a withheld part now keeps the rest; the SC1.24
  contrast check measures each text over its own backgrounds (code blocks, inline code); task-notification
  fields only where the notification opens with them; sizes in decimal units; `__tests__/conversation` in
  apps/web's tsconfig, so CI's `check-types` covers this project's tests.
- Not mine to fix, for the PR: 12 pre-existing type errors in 5 other apps/web test files (activityFeed,
  Terminal.fit-scroll, Terminal.reconnect, useOverview.stability, useSSE.reconnect), outside check-types.
- **Carried into phase 7:** `ConversationList` now requires `openTerminal`: the tab passes its real switch.
  Key the stub Tower's setting by a per-context cookie the fixture driver sets, before SC1.1/SC1.2 flip it
  (two workers share one dev server).
- Results: conversation unit 200 (11 new); whole apps/web vitest 78 files, 1235 pass; Playwright 24 pass;
  mutations (unclipped answer, fields anywhere, no button, contrast walk removed, dim code colour, a type
  error in a conversation test) each fail their check.

## 2026-12-09 ~13:15 UTC — Phase 6 review round 2

- Codex REQUEST_CHANGES again (TodoWrite's result shown only on error; the size rule still missed WebSearch's
  query, AskUserQuestion's options, TodoWrite's content; the answer dropped non-text parts); Claude APPROVE,
  naming unmarked input cuts (R4.3), `returned` absent from the table check, the preformatted compaction summary.
- Lesson for phases 7-8: fixing named fields one at a time invited the next round to name the next field. This
  round fixed the structure instead: `InputValue` clips any value; lists clip by item; each renderer declares
  the input paths it marks (`tools/index.tsx`) and `ToolBody` lists every other cut by path; one test puts a cut
  on every string field of 14 tools' full inputs (43 cases) and requires exactly one mark each.
- Found while doing it: a cut Bash command could be read as the agent's own `afx send` and lose its mark;
  `toolKind` now never reads a cut command as a send.
- My choices to name in the PR (adding to the list above): the compaction summary is preformatted (injected
  user text, not R5.4's recorded agent text); an option's description sits below its label.
- Results: conversation unit 253; whole apps/web vitest 78 files, 1288 pass; Playwright 24 pass; seven
  mutations each fail their test. Slip: a one-file vitest count ran alongside the whole-suite run (my rule is
  one suite at a time); both passed.

## 2026-12-09 ~14:10 UTC — Phase 6 review round 3

- Codex REQUEST_CHANGES (sub-agent description never drawn whole; a multi-line URL unclipped); Claude APPROVE
  with three minors (URL and `subagent_type` outside the helper; the Edit/Search views over-claiming cut paths
  for shapes they do not draw; an empty answer drawing an empty field). All fixed.
- The size rule now has the cut marks' kind of test: every string field of 13 tools set to 21 lines, one at
  a time, line 21 never shown before "Show all". It found three fields no review had named (the question
  header, an option's label, an unknown todo state word): `ClippedInline`. Cut views now declare per call
  (`marked(item)`); Edit's one-edit/MultiEdit choice is one function (`multiEdits`) shared by drawing and
  declaring; odd input shapes added to the cut matrix.
- Lesson (for phases 7-8 and the review): when a reviewer finds one instance of a rule broken, write the test
  that checks the rule over every instance first; three rounds went to the size rule field by field.
- Results: conversation unit 309; whole apps/web vitest 78 files, 1344 pass; Playwright 24 pass; seven
  mutations each fail their tests.

## 2026-12-09 ~14:15 UTC — Standing instruction from the architect

- Whenever porch force-advances a step with fixes made after its last review, the next step's review-context
  file asks both reviewers to cover those commits, and I report to the architect what they said. Step 6: the
  round-3 fixes, e81cb81a9, go into phase 7's context if porch closes step 6 at its ceiling.
- Still owed: two early screenshots (fixture driver, invented text, 1280x800 and 390x844) once step 6 closes.

## 2026-12-09 ~14:20 UTC — Phase 6 closed (force-advanced at the ceiling)

- Porch force-advanced page_drawing after round 3 (Codex REQUEST_CHANGES, Claude APPROVE). The round-3 fixes,
  e81cb81a9, were made after the last review: **phase 7's review-context file must ask both reviewers to cover
  e81cb81a9**, and I report what they said to the architect (standing instruction above).
- Early screenshots sent to the architect (scratch, not committed): look-1280x800.png and look-390x844.png.
  Noted to them, unchanged pending their call: on the phone the sent message's closed line truncates before
  "· delivered"; a message's first line on its closed line uses the monospace font of tool arguments.

## 2026-12-09 ~14:25 UTC — Architect's rulings on the early screenshots (in words, 12:17 UTC)

The look matches the owner's four requirements. To fold into step 7 or 8, whichever touches the list first,
with no extra review round:
1. The delivery verdict (sent message) and the sender (received message) stay visible at any width: outside
   the truncating part (the text takes the ellipsis; the verdict/sender does not shrink). Test at 390 px with
   the longest verdict.
2. A message's closed line uses the replies' proportional font; monospace only for tool arguments and code.
3. Phone rows are taller than desktop: deliberate (R14.4 / SC1.19, 44 px buttons under `pointer: coarse`;
   each closed row is its toggle). Say so in the PR; otherwise keep the desktop's rhythm.
4. The open/close marker beside a reply is faint: measure it as a control in the contrast check; fix until it
   passes (the owner needs it to close long replies).

## 2026-12-09 ~12:30 UTC — Phase 7 (page_stream_and_switch) started; architect's ruling on harness while off

(Heading time corrected at 12:52 UTC by `date -u`: it said ~14:40, which ran ahead of the clock; the earlier
headings of this day were estimated the same way and may run ahead too.)

- Re-entered after porch's refresh at the page_stream_and_switch boundary.
- Found a gap: R2.4 puts "Turn on the conversation view" on each Claude Code tab with the setting off, but plan
  point 3 has Tower serve `harness` only while the setting is on, so with it off the page cannot tell which
  tabs run Claude Code. Asked the architect with two options, (a) offer "Turn on" on every agent tab while off,
  (b) Tower serves harness whether on or off.
- **Ruling in words, architect (main), 12:21 UTC: build (b).** The spec decides (R2.1: other harnesses show no
  switch; R2.4: the control on each Claude Code tab, setting off as well as on); plan point 3 was an additive
  wire detail and gives way to the spec. Conditions: (1) no added work per request: the identification Tower
  already holds (cached), no new process lookup per `/api/state`, else stop and tell before building;
  (2) SC1.1 still holds as written, the counters test stays; (3) update step 3's test and note the change
  against plan point 3 in the review and the PR as the architect's ruling at this time; (4) measure
  `/api/state`'s response time before and after on the scratch Tower; both numbers in the review.
- Condition (1) checked before building: the identification is the mailbox's (`resolveProfileForSession`):
  the session's command is held in memory (no process lookup at all); the launch script and config tiers
  are file reads, already memoised per terminal for 5 s by the conversation directory (`AGENT_MEMO_MS`), so a
  request costs a map lookup; at most one launch-script/config read per agent terminal per 5 s.
- Built (b): `ConversationAgentDirectory.servedHarness` (the guard carried from step 3's review: an
  identification that throws serves null with one warning per terminal until it succeeds again), used by
  `/api/state` for every architect and builder whether the setting is on or off. Step 3's scratch-Tower test
  now expects the harnesses with the setting off; SC1.1's counters test (`stream.test.ts`) unchanged. Also
  fixed step 3's other carried note: the record reader's poll-failure warning is once per episode (a second
  episode logged nothing).
- Condition (4), `/api/state` on a scratch Tower (2 architects, 3 builders, a shell; 400 sequential GETs after
  40 warm-up; medians): **before** setting off 2.04 ms and 1.83 ms (on: 2.00 ms); **after** setting off
  2.21/2.06 ms and 2.10/1.92 ms in two runs (on: 2.17, 2.08 ms). The difference (~0.1 ms) is within run-to-run
  noise: the setting-on path, unchanged, moved by the same amount. Goes in the review.

## 2026-12-09 12:55 UTC — Phase 7: the page side built; scenarios green

- Page side: `useSSE` hands listeners the parsed payload and whether the connection is a reconnect; `apiUrl`
  exported; `cv/api.ts`; the setting store and hook (read once, broadcast applied, re-read on an event-stream
  reconnect, unreadable is never off); `cv/streams.ts` (one stream per pane, the previous closed at once, 30 s
  linger, backoff 1 s doubling to 15 s reset by a hello, `after=` the last cursor, a 45 s silence watchdog
  since Tower pings every 15 s, reset, new session divider, hand-back on `hello {supported:false}` and on a
  misfit, "Show earlier" with a generation guard); `ScrollKeeper` + `anchoring.ts` (follow the bottom, anchor
  the first row in view, "New below ↓"); `ConversationView` (lazy) with its header switch and "View options";
  `ConversationControl` in the terminal's controls; `AgentPane` (the overlay; the terminal blurred and inert).
- Deviation from plan point "architect and builder tabs whose harness is claude render through AgentPane while
  the setting is on": every architect and builder tab renders through AgentPane, whatever its harness or the
  setting. Swapping the component when the setting or harness arrives would remount the Terminal (reconnect
  and replay), against R2.6; and with ruling (b) a Claude Code tab carries the control while the setting is
  off too. A non-Claude tab gets the same Terminal in one more div, no control. For the review.
- Found by the scenarios and fixed: (1) the control's panel left the keys in the terminal, so Escape would
  have reached Claude Code; the open panel now takes focus and gives it back. (2) A view taken away (setting
  off, handed back, tab closed) lingered its stream 30 s like a tab out of view; a feed nobody holds now
  closes at once.
- Fixtures: `fake-pty-socket.ts` (per socket path; resize and connection counts; xterm's screen read from its
  buffer, since it draws to a canvas); `conversation-pane.html/.tsx`; the stub Tower is per browser context by
  cookie, serves `t/<name>/workspace/<w>/` prefixes, an event stream with the setting broadcasts, pings, and
  stream counts; `conversation.html` now mounts the real view through the stream manager; `checks.control()`
  opens "View options" first. View scenarios (SC1.1, SC1.2 page half, SC1.3, SC1.8 page half, SC1.22 page
  half x2) green; mutations (an eager view import; the previous pane stream lingering) each turn one red.
- The screenshot rulings B(1)-(4) touch the list's rows; phase 7 does not change the list, so they go to
  phase 8 (the cards), as the ruling allows.

## 2026-12-09 13:30 UTC — Phase 7: porch checks green; the architect's conditions on the AgentPane deviation

- `porch done 2136`: build 24 s and tests 345 s, both green. (Porch pushes the branch: origin was at its
  `build-complete` commit 2cae001fc, which holds all of phase 7's app code.)
- The architect accepted the deviation's reason **in words (12:56 UTC)**: every architect and builder tab
  renders through AgentPane, since a remount when the setting arrives would break R2.6. Two conditions for
  "off means today":
  - **(1)** a test that with the setting off, and on a non-Claude tab with it on, the terminal mounts once,
    gets the same props and size (resize count unchanged from load), and no element of the view is in the
    page. Built (1e695c9ca) as a jsdom test of the real App, `App.agent-pane-off.test.tsx`, and the browser
    scenario "Off means today for the terminals". Both turned red under breakages: a remount when the
    setting changes, and a narrowed covered terminal.
  - **(2)** the existing terminal and dashboard Playwright suites pass unchanged with the setting off, and
    the PR names them.
- On (2):
  - apps/web's terminal specs now also run, unchanged, in a Playwright project `terminal-in-agent-pane`
    (inside AgentPane, setting off), with a guard spec; all green.
  - The dashboard suites (packages/codev e2e) cannot run from a builder worktree: their global setup
    activates the checkout as a workspace, and Tower refuses builder worktrees. I tried it on a throwaway
    Tower with its own state, socket and home directories (port 14136), saw the refusal, and stopped the run;
    nothing was left running.
  - Dispatched `dashboard-e2e.yml` on the branch instead (run 48308960266, at 2cae001fc).
- Found while building the size check: a terminal shown and hidden again within 150 ms is never fitted (its
  fit is debounced 150 ms after its container's size changes). The bare Terminal behaves the same: existing
  behaviour, not this change. The scenario waits per tab.

## 2026-12-09 ~14:10 UTC — Phase 7, iteration 1: reviews and fixes; the dashboard suites green

- **Reviews:** Codex REQUEST_CHANGES (2 points), Claude APPROVE (7 minor points). Fixed both of
  Codex's points and five of Claude's, each with a test seen failing against the old code. Responses
  are in `2136-page_stream_and_switch-iter1-rebuttals.md`.
  - Codex 1, **e81cb81a9**: a cut question header, option label or todo state was listed at the
    bottom of the call, not beside its value (R4.3). Now marked beside each.
  - Codex 2: the setting could stay stale after the page was hidden before its first event-stream
    connection was answered, or after it loaded hidden. `useSSE` now reports `afterGap`, not
    `reconnected`, and the setting is read again after any gap.
  - Claude: `.cv-view-body` rename; the backoff resets only after a steady stream (15 s past `hello`);
    Hide messages and the fold position are shared by every view on the page (R5.3 and R5.13 say per
    device); Spec 2136's root tests are in `check-types`; Tower's agent memo drops expired entries.
  - Not changed, for the PR: R2.4's control is under the cover in Conversation mode, and the view's
    header carries the same switch and Turn off. The covered terminal's blur stays (the plan asks for
    it); its cost on phones goes to phase 8's phone pass.
- Both reviewers on **e81cb81a9** (phase 6's round-3 fixes):
  - Claude: each of the five findings fixed for every instance, nothing open.
  - Codex: the fixes present, but the three cut-mark placements above were missed.
- **Condition (2), the dashboard suites:** `dashboard-e2e.yml` on the branch (run 48308960266, at
  2cae001fc, which holds all of phase 7's app code) passed with the setting off:
  - main config: 61 passed, 4 skipped;
  - decisions: 18 passed;
  - peers: 17 passed;
  - machine-manager: 75 passed, 2 skipped.

  The same counts and skips as main's latest nightly (48258839496), which also had one flaky test; the
  branch had none.
- apps/web: vitest 87 files / 1423 passed; Playwright 50 passed (31 + 19 in `terminal-in-agent-pane`);
  `pnpm check-types` clean.

## 2026-12-09 ~14:50 UTC — Phase 7, iteration 2

- Porch's iteration-2 pass: added a named test for a refused event-stream connection counting as a gap
  (5a0e82d8f). Hooks in that test file now unmount after each test, pass or fail.
- Porch writes its own `-iter2-context.md` (the reviews and my rebuttal) over the brief I had committed
  there. My brief is appended below porch's text (993750e1a).
- Reviews: Codex REQUEST_CHANGES (one point), Claude APPROVE.
  - Codex: a setting read wanted after a gap could share a read begun before the gap. Fixed: the read
    after a gap begins once the one in flight answers (0a7e53243), with a test that fails without it.
  - Claude agrees the load-time window stays open (SC1.1: one read on a normal load). For the PR: a cut
    past the 20th option or todo row shows only after "Show all", as its value does.

## 2026-12-09 ~15:20 UTC — Phase 7 approved by both reviewers (iteration 3)

- Iteration 3: Codex APPROVE (no issues), Claude APPROVE (two trivial notes).
  - Removed the unreferenced test-only `resetConversationSettingStore()`.
  - For the PR: a failing post-gap setting read leaves the page `unreadable` until the person presses
    "Try again". Never read as off, and with no automatic retry policy.
- PR list carried from phase 7:
  - the ruling against plan point 3 (Tower serves `harness` whatever the setting) and the `/api/state`
    numbers;
  - bundle sizes;
  - the AgentPane deviation with conditions (1) and (2) and their results, naming the suites;
  - R2.4's control under the cover in Conversation mode;
  - the covered terminal's blur, to be measured on phones in phase 8;
  - a cut past the 20th option or todo row shows after "Show all";
  - the failing post-gap read above;
  - phone rows of 44 px are deliberate;
  - pre-existing type errors in other apps/web root tests.

## 2026-12-09 14:45 UTC (clock time; the times above ran ahead) — Phase 8 built: the live card, the swap and the cards

- **Page:**
  - the state line with the turn's teamwork word;
  - the live card and its fallback (ticking every second), and a reply never recorded, frozen in its place;
  - the swap keeping the reader's place for all three reader positions;
  - the start-up and waiting cards, and the misfit banner over the terminal with Try again and Dismiss;
  - "Reply complete" in a polite status region; live cards are `aria-live="off"`.
  - Rulings B(1), B(2) and B(4) are applied and tested. B(4)'s control measures 4.5:1 or better, and the
    test fails at 2.3:1 when the CSS is reverted.
- **Tower, additive:**
  - `state` carries `turnStart` (the turn's start, kept through a needs-input episode), so the word holds
    for the turn on every page and after a reconnect.
  - Old pages ignore it; a page reading an older Tower falls back to `since`.
- **Found in WebKit, fixed in Tower: WebKit holds the newest bytes of a fetched stream until more arrive.**
  - Seen in Playwright's WebKit 26.4 on macOS. A `live-end` written right behind its 7 KB entry reached
    the page only with the next ping, 15 s later; a `state` written 3 ms after a `live` event never
    arrived in 4 of 10 runs.
  - Shown by logging the page's own `reader.read()` results: the bytes never reached script, so the page
    cannot fix it.
  - Reports of iPhones getting small SSE events seconds late suggest real Safari does the same. I have
    not verified that in Safari itself.
  - Fix, in Tower's `stream.ts` (and the stub, which writes as Tower does):
    - **Cork:** every frame of one tick goes out as one write (Node joins corked writes into one HTTP
      chunk), so an entry and the end of the card it replaces arrive together.
    - **Nudge:** an SSE comment `:` at most 50 ms after a burst releases whatever WebKit holds. The page
      already ignores comments.
  - A trap: Node 26 sends a corked response's last chunk before the corked data, which breaks the
    response. So `end()` uncorks fully first.
  - Each part has a named test, and each test fails when its part is removed. Without the uncork, six
    existing tests that end a stream fail.
- **Harness, cross-browser:**
  - Playwright cannot emulate a mobile browser in Firefox, so `isMobile` is passed only to the others.
  - WebKit on macOS, like Safari by default, moves focus between controls with Option-Tab, not Tab, so
    the keyboard check presses that there.
  - Firefox 1511 and WebKit 2272 (what Playwright 1.59.1 needs) were installed by hand in a scratch
    browsers path; the shared cache was not touched.
- **Small fix:** the delivery verdict got its own span for B(1), which lost the space before "·" in
  the text read aloud or copied. Restored as a text node, which is not drawn between flex items.
- **Small fix, from phase `live_card`:** `session-screen-generations.test.ts` used `/tmp` without an entry
  in `scripts/tmp-residue-allowlist.json`, so CI's `/tmp` residue check would have failed the unit job.
  Added it as `opaque`, worded like the other PtySession tests with a fake shellper client.
- **Results:**
  - apps/web: vitest 90 files / 1450 passed; `check-types` clean.
  - Playwright Chromium: 73 passed in 62 s with 2 workers (50 before this phase). The web-browser job's
    timeout stays at 15 minutes; the plan raises it only past 10.
  - `CONVERSATION_ALL_BROWSERS=1`: Firefox and WebKit, 72 passed; WebKit repeated three times, 69 of 69.
- **Blur on phones:** 390×844, 3× pixels, CPU 4× slower, output streaming into the covered terminal
  while the conversation scrolls, two runs each. With and without the blur alike: frame p50 8.5–8.7 ms,
  p95 about 17 ms, no frame over 50 ms. CPU throttling slows only the main thread, so this shows the blur
  adds no main-thread work; it does not measure a real phone's GPU.
- **For the PR:**
  - the `turnStart` field;
  - the WebKit finding and Tower's cork and nudge;
  - the blur measurement and its limit;
  - 44 px phone rows (B(3));
  - the cross-browser harness notes;
  - the dashboard's other event stream (the setting) is not changed: its WebKit behaviour is untested.

## 2026-12-09 15:25 UTC — Phase 8, iteration 1: reviews and fixes

- Reviews: Codex REQUEST_CHANGES (2 points), Claude APPROVE (4 notes). Responses are in
  `2136-page_live_and_cards-iter1-rebuttals.md`.
  - Codex 1: a card that ended while the page was away was dropped without counting as a swap, so a
    reader inside it jumped and "Reply complete" was not said. Fixed: those cards go as a swap.
    - New scenario: a reader inside the card while the reply is recorded during a drop, desktop and phone.
    - Without the fix it fails at the announcement, and separately at the anchoring (moved 1263 and
      1458 px, against a limit of 19.5 px).
    - Limit: a card that ended unrecorded while away goes as a swap too; the page cannot tell it apart.
  - Codex 2 (also Claude's first note): two cards ending in one read named only the second. Fixed:
    `swapped.ids` keeps the latest 16.
  - Claude: a comment on the swap placed by the shown branch; the box-drawing range written as escapes;
    the 62 s run time goes in the PR.
- Results: apps/web vitest 1452 passed; `check-types` clean; Playwright Chromium 75 passed in 63 s;
  Firefox and WebKit 76 passed.
- Architect's asks of 14:50 UTC:
  - for the PR: the WebKit finding with its numbers, and the buffering-proxy answer. The answer is
    prepared: Tower's tunnel pipes the response as it comes; Codev Cloud's relay to the browser is not in
    this repo and is untested; nothing here covers a generic buffering proxy. `X-Accel-Buffering: no`
    and `Cache-Control: no-transform` could be offered as a cheap partial cover;
  - after this review round closes: the two fixture screenshots again.
- 15:08 UTC, the architect ruled in words: add `X-Accel-Buffering: no` and `Cache-Control: no-cache,
  no-transform` to the conversation stream, and to Tower's existing `GET /api/events`, which lacked them
  too (a small adjacent fix to name in the PR).
  - Done through one shared `EVENT_STREAM_HEADERS` (`servers/event-stream-headers.ts`), with a test on
    each stream; both fail with the old headers.
  - The PR keeps the prepared proxy answer, including that Codev Cloud's relay is untested. The architect
    will ask for a trial through the real relay on a scratch target once the branch is complete.
- Phase 8 iteration 2 reviews: Codex REQUEST_CHANGES (2 points), Claude APPROVE (the same 2, as notes).
  - **A card never recorded is lost at a reconnect** (R6.9). Fixed by having Tower keep the session's frozen cards
    and send them to every joining stream. `live-end not-recorded` gains a required `after`, the newest entry
    Tower had read, an addition to R13.1 to name in the PR.
    Limit: with no stream open at the freeze, `after` is the newest entry read before the last stream left.
  - **The 16-id cap on swaps.** Removed. The ids are cleared with the session's items, with no swap counted.
  - Each fix has a mutation-checked test, plus the browser scenario "R6.9 a card that froze while the stream was
    away…". Chromium 76 passed in 1.1 min; Firefox and WebKit 52 passed on the live spec.
- Phase 8 iteration 3 reviews: Codex APPROVE, Claude APPROVE. Claude's non-blocking notes were fixed in place,
  each with a mutation-checked test:
  - **A report from a new session now forgets the old session's frozen cards**, even when no `session-started`
    came first. The store follows any report's session, so a later page could otherwise have been sent the old
    session's card.
  - **A card gone at a reconnect counts as a swap only if the reconnect brought entries.** A card lost because
    Tower restarted is no longer announced as "Reply complete".
  - **Nits:** the `BOX` comment, and a type test pinning `after` on `live-end`.
- For anyone running apps/web vitest on Node 26: Node's own file-backed `localStorage` is shared by every worker
  when it is given one `--localstorage-file`. `AgentPane.test.tsx` failed once from that. Run with
  `NODE_OPTIONS=--no-experimental-webstorage` instead: jsdom's storage, as on CI's Node 22. The whole suite passes
  that way.
- The architect's screenshots, taken after the review round closed, showed a phone-only bug in this phase's B(4)
  styling. A one-line reply's 44 px close control reached 7 px into the row below, so a tap on that row's top edge
  would have closed the reply.
  - Fixed: on touch screens, a row holding that control is at least 44 px tall.
  - The B(4) scenario now checks that the control stays inside its row, and it fails without the fix.
  - Chromium 76 passed; Firefox and WebKit 52 passed on the live spec.
- Screenshots: `/private/tmp/claude-501/s/707557841418/scratchpad/look-phase8-{1280x800,390x844}.png`. They show
  no ask card: step 1 draws none (asks are step 2).

## Phase 9: prefix_e2e_and_contract (2026-12-09)

- **The contract check passes on Claude Code 2.1.341** (SC1.20). Run on a scratch Tower (port 14339), model
  `haiku` on the command line, the model key in `~/.claude/settings.json` unchanged, port 4100 never touched.
  The report goes in the review. It took five runs to get there:
  - `/cost` writes no `local_command` entry any more. The check now ends with `/compact`, then `/clear`, and reads
    the slash-command entries across both records.
  - Claude Code refuses a bare `sleep 30`. The tool-interrupt turn runs `sh slow.sh` instead.
  - `api-request-blob` entries were counted as task notifications. The count is now limited to user entries.
- **The check found a real bug in the live tracker.** Claude Code 2.1.341 reports `UserPromptSubmit` (our
  `turn-started`) for a line queued mid-turn and for task notifications, not only for a new prompt. The tracker
  took that as a new turn, so the reply on screen never got a card.
  - Fixed: a `turn-started` during a reported turn that has not ended keeps the turn (`Turn.reported`).
  - A turn the tracker opened by itself, because the store's state changed before the report, takes the report as
    its start.
  - New tracker test: "a prompt reported while the turn is under way…".
- Known limitations, for the review and arch.md:
  - The agent-state store restarts its turn time on every `turn-started`, so the elapsed time resets when a line
    is queued mid-turn.
  - After Esc, which fires no hook, a new prompt counts as the same turn until the interrupt's entry is read.
- **The real-Tower drivers are in packages/codev**: `e2e/conversation-tower-driver.ts`, with
  `conversation-record.ts` and `conversation-screen.ts`. They are not in apps/web, because they use the prefix
  stand-in and Tower's helpers.
  - Records are written raw into the scratch Tower's HOME, inverting Tower's allowlist (uuids `queue-<offset>`
    for queue operations).
  - A reply in progress is drawn into the agent's terminal the way Claude Code draws it, and Tower's own tracker
    reads it.
  - Agents are echo stubs named `claude` and `codex`, so Tower identifies their harness from the command.
- `playwright.conversation.config.ts` starts two Towers. The main one runs on `TOWER_TEST_PORT`. The second runs
  on the next port with `CODEV_CONVERSATION_LIVE_EXTRACTION=off`.
  - The base config ignores the suite, which must never run against a reused live Tower.
  - The Spec 2093 isolation test now lists the new config.
- Page hooks for the real-Tower driver, all data attributes with no visible change:
  - `data-entries`, `data-newest` and `data-record-found` on `.cv-view`;
  - `data-tab-id` on each right-pane tab.
  - The scenarios count "Open terminal" through `driver.openTerminalCount()`, so each driver counts the same thing
    its own way.
- The stand-in gained `dropAll(path, refuseMs)` (SC1.22) and `bytesSent()` (SC1.8's 1 MB budget).
- **The real-Tower suite: 44 tests.** The first full run had 21 failures, nearly all from the driver; each fix
  below is in the driver unless it says otherwise.
  - **Agents ran the wrong command.** My first config set `TOWER_ARCHITECT_CMD`, as the other Playwright configs
    do. That overrides a workspace's `shell.architect`, so the architects ran the node stub, which draws
    nothing. The config now clears it.
  - **Tower allows 10 activations a minute.** A refused activation (429) is now waited out.
  - **A restarted worker reused workspace names**, so new sessions reported "stale" against old ones. Each run
    now gets its own folders (`mkdtemp`), and a test's workspaces are deactivated when it ends.
  - **The turn's mark.** Tower sets it on its first reading after `turn-started`, while the prompt is still the
    last thing above the status line. The driver drew the reply within milliseconds, so the reading often saw a
    bullet and correctly set no mark. The driver now waits a reading out (1.5 s), as a model's latency would.
  - **A long reply.** Tower reads only the visible screen, every 500 ms. A reply longer than the screen is now
    streamed a screenful at a time, with the last rows kept on screen.
  - **Frames lost their ends.** The stub `cat`s the PTY's input back out, and a frame of several KB written in
    one go lost its tail in the input queue. The cursor stayed hidden, so every later reading counted as inside
    a frame. Writes now go in pieces of at most 512 characters.
  - **"State not known yet".** A `session-started` report makes the agent idle. `open()` now writes the record
    where Claude Code writes its launch session's (the stub notes its `--session-id`) and reports nothing, like
    an agent before its first hook.
  - **A permission wait.** Tower reads a card only while the agent works. When a scenario starts a card during a
    wait, the driver reports the tool running, lets the card open, then reports the same wait again.
- **A real bug the real Tower found (fixed in `live/tracker.ts`, new mutation-checked tracker test).** A card
  never recorded froze 5 s after its turn ended, placed after the newest entry read *at the freeze*. A prompt
  recorded in those 5 s (an immediate answer, or a queued line going in at the turn's end) put the stale reply
  below it.
  - Fixed: the place is now the newest entry recorded by the turn's end, including one read later.
  - Known limit: during those 5 s the open card is still drawn at the bottom, so it moves up once when it freezes.
- **A second real bug (fixed in `live/tracker.ts`, new mutation-checked tracker test).** Tower creates a
  terminal's mirror on its first byte of output. When a turn's start was reported before any of its prompt had
  arrived, the tracker's immediate first reading found no mirror and gave up on the mark. The card then showed
  only the fallback for the whole turn. About 1 run in 15 failed this way here. Debug logging confirmed it:
  every marked turn was marked on its first reading, and the failing one had no mark attempt, just after
  Tower's `reason=no-mirror bytesWritten=0`. A real Claude Code draws before its first hook, so this is rare,
  but a session given its prompt at launch can still race it. Fixed: a reading with no mirror now spends one of
  the four tries, as one before the input box is drawn does.
- **The mark wait moved.** The driver now waits for the mark reading just before it draws a reply, not at the
  turn's start. A wait at the start made SC1.15's "permission card within 1 s" measure the driver's own 1.5 s.
- **Fixture-only on the real Tower: the SC1.17 "Try again" page scenario.** The real record still holds the
  misfit line, so Try again hands back the terminal again. That is correct, and the real-Tower SC1.17 test now
  checks it. The stub serves no misfit after a reconnect.
- **Contract check, final build (`--evidence --model opus`, scratch Towers 14339/14340): PASS on Claude Code
  2.1.341.** Every item passed, including the four `tool_result` `content` items.
  - SC1.14: painted → first text card in 1086 ms (bound 1.5 s); record → card replaced in 88 ms (bound 1 s).
  - SC1.15: needs-input reached the stream with the dialog; the enqueue reached the stream.
  - SC1.9: the new session reached the stream 101 ms after `/clear`.
  - SC1.27 (opus): painted → recorded 50.7 s, with 103 live events meanwhile, 100 of them showing text.
  - `~/.claude/settings.json`'s model key was unchanged across the run (`fable`). The previous run, earlier
    today, saw `opus` before and after. No run of mine changed it in between.
- **Real-Tower suite, final: 41 passed, 3 skipped** (the two fixture-only SC1.17 misfit tests, and SC1.26
  without `CONVERSATION_SCREENSHOTS`). SC1.26 run separately: both screenshots written and looked at.
- **A pre-existing unit test failure, not from this branch.** `canvas-relay.test.ts` › "matches the same file
  spelled differently…" fails on this Mac whenever `TMPDIR` is under `/var/folders` (`/var` is a symlink to
  `/private/var`): `nested/../doc.md` keeps the `/var` spelling while `doc.md` resolves to `/private/var`. It
  passes with a symlink-free `TMPDIR`. This branch touches neither `canvas-relay.ts` nor `host-paths`. It
  fails every time, so it is not flaky; it is outside this spec, and I've reported it to the architect.
- **The workflow change failed bugfix-1935's guard.** That guard requires every browser step that runs past a
  failure to need `install-browsers` to have succeeded. Both new Firefox/WebKit steps now do.
- **Merged origin/main (a4333b516), at the architect's request.** Main brings the canvas-relay fix (PR #2162),
  nothing served for a stopped workspace (PR #2158), and the Decisions views built into packages/codev (PR
  #2159).
  - Both sides had taken migration v26: main for Spec 2104's workspace_imports, this branch for owner_settings.
    The Tower on main (restarted onto c1076aa53 today) already holds marker 26 as Spec 2104's. Kept as v26,
    this branch's step would be skipped there and the table never made. So owner_settings is now **v27**, and
    `GLOBAL_CURRENT_VERSION` is 27.
  - Its test is renamed `spec-2136-migration-v27.test.ts` and runs against a database marked up to v26. The
    other migration tests that pin the version or list later steps now name both.
  - New dependencies (`tar-stream`, `tsdown`) installed with `pnpm install --offline`, nothing downloaded.
  - The plan still says v26 for this step; it is the approved plan, so this note and the review carry the change.
- **After the merge, every real-Tower test failed: "architect never got a terminal".** Main's sign-in gate
  (Spec 2104) holds back an architect whose harness reports signed out. The suite's stub is named `claude`
  (the view needs the claude harness), so it was checked. The check ran the real `claude` on PATH under the
  Towers' scratch HOME, where it is signed out. CI, with no `claude` installed, would have answered "unknown"
  and started it, so this broke only on a machine with Claude Code. Each test Tower now gets
  `CODEV_CLAUDE_BIN` pointing at a stand-in that answers only `--version` and `auth status --json`, as signed
  in. The person's Claude Code no longer runs inside the suite at all.
- **Porch's phase 9 checks pass** (build 41 s, unit tests 423 s). Per the architect, they ran with Node 26.3.1
  first on PATH: under 26.15, stand-in-relay.test.ts raises 7 uncaught ERR_INTERNAL_ASSERTION from its own
  fake Tower (issue #2161, fix not merged). Say so in the PR.
- **Migration number (architect, in words, 00:27 UTC):** this step is v27, and the plan's "v26" is superseded.
  spir-2125 also numbers a migration v27; whichever merges second takes the next number. Before opening the PR,
  check `GLOBAL_CURRENT_VERSION` on main; if spir-2125 merged first, renumber to 28 on that merge.
- **Phase 9 review, iteration 1: codex REQUEST_CHANGES, claude APPROVE.**
  - Codex (fixed): the contract report wrote the first line of any failure's message, and SC1.27's "not
    measured" line did too. A system error names files under the person's home, and the report is kept with
    release evidence. `reportable()` now keeps a `Stopped` (the script's own path-free words) and gives any
    other error by kind and code only ("Error ENOENT"), with the full message in the run's output.
  - Claude 1 (fixed): CSP violations were kept in each document, so a reload or a visit to another Tower path
    lost the earlier document's. They are now collected Node-side through `context.exposeBinding`. Checked in
    Chromium: two documents, both violations kept, even after the page closed.
  - Claude 2 (fixed): the `tool_result` STOP sentence was a log line only; it is now in the item's detail,
    so the report carries it.
  - Claude 3 (fixed): the release step said to add the passing version by hand. The script adds it; the step
    now says to commit that change with the release.
  - Claude 4 (left): the e2e drivers are outside every tsc run, as is that directory's convention. I
    type-check them with a throwaway config extending packages/codev's, and they pass.
  - Claude 5 (left): the fixture records say 2.1.340, so the real-Tower suite runs `verified: false`. The stub
    suite covers `verified: true`.
- **Scratch-Tower safety rule (architect, 00:54 UTC, #2166):** every scratch Tower needs its own
  `CODEV_AGENT_FARM_DIR` and its own `SHELLPER_SOCKET_DIR`. Both of mine had both: the conversation config
  for its two Towers, and `startScratchClaudeTower` for the contract check, its opus Tower and live captures.
  In the helper, a caller's `towerEnv` was spread last and could have overridden them, though no caller passed
  one. The two directories now come after it.
- **Phase 9 review, iteration 2: codex APPROVE, claude COMMENT.** Claude found one real gap, now fixed: R11.1
  names `<system-reminder>` and R11.3 has the check assert it, but the check had no item for it. Tower strips
  reminders by the exact tags, so a renamed tag would strip nothing, raise no misfit, and let reminder text
  reach the page while the check passed.
  - The new item `system-reminder` FAILs when no record entry holds the tag (renamed or moved), when a text
    Tower passes holds tags that do not balance by Tower's own `stripReminders`, or when a reminder's words
    appear on the stream.
  - On 2.1.341, reminders sit mostly in `attachment` entries (16 `total_tokens_reminder` in one run), which
    Tower never passes. The one in a passed text is quoted inside the compact summary.
  - Run on the final build: PASS. 42 entries hold the tag, and 1 passed text holds a reminder; its entry
    reached the stream and its words did not.
  - Also corrected the script header's list of what the run folder holds.

## 2026-12-10 ~01:30 UTC — Review phase

- Re-entered after porch's refresh at the review boundary. Main has nothing new since a4333b516, and its
  `GLOBAL_CURRENT_VERSION` is still 26 (spir-2125 not merged), so this branch's v27 stands with no second
  merge.
- The review (`codev/reviews/2136-a-conversation-view-for-agent-.md`) carries the contract report, the
  evidence numbers, every deviation with its ruling and time, and the consultation feedback for all 26
  rounds, with Codex and Claude in each (two subagents summarised the consult files; I checked their
  open items).
- SC1.27 measured in full. The script does not count words, so I read the scratch run's own record: on
  Claude Code 2.1.341, `--model opus` was `claude-opus-5-5`, and the reply was 2,599 words.
- SC1.26: the two screenshots taken through the prefix are committed beside the review, under
  `codev/reviews/2136-a-conversation-view-for-agent-/`. The view's code has not changed since they were
  taken.
- **Fixed in the review phase: a card that only ever showed the fallback no longer freezes as "did not
  record this reply".** Claude's reviewer raised it in phase 5. I carried "the page drops it" to phase 8
  and did not do it there; phase 8 instead pinned the old behaviour in a test. Now:
  - the page drops such a card on `not-recorded`, with no swap;
  - Tower does not keep it for streams that join, and the stub Tower matches.

  The fix has tests in `tracker.test.ts` and `streams.test.ts`, each seen failing with its half
  reverted, and a browser scenario run by both drivers. R6.9 is not edited; I read its subject, "a reply
  that is never recorded", as not covering a card that never held a reply. **The architect read it the
  same way, in words (01:32 UTC).** The conditions: the spec is not edited, and the PR body lists it for
  the owner to overrule (the requirement, the reading, the reason, the tests). The wire is unchanged:
  the same `live-end not-recorded`, and the page decides by the card's own `mode: 'fallback'`.
- arch.md: event streams and buffering (the shared headers, WebKit, cork and nudge); `owner_settings`
  v27 and why it was renumbered. lessons-learned.md: ten `[From 2136]` entries, all cold. No hot-tier
  change.
- Not done: Tower's CPU while streaming (the plan's costs list). SC1.28 and the Codev Cloud relay trial
  come after the push, before the `pr` gate.

## 2026-12-10 ~01:50 UTC: replay script for the Codev Cloud trial

The trial through the real cloud relay passes to the cloud architect. Part 1 runs on this Mac: its
builder starts the cloud's server locally, with a scratch Tower from this branch connected to it. The
trial may start no real Claude session, and the suite's driver runs only inside Playwright. So, with
the architect's word, I added `scripts/conversation-replay.mts`. It plays a conversation into a running
scratch Tower: the view on, a fixture workspace with the echo stand-in, an invented record, and
streamed turns. The conditions, all met:
- not packaged;
- it refuses port 4100, the default state folder and the person's `~/.claude`;
- it writes only under the scratch HOME.

Tried on a scratch Tower on 4871. First paragraph 0.50 s from drawn to stream; swap 0.14 s; a
40-paragraph reply whole and in order. The 1-minute load was 62, then 32, so the CPU measurement still
waits.

## 2026-12-10 02:05 UTC: CPU while streaming, measured

I waited for the load to fall to 13.5 (the architect's rule: 18 or below), then measured on a scratch
Tower with two curl streams. Tower used 0.32 s of CPU in a quiet minute, and 0.55 s in a minute with a
live card growing (100 live events on each stream, ending `recorded`). That is about 0.5% and 0.9% of
one core. Method and numbers are in the review, under Costs measured; the "not done" entries are
removed.

## 2026-12-10 02:10 UTC: Windows run, a real fault in the record reader

The first Windows run failed 7 unit tests. Six were mine: every record-replacement test got `EPERM` on
its rename. The reader held the record open while it was followed, and Windows refuses a rename over an
open file. In practice, Tower following a record would make any program's replacement of it fail on
Windows. The fix: the reader opens the record per read only, held to the checked identity. A new test
counts descriptors, and fails on the old reader. The seventh failure, `peer-pipeline.test.ts`, is flaky
on Windows on other branches too. It is named under Flaky Tests and left running. I ran the type check
at load 21, above the rule's 18: my slip, said to the architect.

## 2026-12-10 02:15 UTC: CPU measured again on the final head

The architect asked whether the CPU number predates the reader fix. It did, so I measured again on
464df020e, with Tower recompiled, adding a four-stream window. The results: 0.32 s quiet, 0.56 s with
two streams, 0.64 s with four streams on one record (per minute). One shared reader per record means
one open per poll, however many pages follow.

## 2026-12-10 02:30 UTC: cloud trial part 1, and the phone finding settled

Codev Cloud's spir-47 ran part 1 through the real server. Policy, stream and reconnect pass, and the
cloud adds a median of 1 ms. At 390x844 the card showed only the fallback, the same direct to Tower.
It was my replay's drawing: the shared screen writer wrote the prompt as one line, the 48-column
terminal wrapped it, and Tower's mark found no prompt. Claude Code wraps and indents the echo itself;
the real 40-column capture shows that, and the reader passes on it. The writer now wraps the same way
(a test against the capture). At 48x51 the card streams all paragraphs. The open question for the
architect: a Conversation-mode page still sizes the terminal (R2.6 as written).

## 2026-12-10 02:45 UTC: R2.6 amended at review; a covered terminal sizes nothing

The architect ruled: a page in Conversation mode imposes no size, and switching to Terminal fits and
sends its size once, only if it differs. Built: `Terminal` takes `covered` (AgentPane passes the
view's state) and gates all four of its size sends. Uncovered, it fits while still counted as covered,
then sends one resize flagged `onlyIfChanged`, which Tower skips at the current size. Unflagged
resizes are applied as before, so a page opening in Terminal and an older page behave as today. R2.6
and SC1.3 are amended in the spec with a dated note. The real-Tower suite has the trial's case: a
desktop page and a phone page on one agent, both reading, while a reply streams.

Windows run 2 (48454155034) failed two more reader tests, both staging a rename over the open record,
a race Windows refuses by design; they run on POSIX only now. peer-pipeline flaked again.
The stub Tower's SC1.3 and SC1.17 then caught a load-order race: a Claude tab mounts its terminal
before the setting is read, so it sized the terminal once on arrival. AgentPane now holds the size
while the setting is first read for a tab remembered as Conversation; an off or unreadable setting
uncovers it. The real-Tower test fails on the old Terminal (two resizes from the desktop page alone).

## 2026-12-10 03:05 UTC: the reader's Windows residue, measured

The architect asked what the POSIX-only race leaves. This worktree's own eight records (2.1.340, 13
compactions) were each born at their first entry and kept one inode: Claude Code appends, never
replaces, so a rename refused on Windows is theoretical. A poll opens the record only when it grew,
for 6 to 12 µs median here; a new test records that time in its JSON-report meta so the Windows run
measures it too. Another new test, run everywhere, has Tower's read lose to a rename made just before
its open: nothing is read and the next poll resets (fails without the identity check).

## 2026-12-10 03:15 UTC: Windows green; the cloud trial's part 2 passes

Windows run 48460702670 on 73640d2b9 passed: 13,484 tests, none failed. The reader holds the record
58 µs per read at the median there (0.13 ms at most). Part 2 of the cloud trial, through staging's real
edge, passed every check: first text 542 to 576 ms, swap 121 to 132 ms, HTTP/2 with no encoding, 15 s
pings, no policy violation, reconnect whole after a 4 s cut, and the phone's card streaming text. Not
covered: a real model's pace, a real phone, production's Cloudflare edge.

## 2026-12-10 03:50 UTC: PR #2172 opened; PR review round 1

PR #2172 opened on 04a9287c0 after Windows passed there. Both lanes asked for changes for one reason:
the PR conflicted with main (and so their diff was empty). Main's bugfix-2055 touched two test files;
both resolved as unions, and migration v27 stands (main is at 26). Claude's notes: the replay guard now
refuses a HOME holding the person's home; the AgentPane comment says what happens when the harness
arrives late (one resize at mount, as before); stream backpressure is a follow-up. SC1.28 stays the
owner's look, as the architect arranged.

## 2026-12-10 05:20 UTC: PR review round 2 and the architect's integration review

The architect asked for a second PR round with the diff (round 1's was empty) on the commits no round
had seen. Codex: covered terminal and reader sound; REQUEST_CHANGES on the contract check's reminder
item passing with no sample (now needs one). Claude: APPROVE, four notes, all changed (reader header,
the replay guard's test, no refit while covered, recordsOpened asserted).

The architect's integration review: REQUEST_CHANGES, the stream ignored backpressure. Now bounded:
Tower ends a stream whose page leaves 1 MiB beyond its last window unread, destroying the response.
A window is not counted, since one can pass any fixed bound (uncut text) and counting it would loop a
slow page. Surprise while testing on the real Tower: a reader that is not reading never sees the end
until it reads what was queued, so through a stalled tunnel the page learns of it when the stall
clears or after 45 s of silence. What the page missed was more than a window, so it got reset and the
latest window; the test pages back to check every item once.

## 2026-12-10 06:00 UTC: the architect's second integration review

Two points, both right. (1) The window's allowance on the stream's bound lasted for the stream's life,
so a page that read a big window and stalled later could queue that much again on top of 1 MiB. It now
drops at the first check finding the queue at or under 1 MiB; tests for "read, then stalled" (4 MiB
window: ended at 1 MiB) and "stalled during the window" (6 MiB: not ended for the window alone).
(2) 2.1.341 stood on the verified list without passing the check as round 2 left it. Reran the check
on the final build (haiku by --model, scratch Tower 14339, own record only, model key unchanged): PASS
every item, the reminder item with a real sample. Report replaced in the review.

## 2026-12-10 06:45 UTC: Windows' kernel takes a large window; main merged

Windows failed the "stalled during the window" test: after the page stopped 64 KiB into a 6 MiB
window, Tower's queue held 10 bytes. The kernel took the window whole as one write, so on Windows the
allowance never applies and the bound is 1 MiB from the first check. The test now requires the
window in Tower's queue only on macOS and Linux, and checks the allowance against where it was.

Merged main at 9027c79e2 (#2165): one conflict in playwright.config.ts's testIgnore (both suites
kept); Terminal.tsx's paste changes merged cleanly beside the covered terminal. The conversation
setting's PUT now refuses an oversized body with main's refuseOversizedBody.

## 2026-12-10 07:00 UTC: main merged again (5d7b30c8d), a Windows timing bound

Merged main at 5d7b30c8d (#2171). Conflict in pty-session.ts: main split resize() into resize() and
applyGeometry(), which the repaint nudge also calls; resizeCount now counts in applyGeometry, so a
nudge's two resizes count (tested in main's nudge file). Windows failed my 50 MB window read at 329 ms
against my own 200 ms bound; now half of SC1.8's 2 s, with bytesRead as the structural guard and the
time reported.

## 2026-12-10 07:55 UTC: migration v28

Spec 2125 merged with v27, so owner_settings is v28. Conflicts were the migrations file and six
migration tests' "the step after this one" titles; resolved as v27 then v28. New test file
spec-2136-migration-v28.test.ts covers a database at 27 (this step alone) and one at 26 (both, in
order). The load reached 86 meanwhile (other builders' suites); a mis-quoted grep had started codev's
full suite, which I stopped; only targeted files ran after.

## 2026-12-10 08:50 UTC: SC1.28, the owner's scratch Tower, running; a fault found while preparing it

Running on 9f678de4a exactly (dist and dashboard built after the last source commit):
- **Port 4871**, loopback only (127.0.0.1). Tower pid 95668; its shellper 96463; the replay 96335
  (npm), 96427 and 96433 (tsx).
- Own directories: state `/Users/mwk/codev-scratch-2136/state`, HOME `/Users/mwk/codev-scratch-2136/home`,
  sockets `/tmp/c2136s28`. Not under /tmp: Tower leaves workspaces under /tmp out of its lists, so
  the first page could not reach one there. Machine Manager off, no IDE record, and the claude checks
  answered by a stand-in script. No real Claude Code runs.
- The replay is a scratchpad variant of `scripts/conversation-replay.mts` (every third turn has tools and
  no reply text, to show R6.9's dropped card); not committed.
- Checked at 390x844 and 1280x800: the page opens in Conversation, no horizontal overflow, no console
  errors. R2.6 held: 80x24 unchanged while a page showed the conversation; Terminal fitted it once.

The fault, in this branch's tracker: a page that leaves mid-turn and comes back after the turn ends
gets a frozen "Claude Code did not record this reply" card beside the recorded reply. Only a stream feeds
the record to the tracker, so with none open the 5 s give-up fires unanswered. Reproduced with two
curl streams (turn 14 of the first run: stream A left at paragraph 10; stream B, 13 s after the turn
ended, got the recorded reply u58 and the frozen card). My first look at the page made three such cards
by closing its page mid-turn; the Tower was restarted clean before reporting.

## 2026-12-10 09:10 UTC: the fix, deferring the verdict

The architect chose (a), fix now, and preferred deferring to dropping: "the tracker has read nothing, so it
decides nothing". Built that way. When the 5 s run out with no stream open, the card waits, undecided.
The next stream's first entries settle it after the swap has read them:
- the reply is in them: the card was replaced and is never sent;
- not in them, and they reach back to the card: frozen `not-recorded`, which is then true;
- they don't reach back (a window that starts after it, or no record): it goes unsaid.

Bounded because no card starts with no stream open. The wire is unchanged; the stream passes its window's
`hasEarlier` to the tracker.

Tests:
- seven tracker tests, four of which fail on the old tracker;
- two browser scenarios, both drivers, desktop and phone (the drivers gain `leave()` and `comeBack()`). On
  real Towers with the old tracker built, the "recorded while away" scenario fails at both sizes; with the
  new one, all four pass.

The scratch Tower stays on 9f678de4a until the fixed head is green, then restarts on exactly that head.
To rebuild for the real-Tower suite I ran only `tsc` (not `pnpm build`, whose clean step would delete
`dist` under the running scratch Tower). The dashboard was not rebuilt; Tower serves it from disk, and no
dashboard source changed.

## 2026-12-10 09:45 UTC: SC1.28's scratch Tower restarted on a05e8e32f exactly

a05e8e32f's checks:
- every `gh pr checks 2172` entry passes;
- Windows run 48512055970 passed at the first attempt (codev's unit tests 13,908, none failed);
- the PR body names the run.

The scratch Tower runs `dist` built from a05e8e32f (`tsc` at the head). The dashboard, types and sdk were
built from sources unchanged since a9c7178ec. It restarted clean, with fresh state and HOME:
- **Port 4871**, loopback only;
- Tower pid 10010; its shellper 10202; the replay 10121 (npm), 10157 and 10163 (tsx);
- the workspace is sample-project-VjVuqS, with the same directories as before.

Checked again at 390x844 and 1280x800: same results, R2.6 held. The look closed its pages mid-turn and a
fresh stream got no frozen card. The leave-and-return experiment, repeated: stream A left turn 5 at
paragraph 10; stream B, 12 s after the turn ended, got the recorded reply and no card.

## 2026-12-10 09:55 UTC: the architect's integration review on a05e8e32f: the release step's build

REQUEST_CHANGES, on one point outside the product. The release step ran `pnpm claude-contract-check` with
no build, and the script imports the build, so a fresh checkout died on a missing module. Fixed:
- the step builds first (`pnpm install` at the root, then `pnpm build` in packages/codev);
- the script stops at its first statement with one line naming `pnpm build`.

The catch was `lib/claude-session.mts`: it imports the build statically too, and Node resolves every
static import before the first statement runs. So everything reaching `dist/` now loads after the check,
by `await import()`. Whether the build is as new as its sources is not checked (mtime is not provenance);
a note says to use PR #2187's `dist/build-stamp.json` once that is on main. Tested by copying the script
to a folder with no build: exactly the line, exit 1. The old script died on ERR_MODULE_NOT_FOUND there.

No product change: the scratch Tower stays on a05e8e32f (pids 10010, 10202, 10121), at the architect's word.

10:05 UTC. 8caf7ee77 failed Unit Tests on Spec 2041's launcher scan: any script naming the built Tower
reads as starting one. The check and its test named the entry only to check it exists. Now the helper
that starts the Tower exports `TOWER_ENTRY` and both use it. Adding them to the scan's exceptions would
have been false, because the check does start a Tower. My miss: I ran only my own test file before
pushing. The full unit suite now runs before the next push. Windows run 48519220921 on 8caf7ee77 cancelled.

10:40 UTC. The architect's integration review on 8c95b9d57: APPROVE, no issue. One wording point for the PR
body: "no view code is fetched while the setting is off" overstated it. Only `ConversationView` and what
it alone imports are a lazy chunk. The setting client, the per-tab mode store, the misfit banner and the
switch load eagerly (checked against AgentPane.tsx's and App.tsx's imports). The PR body is corrected.
arch.md made the same claim: corrected in the worktree, uncommitted, so the head stays 8c95b9d57. The PR
stays at its gate until the owner's look (main-199).

## 2026-12-10 14:25 UTC: staging, on the owner's word (main-199: staging)

The scratch Tower on 4871, and only it, is connected to the cloud's staging site by the short-code flow,
under `env -i` with the scratch HOME, CODEV_AGENT_FARM_DIR and SHELLPER_SOCKET_DIR, `--service` set to
staging, `-p 4871`, and stdin from /dev/null, so the command can ask nothing: every question keeps its
refusing default, with no peer switch and no grants. The first code lapsed unapproved and registered
nothing; the owner approved the second at 20:50 UTC, and `afx tower status -p 4871` shows it connected.
Next, on the architect's word: `afx tower disconnect -p 4871`, then stop the scratch Tower. Its row on
staging is removed by the owner or the cloud's architect.

## 2026-12-11 00:05 UTC: merge of main (428a542dd), and PR 2213 (the terminal size holder)

Merged main locally as 8c78e05de. Three conflicts:
- pty-session.ts: my resizeCount counter beside main's repaint-nudge fields.
- Terminal.tsx: my conversationControl prop beside main's clipboard note. PR 2205's removed select hint
  stays removed.
- The terminal fixture: main's #2123/#2149 changes carried into my shared fake-pty-socket.ts.
The schema stays v28 (main is at v27). spir-2178 also has a v28 and renumbers, by the architect's word.
To type-check I rebuilt only types, sdk and core, not codev's dist, which the scratch Tower (still on
staging) runs.

PR 2213 read for the view. On its own it breaks nothing. It sends a window's size only while isSeen()
(page visible, container sized), and my covered terminal keeps its box (blurred, overlaid, inert), so it
would read as seen and take the size on a page alone. The architect accepted the plan for the merge after
2213 lands:
- covered feeds the "not seen" Terminal prop that 2213's builder is adding;
- onlyIfChanged goes;
- R2.6 is carried by the holder rule, and the PR says so.
My step-2 point (typing on a window's socket takes the size) goes on issue 2141. If 2213 lands before I
push, merge it first, so the sizing parts are not pushed twice.

## 2026-12-11 04:50 UTC: the merge's checks, and the build stamp

PR 2213 is still open, so the merge goes out without it. Main moved to fed7c4d15 (two small bug fixes):
merged too, no conflict. On the merge: codev units 15,228, none failed; apps/web units 1,492; stub
Playwright 89 of 89; both type checks clean; no stray spawn-helpers.
- A real failure, hidden at first by a false one: on Node 26 apps/web's suite needs
  `NODE_OPTIONS=--no-experimental-webstorage` (already in lessons-learned; I forgot). With it, seven
  tests of `Terminal.covered.test.tsx` failed: its xterm stand-in lacked the OSC handler main now uses.
- The real-Tower suite did not run here: it runs codev's dist, which stays a05e8e32f's for the scratch
  Tower. `dashboard-e2e.yml` builds the branch itself, so it is dispatched on the pushed head instead.
- `dist/build-stamp.json` came to main with this merge, so the contract check now refuses a build older
  than the checkout, as the architect asked for once the stamp was there.

## 2026-12-11 05:30 UTC: a WebKit retry was a real fault in Tower

338ffe8bc is pushed: every PR check green, Windows 48717120057 passed (14,424), Dashboard E2E 48717123114
passed. But two of its tests passed only on retry. `spec-823-builder-attribution` N=3 is main's known one
(route.fetch). The other was mine: SC1.13 in WebKit, the card not drawn in 5 s.
- The cause found: Tower's 50 ms comment for WebKit was timed from a burst's first frame, so it could land
  right behind a later frame and be held with it. Reproduced with a small server of the same rule, fixed by
  restarting the wait on every frame, in Tower and the stub. Numbers in the review.
- My first repro held nothing, and proved nothing: it had no positive control. The control (no comment at
  all) showed the hold needs two writes almost together, which gave the test that answered it.
- The head changes, so the checks and the Windows run are done again. The scratch Tower keeps a05e8e32f's
  build, so it still has the fault: on an iPhone or Safari a piece of the page may come up to 15 s late.

## 2026-12-11 05:45 UTC: this branch does not wait for PR 2213

The architect, 05:31 UTC: the size holder's builder is stopped at a usage limit, so 2172 goes to the owner
as it stands when its head is ready, with the covered-size logic and `onlyIfChanged` intact. 2213's side
reconciles after, and R2.6's tests here are the guard. If 2213 lands first after all, the earlier plan holds.
Main is merged at e35462b24 (#2201, the shellper census), no conflict.

## 2026-12-11 06:25 UTC: the integration review on de5553fe5, one finding, fixed

de5553fe5 was green throughout (Windows 48722719998: 14,501 tests; Dashboard E2E 48722723217: real Towers
48, page scenarios 132 of 132, none retried). The architect's review of it: REQUEST_CHANGES, one finding,
the record reader's cost on a very long line (quadratic backward, unbounded at the tail).
- Fixed: linear both ways, and one cap of 8 MiB a line; past it the page shows a "too large" item.
- The tests count bytes and reads, not time. They failed on the old reader first.
- The scratch Tower stays up, on a05e8e32f's build, until the owner has ruled.

## 2026-12-11 11:15 UTC: approved by the owner; the PR's head shown running, before the merge

The architect accepted the record-reader fix on 07a269739. The owner approved the PR (decision main-225,
"approve", 10:48 UTC: merge, the view off by default), and the `pr` gate is approved. Main is still
e35462b24, which this branch holds.

Verify, on 9086c06ec (07a269739 and porch's two records):
- Built in a folder of its own from `git archive`, because this worktree's `dist` is the one SC1.28's
  scratch Tower runs. Nothing installed or downloaded.
- The real-Tower suite on that build, in Chromium: 48 passed, 3 skipped, no retries allowed and none
  needed. It left no process behind. SC1.1, off by default and unchanged for the terminals, is in it.
- By hand, the newest code: a real Tower and a record with two replies of 9 MB each, one there before the
  page opened and one written while it watched. At 1280×800 and 390×844 each shows "Too large to show
  here", with the prompts around them in order, after a reload too, and Open terminal opens the terminal.
  My first version of this check timed out: the suite's driver waits for the newest entry's own id, which
  a line Tower does not parse cannot give. The page was right throughout.
- `verify-approval` was not asked for.

After the merge: PR #2213 (the terminal size holder) is fitted onto this by its own builder, which rewrites
the end of the R2.6 real-Tower test: a window takes the size by being used, not by being shown.
