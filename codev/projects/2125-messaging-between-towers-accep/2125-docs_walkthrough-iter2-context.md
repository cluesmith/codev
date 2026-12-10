### Iteration 1 Reviews
- codex: REQUEST_CHANGES — Phase 8 is broadly complete, but its documentation codifies two behaviors that contradict the approved specification.
- claude: APPROVE — Phase 8's docs are complete and accurate in both trees, the PR evidence is real and free of identifying data, and the five-path walkthrough asserts strings I verified against the production code.

### Builder Response to Iteration 1
# Phase 8 (docs_walkthrough), iteration 1: rebuttals

Codex: REQUEST_CHANGES. Claude: APPROVE, three minor notes. One codex point is fixed, one is
rebutted; claude's three notes are taken.

## Codex

### 1. "Connect does not ask again after a recorded no" contradicts section 5 (rebutted, no change)

The command reference describes what the code does (`decideAtConnect`'s `denied-before`, since
phase 3), so the question is whether the code is wrong. It follows the spec read as a whole:

- Section 5's table has no row for a no recorded under the current registration, so read alone it
  would ask. But the spec's own test list for consent says (line 747): "Re-registration with a new
  Tower id asks again; `--reauth` does not." After a yes, `--reauth` asks nothing anyway: the whole
  bundle exists, and that row is already in the table. The line only says something if it covers
  a recorded no, which `--reauth` keeps because the answer is bound to the registration and the
  registration is kept.
- The reminder reads the same way: it shows while there is no answer under this registration, and a
  no is an answer (section 4, and "Only a person silences the reminder"). Asking again at every
  `--reauth` would undo a person's no without anyone choosing that; off a terminal it would also
  turn every scripted `--reauth` of a Tower whose person said no into a non-zero exit.
- The reauth-after-no case is tested end to end, in `peer-connect.e2e.test.ts`: "--reauth keeps the
  registration: the no stands, and nothing is asked" (it asserts the line naming the earlier no and
  that `Allow? [y/N]` is not printed), and at unit level in `coordinator-consent.test.ts` ("a
  person's no under this registration is not asked again, unless an option is given"). The
  walkthrough does not repeat it: its five paths are the plan's, and this one has its own file.
- The table's missing row is already on the PR-body list (phase 4, from claude's note then) as a
  reading of the spec for the owner to see. It stays there, now citing line 747.

### 2. "The owner sets it" claims more than C-2 (fixed)

C-2: "The service decides which Tower holds the role. It is set only in the owner's signed-in
session." The skill (four copies) now says Codev Cloud "decides which, and the role changes only in
the owner's signed-in session"; the command reference (both trees) says "It decides which Tower
holds the role; the role changes only in the owner's signed-in session, and no Tower key or token
can set it." arch.md already used the spec's words ("set only in the owner's signed-in session").
Skill hashes regenerated.

## Claude (all minor, all taken)

1. The walkthrough's docblock now says path 5 covers four of section 9's six rows, and that the
   other two (a receiving Tower older than role grants, an asking Tower older than reads) are how
   Towers released before this spec behave, which no code on this branch runs.
2. The command reference's capability-refusal example now carries the `On devvm:` prefix before
   `afx peer coordinator allow`, as the message does.
3. The v27 renumber: the state file's standing order now lists every place a renumber touches,
   arch.md section 10 included, and says to `git grep -w v27` again at that merge.


### IMPORTANT: Stateful Review Context
This is NOT the first review iteration. Previous reviewers raised concerns and the builder has responded.
Before re-raising a previous concern:
1. Check if the builder has already addressed it in code
2. If the builder disputes a concern with evidence, verify the claim against actual project files before insisting
3. Do not re-raise concerns that have been explained as false positives with valid justification
4. Check package.json and config files for version numbers before flagging missing configuration
