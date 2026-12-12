# lessons-critical.md — Always-On Engineering Wisdom (HOT tier)

<!-- HOT tier: capped lessons + a bounded map of lessons-learned.md. Always injected into
every porch phase prompt and into CLAUDE.md/AGENTS.md. CAP: <=10 lessons, <=12 map topics,
<=35 lines. To add a lesson, DEMOTE a weaker one into lessons-learned.md (displacement).
MAINTAIN polices the cap and keeps the map in sync with lessons-learned.md's sections.
STARTER: a few universal lessons are seeded; add your project's as you learn them. -->

Each lesson names the project it came from. Open that project's review (`codev/reviews/<id>-*.md`; for a `#<n>` tag, the issue and its PR) when a lesson lacks the detail to act on, conflicts with another lesson, came from something that went wrong, or the step it told you to take has just failed.

## Critical lessons (consult before deciding)
- [From: codev] Check for existing work (PRs, git history) before building from scratch. Applies when starting a feature or fix; not when resuming work already on your own branch. (went wrong)
- [From: codev] "It compiled" / "tests pass" is not "it works" — verify the real user path before calling it done. Applies when calling a change done; not when it touches nothing that runs (a comment). (went wrong)
- [From: codev] When stuck (2 failed hypotheses or ~30 min), get an outside perspective instead of guessing. Applies when your own fixes keep failing; not when the cause is found and only the fix remains. (went wrong)
- <Add your project's hard-won, cross-cutting lessons; keep <=10, one line each, as: [From NNNN] the lesson. Applies when …; not when …. (went wrong | went right)>

## Map of lessons-learned.md (consult when…)
- <Top-level section> — consult when <situation>.
- <List your lessons-learned.md's top-level sections here; keep <=12, top-level only.>
