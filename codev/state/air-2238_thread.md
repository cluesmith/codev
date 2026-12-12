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

- **The ten hot lessons got the source tag only** (reversed in CMAP round 1, restored by the
  architect's ruling below).
- **The "when to open" line gained "for a `#<n>` tag, the issue and its PR"**: BUGFIX and AIR
  projects have no review file, and one hot lesson (#220) and many cold ones carry issue tags.
- **The starter's three seeded lessons are tagged `[From: codev]`**, so the starter's own line
  ("each lesson names the project it came from") is true of them in an adopter's repo.
- **Bootstrap validator** now also fails a draft that drops the starter's source line, the same
  way it fails one that drops the guidance comment (`guidanceProseLines`).

## PR phase — CMAP round 1 (PR #2239)

codex and claude both REQUEST_CHANGES, on the same two points, and I took both:

- **Three fields on the ten hot lessons.** Both read the baked line "the format applies to new
  lessons and to the ten hot ones" as the full format, which is its plain sense; my tag-only
  reading was the strained one. Each hot lesson now carries "Applies when …; not when …" and
  "(went wrong)", written from its source review. All ten came from something that went wrong
  (0085's repro succeeded, but only after guessing failed). The skill's exemption for older
  hot lessons is gone. Cost: about 200 more words in every prompt; still 32 lines.
- **`[From 987]` became `[From: unrecorded]`.** Review 987 does not contain the incident;
  only one line of spec 987 mentions an adopter's boolean-vs-role miss. Following the rule
  "open the review" led nowhere, which is exactly what `unrecorded` is for. The table above
  is superseded on this row.
- Minor (claude): existing cold tags written without the colon (`[From scroll saga]`) are
  now named in the skill and template as left as written, so MAINTAIN does not "normalise"
  entries the baked decision protects.

The architect gets told about the first point in the PR-ready message, since it changes
always-on text.

## PR phase — architect ruling (2026-12-12)

The architect: the issue's baked line was worded wrongly (now corrected in the issue: "The ten
hot lessons get the source tag only"), and the first commit was right. The reviewers asked for
the opposite because of that wording. Applied:

- The ten hot lessons and the starter's three seeded ones: `[From …]` tag only again; the
  scope clauses and `(went wrong)` markers are gone. Written today without the source's
  backing they were new unverified claims in every prompt, and with all ten marked the same
  the marker said nothing.
- The hot file's "when to open" line (ours and the three starter copies) drops "came from
  something that went wrong": with no marker there it would fire on every lesson. Three
  reasons remain. The fourth stays where the marker exists: the `lessons-learned.md`
  template's guidance, the review templates (which ask for went wrong/right), and the skill,
  which now says a `(went wrong)` marker is a fourth reason to open a source.
- Kept from round 1: `[From: unrecorded]` for the permissions lesson, the legacy colon-free
  tag clause, the regex fix.
- The skill's example lesson is now the generic `[From 42]` one the template uses; the old
  `[From 755]` example put an unbacked scope clause on a real lesson.

Lesson for me: when a baked line reads two ways, I should have sent the question with my
first commit instead of only naming it in the PR body; the review round spent a commit
going the wrong way.

### Surprise

Changing a hot starter is not free: `codev bootstrap-docs` recognises an adopter's untouched
starter line-for-line, and a pinned hash test forces recording the old text. The pre-#2238
starter went into `EARLIER_STARTERS`, with a test that its hash matches the one pinned before.

## Gate approved, merging

The human approved the `pr` gate on head 7a4bdd8 (relayed by the architect, decision main-248,
16:47 UTC 12 Dec). Merging with a merge commit once porch's merge task names the head and
`codev check pr` reports CLEAR.
