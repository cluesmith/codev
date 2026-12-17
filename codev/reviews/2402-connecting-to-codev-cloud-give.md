# Review: Connecting to Codev Cloud gives the account's coordinator its access, with no question

## Summary

Connecting a Tower to Codev Cloud is now the yes to the account's coordinator. One rule over
what is already stored (`peer/coordinator-access.ts`) decides what the role may do here. It gives
the yes bundle, unstored, until a choice is made at this machine, and after that exactly what is
stored. Every admission path and every display reads that rule. A switch nobody touched reads on.
Connect asks nothing and prints one line. The question, the reminder and `--allow-coordinator` are
gone. Anyone may turn the role off for one machine (`afx peer coordinator deny`, or the Peers
panel's **Turn off for this machine**, which also works through Codev Cloud). Only a person turns
it back on. It shipped in seven plan phases (guards, rule, routes, CLI, panel, e2e, docs) and one
fix in the review, with no migration.

## Spec Compliance

- [x] **Fresh connect, off a terminal.** Exit 0, the one line naming `alpha`; with no other step,
      `alpha`'s message is delivered and its `machine`, `agents` and `decisions` reads answered
      (Phase 4 for connect, Phase 6 for walkthrough path 1, `peer-connect.e2e` "off a terminal").
- [x] **Connected before this version, untouched.** After the upgrade, with no command, delivered
      and answered, both with the switch never touched and with it turned on by a person (Phase 2
      for the rule, Phase 6 for walkthrough path 2). Nothing is written by the reading (database
      checks after connect, upgrade and a role move).
- [x] **A recorded no survives the upgrade.** Refused `no-grant` (Phase 1 for guard G4 on a
      2125-era database rewritten as 4.0.0 left it, Phase 6 for walkthrough path 6 across a
      restart).
- [x] **Messaging turned off survives the upgrade.** Refused `remote-off` (Phase 1 for guard G5,
      Phase 6 for walkthrough path 6 on a 4.0.0 database; a new registration keeps the switch off
      with its time).
- [x] **Deny, restart, `--reauth`, allow.** An agent's deny off a terminal with no flag refuses;
      it still refuses after a restart and after `--reauth`, whose line says turned off; `allow` is
      refused off a terminal without the flag and answers again after a confirmed `y` (Phases 3
      and 4, Phase 6 for walkthrough path 7 and `peer-connect.e2e`).
- [x] **The role moves.** `gamma` is delivered with nothing done on `beta`, `alpha` is refused
      `no-grant`, and a no recorded before the move refuses `gamma` too (Phase 1 for G3, Phase 6
      for walkthrough paths 3 and 7).
- [x] **Never admitted by the default.** An ordinary same-owner Tower and another owner's
      coordinator are refused `no-grant` on mail, discovery, each read and held mail (Phase 1 for
      G1 and G2, with a positive control; Phase 6 for walkthrough path 4).
- [x] **The Peers panel.** Phone width first, then desktop: the sentence and **Turn off for this
      machine**; Cancel changes nothing; Turn off asks once, then shows the off sentence and the
      undo command (Phase 5, 23 of 23 Playwright tests, pictures in
      `codev/reviews/2402-connecting-to-codev-cloud-give/`). The coordinator's next message refused
      after a deny sent through a real tunnel; `Sec-Fetch-Site: cross-site` refused `403
      CROSS_SITE` and a form body `415`, each leaving the role unchanged (Phase 6, walkthrough path
      5). See Deviations: the Playwright harness's accepted Turn off is route-mocked.
- [x] **Narrowing holds.** `--read-decisions` on the default stops that read only, across a
      restart; revoking the rest leaves nothing and records a no; a workspace removed under the
      role's only grant, and a yes followed by a revoke of everything, give nothing, not the
      bundle (Phase 2 for the unit rule tests, Phase 3 for the routes, Phase 6 for walkthrough
      path 8).
- [x] **After an upgrade.** `afx tower status` and the Peers panel show the sentence (Phase 4,
      Phase 5, `peer-connect.e2e` "an upgraded Tower shows the sentence on every surface"). The
      release notes' upgrade part names both changes and both turn-off commands (5cffabdac).
      Nothing goes on the Attention tab. This was checked by reading the diff: no Attention code
      changed. No test asserts it.
- [x] **No question anywhere.** Connect's coordinator part has no terminal dependency at all; no
      command asks about the coordinator except `allow`'s confirmation, which the spec requires.
      The reminder is on no surface, `codev doctor` included. `--allow-coordinator` is an unknown
      option (Phase 4, `air-2108-connect-options`, `peer-connect.e2e`).
- [x] **Wording.** Every role text, template, skill copy and command reference in both trees
      says what is true now. A `git grep` for the old phrases outside specs, plans, reviews,
      projects and state finds nothing. The twins are byte-identical (`cmp`), and the shipped
      hashes are regenerated (Phase 7).
- [x] **Build and suites.** The build and the unit suite passed at every implement phase's
      `porch done`, the last at Phase 7 (build 68 s, unit suite 818 s). The Peers panel's
      Playwright suite passed 23 of 23 on a scratch Tower. The whole tower e2e suite ran once, then
      the one file it showed was fixed and passed alone. The dashboard browser suite
      (`dashboard-e2e.yml`, which also runs the peers config) is dispatched on the gate head and
      named in the PR.

## Deviations from Plan

- **Phase 3 (routes).** The plan named `peer-coordinator.test.ts` for the route tests. That file
  holds none, so they went into a new `spec-2402-routes.test.ts` (40 tests), and the old
  route assertions in `peer-commands.test.ts` were updated where they stood.
- **Phase 4 (CLI).**
  - `ConnectConsentDeps` lost its `io`, so connect cannot ask, not merely does not.
  - `afx peer coordinator deny` keeps `--a-human-explicitly-approved-this`, hidden and ignored.
    A script written from Spec 2125's docs that still passes it turns the role off instead of
    failing on an unknown option. This was my decision.
  - `afx peer log` makes a second GET for the sentence rather than changing the log contract.
- **Phase 5 (panel).**
  - The Peers section is now shown by the Codev Cloud registration alone, no longer "registered
    or the switch is on". An untouched switch now reads on, so the old rule would have shown the
    section on every Tower never connected. The first Playwright run found this (e819e34dc). The
    architect kept it, and the spec's panel part says so (836dfc5df).
  - The Playwright harness's throwaway Tower holds no registration, so an accepted Turn off there
    is Tower's answer route-mocked. Unmocked, the real route refuses `NOT_CONNECTED`, which the
    panel shows in its words. A real accepted no, sent through a real tunnel the way the cloud's
    `/t/` proxy sends it, is walkthrough path 5.
- **Phase 6 (e2e).** Two changes the architect asked for:
  - the sentence's time reads `2026-12-16 18:30 UTC` (`afx peer log` keeps ISO 8601);
  - the panel keeps keyboard focus on the right control (Cancel on asking, Turn off for this
    machine on Cancel or a refusal, and across the 30-second redraw).

  Five older e2e files assumed a fresh switch reads off, or a fixed log line order. They were
  fixed in place: `peer-entry-point`, `two-towers-harness`, `cross-workspace-addressing`,
  `peer-walkthrough` and `peer-surfaces`. The release notes were written in this phase
  (5cffabdac), ahead of Phase 7.
- **Phase 7 (docs).** `README.md`, `docs/faq.md` and `docs/tips.md` still said connect asks the
  question. They were rewritten too, beyond the plan's file list. `shipped-skill-hashes.ts` and
  `shipped-root-doc-hashes.ts` were regenerated.
- **Review.** A fix in place (0cbaeb466). On the Tower holding the role itself,
  `afx peer coordinator deny` and `allow` printed only "This Tower is your account's coordinator.",
  which said nothing of the no or yes just recorded. One helper, `roleChangeSentence`, now answers
  every change to the role with the role as subject: the two commands and the route's
  denied-revoke refusal. Connect's `--deny-coordinator` already did this. A new test was watched
  failing against the old line, then passing.
- **PR consultation, round 1.** A second fix in place (b881f8f4b), from the Claude lane:
  `afx peer log` reads the log, then the coordinator's sentence in a second call. A failure of that
  second call, other than an older Tower's missing route, threw and lost the log already read. It
  is now a warning in the sentence's place, and the log is still shown.

## Consultation Feedback

This project's consultation runs two lanes, Codex and Claude (`.codev/config.json`
`porch.consultation.models`). Gemini is not configured here. ASPIR runs no review per plan phase.

### Specify Phase (Round 1)

#### Codex (COMMENT)
- **Concern**: Which response gains `coordinator` (`PeerTowersResponse` or `PeerPanelResponse`). → **Addressed**: `PeerTowersResponse` gains it, which the panel's extends, so `afx peer list --json` carries it on purpose.
- **Concern**: `access.since` with several stored grants. → **Addressed**: the recorded answer's time, else the latest `updatedAt`, else `null`.
- **Concern**: `access.why: "off"` reads like the switch. → **Addressed**: renamed `denied`, documented as saying nothing of the switch.
- **Concern**: Media-type parameters. → **Addressed**: compared case-insensitively without parameters; `application/json; charset=utf-8` accepted.
- **Concern**: Cut the guard tests against a deliberately wrong rule. → **Rebutted**: the architect asked for exactly this; it shows the guards can fail.

#### Claude (REQUEST_CHANGES)
- **Concern**: A revoke after a deny stored the bundle and recorded `grant`, clearing the no. → **Addressed**: a revoke with a no recorded stores, removes and records nothing, refused `NOT_FOUND` with the denied sentence (test 11).
- **Concern**: The connect table's "first that applies" contradicted what each row needed. → **Addressed**: a real order: self, then Tower cannot say, then the composed sentence with the switch note.
- **Concern**: `Sec-Fetch-Site` through the tunnel was unstated. → **Addressed**: Assumptions say what the stand-in proves and what it cannot; the live service is named as not checked.
- **Concern**: Connect's `--a-human-explicitly-approved-this` left dangling. → **Addressed**: removed with `--allow-coordinator`.
- **Concern**: `gamma` and the other owner's Tower under "two scratch Towers". → **Addressed**: described as stand-in Tower records driven through `forward`.
- **Concern**: `off` collides with the switch; the default-on switch also widens sending; `REMOTE_OFF_NOTE` called existing though reworded. → **Addressed**: all three.
- **Concern (suggested cuts)**: the pre-sign-in check for `--deny-coordinator`, `<time>` in the whys, three not-running clauses. → **Rebutted** for the first two (the check closes a window in which the default applies against a stated no; the architect accepted the words with times), **Addressed** for the third (one sentence with a reason slot).

### Plan Phase (Round 1)

#### Codex (REQUEST_CHANGES)
- **Concern**: Phase 2 removed response fields Phase 3's contract still had. → **Addressed**: Phase 2 kept the shape; Phase 3 changed the contract.
- **Concern**: A runtime cycle between `grants.ts` and `consent.ts`. → **Addressed**: the rule moved to `peer/coordinator-access.ts`, which imports only `store.ts` and the types.
- **Concern**: The Playwright peers harness has no real tunnel. → **Addressed**: Phase 5 tests the panel drawn as through the cloud and says it is not a real tunnel; Phase 6 sends the deny down a real tunnel.
- **Concern**: No proof that nothing is written. → **Addressed**: database-state checks after default admission, a role move, a 4.0.0 database, a fresh connect and the upgrade.

#### Claude (APPROVE)
- **Concern**: The Phase 7 grep would fail on untracked spawn files and the documented `--deny-coordinator`. → **Addressed**: `git grep`, with `--deny-coordinator` left where documented.
- **Concern**: `postRevoke`'s empty-set `404` fired before the bundle was stored. → **Addressed**: chosen from what the role has now, the bundle as if stored.
- **Concern**: Connect's short-circuits for listing outcomes. → **Addressed**: the running Tower is asked for every outcome but `self`.
- **Concern**: Connect recomposes the sentence. → **Addressed**: one pure `coordinatorSentence`, fed from the Tower's `access`, `maySentence` and `remoteMessaging`.
- **Concern**: `afx peer list`: a row or the sentence. → **Addressed**: the row, as the spec says.
- **Concern**: Phases 2 and 3 not separately shippable. → **Addressed**: noted in the plan.
- **Concern**: `spec-2041-machine-scope-readers.test.ts` missing from Phase 2. → **Addressed**: added.
- **Concern**: The JSON and `CROSS_SITE` guard is on the coordinator route only. → **N/A** here: a decision, named in the PR body.

### PR Phase (Round 1)

#### Codex (REQUEST_CHANGES)
- **Concern**: The dashboard browser suite (`dashboard-e2e.yml`) had not been dispatched or passed. → **Addressed**: it was held for the gate head on purpose (the plan and the architect put it after the consultation); dispatched on the head after this round's fixes, linked in the PR body.

#### Claude (APPROVE)
- **Concern**: `afx peer log` failed outright when its second call, for the sentence, failed after the log was read. → **Addressed** (b881f8f4b): a warning in the sentence's place, naming `afx peer coordinator`, and the log still shown; a test watched failing against the old code.
- **Concern**: `coordinator` typed required but documented as absent from an older Tower. → **Rebutted**: the same file's convention (`mayRead`, `asCoordinator`), read defensively by every consumer; changing three alone would leave two conventions.
- **Concern**: A revoke on the default naming only a grant under an older registration turns the default into stored rows, with access unchanged. → **Rebutted**, and pinned by a test: it follows the spec's revoke row word for word, and is an act at this machine.
- **Concern**: `afx peer on` on a fresh Tower says it was already on. → **N/A**: what the spec asks; the docs say an untouched switch reads on.

## Lessons Learned

### What Went Well

- **A rule instead of rows.** One function reads columns that already existed, so connect, the
  upgrade and a role move write nothing, and no migration was needed. The 2125-era row shapes keep
  their meaning without rewriting.
- **Guards first, watched failing.** Three deliberately wrong rules each failed a different set of
  guard tests (3, 2 and 7). The guards then passed unchanged on the real rule.
- **One sentence, composed once.** Tower composes `sentence` from shared words, and the CLI,
  `afx tower status` and the panel print it as given. The architect's change to the time format
  was one function and the tests that pin it.

### Challenges Encountered

- **A flipped default has readers nobody thinks of.** The switch's untouched state reading on
  broke the panel's "shown when the switch is on". It also broke five e2e files written when a
  fresh switch read off. The panel case was found by the first Playwright run, the e2e files by
  the whole tower e2e run.
- **Under a default of yes, every no must stick.** An agent's deny that recorded nothing (fine
  under 2125) would have undone itself. A revoke after a deny would have cleared the no. The spec
  review caught the second.
- **The suite under load.** Runs were taken in the architect's suite slot, with the load under
  30. One element screenshot came out blank under load (the test passed). The suite was rerun
  later with no timing changed.

### What Would Be Done Differently

- Grep every reader of a value whose default flips at spec time, not at test time. The panel's
  visibility rule and the e2e files could have been in the plan.
- Write the "on the Tower holding the role itself" case into each command's tests from the start.
  The route's refusal handled it, but the two CLI commands did not until the review.

### Methodology Improvements

- When a spec flips a default, the plan template could ask for the list of every reader of that
  value, including displays and tests.

## Architecture Updates

- Routed: cold, `codev/resources/arch.md`, Agent Farm Internals, messaging between Towers (Phase
  7):
  - "Consent stays on the machine" became "Connecting is the yes: a rule, not stored rows", which
    covers the rule's four cases, nothing written, a no bound to the registration, narrowing that
    stores the bundle first, and the route's `415`/`CROSS_SITE` checks with deny allowed through
    the tunnel;
  - the switch bullet now says an untouched switch reads on and turning off always records;
  - the surfaces bullet now says the Peers section is shown by the registration alone, with its
    one control;
  - the coordinator section's Location names `peer/coordinator-access.ts`.
- No hot-tier change. The behaviour every agent must know is in the always-on root `CLAUDE.md` and
  `AGENTS.md` (and both templates), rewritten in Phase 7: connecting lets the coordinator in,
  anyone may deny, and allow is a person's. `arch-critical.md` is at its cap, and the rule's detail
  is subsystem reference.

## Lessons Learned Updates

- Routed: cold, Security, `[From 2402]`. Under a default of yes, a no is recorded whoever gives
  it, and nothing that narrows may clear it.
  - Applies when flipping a permission's default from no to yes; does not apply when the default
    stays no.
  - Came from something that went wrong in the spec draft, caught by the Claude spec review.
- Routed: cold, Architecture, `[From 2402]`. To change what a default gives, decide it by a rule
  over what is already stored, not by writing the new default into rows; a narrowing made under
  the default stores the default first.
  - Applies when the default is a set of permissions and earlier explicit choices must keep their
    meaning; does not apply when the default must show up as stored rows.
  - Came from something that went right.
- Routed: cold, Architecture, `[From 2402]`. When a default flips, find every reader that used the
  old value as a sign of something else.
  - Applies to any switch or setting whose default changes.
  - Came from something that went wrong, caught by the panel's first Playwright run.
- Routed: cold, Testing, `[From 2402]`. Write the guard tests for what must never happen first,
  then watch each fail against one deliberately wrong rule at a time, with a positive control.
  - Applies when a change widens who is admitted; does not apply to display-only changes.
  - Came from something that went right.
- Routed: cold, Testing, `[From 2402]`. An e2e test that reads a CLI's output by line number breaks
  when a line is added above, and a test that fails before its queued work is answered leaves that
  work for the next test.
  - Applies to e2e tests over CLI output and shared queues.
  - Came from something that went wrong, caught by the whole tower e2e run.
- No hot-tier change. `lessons-critical.md` is at its cap, and these five are narrower than the
  ten there.

## Flaky Tests

- **`a call in flight when it turns off: its answer is dropped`**, in
  `packages/codev/src/agent-farm/__tests__/spec-2093-quota-setting.test.ts`. It failed in a unit
  suite run during the implement phases, in its `afterEach` cleanup (`rmSync` → `ENOTEMPTY` on its
  temporary folder), unrelated to this change, and passed on the next run. It was left running, not skipped, and the architect was told. Since fixed on `main` by PR #2412 (Bugfix #2407: the in-flight test waits for every reader its asks started), which this branch took in when it merged `main`.

## Follow-up Items

- `afx peer list`, `afx peer grants` and `afx tower status` still say the switch is off with
  their own words ("a human turns it on with: afx peer on"). That is Spec 1967's line, not the
  reworded note this spec names, so it was left alone. One wording for all of them would be a
  small docs-and-CLI change.
- The live Codev Cloud service's forwarding of `Sec-Fetch-Site` through `/t/<slug>/` is not
  checked: no Tower ran against the live service. The JSON check alone still refuses a form that
  another site posts.
- A future `afx peer log` line for each no and yes (the spec's "nice to know"). It would need a
  table. Today the sentence carries the answer's time, and Tower's own log records each change.
