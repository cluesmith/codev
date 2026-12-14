# Review: Explain a shell command in the conversation view

## Summary

In the conversation view, an opened `Bash`, `PowerShell` or `Monitor` call has an Explain button. A press sends the command's text to Tower, which asks the model the owner configured and shows a few plain sentences under the command. Without that configuration nothing is drawn. Five phases, one PR.

**What was built, of the owner's two choices:** the press, not automatic; and any OpenAI-compatible endpoint, with Inkling 2 Mini as the documented example.

**Not proven: a real explanation.** Every test uses a stub model on the test machine. One real call was made, through a scratch Tower's own route, and the provider refused it with HTTP 403. The page's line for a refusal is therefore real; an answer from a real model has not been seen.

## Spec Compliance

- [x] SC1: the explanation appears under the command, on a real scratch Tower (Phase 5)
- [x] SC2: reopened, after a reload and from a second workspace, one call; two at once, one call (Phases 3, 5)
- [x] SC3: no block, no button, 403 `NOT_CONFIGURED`; a project's files or its framework cache change neither (Phases 3, 5)
- [x] SC4: the key is in no answer, log line, state file or page, after successes and every failure (Phases 3, 5)
- [x] SC5: `Bash` with and without a Description, `PowerShell`, `Monitor`, and the Machine Manager's pane (Phases 4, 5)
- [x] SC6: only the fields R3.1 names are sent, the command whole inside the user message (Phases 2, 3)
- [x] SC7: each code by a test, and a line of the page's own for each (Phases 3, 4)
- [x] SC8: too long, or one of the thirteen credential shapes, calls nothing; the typing box's tests pass unedited (Phases 1 to 3)
- [x] SC9: no test calls a real provider
- [x] SC10: documented in both trees, and set up on a scratch Tower from the document alone (Phase 5)
- [x] SC11: six screenshots, below (Phase 5)
- [x] SC12: nothing is asked without a press (Phase 4)

### Screenshots

| | 390 px | 1280 px |
|---|---|---|
| The button | ![](2289-conversation-view-explain-a-sh/button-390.png) | ![](2289-conversation-view-explain-a-sh/button-1280.png) |
| An explanation | ![](2289-conversation-view-explain-a-sh/explanation-390.png) | ![](2289-conversation-view-explain-a-sh/explanation-1280.png) |
| A failure | ![](2289-conversation-view-explain-a-sh/failure-390.png) | ![](2289-conversation-view-explain-a-sh/failure-1280.png) |

### Page sizes (kB minified / gzipped)

| | Before | After |
|---|---|---|
| The view's chunk | 113.06 / 34.98 | 114.35 / 35.39 |
| Its CSS | 11.56 / 2.83 | 11.77 / 2.87 |
| Main bundle | 1,347.63 / 400.91 | 1,349.48 / 401.63 |
| The pane's script | 1,280.44 / 381.66 | 1,283.54 / 382.98 |
| Its CSS | 84.19 / 14.59 | 84.40 / 14.63 |

## Deviations from Plan

- **Phase 2:** the credential guard also refuses a key after a colon, as in `X-Api-Key: …`, a form the spec had missed. The architect's decision; in R5.2.
- **Phase 3:** the wiring's tests are a new file, `tower-explain.test.ts`, not edits to `tower-machine.test.ts`.
- **Phase 4:** the page stops waiting after 40 seconds and says "Tower did not answer."
- **Phase 5:** `apiKeyName`, optional, was added on the owner's word: the key may be one named line of a file that holds other names, so that a key kept in such a file need not be copied. In R1.1 and R1.4.
- **Phase 5:** main's fix for #2291 took the framework cache out of the machine's settings. The unit test that showed the old inheritance went with it; the scratch-Tower test stays.
- **Two commits from other branches are cherry-picked**, both about tests only; each leaves this diff when its own PR merges. `124c4a639`, from PR #2297: longer test limits for a machine known to be busy, only when an environment variable asks. `872728f1e`, from `builder/aspir-2294`: `bugfix-1871-cloud-identity.test.ts` no longer waits for the system's file-change reports, on which it had failed here once.

## Consultation Feedback

Two reviewers, Codex and Claude, as this repository's configuration sets. No review per plan phase, as the protocol has it.

### Specify Phase (Round 1)

#### Codex (COMMENT)
- **Concern**: the block would inherit the framework cache's config. → **Addressed**: read from the owner's file alone. The cache is chosen by a project, so a repository could have supplied the block.
- **Concern**: the order of refusals; byte limits and the encoded body; what a literal value is; what is shared with the typing box. → **Addressed**: each stated in the spec.
- **Concern**: cut the live configuration. → **Rebutted**: reading at each use holds no state, and spares a Tower restart, which interrupts every workspace.

#### Claude (REQUEST_CHANGES)
- **Concern**: an answer's missing `finish_reason`. → **Addressed**: absent is accepted, and the spec says what is lost.
- **Concern**: `PowerShell` and `Monitor` uncited, and where their button stands. → **Addressed**: cited and stated.
- **Concern**: which way the shared credential table goes. → **Addressed**: the box keeps its ten; three more are Tower's.
- **Concern**: the body cap, a typo in the block's name, what `BUSY` is for. → **Addressed**: stated.

### Plan Phase (Round 1)

#### Codex (COMMENT)
- **Concern**: who logs a bad configuration; tests for a rotated key and for memory before `BUSY`; `USERPROFILE` beside `HOME`. → **Addressed**.

#### Claude (COMMENT)
- **Concern**: an unreadable file logged only once; when the button is offered; one reader of the config; one home for the tool names; the slow-pattern test over all thirteen shapes. → **Addressed**.
- **Concern**: phase 4 is heavy. → **Addressed** in part: one phase, two commits.

### Review Phase (Round 1)

#### Codex (REQUEST_CHANGES)
- **Concern**: a key in quotes that holds the other kind of quote (`'a"b'`) is refused, against R1.4. → **Addressed**: each kind of quote now ends only at its own; a test for both.
- **Concern**: the browser and Windows workflows had not finished. → **Addressed**: both must be green before the `pr` gate is brought to the human; the PR names the runs and their results.
- **Concern**: this section was a placeholder. → **Addressed**: it can only be written after the round it reports.

#### Claude (APPROVE)
- **Concern**: the page takes an empty explanation as an answer. → **Addressed**: "Tower did not answer."
- **Concern**: the name of the key's line goes into a pattern unchecked at that place. → **Addressed**: the line's name is read by one fixed pattern and compared, so no name is ever a pattern.
- **Concern**: of a terminal colour code, the escape is removed and `[31m` stays. → **Rebutted**: R3.3 removes control characters only; what stays is harmless plain text, and an explanation seldom holds one.
- **Concern**: the configuration is read synchronously at each `hello` and request. → **Rebutted**: it is one small local file, and reading it each time is what spares a restart (R1.5).
- **Concern**: two commits from other branches are in the diff. → **N/A**: named under *Deviations from Plan* and in the PR, for the architect.

## Lessons Learned

### What Went Well

- Reading the diff of phase 4's draft found what none of its tests did: a new session on the same stream turned the button off.
- Following the documentation on a scratch Tower, its own blocks word for word, found that it never said the conversation view is off until turned on.

### Challenges Encountered

- The fetch error for a bad header quotes the whole header, and a JSON error quotes its input, so no caught error's message is ever logged or returned.
- The Machine Manager's scenario raced: it opened the last "steps hidden" line before the command had been read, and that line was the reply's thinking. A trace's picture showed it; the error text did not.

### What Would Be Done Differently

- Ask where the owner's key is kept while writing the spec. The form of the key file changed in the last phase because the question came late.
- Make one real call as soon as a key is allowed, before the last phase, so that a refusal leaves time to settle its cause.

### Methodology Improvements

None.

## Architecture Updates

- Routed: cold — "Explaining a command" under the conversation view, and two route rows, in `codev/resources/arch.md`.
- Nothing for the hot file: no other work must know this up front.

## Lessons Learned Updates

- Routed: cold — Security — [From 2289] a setting that names both an address and a file whose contents are sent there is read from the owner's own file only
  - Applies when: a config block can send a local file's contents out; does not apply when: the setting names no file or no address
  - Came from: something that went wrong (a reviewer found the layer a project chooses)
- Routed: cold — Documentation — [From 2289] before calling a set-up guide done, run its own blocks, word for word, on a scratch instance, and then do what the reader came for
  - Applies when: a person must configure something before they can see a feature; does not apply when: nothing is to be set up
  - Came from: something that went right
- Nothing for the hot file: neither changes how most work is done.

## Flaky Tests

Both failed once, on a busy machine, each on its own 5-second limit, and pass alone. Left running.

- `packages/codev/src/__tests__/spec-1229-pr-state.test.ts`, "any other failure is not checked: unavailable, with the first stderr line": "timed out after 5s".
- `packages/codev/src/agent-farm/__tests__/spec-2093-agy-quota.test.ts`, "another failure keeps the last reading, with the first line of agy's error, capped": the test's own time limit.

## Follow-up Items

- A real explanation, seen once, as soon as the owner's provider account answers.
- With the owner: whether to explain every command by itself. Not built.
- A second kind of API, not OpenAI-compatible: not built. It would be about 60 lines plus tests, nearly all in `explain/provider.ts`.
