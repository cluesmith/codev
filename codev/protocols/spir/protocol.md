# SPIR Protocol

**S**pecify → **P**lan → **I**mplement → **R**eview. The spec and the plan each get one round of
3-way consultation and a human gate before implementation begins; the plan's phases are built
and checked without a review each, and the whole change is reviewed at the PR.

Use SPIR for new features, new protocols, architecture changes, and complex refactors — work
where getting the shape wrong is expensive to discover late. For an isolated bug fix or a small
feature fully described in an issue, a lighter protocol costs less and loses nothing.

## The state machine

Phases, gates, checks and their order are defined here. This is the authoritative source; the
prose below is only what the JSON cannot express.

```json
{{> protocols/spir/protocol.json}}
```

## Artifacts

Three documents per feature, **same base filename** in three directories:

| Document | Answers | Written during |
|---|---|---|
| `codev/specs/<id>-<name>.md` | what and why | Specify |
| `codev/plans/<id>-<name>.md` | how, and in what order | Plan |
| `codev/reviews/<id>-<name>.md` | what was learned | Review |

Sequential numbering, no leading zeros: `42-user-authentication.md`.

Specs and plans stay separate. A spec that has acquired file paths and step ordering has become
a plan — and the gate meant to catch a wrong approach is now reviewing an implementation.

The plan carries a machine-readable `phases` JSON block. Porch parses it to track progress, so
it is a contract, not an illustration.

## Phases

**Specify** — explore the problem before committing to an approach. Ask clarifying questions
first; they are cheapest before anything is written. Capture the problem, current and desired
state, several solution approaches with their trade-offs, open questions ranked by whether they
block, and measurable success criteria.

**Plan** — decompose into phases that are each independently testable, independently valuable,
and committable as a unit. Note dependencies inline. **No time estimates.** Delivery speed
depends on iteration cycles, not calendar time, and an estimate in an AI-driven project is noise
that later gets quoted back as a commitment.

**Implement** — one build cycle per plan phase: build, commit, run `porch done`. The phase
checks (build, tests) must pass, and porch moves on to the next plan phase; there is no review
per plan phase unless the project turns it on (see Consultation). Porch never commits your work
— you do. The commit is what makes the next phase safe to begin; a phase that is "done but
uncommitted" can vanish. If the work exposes a flaw in the *plan* rather than the code, stop,
tell the architect, and revise the plan — implementing around a known-wrong plan is how a
project ships the wrong thing carefully.

Tests belong to the phase that creates the behaviour, not to a cleanup pass at the end.
Retroactive tests document what was built; tests written alongside constrain what gets built.
Mock external dependencies only — mocking the system under test proves the mock works.

**Review** — compare the implementation against the specification, record lessons, and route new
facts by tier: behaviour-changing and cross-cutting to `arch-critical.md` /
`lessons-critical.md` (capped — displace a weaker entry rather than growing them), reference
detail to `arch.md` / `lessons-learned.md`. The `update-arch-docs` skill encodes that routing.

## Consultation

3-way consultation (Gemini, Codex, Claude) is **on by default**. After `porch done`, `porch next`
hands you the `consult` commands and you run them. By default it runs:

| Where | Review rounds | After the last round |
|---|---|---|
| Spec (`specify`) | 1 | the `spec-approval` gate |
| Plan (`plan`) | 1 | the `plan-approval` gate |
| Each plan phase (`implement`) | none | the next plan phase |
| PR (`review`) | up to 3 | the `pr` gate |

When a round ends with changes requested, answer every point in the rebuttal file porch names,
changing the artifact where you agree. Below the round limit porch starts another round; at it,
porch requests the gate and tells the human which verdicts were given — not that everyone
approved.

Then, before the `pr` decision reaches the human, the architect runs its own integration review
of the whole PR and states in the decision what it found.

A project changes this in `.codev/config.json`, never by forking `protocol.json`:

- **Lanes** — `porch.consultation` narrows or widens the reviewers.
- **A review per plan phase** — `porch.consultation.byProtocol.spir.modelsByType.impl` set to a
  lane list (for example `["codex", "claude"]`) turns it back on. An explicit setting always wins
  over the default: `"none"` there keeps it off for every project.
- **More rounds** — `porch.maxIterations` in `.codev/config.json`, e.g.
  `{ "porch": { "maxIterations": { "spir": { "specify": 2, "plan": 2 } } } }`.

The review per plan phase is fixed for a project when porch starts it: `porch init` records
`opt_in_reviews: true` in `status.yaml`, and a project without that field started under the old
default and keeps a review per plan phase until it ends. `porch status` shows which
(`REVIEW PER STEP`).

Disable consultation only when the human explicitly asks. It is not a formality: it reliably
catches security, design and protocol problems that solo review misses, and the cost of
skipping it is paid later by someone with less context.

## Gates

`spec-approval`, `plan-approval`, `pr` and `verify-approval` are **human** decisions
(`verify-approval` is asked only when the architect asks for it, below). Stop and wait. A gate message is a notification to a human, not authorization to proceed. When the
architect relays the human's decision, you run
`porch approve <id> <gate> --a-human-explicitly-approved-this` yourself.

{{> protocols/verify-before-merge.md}}

{{> protocols/merge-last.md}}

## Baked Decisions

An issue may carry a `## Baked Decisions` section pinning architectural choices the architect
does not want re-litigated — typically **language**, **framework**, deployment shape, key
**dependencies**, or decisions deferred to a later spec.

Every item in it is fixed. Copy the section verbatim into the spec's Constraints and do not
re-open it in the spec, plan, or review; CMAP reviewers will not propose alternatives unless the
spec fails to honour one. If two items contradict each other, do not choose — surface the
contradiction and wait.

**Absence is the no-op default**: an issue with no such section is an invitation to explore
freely, not an omission to be filled in.

The architect can **amend or rescind** a baked decision at any time by updating the issue and
respawning, or by sending the builder a direct instruction via `afx send`.

## Git

```
[Spec 42] Initial specification draft
[Spec 42][Phase: user-auth] feat: Add password hashing service
```

Branch: `builder/spir-42`, created by `afx spawn`. All plan phases are commits on that one
branch, in one PR.

Each implement phase ends in one atomic commit before the next begins. Porch tracks which plan
phase is current (`porch status`); the plan document carries no status field.
