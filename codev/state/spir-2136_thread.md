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
