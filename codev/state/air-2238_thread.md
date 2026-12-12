# air-2238 — lessons name their source and say when they apply

## Implement phase

Issue #2238 (from the WikiTrace paper). Three asks: source tags on the ten hot lessons, one line
saying when to open a source, and a three-field format for new lessons in every review template,
the `update-arch-docs` skill and the shipped templates.

### Sources of the ten hot lessons

Each traced to the review it came from, and each review read for the lesson before tagging. Ids
are written as the review filenames spell them, so the "open the review" rule resolves:

| Lesson | Tag | Where found |
|---|---|---|
| Trust the protocol | `[From 0001]` | cold file `[From 0001]`; review 0001 |
| Check for existing work | `[From 0009]` | 0009 review: "Didn't check PR 28 existed first" |
| tests pass is not it works / USER'S ACTION | `[From 0009/1473]` | 0009 post-merge failure; second sentence added by PIR #1473 (f8241bf5b) |
| Permissions as roles, not booleans | `[From 987]` | entered with Spec 987 (plan + issue cite "a boolean-vs-role auth design miss"); the incident itself is an adopter's, recorded in 987 in one line |
| Single source of truth | `[From 0008]` | cold file; review 0008 |
| Grep both trees after a rename | `[From 0099/653]` | 0099 (rename grep, 4 iterations); 653 (protocol removal, skeleton misses) |
| When stuck, outside model | `[From #220]` | cold file says `[From scroll saga]`; `cmap-value-analysis-2026-02.md` maps the saga to #220/#225/#232, root issue #220. No review file, hence an issue tag |
| Minimal repro | `[From 0085]` | review 0085 (crab icon) |
| Who calls this in production | `[From 755]` | cold file `[From 0755]`; review file is `755-…` |
| Verify reviewer/plan claims | `[From 823]` | review 823 (hallucinated SSE pattern propagated into the plan) |

None needed `[From: unrecorded]`.

### Decisions the issue left open

- **The ten hot lessons got the source tag only**, not scope or outcome. Section 1 and "Done
  when" ask only for tags and "keep each lesson's wording"; the baked line "the format applies
  ... to the ten hot ones" read as the tag format. Writing scope clauses into always-on lessons
  would be new content in every prompt. Named in the PR body for the architect.
- **The "when to open" line gained "for a `#<n>` tag, the issue and its PR"**: BUGFIX and AIR
  projects have no review file, and one hot lesson (#220) and many cold ones carry issue tags.
- **The starter's three seeded lessons are tagged `[From: codev]`**, so the starter's own line
  ("each lesson names the project it came from") is true of them in an adopter's repo.
- **Bootstrap validator** now also fails a draft that drops the starter's source line, the same
  way it fails one that drops the guidance comment (`guidanceProseLines`).

### Surprise

Changing a hot starter is not free: `codev bootstrap-docs` recognises an adopter's untouched
starter line-for-line, and a pinned hash test forces recording the old text. The pre-#2238
starter went into `EARLIER_STARTERS`, with a test that its hash matches the one pinned before.
