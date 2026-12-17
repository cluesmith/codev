# bugfix-2427 thread

Issue #2427: a message to a Codex agent left unsubmitted on its input line, reported `delivered`,
and every later message held `busy:user-text` behind it.

## Investigate

**Both of the issue's explanations are allowed by the code.**

1. *The Enter never took effect.* A write is `written` once every byte, the Enter included, went
   into the session (`submitMessagePaced`). The only check after it (`watchEchoOnScreen`) passes
   when the frame's first line appears more often in the screen copy (scrollback included) than
   before the write. The header is on the input line as soon as it is typed or pasted, before the
   Enter, so a frame whose Enter did nothing reads `delivered`, `verified: true`. Nothing after the
   Enter looks at the input line.

   One concrete way, from codex's public source (main, about 0.180; 0.177.4 not seen): fast typing
   that is not a bracketed paste counts as a paste, and an Enter within 120 ms of it
   (`PASTE_ENTER_SUPPRESS_WINDOW`) goes in as a newline. Tower writes a short frame (at most 256
   bytes and under 4 lines) as plain text, then the Enter 50 ms later. Unproven for 0.177.4.

2. *Queued, then put back.* In the same source, Enter during a running turn is sent as a pending
   steer; an interrupted turn puts pending messages back on the input line, joined by newlines,
   and submits nothing. The line then starts with the earliest of them, which is the reported
   screen ("not the last of them").

The second agent's history rules out (1) for its stranded message: Tower delivered a later message
to it, and the gate delivers only onto an input line it reads as empty, so the text came back
afterwards. The first agent fits either.

What would tell them apart: each agent's terminal log around the delivery and around the first
`user-text` hold (not mine to read: another workspace's screens); Tower's `[inbox] delivered` line
against the first `user-text` verdict; a real codex 0.177.4 run (two scenarios, about 10 minutes),
which the architect has put to the owner. Nothing launched.

## Decisions (architect, 2026-12-16)

- Ownership: I add an after-Enter check beside the existing echo check. `message-write.ts`'s
  chunking, `echoNeedle`, `countEchoOnScreen` and the body check belong to bugfix-2424. If the real
  codex check confirms the 120 ms rule, the short-frame branch for Codex is mine, after telling
  bugfix-2424 the lines.
- Stranded frame: option A. Tower names it and sends no key; the owner notice goes at once.
  Option D (Tower presses Enter when the line holds only its own frames) is not built.
- The new unverified cause goes in the `--json` reason codes (`afx-json.ts`), the afx skill's
  table in both trees, and every place unverified is put into words. A not-submitted message is
  never sent again (#1584).
- The naming matches only Tower's own header shape plus a message it delivered to that agent,
  never a loose prefix.
- Every frame to Codex is a bracketed paste (`BRACKET_EVERY_FRAME`), accepted once the real run
  showed the 120 ms rule. bugfix-2424 was told the three changed lines before any push, and said
  they fit its version. Order: 2424 goes to its gate first; I take main once after it merges.
- The interrupt path gets the same rule as delivery: after Codex's Ctrl+C the message goes only onto
  an empty box, else it is held and the sender told why. `--force` keeps its one meaning (an app
  with no profile) and changes nothing here.
- A person's typed text may be compared in Tower's memory and go nowhere else. It goes nowhere else
  today; a test now holds that.

## Real Codex (owner's go, 2026-12-16)

codex-cli 0.177.4. Counts in `codev/evidence/2427-codex-strand/README.md`.

- **Confirmed:** the plain short write left the frame on the line 10 of 10 times. As a paste, it
  was submitted 10 of 10, with no person's key.
- An Esc mid-turn and a turn ending as the frame arrived put nothing back (0 of 5 each).
- **Incident.** The first full run was not confined. It had my environment, a PATH with `afx`,
  the approval-bypass flag copied from the #1664 harness, and trial frames that were real
  Tower frames asking for a reply. Codex ran `afx send architect "OK"` ten times under my
  identity, and nothing else. The architect stopped it; all ten reached them. The harness now
  checks its own confinement before every start and refuses otherwise: an allow-listed
  environment, a PATH of node and codex only, no repository above the folder, read-only and
  never-approve, and frames that are not messages. The confined runs ran no command.

## The second field case: unexplained

From code, stand-ins and replays of this check's own 0.177.4 byte captures (not the field agents'
screens, which I never read; no more real Codex):

- no gate verdict lets a write go onto a line holding a frame;
- about 4,000 cut points with a frame in the box all read `user-text`;
- the one clean reading was inside a torn redraw, where the stability and recheck rules forbid a
  write.

The two Codex-side candidates are untested: a pending steer put back at a turn's end, and a rejected
steer restored with its text. The PR says "unexplained" and what the fix does if it recurs.

## Fix and tests

- `confirmSubmitted` after the echo check gives `not-submitted` when the frame does not leave the
  line. `framesLeftOnLine` names a line that starts with a frame Tower delivered to that agent
  `tower-frame`, and flags the stranded row.
- `tower-frame` holds are reported at once, to architects too.
- Stand-ins under a real pty, through the production ports: 6 tests. With the four changed delivery
  files swapped back to their pre-fix versions, all 6 fail. With only the interrupt file swapped
  back, exactly the two "box keeps its text" tests fail.
- Unit tests: 20. Targeted run: 18 files, 561 tests. The 3 failures were assertions of the old
  behaviour and were updated; those files then passed 207 of 207.
- The privacy test is proven to catch a leak: logging the box text on purpose fails it.
- Pictures (phone first) are in `codev/reviews/bugfix-2427/`. Correction found there: the
  tower-frame words began "No person typed it", with nothing for "it" to refer to on the Stuck card
  or in the headless notice. Reworded to stand alone.
- The whole suite waits for the architect's slot (2424, then aspir-2410, then me). `porch done`
  runs it, so it waits too.
- The after-Enter check on agy, which no real run measured: on agy's recorded screens just after a
  submit (`agy-turn-echo`, `agy15-turn-echo`), the box reads empty or holds agy's own hint
  ("Accept-edits mode…"). Neither contains the frame, so the check reads them as submitted. The
  check looks for the frame's own text, not for an empty box, so a hint or a ghost suggestion
  cannot make a submitted message read not-submitted.
- `npm run build` passes on the two commits.
- First whole-suite run (porch done, on the architect's go): 5 failed of 19,073, all from this
  change, none flaky. Three gate assertions compared the whole verdict, which now carries the box
  text; the interrupt route test expected Codex's message written plain; and the skill-hash history
  needed regenerating after the afx skill edit. My targeted list missed the first three: they compare
  whole verdict objects without naming the modules I changed. Fixed all of them; those 4 files passed
  585 of 585.

## PR #2429 and CMAP round 1

- codex: APPROVE, no issues. claude: COMMENT, five points, each checked against the code:
  1. A long frame codex shows as a `[Pasted Content N chars]` placard, if stranded, does not start
     with the header, so later mail stays `user-text`. True: documented as a limit (PR, evidence
     note, `framesLeftOnLine` comment), with a test that pins it. The frame itself is still reported
     not-submitted at its delivery. Not widened to match placards: the architect's rule is Tower's
     header shape plus a delivered message, and a placard is neither.
  2. The interrupt's empty-box rule applies to agy too. True and intended (the code says "any other
     app"); the command reference now says so.
  3. `--raw` control bytes to codex became pasted text, so the documented `--raw "$(printf '\x1b')"`
     Esc no longer pressed Esc. True, a real regression: a short frame holding a control byte now
     keeps the plain write (`holdsKeyBytes`); tested.
  4. The "~1.5 s patience" comment was stale: now about 2.7 s at worst, inside the 10 s request
     timeout. Comment fixed.
  5. History recall (Up arrow) of Tower's last message reads `tower-frame` and flags that row once;
     a header scrolled out of a tall box is missed. Documented.

## Field, 2026-12-17

- A person's one Enter submitted a stranded frame whole: the frame had arrived, and its Enter had not
  taken. That is cause (i). The frames were short, and the line showed their own text, starting with
  the header (not a placard). So it is the short-frame case this fix prevents, not the long one it
  only reports. Two more short messages to another codex agent held `busy:user-text` since: the
  same picture.
- The bugfix-2424 dry-run merge is kept on a local branch, never pushed. One conflict
  (`message-write.ts`), and both changes keep: every codex frame goes through 2424's in-order writer
  as pieces, and the after-Enter check runs after the write's `done`. 53 of 53 tests pass on it.

## Took main (after bugfix-2424 merged)

- Merge `4aacbb4f0`: 145 commits from 10 PRs. 15 files overlap mine; 2 conflicted.
  - `message-write.ts` took the dry run's resolution byte for byte (both sides were identical to it).
  - `shipped-skill-hashes.ts`: main's side in the merge, then a regenerated commit `e97709f40`. The
    generator refuses during a merge (#2339). All 229 hashes from both sides are kept.
  - The other 13 merged on their own, each read: 2424's `await written.done` in the interrupt path,
    Spec 2402's coordinator in the types and SDK, and docs, skills and tests clean.
- On `e97709f40`: tsc clean, the four write-path and #2427 files 53/53. The dashboard browser run
  49999481901 was dispatched once on it. The change touches a page: the held words show on the
  popover and the Stuck card, and the popover e2e test, which that workflow runs, gained a
  `busy:tower-frame` case.

## The after-Enter check on a real Claude Code (the architect's ask before the gate)

- The check runs for every app, and the evidence so far was Codex and stand-ins. No recorded Claude
  screens show a write-Enter-submit sequence, so this needed a live run: a new harness,
  `scripts/bugfix-2427-claude-submit-harness.mts`. Real Claude Code 2.1.351 (haiku) went through
  the production `deliverAgentMail` and `makeDeliveryPorts`, with no Tower, confined: safe mode, no
  tools, an env allow-list without this session's messaging socket, a PATH holding only claude, and
  a new empty folder.
- The first launch stopped at the folder-trust question with no key sent. Its answers are drawn
  unnumbered, with "No, exit" selected first, which my matcher did not expect. The harness now moves
  down once, reads "Yes, I trust this folder" back as selected, and confirms.
- 26 of 26 deliveries with the check said submitted, and Claude took all 36: idle short and long,
  mid-turn (queued) short and long, and a resize at or after the Enter. The sender waits about
  100 ms more than before: 52 to 155 ms short, 95 to 199 ms long.

## Gate and merge

- CI was green on the first run on `b58c33cf1`, and dashboard run 49999481901 was green on
  `e97709f40`; no page code changed in between. The `pr` gate was requested as `6b498796c`.
- The owner approved on 2026-12-17 at 22:25 UTC, relayed by the architect; `porch approve` was
  recorded. The merge is a merge commit, on porch's merge task, once `codev check pr` is CLEAR.
