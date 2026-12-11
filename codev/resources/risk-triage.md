# PR Review Risk Triage Guide

Quick reference for the architect's risk-based PR review process. For the full integration review workflow, see `codev/roles/architect.md` Section 4.

## Risk Assessment

When a builder PR arrives, assess risk before choosing review depth.

### Step 1: Check Size and Scope

```bash
codev check pr <N>
```

Its `size` line (lines added and removed, files changed) and its `to read` line (the files a
person still has to read, once porch state, thread logs and lockfiles are set aside) are the
inputs to Step 2. A blocker it names (a trial-merge conflict, failing or missing checks on the
code, an unpushed head) comes before any review. It reads what you would otherwise type:

```bash
gh pr view <N> --json additions,deletions,changedFiles
gh pr diff <N> --name-only
```

### Step 2: Determine Risk Level

**Precedence: highest factor wins.** If any single factor is high, the overall risk is high.

| Factor | Low | Medium | High |
|--------|-----|--------|------|
| **Lines changed** | < 100 | 100-500 | > 500 |
| **Files touched** | 1-3 | 4-10 | > 10 |
| **Subsystem** | Docs, tests, cosmetic | Features, commands, shared libs | Protocol, state mgmt, security |
| **Cross-cutting** | No shared interfaces | Some shared code | Core interfaces, APIs |

### Step 3: Execute Review

| Risk | Action | Cost |
|------|--------|------|
| **Low** | Read PR, summarize, tell builder to merge | $0 |
| **Medium** | `consult -m claude --type integration --issue <N>` | ~$1-2 |
| **High** | 3-way CMAP (Gemini + Codex + Claude in parallel) | ~$4-5 |

**SPIR and ASPIR PRs: an integration review whatever the tier.** Before a SPIR or ASPIR PR
decision reaches the human, run at least `consult -m codex --type integration --issue <N>` (a
second lane if you wish; a higher tier adds its lanes), check each finding against the code, and
say in the decision what it found. Since #2152 these protocols review the spec and the plan once
each and do not review each plan phase, so this review is part of the shape, not a risk call.
For AIR and BUGFIX it stays the tier's call.

## Subsystem Path Mappings

| Path Pattern | Subsystem | Risk |
|-------------|-----------|------|
| `packages/codev/src/commands/porch/` | Protocol orchestrator | High |
| `packages/codev/src/tower/` | Tower architecture | High |
| `packages/codev/src/state/` | State management | High |
| `codev/protocols/` | Protocol definitions | High |
| `codev-skeleton/protocols/` | Protocol templates | High |
| `packages/codev/src/agent-farm/commands/` | Agent Farm commands | Medium |
| `packages/codev/src/commands/consult/` | Consultation system | Medium |
| `packages/codev/src/lib/` | Shared libraries | Medium |
| `packages/codev/src/commands/` (other) | CLI commands | Medium |
| `codev/roles/` | Role definitions | Medium |
| `codev-skeleton/roles/` | Role templates | Medium |
| `codev/resources/` | Documentation | Low |
| `codev/specs/`, `codev/plans/`, `codev/reviews/` | Project artifacts | Low |
| `packages/codev/tests/` | Tests only | Low |
| `*.md` (not in `protocols/`) | Documentation | Low |

## Typical Mappings by Protocol

- **Low**: Most bugfixes, ASPIR features (plus the fixed integration review above), documentation, UI tweaks, config updates
- **Medium**: SPIR features, new commands, refactors touching 3+ files, new utility modules
- **High**: Protocol changes, porch state machine, Tower architecture, security model changes

**Note:** Protocol type is a heuristic, not the primary signal. An ASPIR PR that changes core state management should still be high-risk. Always check the actual diff.

## Example Workflows

### Low Risk: Bugfix (12 lines, 1 file, tests/)

```bash
$ git diff --stat origin/main...origin/builder/bugfix-120   # what `codev check pr 120` sizes
 packages/codev/tests/unit/foo.test.ts | 12 ++++++------
 1 file changed, 6 insertions(+), 6 deletions(-)

# Low risk — read and approve
gh pr comment 120 --body "## Architect Review

Low-risk test fix. Corrects assertion in foo.test.ts.

---
Architect review"

afx send spir-42 "The human approved the PR. Run: porch approve 42 pr --a-human-explicitly-approved-this, then follow porch next"
```

### Medium Risk: New Feature (180 lines, 3 files, commands/)

```bash
$ git diff --stat origin/main...origin/builder/spir-121   # what `codev check pr 121` sizes
 packages/codev/src/commands/consult/risk.ts | 120 +++++++++++++
 packages/codev/src/cli.ts                    |  15 ++
 packages/codev/tests/unit/risk.test.ts       |  45 +++++
 3 files changed, 180 insertions(+)

# Medium risk — single-model review
consult -m claude --type integration --issue 121
```

### High Risk: Protocol Change (650 lines, 14 files, porch/)

```bash
$ git diff --stat origin/main...origin/builder/spir-122   # what `codev check pr 122` sizes
 packages/codev/src/commands/porch/checks.ts  | 200 ++++++++++++------
 packages/codev/src/commands/porch/next.ts     | 150 ++++++++++----
 packages/codev/src/state/project.ts           |  80 +++++---
 ... 11 more files
 14 files changed, 420 insertions(+), 230 deletions(-)

# High risk — full 3-way CMAP, each as its own background task
consult -m gemini --type integration --issue 122
consult -m codex --type integration --issue 122
consult -m claude --type integration --issue 122
```
