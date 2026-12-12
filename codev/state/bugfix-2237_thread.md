# bugfix-2237 thread — prompt drift, five edits

## Investigate (2026-12-12)

All five old strings reproduced by a repo-wide grep; outside history (specs, plans, reviews,
state threads, versioned fixtures) they sit only where the issue says:

1. `## Quick Start` (4 lines): `codev-skeleton/templates/{CLAUDE,AGENTS}.md` and the
   `codev/templates/` mirrors. Changing a root-doc template means regenerating
   `packages/codev/src/lib/shipped-root-doc-hashes.ts` (`generate-skill-hashes`); the
   `shipped root-doc history` test in `air-1985-update-older-root-docs.test.ts` fails
   otherwise. The `root-doc-templates/` fixtures are tagged releases (v1.1.0, v3.1.5, v3.3.4);
   the current template is not a release, so no new fixture.
2. `(the interim rule; its full form is #2167)`: both roles in both trees, plus the
   assertion in `spec-1229-merge-last-text.test.ts`.
3. `afx send` hot fact: only in `codev/resources/arch-critical.md` (the skeleton's is a
   starter with placeholders, so no mirror). `arch.md` already carries every detail the
   new fact drops, in Core Components › 7. Message Delivery (2b, 2c, 3, 5). One surprise:
   the prescribed pointer says "Agent Farm Internals", but the gate lives under Core
   Components, and Agent Farm Internals says nothing of it. Keeping the issue's text verbatim
   and adding a one-line cross-reference at the top of Agent Farm Internals, so the pointer
   (and the hot map's "inter-agent messaging → Agent Farm Internals" entry) lands somewhere.
4. Integration-review `CRITICAL` line: both trees.
5. Root `CLAUDE.md` / `AGENTS.md` consultation sentence: line 147 of both, twins identical.

Scope: a few dozen lines of prose, one regenerated hash list, two test updates. BUGFIX fits.

## Fix (2026-12-12)

- The five edits went in as the issue words them, in both trees and both twins. The repo-wide
  sweep is clean outside history (the new regression test names the old strings only as what
  it checks is absent).
- arch.md already held every detail the hot fact dropped. Two were only implied, so I made them
  explicit in Message Delivery 2b: both input guards hold as `busy:recent-input`, and #1664
  left the input half untouched. I also added a one-line pointer at the top of Agent Farm
  Internals to Core Components › 7. Message Delivery, so the hot fact's "(Agent Farm
  Internals)" pointer lands on something.
- `generate-skill-hashes` added one hash per root doc and removed none. No new fixture: the
  fixtures are tagged releases, and this template is not one yet.
- Regression test `bugfix-2237-prompt-drift.test.ts`: against the pre-fix files, 15 of 29 checks fail.
  The 14 that pass both ways are the "arch.md still carries X" checks, which is what "moved,
  not lost" should look like. `spec-1229-merge-last-text.test.ts` now asserts the new sentence.
- Full suite: one failure, `bugfix-2021-codex-isolation.test.ts` › "fails the lane on output it
  cannot read" timed out at 5 s under full-suite load. It passes alone (24/24) and passed
  in porch's own test run. It is flaky and unrelated to this change; I left it running.

## PR (2026-12-12)

PR #2240. CMAP iteration 1: codex APPROVE (HIGH, no issues), claude APPROVE (HIGH, nothing blocking).
Claude made three non-blocking notes:
- Sweep scope asymmetric (all of `codev-skeleton/`, only part of `codev/`): taken. The test now
  scans all of `codev/resources`.
- Templates' "File Naming Convention" still names spec, plan and review per feature: left. The
  issue keeps this PR to five edits, and the section describes how the three files are named,
  which is true for SPIR, without saying every feature has all three. Raised with the architect.
- `lessons-learned.md` has a near-twin of the "verify manually" framing: left. That file is our
  own lessons, not a reviewer prompt, and the issue doesn't name it.

## Approved, merging (2026-12-12)

The human approved the `pr` gate at 16:46 UTC on head `2816ec8` (decision main-247, relayed by
the architect). That head is `caf9fcbc8`, which had all 11 CI checks green, plus porch's two
`status.yaml` record commits; on those, push-kind skips the suites. Recorded with
`porch approve`, then merging from porch's merge task.
