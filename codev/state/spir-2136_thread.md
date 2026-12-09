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
