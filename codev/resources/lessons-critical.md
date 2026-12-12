# lessons-critical.md — Always-On Engineering Wisdom (HOT tier)

<!-- HOT tier: capped lessons + a bounded map of lessons-learned.md. Always injected into
every porch phase prompt and into CLAUDE.md/AGENTS.md. CAP: <=10 lessons, <=12 map topics,
<=35 lines. To add a lesson, DEMOTE a weaker one into lessons-learned.md (displacement).
MAINTAIN polices the cap and keeps the map in sync with lessons-learned.md's sections. -->

Each lesson names the project it came from. Open that project's review (`codev/reviews/<id>-*.md`; for a `#<n>` tag, the issue and its PR) when a lesson lacks the detail to act on, conflicts with another lesson, came from something that went wrong, or the step it told you to take has just failed.

## Critical lessons (consult before deciding)
- [From 0001] Trust the protocol — never skip CMAP/consultation; it catches security, design, and protocol issues solo review misses.
- [From 0009] Check for existing work (PRs, git history) before building from scratch.
- [From 0009/1473] "It compiled" / "tests pass" is not "it works" — verify the real user path end-to-end before calling it done. Derive the check from the USER'S ACTION, not from the code you changed: a check picked after the fix can only confirm the fix.
- [From 987] Model permissions as roles/capabilities, not booleans — booleans don't extend.
- [From 0008] Single source of truth beats distributed state — consolidate duplicates rather than syncing them.
- [From 0099/653] After any rename or framework change, grep the whole repo across BOTH codev/ and codev-skeleton/ before claiming "all fixed."
- [From #220] When stuck (2 failed hypotheses or ~30 min), get an outside model's perspective instead of guessing.
- [From 0085] When guessing fails, build a minimal repro — captured raw data beats speculation.
- [From 755] "Who calls this in production?" grep before changing a long-lived API — vestigial code survives.
- [From 823] Verify reviewer/plan claims against the actual file before acting — summaries are evidence, not ground truth.

## Map of lessons-learned.md (consult when…)
- Critical — before any high-blast-radius change.
- Security — handling input, auth, paths, or HTML/shell.
- Architecture — choosing a design or abstraction.
- Process — planning phases or scoping work.
- Testing — writing tests or picking a harness.
- UI/UX — changing views, status indicators, or accessibility.
- Documentation — editing docs or the skeleton.
- 3-Way Reviews — interpreting CMAP feedback.
- Protocol Orchestration — touching porch, state, or gates.
- Debugging and Root Cause Analysis — stuck on a bug.
