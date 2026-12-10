# Spec 1280 — retirements register

Every entry here is an assertion or capability this project **removed rather than preserved**.
M5 and M10 both hard-fail on an unlisted removal, so an entry is only valid with the originating
spec named, the behaviour analysis stated, and **architect approval recorded**.

Nothing in this file is self-approved.

---

## R1 — `expectPureAdditionDiff` on the three builder-prompts

**Status: APPROVED by the architect, 2026-08-01. Applied.**

| | |
|---|---|
| **Assertion** | `baked-decisions.test.ts` → *"pure-addition diff: baseline lines are preserved in order"* |
| **Files** | `codev/protocols/{spir,aspir,air}/builder-prompt.md` |
| **Originating spec** | **Spec 746 — Baked Architectural Decisions** |
| **Baselines** | `fixtures/baselines/{spir,aspir,air}-builder-prompt.md.baseline` (113 lines each, **pre-746**) |

### What it protects, exactly

The baseline is the **pre-746** file. `expectPureAdditionDiff` walks the baseline and requires
every line to reappear, **in order**, in the current file. It therefore proves one thing:

> *Spec 746's Baked Decisions paragraph was **added** without destroying any prior content.*

A **pollution check** guards the guard: the baseline must **not** contain `## Baked Decisions`.
That catches the failure mode where someone re-captures the baseline after their own edit,
making the invariant vacuous. It is good design, and it is what stops me taking the easy route
here.

### Why it cannot survive Spec 1280

Spec 1280 **deliberately deletes** prose from these prompts. The invariant "no pre-746 line was
ever removed" is now false by design, and permanently so: it forbids *any* future rewrite of
these files, not just this one. It was built for an additive change and cannot express a
subtractive one.

Re-baselining to the current file does not rescue it — the new baseline would contain
`## Baked Decisions`, and 746's pollution check would (correctly) fail. **Silencing that check to
make the re-baseline pass would gut the anti-vacuity property**, which is the more valuable half
of 746's protection. I am not proposing that.

### Does the protected behaviour survive?

**Partly, and the split matters:**

| 746 protected | Survives? | Evidence |
|---|---|---|
| Baked Decisions **content present** in all three prompts | **YES — unchanged** | `## Baked Decisions` heading, the `do not autonomously` carveout, the contradiction-handling wording, and mirror-parity across `codev/` ↔ skeleton all still assert and **pass** |
| **No prior content deleted** | **NO — deliberately** | This is the project |

So 746's *substance* is intact and still guarded. What is being retired is the **no-deletion**
property, which Spec 1280 exists to violate.

### Correction to this document

An earlier revision of this entry described the replacement guard as *"implemented, inert until
approved"*. **It was not implemented** — it was designed and described. The architect read and
approved this file partly on its contents, so the overstatement is corrected here rather than
quietly fixed. The replacement ships as its own commit, separate from the retirement, per the
approval's third condition.

### Replacement guard (ships separately)

`spec-1280-prompt-deletion-guard.test.ts` — the same machinery, re-anchored:

- **Post-1280 baselines**, captured from the rewritten prompts.
- Pure-addition against those, so **future** silent deletion is still caught — the guard keeps
  working going forward, it just stops asserting a state this project intentionally left.
- Its own anti-vacuity check, inverted for the new era: the post-1280 baseline **must** contain
  `## Baked Decisions`. If a later edit strips 746's content and someone re-baselines to hide
  it, that check fails.

Net effect: 746 keeps its content guarantee and gains a deletion guard that survives rewrites,
instead of one that forbids them.

### Behaviour-re-asserted mapping (approval condition 2)

One row per retired assertion. "Still asserted by" names the *surviving* test that carries the
behaviour, so a future reader can check the claim rather than trust it.

| Retired assertion | Behaviour it carried | Survives? | Still asserted by |
|---|---|---|---|
| `codev SPIR builder-prompt: post-edit file is a pure-addition diff of its baseline` | (a) 746's paragraph present; (b) no pre-746 line ever deleted | (a) **yes** / (b) **no, by design** | (a) `contains the "## Baked Decisions" heading`, `uses the carveout phrasing "do not autonomously"`, contradiction-handling and mirror-parity assertions — all passing unmodified |
| `codev ASPIR builder-prompt: post-edit file is a pure-addition diff of its baseline` | same | same | same, plus `bugfix-619-aspir-prompt.test.ts` (`Follow the ASPIR protocol`, no `protocol.md` reference) |
| `codev AIR builder-prompt: post-edit file is a pure-addition diff of its baseline` | same | same | same |

**Anti-vacuity preserved**: the pollution check (`baseline does NOT contain '## Baked
Decisions'`) is **untouched and still passing**. It is the half of 746's protection that stops a
future builder silently re-baselining away the guarantee, and retiring the pure-addition half
does not weaken it.

**Not retired, explicitly**: the identical `expectPureAdditionDiff` guards over `PHASE_2_FILES`
(drafting prompts) and `PHASE_3_FILES` (reviewer prompts) remain in force. This retirement is
scoped to the three builder-prompt instances only.

### Architect decision

- [x] **APPROVED — 2026-08-01.** Grounds, recorded as given:
  1. The invariant is **construction-time scaffolding that hardened into a change-freeze** — it
     proved 746's paragraph was added non-destructively *at the moment of addition*, but as a
     standing assertion it forbids any future deletion-rewrite of those files forever, which is
     **not a behaviour 746 ever claimed to protect**.
  2. 746's actual protection — the Baked Decisions sections present and substantive, plus the
     anti-vacuity pollution check — **survives in the assertions that still pass unmodified**.
  3. The analysis that re-baselining guts the anti-vacuity half is **verified sound**, so
     retirement-with-trace is strictly more honest than the silent re-baseline a less careful
     builder would have shipped.

---

## R2 — `expectPureAdditionDiff` on the two SPIR/ASPIR `specify.md` drafting prompts

**Status: APPROVED by Waleed (human decision, relayed by the architect), 2026-08-04. Applied.**

This is the retirement **R1 explicitly foresaw**: R1 closed by scoping itself to the three
builder-prompts and stating *"the identical `expectPureAdditionDiff` guards over `PHASE_2_FILES`
(drafting prompts) and `PHASE_3_FILES` (reviewer prompts) remain in force."* Phase 5 is the phase
that rewrites `specify.md`, so its `PHASE_2_FILES` pure-addition guard now hits the same wall.

| | |
|---|---|
| **Assertion** | `baked-decisions.test.ts` → Phase 2 *"pure-addition diff: baseline lines preserved in order"* |
| **Files (2 of 3)** | `codev/protocols/{spir,aspir}/prompts/specify.md` |
| **NOT in scope** | `codev/protocols/air/prompts/implement.md` — Phase 5 does not touch it; its baseline stays in force |
| **Originating spec** | **Spec 746 — Baked Architectural Decisions** |
| **Baselines** | `fixtures/baselines/{spir,aspir}-specify.md.baseline` (**pre-746**) |

### Why it cannot survive Spec 1280 (same shape as R1)

The baseline is the **pre-746** `specify.md`, carrying the whole verbose "Process" walkthrough
(the numbered steps, "Check for Existing Spec (ALWAYS DO THIS FIRST)", etc.). Phase 5's P1/P2
rewrite **deletes that prose by design**, converting step-by-step procedure into a
"What must be true when you finish" contract. So "no pre-746 line was ever removed" is now false
by design, and permanently — it forbids any future rewrite of `specify.md`, exactly the
change-freeze failure mode R1 named. Re-baselining is rejected for R1's reason: the new baseline
would contain `Baked Decisions`, and 746's pollution check (`spir-specify.md.baseline` must NOT
contain `Baked Decisions`) would correctly fail; silencing it would gut the anti-vacuity half.

### Does the protected behaviour survive?

**Yes — the Baked Decisions substance is intact and still guarded.** The wording was restored to
the canonical carveout form in this same phase, so every *behaviour* assertion passes unmodified:

| 746 protected | Survives? | Evidence (all passing) |
|---|---|---|
| Baked Decisions **content present** in specify.md | **YES** | grep: `Baked Decisions`, `do not autonomously`, `contradict`+`pause`+`flag`, `afx send` — all pass on both trees |
| clause **byte-identical across codev/ ↔ skeleton** | **YES** | Phase 2 mirror-parity assertions pass |
| baseline **anti-vacuity** (pollution check) | **YES — untouched** | `spir-specify.md.baseline does NOT contain "Baked Decisions"` still passes |
| **no prior content deleted** | **NO — by design** | this is the phase |

### Replacement guard (ships on approval, separate commit — mirrors R1)

Extend the existing `spec-1280-prompt-deletion-guard.test.ts` (R1's replacement) to cover the two
post-1280 `specify.md` files:

- **Post-1280 baselines** captured from the rewritten `specify.md` prompts.
- Pure-addition against those, so **future** silent deletion of the Baked Decisions content is
  still caught going forward.
- Inverted anti-vacuity: the post-1280 baseline **must** contain `Baked Decisions`; a later edit
  that strips 746's content and re-baselines to hide it fails the guard.

Net effect identical to R1: 746 keeps its content guarantee and gains a deletion guard that
survives rewrites, instead of one that forbids them.

### Behaviour-re-asserted mapping

| Retired assertion | Behaviour it carried | Survives? | Still asserted by |
|---|---|---|---|
| `codev SPIR specify.md: post-edit file is a pure-addition diff of its baseline` | (a) 746's clause present; (b) no pre-746 line deleted | (a) **yes** / (b) **no, by design** | (a) Phase 2 grep (`Baked Decisions`, `do not autonomously`, `contradict`+`pause`+`flag`, `afx send`) + mirror-parity — all passing |
| `codev ASPIR specify.md: post-edit file is a pure-addition diff of its baseline` | same | same | same |

**Anti-vacuity preserved**: the pollution check is untouched and passing. **Still in force,
explicitly**: the `PHASE_2_FILES` pure-addition guard over `air/implement.md`, and all
`PHASE_3_FILES` reviewer-prompt guards. This proposal is scoped to the two specify.md instances
Phase 5 actually rewrote.

### Architect decision

- [x] **APPROVED — Waleed, 2026-08-04** (human call, relayed by the architect; retirement decisions
  on 1280 get a human decision even when they mirror an approved precedent). Grounds: R2 is the
  retirement R1 explicitly foresaw and scoped out ("`PHASE_2_FILES` guards remain in force"), and
  its analysis mirrors R1's approved grounds — construction-time additive scaffolding that hardened
  into a change-freeze, with 746's substance surviving in the grep / mirror-parity / pollution
  assertions that still pass, and the anti-vacuity half preserved. Applied in two commits (retirement,
  then replacement guard), mirroring R1's split.

---

## R3 — `expectPureAdditionDiff` on `air/implement.md` (the third and last PHASE_2 file)

**Status: APPROVED by Waleed (human decision, relayed by the architect), 2026-08-06. Applied. The
same decision PRE-APPROVED THE CLASS for the remaining PHASE_3 retirements (phases 7–9) — see the
"Class pre-approval" box below.**

The third instance of the pattern R1 foresaw and scoped out. R1 retired the PHASE_1 builder-prompts
and left PHASE_2 in force; R2 retired two of PHASE_2's three files (spir/aspir specify.md); R3 is the
remaining one. **After R3 there are no PHASE_2 pure-addition guards left** — PHASE_3 (reviewer /
consult-type prompts) is Phases 7–9 and stays in force until those phases touch it.

| | |
|---|---|
| **Assertion** | `baked-decisions.test.ts` → Phase 2 *"pure-addition diff: baseline lines preserved in order"* |
| **File (the last of 3)** | `codev/protocols/air/prompts/implement.md` |
| **Originating spec** | **Spec 746 — Baked Architectural Decisions** |
| **Baseline** | `fixtures/baselines/air-implement.md.baseline` (**pre-746**) |

### Why it cannot survive Spec 1280 (same shape as R1/R2)

The baseline is the **pre-746** `air/implement.md` with the full numbered "Process" walkthrough.
Phase 6 rewrites it to a "What must be true when you finish" contract (P1), deleting that prose, so
"no pre-746 line was ever removed" is false by design. Even the P4 git-add cleanup alone would trip
it — any deletion does. Re-baselining is rejected for R1/R2's reason: the new baseline would contain
`Baked Decisions`, which 746's pollution check (`air-implement.md.baseline` must NOT contain it)
correctly forbids; silencing that would gut the anti-vacuity half.

### Does the protected behaviour survive?

**Yes.** The Baked Decisions clause is kept in the rewrite with the canonical literals, so every
behaviour assertion passes unmodified:

| 746 protected | Survives? | Evidence (passing) |
|---|---|---|
| Baked Decisions **content present** in air/implement.md | **YES** | Phase 2 grep: `Baked Decisions`, `do not autonomously`, `contradict`+`pause`+`flag`, `afx send` |
| clause **byte-identical across codev/ ↔ skeleton** | **YES** | Phase 2 mirror-parity for air implement.md |
| baseline **anti-vacuity** (pollution check) | **YES — untouched** | `air-implement`-relevant pollution guard still passes |
| **no prior content deleted** | **NO — by design** | this is the phase |

### Replacement guard (ships on approval, separate commit — mirrors R1/R2)

Extend `spec-1280-prompt-deletion-guard.test.ts` with a post-1280 baseline for `air/implement.md`,
pure-addition against it, inverted anti-vacuity (the baseline **must** contain `Baked Decisions`).

### Behaviour-re-asserted mapping

| Retired assertion | Behaviour it carried | Survives? | Still asserted by |
|---|---|---|---|
| `codev AIR implement.md: post-edit file is a pure-addition diff of its baseline` | (a) 746's clause present; (b) no pre-746 line deleted | (a) **yes** / (b) **no, by design** | (a) Phase 2 grep (`Baked Decisions`, `do not autonomously`, `contradict`+`pause`+`flag`, `afx send`) + mirror-parity — passing |

**Still in force, explicitly**: all `PHASE_3_FILES` reviewer/consult-type pure-addition guards
(untouched until Phases 7–9 rewrite them).

### A process question for the human, raised not assumed

R3 is the third identical retirement (R1→R2→R3), and Phases 7–9 will produce the same for each
PHASE_3 consult-type file rewritten. Rather than one approval per file, you may prefer to **pre-approve
the class** — "any Spec 1280 rewrite that deletes pre-746 prose from a Spec 746 baked-decisions file
is an approved retirement, provided (a) the behaviour grep + mirror-parity still pass and (b) a
post-1280 replacement guard with inverted anti-vacuity ships in the same PR." That would let the
remaining phases proceed without a per-file gate while keeping the same evidentiary bar. Entirely your
call — I am not assuming it; R3 is written up in full either way.

### Architect / human decision

- [x] **APPROVED — Waleed, 2026-08-06** (human call, relayed by the architect). Grounds mirror R1/R2:
  the retirement R1 foresaw and scoped out, behaviour surviving in the grep / mirror-parity / pollution
  assertions that still pass, anti-vacuity preserved. Applied in two commits (retirement, then
  replacement guard), mirroring R1/R2's split.

---

## Class pre-approval — foreseen PHASE_3 retirements (phases 7–9)

**Granted by Waleed 2026-08-06, alongside R3.** R1→R2→R3 retired every `PHASE_2` baked-decisions
pure-addition guard. The `PHASE_3` reviewer / consult-type files carry the identical guard and will
trip it identically when phases 7–9 rewrite them. Rather than a per-file blocking gate, this class is
**pre-approved** — subject to three invariants that are now **conditions, not conventions**:

1. **Behaviour survives with canonical wording.** The Baked Decisions grep for that file
   (`Baked Decisions`, `do not autonomously`, contradiction handling, `afx send`, plus the
   consult-type `COMMENT`/`REQUEST_CHANGES` distinction) stays green after the rewrite.
2. **Replacement guard ships in the mirrored separate commit.** A post-1280 baseline + inverted
   anti-vacuity added to `spec-1280-prompt-deletion-guard.test.ts`, in its own commit, exactly as
   R1/R2/R3 did.
3. **Full audit trail.** Each class-approved retirement still gets its own numbered writeup in this
   register **and** appears in its phase manifest. The audit trail stays complete; only the per-item
   blocking wait is removed.

**Enforcement**: the architect still verifies each at M11. **A violation of any invariant voids the
class approval for that item** — it reverts to needing an explicit per-item decision. This box is the
authority the phases 7–9 retirements cite; each still records its own numbered entry here.

---

## R4 — `expectPureAdditionDiff` on spir `spec-review.md` + `plan-review.md` (first PHASE_3 files)

**Status: CLASS PRE-APPROVED (see box above), Phase 7, 2026-08-06. Applied.** The first two
`PHASE_3` files. The other four (aspir spec/plan-review, air impl/pr-review) stay in force until
Phases 8–9 rewrite them.

| | |
|---|---|
| **Assertion** | `baked-decisions.test.ts` → Phase 3 *"pure-addition diff: baseline lines preserved in order"* |
| **Files (2 of 6)** | `codev/protocols/spir/consult-types/{spec-review,plan-review}.md` |
| **Originating spec** | **Spec 746 — Baked Architectural Decisions** |
| **Baselines** | `fixtures/baselines/spir-{spec,plan}-review.md.baseline` (**pre-746**) |

### Class-invariant compliance (the three conditions)

1. **Behaviour grep green.** Both files keep a `## Baked Decisions` section with `do not autonomously`,
   the `COMMENT` vs `REQUEST_CHANGES` distinction, and contradiction→`clarify` handling — the Phase 3
   grep + mirror-parity assertions pass unmodified.
2. **Replacement guard in a mirrored commit.** Post-1280 baselines for both files + inverted
   anti-vacuity added to `spec-1280-prompt-deletion-guard.test.ts`, in its own commit.
3. **Audit trail.** This entry + the phase-7 manifest row.

### Why it cannot survive Spec 1280 (same shape as R1–R3)

Phase 7's P1/P2 rewrite deletes the pre-746 rubric prose, so "no pre-746 line was ever removed" is
false by design. Re-baselining is rejected for the same reason: the new baseline would contain
`Baked Decisions`, which 746's pollution check forbids.

### Behaviour-re-asserted mapping

| Retired assertion | Behaviour | Survives? | Still asserted by |
|---|---|---|---|
| `codev SPIR spec-review: post-edit file is a pure-addition diff of its baseline` | (a) 746 clause present; (b) no pre-746 line deleted | (a) **yes** / (b) **no, by design** | (a) Phase 3 grep (`Baked Decisions`, `do not autonomously`, `COMMENT`+`REQUEST_CHANGES`, `contradict`+`clarify`) + mirror-parity — passing |
| `codev SPIR plan-review: post-edit file is a pure-addition diff of its baseline` | same | same | same |

**Still in force**: aspir spec/plan-review + air impl/pr-review PHASE_3 pure-addition guards.

---

## R5 — the repo-wide manifest-COMPLETENESS scan (T16)

**Status: APPROVED by Waleed (human ruling, relayed by the architect), 2026-08-06. Applied — its own
commit.** Distinct in kind from R1–R4: this retires **one of Spec 1280's own guards**, not a Spec 746
assertion.

| | |
|---|---|
| **Assertion** | `spec-1280-phase-manifest.test.ts` → *"every prompt-bearing file THIS PROJECT changed appears in some manifest"* |
| **Originating spec** | **Spec 1280** (this project, M11) |

### What it protected

That no prompt-bearing file 1280 changed could be rewritten without appearing in a per-phase manifest,
so the architect's M11 inspection could never miss a changed file. It scanned `origin/main..HEAD` +
`git status` for prompt-bearing paths and diffed them against the manifest rows.

### Why it is retired

It lived in the **shared** test suite, so it ran on every PR in the repo, not just 1280's. Even after
being scoped by `[Spec 1280]` commit provenance, its uncommitted-file check still evaluated on other
branches and **caught Mohid's #1330**, which had to strip its `CLAUDE.md`/`AGENTS.md` edits to pass CI.
A guard that taxes concurrent work it does not govern costs more than the mechanical enforcement is
worth. (This is the *second* cross-project misfire of this same guard — Spec 1307 was the first — which
is the signal that the mechanism, not just its predicate, was wrong.)

### What survives

- **The manifests themselves** — every phase still ships a complete `phase-N-*.md` with all four fields.
- **The M11 inspection contract** — the architect still inspects the old-vs-new diff of every changed
  file against its manifest row. The completeness guarantee is now the builder's diligence + human
  inspection, exactly as before the CI check existed.
- **The manifest FORMAT checks** — the four-required-fields and ≤12-per-batch tests remain in
  `spec-1280-phase-manifest.test.ts`. They read only this project's manifest directory, so they validate
  1280's manifests without diffing the repo or taxing any other PR.

Only the CI tripwire is gone.

---

## R6 — `expectPureAdditionDiff` on the last four PHASE_3 files (aspir spec/plan-review, air impl/pr-review)

**Status: CLASS PRE-APPROVED (see the "Class pre-approval" box), Phase 8, 2026-08-06. Applied.** The
final four `PHASE_3` baked-decisions files. **After R6, every PHASE_2 and PHASE_3 pure-addition guard
in Spec 746 is retired** (PHASE_1 under R1, PHASE_2 under R2+R3, PHASE_3 under R4+R6).

| | |
|---|---|
| **Assertion** | `baked-decisions.test.ts` → Phase 3 *"pure-addition diff: baseline lines preserved in order"* |
| **Files (4)** | `codev/protocols/aspir/consult-types/{spec-review,plan-review}.md`, `codev/protocols/air/consult-types/{impl-review,pr-review}.md` |
| **Originating spec** | **Spec 746 — Baked Architectural Decisions** |
| **Baselines** | `fixtures/baselines/{aspir-spec-review,aspir-plan-review,air-impl-review,air-pr-review}.md.baseline` (**pre-746**) |

### Class-invariant compliance

1. **Behaviour grep green.** All four keep a `## Baked Decisions` section with `do not autonomously`,
   the `COMMENT`/`REQUEST_CHANGES` distinction, and contradiction→`clarify` handling — Phase 3 grep +
   mirror-parity pass unmodified.
2. **Replacement guard in a mirrored commit.** Post-1280 baselines for all four + inverted anti-vacuity
   in `spec-1280-prompt-deletion-guard.test.ts`.
3. **Audit trail.** This entry + the phase-8 manifest row.

### Why it cannot survive Spec 1280

Phase 8's P1/P2 rewrite deletes the pre-746 rubric prose (aspir mirrors the spir rewrite; air is
rewritten in place), so "no pre-746 line was ever removed" is false by design. Re-baselining is
rejected for R1–R4's reason (the new baseline would contain `Baked Decisions`, which the pollution
check forbids).

### Behaviour-re-asserted mapping

| Retired assertion | Survives? | Still asserted by |
|---|---|---|
| `codev ASPIR spec-review: … pure-addition diff` | (a) yes / (b) no, by design | Phase 3 grep + mirror-parity for aspir spec-review — passing |
| `codev ASPIR plan-review: … pure-addition diff` | same | aspir plan-review grep + mirror-parity |
| `codev AIR impl-review: … pure-addition diff` | same | air impl-review grep + mirror-parity |
| `codev AIR pr-review: … pure-addition diff` | same | air pr-review grep + mirror-parity |

**Loop kept, not deleted**: with all six PHASE_3 files retired, the pure-addition `describe` keeps a
documenting test so it re-activates for any future PHASE_3 file and does not error as an empty suite.

---

## R7 — re-baseline the Spec 1280 deletion guard for Bugfix #1902's prompt sweep

**Status: APPROVED by the architect (main), 2026-11-16, for issue #1902 — option (a): re-baseline,
keep the guard. Applied.** The architect checked the claims against porch source before approving:
consult commands are emitted as a builder task (`next.ts`), the SPIR review phase enforces
`pr_exists`, and no signal name (including `AWAITING_INPUT`) is parsed anywhere. The owner still
sees the change at the `pr` gate.

The 300-line guideline and the fix-in-place rule behind the C3 rows below come from the owner's
rulings of 2026-11-15, recorded in issue #1902.

| | |
|---|---|
| **Assertion** | `spec-1280-prompt-deletion-guard.test.ts` → *"no baseline line has been deleted"* (kept, not retired) |
| **Files (10)** | `codev/protocols/{spir,aspir,air}/builder-prompt.md`, `codev/protocols/{spir,aspir}/prompts/specify.md`, `codev/protocols/air/prompts/implement.md`, `codev/protocols/air/consult-types/{impl-review,pr-review}.md`, `codev/protocols/aspir/consult-types/{spec-review,plan-review}.md` |
| **Originating issue** | **#1902 — prompt sweep: commands that fail as written, contradictions, owner rulings** |
| **Baselines** | `fixtures/spec-1280-baselines/*.md.baseline` for the ten files, re-captured from the swept prompts |

### What was removed, and the #1902 item that required it

| File | Lines removed | #1902 item |
|---|---|---|
| spir, aspir builder-prompt | "By default, the PR is opened during/after the final implement phase…" (2) | D: `builder-prompt.md:67` vs `review.md:42` on when the PR opens — now the Review phase, which its `pr_exists` check requires |
| air builder-prompt | Baked Decisions "in your spec, plan, or implementation … inside the spec/plan/review" (3); "(<300 LOC)", ">300 LOC" (3); "Recommend escalating to ASPIR" (1) | D: AIR Baked Decisions names artifacts AIR lacks; escalation target ("SPIR or ASPIR"); C3: 300 lines is a guideline |
| spir, aspir specify.md | `## Signals` block with `<signal type=AWAITING_INPUT>` / `<signal>SPEC_DRAFTED</signal>` (13); "Porch runs the 3-way consultation itself … do not run `consult`" (1); aspir only: the "user feedback" / "final approved" commit lines (2) | D: dead signal machinery; porch emits consult commands for the builder to run; ASPIR has no human spec gate |
| air implement.md | `## Signals` block (`PHASE_COMPLETE`, `TOO_COMPLEX`, `BLOCKED`) (12); "signal `TOO_COMPLEX`" scope bullet (1); "implemented exactly what it describes" bullet reworded for fix-in-place (1) | D: dead signal machinery; C3: fix in place |
| air impl-review, pr-review | "under ~300 LOC" scope bullet (1 each) | C3: 300 lines is a guideline; small adjacent fixes named in the PR body are in scope |
| aspir plan-review, spec-review | "the spec is already approved" / "before it goes to human approval" (4) | D: ASPIR's copied prompts keep human-gate wording |

### Class-invariant compliance

1. **Behaviour grep green.** All ten keep `Baked Decisions` and `do not autonomously`; the
   guard's anti-vacuity checks pass against the new baselines, and mirror parity holds.
2. **Guard kept, not retired.** Only the baselines move; future silent deletion is still caught.
3. **Audit trail.** This entry, `bugfix-1902-prompt-sweep.test.ts` (which asserts the removed
   constructs stay gone), and the bugfix-1902 thread.

## R8 — re-baseline four guarded prompts for the owner's "report, don't skip" flaky-test ruling

**Status: DIRECTED by the owner (decision main-13, 2026-11-16, "report"), relayed by the architect
(main) to the bugfix-1902 builder as an instruction to change the wording everywhere it appears,
both trees. Applied in PR #1905.** Builders no longer skip a flaky pre-existing test: they leave it
running, name it under Flaky Tests, and tell the architect.

| | |
|---|---|
| **Assertion** | `spec-1280-prompt-deletion-guard.test.ts` → *"no baseline line has been deleted"* (kept, not retired) |
| **Files (4)** | `codev/protocols/air/consult-types/pr-review.md`, `codev/protocols/pir/prompts/{implement,review}.md`, `codev/protocols/pir/consult-types/pr-review.md` |
| **Originating issue** | #1902 (fold-in requested at the `pr` gate) |
| **Baselines** | the four `fixtures/spec-1280-baselines/*.md.baseline` files, re-captured |

### What was removed

One line per file, each replaced in place by its "left running, not skipped" counterpart:
the air and pir pr-review "skipped/flaky tests are accounted for / documented" checklist item;
pir implement.md's "skip it with annotation"; pir review.md's "tests you skipped due to
pre-existing flakiness".

### Class-invariant compliance

1. **Behaviour grep green.** Every anti-vacuity string (Baked Decisions, `do not autonomously`,
   the pr-gate approve line, the forge concept tokens) is still present in the new baselines.
2. **Guard kept, not retired.** Only the baselines move.
3. **Audit trail.** This entry and `bugfix-1902-prompt-sweep.test.ts`, which asserts no
   agent-facing file (PIR included) tells a builder to skip a flaky test.

## R9 — re-baseline spir/aspir spec-review.md for Bugfix #1910 (framework path named by location)

**Status: APPROVED by the owner, 2026-11-23, for issue #1910 (relayed by the architect, main). Applied
in PR #1949.**

| | |
|---|---|
| **Assertion** | `spec-1280-prompt-deletion-guard.test.ts` → *"no baseline line has been deleted"* (kept, not retired) |
| **Files (2)** | `codev/protocols/{spir,aspir}/consult-types/spec-review.md` |
| **Originating issue** | #1910 (Spec 1658 finding M14) |
| **Baselines** | `fixtures/spec-1280-baselines/{spir,aspir}-spec-review.md.baseline`, re-captured |

### What was removed

One line per file, the Structure bullet, replaced in place. "the spec follows the delivered
template (`protocols/spir/templates/spec.md`), which the specify prompt inlines" now reads "the
spec follows the SPIR spec template that the specify prompt inlines". In an adopter workspace that
path exists only inside the installed package, so a reviewer that read it literally searched the
disk for it.

### Class-invariant compliance

1. **Behaviour grep green.** Both keep `Baked Decisions` and `do not autonomously`; mirror parity
   holds.
2. **Guard kept, not retired.** Only the baselines move.
3. **Audit trail.** This entry and `bugfix-1910-framework-paths.test.ts`.

## R10 — re-baseline air/pir pr-review.md for Bugfix #2072 (rebase and commit-rename requests)

**Status: APPROVED by the owner, 2026-12-04, at PR #2080's `pr` gate (decision main-118, relayed
by the architect, main). Applied in PR #2080.** Issue
#2072 asks for the AIR change by name ("the AIR equivalents"); the PIR line carries the same
demand and is fixed in place, named in the PR body.

| | |
|---|---|
| **Assertion** | `spec-1280-prompt-deletion-guard.test.ts` → *"no baseline line has been deleted"* (kept, not retired) |
| **Files (2)** | `codev/protocols/{air,pir}/consult-types/pr-review.md` |
| **Originating issue** | #2072 — BUGFIX review asking for commit renames |
| **Baselines** | `fixtures/spec-1280-baselines/{air,pir}-pr-review.md.baseline`, re-captured |

### What was removed

One line per file, replaced in place. AIR's PR Quality bullet "the branch is up to date with its
base" and PIR's Branch Hygiene bullet "the branch is up to date with the default branch" now read
"the PR merges cleanly into" its base. A base moves whenever anything else merges, so reviewers
following the old line asked for rebases that are not faults. Each file also gains a Scope
paragraph putting commit renames, squashes, reorders, clean-merging rebases and porch's
`chore(porch): …` commits out of scope (a real merge conflict stays in scope).

### Class-invariant compliance

1. **Behaviour grep green.** Both keep `Baked Decisions` and `do not autonomously`; mirror parity
   holds.
2. **Guard kept, not retired.** Only the baselines move.
3. **Audit trail.** This entry and `bugfix-2072-framework-faults.test.ts`.

## R11 — re-baseline spir/aspir builder-prompt.md and pir review.md for Spec 1229 (merge last)

**Status: required by Spec 1229's approved plan (Phase 11, plan-approval 2026-12-10), which names
each removal below. The owner sees them at the `pr` gate.**

| | |
|---|---|
| **Assertion** | `spec-1280-prompt-deletion-guard.test.ts` → *"no baseline line has been deleted"* (kept, not retired) |
| **Files (3)** | `codev/protocols/{spir,aspir}/builder-prompt.md`, `codev/protocols/pir/prompts/review.md` |
| **Originating issue** | #1229 — porch terminal state never reaches main |
| **Baselines** | `fixtures/spec-1280-baselines/{spir,aspir}-builder-prompt.md.baseline` and `pir-review.md.baseline`, re-captured |

### What was removed

- **SPIR/ASPIR builder-prompt.** The `porch done <id> --merged <N>` record line, and the "Verify
  Phase" steps that began after the merge ("After the final PR merges the project enters
  verify", pull the integration branch, the architect approves `verify-approval`). Porch now
  writes the final record before the merge and `--merged` writes nothing (contract 7); verify
  comes before the merge and the human's `verify-approval` is asked only on request
  (contract 6). The section now says that.
- **PIR review.md.** Step 9's `{{pr_merge_command}}` + `porch done --merged` block, its
  "record the merge" paragraphs and the "Don't skip porch's merge record" bullet. The merge now
  comes from porch's merge task, which names the head and binds it in the `pr-merge` command;
  an unbound copy of that command in the prompt would let a merge take another head. The guard's
  anti-vacuity string for review.md moves from `{{pr_merge_command}}` to `merge task`.

### Class-invariant compliance

1. **Behaviour grep green.** The builder-prompts keep `## Baked Decisions` and `do not
   autonomously`; PIR review.md keeps its `porch approve … pr` rule and `{{pr_create_command}}`;
   mirror parity holds.
2. **Guard kept, not retired.** Only the baselines move.
3. **Audit trail.** This entry and `spec-1229-merge-last-text.test.ts`.
