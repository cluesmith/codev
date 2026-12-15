# Review: Attention: a Stuck item for each stuck terminal, with a way into that session

## Summary

A terminal that cannot go on without a person is now an item of its own on the Attention page, in a
Stuck group above every other: which agent, for how long, why, what to do, and **Open**. On the landing
page Open shows that agent's live session in place of the list; on a workspace's own page it shows the
agent's tab. The count the owner asked to replace, "N asking", is gone everywhere with nothing in its
place, and "N stuck" stands beside Waiting and Responding when it is not zero. One function judges whether
a terminal is stuck, for the state word, the notice and the item, and it now sees that a prompt has been
answered, which Claude Code never reports (#1851). Seven phases, one pull request.

## Spec Compliance

- [x] SC1: a recognised dialog is an item within 5 s on the landing page's two tabs and the workspace's
      own (Phases 2, 4, 5; `spec-2294-stuck.test.ts`)
- [x] SC2: no input box and a held message, within 25 s (Phases 1, 2; `spec-2294-stuck.test.ts`)
- [x] SC3: messages held past the reporting time (Phase 2; `stuck-reads.test.ts`)
- [x] SC4: gone within 5 s of the cause ending, 20 s for an ask, and the label on the other tabs within
      20 s (Phases 3, 5; `spec-2294-stuck.test.ts`, `machineReads.test.ts`)
- [x] SC5: the words, and no safe key named for a screen Tower does not know (Phase 1;
      `stuck-words.test.ts`)
- [x] SC6, SC7: one press on Open, a key typed there reaches the agent, and Back finds the list, its
      drafts and its scroll position (Phases 4, 6; `spec-2294-stuck.test.ts`, `StuckSession.test.tsx`)
- [x] SC8: one function for the state word, the notice and the item (Phases 1, 3; `stuck-judgment.test.ts`)
- [x] SC9: "N asking" is gone; "N waiting on you" is unchanged by a stuck terminal (Phase 5;
      `spec-2294-stuck.test.ts`, `overview.test.ts`, `machineTree.test.ts`)
- [x] SC10: each number equals what is listed under it, and zero is not shown (Phases 4, 5;
      `DecisionsPanel.test.tsx`, `DecisionsView.stuck.test.tsx`, `cockpit-provider.test.ts`)
- [x] SC11: a host without the new field or action renders as before (Phases 2, 4;
      `DecisionsView.stuck.test.tsx`, `stuck.type-test.ts`)
- [x] SC12: nothing is written to a decisions file (Phase 2; `stuck-reads.test.ts`, and byte for byte in
      `spec-2294-stuck.test.ts`)
- [x] SC13: an architect at its empty box makes no item (Phase 1; `stuck-judgment.test.ts`)
- [x] SC14: real recorded screens, in both directions, cut at every byte (Phase 3; `box-back.test.ts`,
      `ask-past.test.ts`)
- [x] SC15: one query and no process for one read, however many terminals (Phase 2; `stuck-reads.test.ts`)
- [x] SC16, SC17: the true age, kept through a redraw; no item for a finished builder (Phase 1;
      `stuck-judgment.test.ts`)
- [x] SC18: the browser suite on a scratch Tower, phone width first, with screenshots (Phase 7). Run again in the
      review phase on the head the pull request opened with: 6 of 6, and with the conversation suite beside it 71
      passed, 15 skipped by that suite's own rules, none failed.

## Deviations from Plan

- **Phase 1**: the reads of a workspace and of the machine are in `stuck-terminals.ts`, not `stuck.ts`. They
  need the lists of live agents, and those need the judgment, so one file would import itself in a circle.
  One state word is corrected beside the plan: a builder at a gate whose process has exited, with a dialog
  as its last screen, is "blocked", not "needs input".
- **Phase 2**: none.
- **Phase 3**: #2290's branch is merged into this one, as the plan allowed. The box reading asks for more
  than #2290's does: an empty box counts only when the screen does not end in a dialog's or a panel's
  footer.
- **Phase 4**: the views' own copy of the `stuck.` prefix, made here, was removed again in Phase 7. Nothing
  in the views reads it: the lint is the only reader, and it uses the wire types' one.
- **Phase 5**: none.
- **Phase 6**: on a touch screen the session's terminal does not take the cursor as it opens, because that
  raises the keyboard over the screen the person came to read. A page showing the tabs alone now receives
  the conversation view's setting events, which it had no use for before.
- **Phase 7**: the browser suite has its own agent and pages over the shared Tower driver, which needed no
  change. The stand-in agent did: it now draws an open dialog again after a resize, as Claude Code does, and
  can open a panel with no command echoed above it, as `/rewind` does. The suite's workspaces are made under
  `~/.agent-farm/test-workspaces`, as the landing page's other suites' are, since Tower leaves a workspace in
  a temporary folder off that page.
- **Fixed in place, outside the plan**: a text box that fits its height to its words (`useFitHeight` in the
  shared views) measured itself while hidden and came back with no height, so Back put the list one line away
  from where it was left. A hidden box now keeps the height it had (`fitHeight.test.tsx`).
- **The order of causes**: an agent's own ask now names it before "no input box found". The spec first had them the
  other way round; it was amended in this branch on the architect's decision, so the spec as it merges already says the
  new order. A prompt is what hides the box, so once a message was held the item changed from the agent's words to
  vaguer ones. At a porch gate, and for an ask of kind `other` or with no detail, the missing box still names it. #2310's fix (PR #2317,
  merged into this branch) makes the overlap more common, and the architect left the choice here. If an ask was answered and Tower has not yet seen it, and the
  agent then sits in a panel, the item still names the old ask.
- **The document's `version` moves with the number of held messages.** The plan said `why` and `action` carry no age and
  no count, so the version is steady, and they do. But the version hashes the whole record, and `heldMessages` is in it,
  so a page that polls sees the count change. That is wanted; the plan line did not name it.
- **One rule for an ask over a missing box, after the merge.** #2310's fix and this branch each decided when an agent's
  own ask names it before "no input box found". This branch also counted an ask with no detail (Claude Code's
  permission notification), which says only "needs input"; #2310 did not. Every served state goes through
  `judgeState`, so after the merge #2310's rule was lost for that case, and its test was red in CI on e15a2fc4e. Both
  now use one predicate, `saysWhatItAsks` in `recognised-screen.ts`: the missing box names an ask with no detail, as it
  does one of kind `other`. With nothing else wrong, an ask with no detail is still an item of its own.
- **A third limit, found by the browser tests, and gone before the merge**: a command echoed above its panel (`/config`)
  was read by the delivery gate as typed text, so a builder there had a late item in the wrong words and an architect
  none. The architect's decision was to state it in the spec and the documents and correct the gate in #2310. PR #2317
  did, and is merged into this branch: the spec, `arch.md` and both `agent-farm.md` now name two limits, and the browser
  test's phone run opens the echoed `/config` panel while its desktop run keeps `/rewind`'s, so both are shown caught.

## Consultation Feedback

This repository's `porch.consultation` names two lanes, codex and claude, so no Gemini review ran. Reviews
of each plan phase are off.

### Specify Phase (Round 1)

Both asked for changes. Every required point was taken; the answers, point by point, are in
`codev/projects/2294-attention-a-stuck-item-for-eac/2294-specify-iter1-rebuttals.md`.

#### Codex (REQUEST_CHANGES)

- **Concern**: the first view (conversation or terminal) was left open → **Addressed**: the architect chose
  the terminal.
- **Concern**: what the item says when causes overlap or change → **Addressed**: one `id` throughout; the
  words and the time follow the cause that names it.
- **Concern**: whether held messages alone make a Machine Manager item, where the records sit in the
  machine's answer, what SC4 measures, and the workspace filter → **Addressed**, each in the spec.
- **Concern**: drop the conversation view from the landing page → **Rebutted**: the architect asked for it one
  press away.

#### Claude (REQUEST_CHANGES)

- **Concern**: `since` had no mechanism → **Addressed**: the screen's last output at the first reading, then
  remembered with the session.
- **Concern**: exited terminals, finished builders and a workspace with no decisions file → **Addressed**, each
  with a rule and a test.
- **Concern**: an architect with a draft → **Addressed**: the spec says why it makes no item.

### Plan Phase (Round 1)

#### Codex (APPROVE)

- No concerns raised.

#### Claude (COMMENT)

- **Concern**: two readings at a 15 s pace could leave a number standing 30 s → **Addressed**: 5 s while
  something is stuck.
- **Concern**: the one query was promised for the machine's read only; the overview's number could come from a
  cached build → **Addressed**: the state word needs no query, and the number is judged outside the cache.
- **Concern**: Phase 3 needed #2290's recordings → **Addressed**: checked for before it began.
- **Concern**: what `openSession` is given, and which driver files the browser suite needs → **Addressed**.
- **Concern**: send Phase 3 as a pull request of its own → **Rebutted**: the architect asked for #1851 here.

### Review Phase (Round 1)

Both approved.

#### Codex (APPROVE)

- No concerns raised.

#### Claude (APPROVE, seven observations, none blocking)

- **Concern**: if reading the stuck terminals throws, a ruling or an ask already written answers 500; read them softly
  (an empty list on error) → **Rebutted**: an empty list on error would serve "nothing stuck" in silence, the very
  thing this work removes, and the repository's development principle is to fail loudly, never to fall back. The same
  read answers every page load of the document, so a fault there is seen at once, not only after a write.
- **Concern**: `ConversationStreams.acquire` keeps the first `base` of a feed already held → **Addressed**: a second
  holder asking for the same terminal from another address now throws instead of being handed the first's
  (`streams.test.ts`). Not reachable today.
- **Concern**: the review's "order of causes" deviation reads against the spec as committed → **Addressed**: reworded
  (the spec was amended here, on the architect's decision).
- **Concern**: the plan says the document's `version` is steady, but `heldMessages` moves it → **Addressed**: named
  under Deviations; the movement is wanted.
- **Concern**: the decisions read no longer stops on tabs that show only the Attention label → **N/A**: the spec asks for
  it, and the read's cost is measured (about 10 ms with 40 terminals).
- **Concern**: `judgeState` records a reading of the box, so a caller must hold one `now` per read → **Addressed**: said
  in its comment.
- **Concern**: a count below zero would now be said → **Addressed**: a count is said only above zero, as before
  (`attentionCounts.test.ts`).

## Lessons Learned

### What Went Well

- **The notice's text was captured before its words moved.** 22 snapshots taken from the old code passed on
  the new, so the one thing that must not change was held by a test made before the change.
- **The reading was tested against real recordings cut at every byte.** A half-drawn frame is where an
  item would vanish too early, and no hand-made screen has the right half-frames.
- **Server first.** Every page was drawn from real records, so no field had to be changed for a page.

### Challenges Encountered

- **An agent that reports nothing when its prompt is answered.** The report had to stay as it is and the
  screen had to end it, without trusting one reading. Resolved with two readings at least a second apart,
  none in the five seconds after the report, and one reading against it bringing the ask back.
- **A hidden list forgets where it was scrolled to.** Keeping the list mounted saved its drafts but not its
  position: the browser takes a hidden scroller to the top. The position is remembered and put back, and
  the focus with it.
- **Two branches that change one shipped skill.** #2290 and #2295 each recorded the `afx` skill's hash for
  their own version, so the merged text had none. A whole-suite run found it; the hash was recorded again.
- **Two branches this one is built on.** #2290 (the box reading) and #2295 (the count's words) were both
  open, so each was merged in, and merged again when it moved.

### What Would Be Done Differently

- The unused copy of the `stuck.` prefix in the views came from following the pattern of `request.` without
  asking who would read it. A plan line that adds a constant should name its reader.

### Methodology Improvements

- Building ahead while a porch check waits its turn worked because each phase is one commit. Porch could say
  plainly that a phase's check may run on a head that already holds later phases.

## Architecture Updates

- Routed: cold (`codev/resources/arch.md`): the one judgment of a stuck terminal, its three readers, where
  its records are served and what it remembers ("Stuck terminals", under the agents' served state); the
  limit of #1851 rewritten; the landing page's paragraph brought up to date (the labels' numbers, the
  session in the Attention tab, how often the decisions are read). Nothing for the hot file: a future
  builder needs this only when touching the state word, the notice or the Attention page.

## Lessons Learned Updates

- Routed: cold — Architecture — [From 2294] An agent's report with no matching "it is over" event must be ended by
  evidence, and the evidence must be asked twice (two settled readings at least a second apart, none in the five seconds
  after the report; one reading against it brings the ask back; the report itself is never rewritten).
  - Applies when: a state is served from events and one of its ends has no event; does not apply when: the sender can be
    made to report the end.
  - Came from: something that went wrong (#1851, "needs input" outliving its prompt by hours).
- Routed: cold — UI/UX — [From 2294] Keeping a list mounted behind another view keeps its drafts but not its scroll
  position: read the nearest scrolled ancestor before hiding the list, put the position and the focus back in a layout
  effect when it returns.
  - Applies when: a view replaces a list in place inside a scrolling panel; does not apply when: the list scrolls in a box
    of its own that stays shown.
  - Came from: something found while building it (Phase 6), and checked in the browser suite (Phase 7).
- Routed: cold — Architecture — [From 2294] When a merge brings in a rule your branch also implements, find your copy
  and make the two one; after taking main, run the whole unit suite, not the suites near the conflicts.
  - Applies when: two branches each decide the same precedence or predicate; does not apply when: only one side has it.
  - Came from: something that went wrong (the merge of main with #2310's fix; its own test was red in CI on e15a2fc4e).
- Hot: nothing. No lesson is cross-cutting enough to displace one of `lessons-critical.md`'s ten.

## Flaky Tests

- `packages/codev/src/commands/porch/__tests__/spec-1229-verify-ask.test.ts`, two cases ("Spec 1229 S9b: porch done in
  verify > with an ask, the human's approval finishes the protocol…" and "porch verify --skip > in verify finishes the
  protocol with the reason…"): failed once, in a whole-suite run on this Mac straight after a build, after the merge of
  #2341, which changes nothing in porch. Passed alone three times and in the next whole run (743 files). Left running,
  unchanged; the assertion was not kept, only the failing names.

Two others failed in porch's phase 2 check, in code this branch does not touch, and were corrected in test files only:

- `packages/codev/src/agent-farm/__tests__/bugfix-1871-cloud-identity.test.ts` depended on how soon the system reports a
  change in Tower's config folder; it now fires Tower's config watcher itself (#2313). That change is **main's now**: PR
  #2318 carried it, so it is not in this diff.
- `packages/codev/src/agent-farm/__tests__/bugfix-2193-clean-stop.test.ts` started its clock too late. The correction is
  #2299's, and was byte for byte the one in its PR #2324, which has merged: it is **main's now** too, and not in this
  diff.

**Coverage lost with the first:** it was the only test that checked what Tower does after the system's real file watcher
reports a config change. Until #2313 brings one back, nothing would notice if Tower stopped watching that folder.

## Follow-up Items

- #2296 (a notice on the phone) can read the same records; nothing here sends one.
- A terminal at an open panel with no message waiting makes no item, and neither does a permission prompt
  across a Tower restart. Both are limits the spec keeps on purpose.
