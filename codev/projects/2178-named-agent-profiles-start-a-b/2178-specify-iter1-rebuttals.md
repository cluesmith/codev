# Spec 2178, iteration 1: answers to review

Both reviewers asked for changes (codex REQUEST_CHANGES, claude REQUEST_CHANGES). I checked each code claim
in the worktree before answering. All but two points are accepted and changed in the spec; the two I keep
(R4f's refusal, and keeping the one-off and the VS Code pick) are explained below with what changed around them.

## codex

1. **Shell-mode builders have nowhere to record.** Agreed: `afx spawn --shell` makes no worktree.
   Changed R2: `--profile`/`--cmd` apply to the four spawn modes that make a worktree; with `--shell` they
   are refused. No row-based fallback, so there is one place a builder's record lives.

2. **Array commands not representable.** Agreed. Changed R1 and R5: a profile's `command` is argv (array, or
   a string split on whitespace, the array needed for a word with a space), and the record keeps it as written:
   an array for a profile or one-off, the `shell.*` text for `default`. The architect row gets a new nullable
   `command` column holding that value as JSON; `cmd` is still written as today for older readers. The builder
   file's example shows both forms.

3. **The synthetic `default` in `afx profiles`.** Agreed. R2 now gives the `--json` shape
   (`name, for, harness, choose, definedIn, startsHere, why`), puts `default` first once per role, says
   `definedIn` names the `shell.*` settings and the file each came from (or the built-in default), that its
   `harness` is null when its command names none, and how `startsHere` and `why` are computed for it.

4. **R9's guarantee was wrong.** Agreed: forbidding expansion does not stop a literal secret typed into a
   command. R9 now says only what is true (no environment value is pulled in), names where a command is copied
   (the record in global.db or the worktree file, and the builder launch script), and makes "never put a
   secret in a command" a documented rule, with the wrapper script as the way to need one.

5. **The acceptance target changes the issue's.** Agreed it must be resolved by the person, not buried. Moved
   to **Critical**, worded for the person at `spec-approval`, with the reason agy is left out (measuring it
   means launching agy, which this phase must not). The done-when now points at that question.

6. **R4g and wrapper scripts.** Agreed. R4g now says it applies only when the program's name identifies a known
   harness (the mailbox's own rule), and that a wrapper whose name identifies none passes, its mail using the
   named harness.

7. **Cut the one-off `--cmd`?** Kept: the issue says "A one-off raw command stays possible, with its harness
   named", and finding 1 shows the only one-off an architect has today (`--architect-cmd`) never reaches Tower.
   Taking the alternative the reviewer offered: R2 now makes `--cmd` and `--harness` require each other, applies
   R1's command rules to `--cmd`, keeps the global `--builder-cmd` exclusive with both, and refuses the global
   `--architect-cmd` on `add-architect` and `workspace start`, where today it is silently ignored.

## claude

1. **The sign-in gate is per workspace.** Confirmed in the code (finding 6 added): `main` and its persisted
   siblings are held under one key with one harness. R5 now has a Sign-in gate paragraph: each agent is
   checked on its own harness; if `main`'s is signed out, `main` and its siblings are held together as today
   (a sibling cannot start before `main`: `add-architect` requires a running architect); once `main` runs, each
   sibling is checked on its own harness as it is recreated (the per-architect key `add-architect` already
   uses), so only it is held; builder spawns and crash relaunches use the agent's own harness; the not-checked
   notes are unchanged. Added a success criterion and a test for main on claude and a sibling on codex.

2. **`command` means two things by role.** Confirmed (finding 5 added). Took the first option: a profile's
   command is argv in both roles; where Codev writes it into a builder's launch script it quotes each word, so
   a profile with `for` both runs the same words either way. The default path keeps its present meaning per role
   (R5: the `default` record is run exactly as today). Success criterion and test added.

3. **The `$` ban.** With argv semantics, backticks and `$` are inert in a profile (each word is quoted), so the
   invariant now holds by construction. I kept refusing a word containing `$` or a backtick, now for a stated
   reason: a `shell.*` command moved into a profile would otherwise run with `$VAR` as literal text, a silent
   wrong where a refusal is loud. The asymmetry with `shell.*` (which keeps expanding) is named in R1, and a risk
   row added.

4. **R4f refuses an OpenCode builder profile.** Kept, and the tightening is now stated in R4f with its reason:
   the issue says a harness Codev cannot deliver messages to "refuses at spawn", and a builder that never gets
   its architect's messages is not one a person would choose by name. The default path keeps #2083's notice
   unchanged, so an OpenCode builder stays available through `shell.builder`, and `afx profiles` reports why
   such a profile cannot start.

5a. **R2 vs R5 on `workspace start --profile`.** Agreed; the reviewer is right that a stop preserves `main`'s
    row. R2 now says `--profile` on `workspace start` sets `main`'s record when `main` is not running, replacing
    a record that survived a stop, and is refused while `main` runs. Test added.

5b. **Default stickiness vs `TOWER_ARCHITECT_CMD` and "byte for byte".** Agreed, and took the recommended
    resolution: R5 now says `TOWER_ARCHITECT_CMD`, when set, is the command of every `default` (or unrecorded)
    architect at every launch, as today, never recorded, and never applied to a profile or one-off. The
    "byte for byte" criterion is replaced by one naming what is unchanged (Machine Manager, `afx architect`, a
    first start on the default path, `TOWER_ARCHITECT_CMD` stubs) and that their existing tests pass without
    edits. Test added.

Smaller points:
- **Record shape for the array form:** answered with codex 2 above.
- **OQ1 ranking:** moved to Critical (codex 5).
- **`.builder-launch.json` git handling:** checked: `isBuilderScaffold` treats any top-level `.builder-*` file
  as spawn scaffold, so the new file gets the same handling as `.builder-prompt.txt` by its name; R5 says so.
  (The siblings are not git-ignored; they are recognised as scaffold by cleanup and the worktree checks.)

**Cut R8 (VS Code pickers)?** Kept, because the issue names the VS Code sidebar as a place a builder or
architect is started, but tightened on both concerns raised. (a) The pick is a person's act a relay cannot
make: neither command takes a profile as an argument, so the relay's `spawn-builder` verb can open the pick
but cannot choose. (b) A `choose: "person"` profile is confirmed in a modal naming its harness, as *Approve*
does, before the flag is passed. Success criterion and test updated.
