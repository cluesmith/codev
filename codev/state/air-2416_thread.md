# air-2416 thread

## 2026-12-16 — implement

Issue #2416: when an architect starts work on a person's ask, its report names what exists (the
issue as a link, the builder started on it, or plainly why one of the two has not happened), with
the reason in the prompt. Prompt change only.

Where the passage went:
- `roles/architect.md`, both trees, in Spawning, as a bold-led paragraph after the profile one.
  The twins stay byte-identical.
- `resources/decision-protocol.md`, both trees, 3f "Answer it": a request from the Attention page
  is the other place an architect is told how to write a plain report to the person, so one
  sentence there agrees with the role.
- `codev-skeleton/roles/machine-manager.md` (skeleton only; our instance has none by design, a test
  pins that), in "Workspace work goes to its architect": which architect has it, then the issue
  link and the builder once that architect answers; ask the architect when its answer leaves them
  out.

Checked: no test pins the role files' twins by hash or byte (`update.test.ts` uses mocked hashes;
`templates.test.ts` only pins that `roles/architect.md` is updatable, not user data). The Windows
command-line room for both roles is pinned by `spec-2296-role-size.test.ts`; the passages add a few
hundred characters to each.

Test: `packages/codev/src/__tests__/air-2416-started-report.test.ts` pins the passage in each place,
that both architect twins carry the same paragraph, and that it holds no number and no
"never"/"always".

Architect rules for this run: single test files any time; a whole-suite run (porch's `tests` check
at `porch done`) waits for the architect's "go".

Worktree had no `node_modules`; ran `pnpm install --offline --frozen-lockfile`.

## 2026-12-16 — implement done, PR

Architect read the passage in both roles ("gives the reason and stays light"). Whole-suite slot:
waited for the architect's go, then for the 5-minute load to drop under 30, then `porch done`:
build ✓, full unit suite ✓. Told the architect the slot is free.

PR body quotes the three passages as added. CMAP skipped: about 30 lines of prompt text the
architect already read, and the issue settles what they say; offered to run it if wanted. No page
touched, so no dashboard browser run.

## 2026-12-16 — CMAP at the architect's word

The architect asked for the consultation the protocol names: skipping it was not mine to choose.
Ran both lanes in the background. codex APPROVE (no issues); claude APPROVE with three minor
findings, each checked against the files and fixed: the decision-protocol test now bounds 3f by
`### 3g.`; the Machine Manager paragraph opens "When you report back on work you passed to an
architect" so it cannot read as covering the "Still yours" exception above it; "as a link" now says
"a link the owner/person can open" in the decision protocol and Machine Manager, as the architect
role and the issue do. The four affected test files pass. PR body updated with the new wording and
the verdicts.

## 2026-12-16 — gate approved, merge next

`codev check pr 2421` → CLEAR on 4b335c1 (CI: Tests and CLI Integration Tests green, trial merge
clean); the architect confirmed it and put the PR to the owner. The owner approved the `pr` gate on
the Attention page, relayed by the architect for head 4b335c1; recorded with
`porch approve 2416 pr --a-human-explicitly-approved-this`. Next: porch's final record, then the
merge of exactly the head porch's merge task names, once `codev check pr` is CLEAR on it.

Lesson for next time: run porch's `consult` commands exactly as handed out. Adding `--output`
sent the reviews to scratch, so porch counted "0 of 2 reviewers"; consult's own default writes
them where porch reads them.
