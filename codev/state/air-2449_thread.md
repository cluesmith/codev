# air-2449 thread

## 2026-12-18: implement

Issue #2449: three optional additions to the reads between Towers, so a reader can run a plain scheduled
check and wake its agent only when there is something to judge.

- `decisions` read, per item: `firstSeenAt`, from the Attention log's `attention_item.first_seen_at` of the
  open entry (the earliest, if an id is open twice); null when the log has none. Never the item's stamp.
- `decisions` read, per workspace: `ownWords`, from `attention_item_ruling` rows with route `tab` (written
  by the Attention page's ruling route, never a file edit, a question to an agent or an agent's answer).
  The page writes the word on the first line, then the comment after a blank line, or the comment alone,
  and the log keeps `word` (the option the first line names) beside the whole text. So the record already
  tells a word alone from own words: no database step. `words` is what follows the word's line, or the
  whole ruling when no word was named. Lifted rulings count (the item left `## Open`), which is the point.
- Bound: at most 3 per workspace, none older than 7 days. Three, because the list rides on the workspace,
  which every page of it repeats: with an answer at its bounds about 12.6 KB, a worst-case item about
  14.7 KB and a worst-case path and name about 2.7 KB, three fit a 65 536-byte page and four do not (checked:
  `pageRead` throws `ReadUnpageable` at four). A test pages three at their bounds.
- `agents` read, per agent: `stuck: { cause, since }` while Tower lists the agent as stuck, from the same
  judgment as the Attention page's Stuck items, over the terminals Tower holds (`stuckHeldInMemory`, which
  never reconnects a session). Only the four causes Tower has (`screen`, `asks`, `no-input-box`,
  `messages-held`); never `why`, `action` or any screen text. A builder is matched by its role id, which
  the agents report did not carry: `MachineBuilderRow` gains `roleId` (a builder whose session is gone has
  no tab id, but can be stuck with messages held). An architect is matched by name.
- Stopped workspaces are not read (#2156): the decisions read covers running ones only, and the stuck
  judgment is asked for running ones only. A log or stuck read that fails fails the read, never an empty list.
- Small fix in place: a read carries no line feed (an excluded code point), so a multi-line ruling had its
  lines joined with nothing between them ("yesAfter the docs"). `currentRuling` and `words` now carry each
  line break as one space.
- Grant wording, per the architect's ruling today: the shared coordinator sentence ("read this Tower") stays
  as it is (no page change). The widening is said in the `afx peer coordinator allow` confirmation, the
  `--read-decisions` help of grant and revoke, the afx skill (four copies) and the command reference (both
  trees). The issue's mention of connect is superseded by that ruling.
- Dependencies: `pnpm install --offline --frozen-lockfile` in the worktree, from the local store (nothing
  downloaded).
- Tests: new `peer-reads-2449.test.ts`; grant tests in `peer-discovery.test.ts` (`read` alone carries `stuck` and
  none of the owner's words; `read-decisions` carries them; the coordinator by connecting reads them). The first
  whole unit run failed in three files, each from this change: `spec-2296-machine-attention` (its own read
  sources had no `attentionLog`; now an empty log), `peer-routes-wiring` (a whole-workspace match now has
  `ownWords: []`) and `bugfix-2214-no-input-box` (its "Needs a person" slice ran to "Workspaces" and took in the
  new "Stuck" section). All fixed; nothing flaky seen.
- `ownWords` is not nullable after all: a Tower that cannot read its log fails the read, so null was never sent.

## 2026-12-18: PR and review

- PR open; porch's build and whole unit suite passed. Two-Tower e2e on scratch Towers: 23/23 (the new e2e
  test first failed in the whole file because the test before it leaves the workspace stopped; it now
  restores the Tower first, as its neighbours do).
- CMAP: codex APPROVE; claude REQUEST_CHANGES, rightly: `roleId` became a required field of
  `MachineBuilderRow`, and `apps/web`'s fixture (type-checked in CI) and an e2e fixture lacked it. Both
  fixed; `apps/web`, sdk, vscode, streamdeck and the types contracts all type-check.
- Taken from its minor points:
  - "Stuck / none" could not be told from a Tower older than #2449, which sends no `stuck`; the section is now
    shown only when an agent is stuck.
  - `oneLine` now also turns a tab, U+2028 and U+2029 into one space (all excluded code points).
  - The log query is filtered to rulings that carry more than a word and limited to what a read carries (a word
    alone is one line, so the filter matches the page's layout exactly; a test holds that a newer word alone
    does not crowd out an older answer).
  - The read's per-workspace maps are keyed by the report's own path strings, not `workspaceKey`, so two
    workspaces can never share an entry.
  - A comment says why architects match exactly (lowercase by rule) and builders lowercased.
- Not changed: its point that existing `read-decisions` grants widen on upgrade without a new yes. That is
  the architect's ruling (the widening is said where grants are chosen and in the release note); raised again
  at the gate so the owner sees it.

## 2026-12-18: gate approved, last entry before the merge

- The owner approved the PR at the `pr` gate (relayed by the architect), on head a1043d8, whose CI was all
  green. `porch approve` run; porch wrote and pushed its final record. This entry is the only change after it.
- Merge: a merge commit, bound to the head porch's merge task names, once `codev check pr` is CLEAR on it.
