# Spec 2125 — iteration 1 rebuttals

Both reviewers asked for changes and accepted the design. Every point was taken; none is disputed.
The spec at commit f7f819dab carries the changes. The service side's answer to the contract
(relayed by the architect during this round) is applied too.

## Codex (REQUEST_CHANGES)

| Point | Change |
|---|---|
| C-1..C-10 open and E1/E2 unresolved | The service agreed the contract (C-2 and C-3 changed as it wrote them); the table is marked agreed, final at the owner's spec approval. Open Questions has no critical item left. E1 is now the spec's decision (Solution Approaches E), as the issue's "must be told explicitly" asks |
| Partial coordinator grants mishandled | Section 4: the "yes bundle" is defined; every message about the coordinator names what it may do now, from the grants that exist; the reminder is keyed on a person's recorded answer, not on grants; connect asks again when only part of the bundle exists, and a yes adds what is missing. `afx peer grant --coordinator` counts as an answer. Tests added |
| Truncation incomplete (`machine` had no recovery; omitted list unbounded) | Replaced trimming with paging for all three reads (section 6, "Pages"): opaque cursors of at most 512 bytes, entries ordered by key, `machine`'s machine-wide fields on every page, a workspace split across pages marked `continued`. `--workspace` now exists on all three. The service also confirmed the cap will not rise, so this was needed anyway |
| Bounds deferred to the plan | Section 6 now has a bounds table for every value a read returns (paths, names, text, times, numbers, list lengths), so "out of bounds" is testable |
| Coordinator observations out of order | Section 2: observations are timed (statement `issuedAt`, listing receipt time); an older one is ignored; the remembered holder is display and record only, and authorization never reads it. The residual 5-minute ordering window is stated. Test added |
| Consent text said "files cannot be read" next to the decisions exception | Reworded: the reads return only what is listed, "never … any other file contents" |

## Claude (REQUEST_CHANGES)

| Point | Change |
|---|---|
| 1. Consent text understates the mail half | The prompt now says coordinator mail lands in architects' prompts and that an architect may act on it as on any instruction (run commands, read and change files, start builders); the "never read" sentence is scoped to the reads |
| 2. No answer when a read cannot be built in time | Section 6, "The answer deadline": a read not built within 4 seconds is refused with the new Tower-to-Tower reason `busy` and `retryAfterSec`, never left to a cloud `504`. Only reads get it, so no older asker sees it. Success criterion and test added |
| 3. Registration binding races connect's asynchronous signal | Section 5: connect waits (up to 10 s) for Tower to take up the registration it just wrote, before asking; the answer call names that registration and Tower refuses a mismatch. Test added |
| 4. `--json` parity contradiction for `machine` | Section 7: parity is stated for `agents` and `decisions` only; `machine --tower --json` is the section 6 read, same names and meanings, restricted fields |
| 5. Tower not running on a fresh machine | Section 5: Tower is checked before the question is asked, so a person is never asked a question whose answer cannot be stored; nothing is asked or recorded, exit zero (non-zero if an option asked for something not done), and the reminder appears once Tower runs. Applies to `--deny-coordinator` too |
| 6. `agents` allowlist not exhaustive | Added as not read: `ide`, `workspaces[].lastUsed`, `architects[].tabId`, `architects[].lastDataAt`, `machineManager.address` |
| 7. Agent-run `deny` silences the reminder | `deny` without a person (no terminal confirmation, no human flag) removes grants but records no answer; only a person's `deny` stops the reminder. Test and criterion added |
| 8. Missing risk: the coordinator's key becomes high-value | Risk row added, with the bounds and the ways to cut it off |
| 9. No fallback if #2126 has not merged | Assumptions: build under today's names and rename with #2126; the wire `what` value is renamed only if #2126 merges before this PR, so no released Tower speaks two spellings |
| 10. Asker cannot tell which Towers allow reads | Discovery answers gain `reads`; `afx peer show` prints them; read-only grants are answered rather than refused; older askers drop the field (verified: the answer reader keeps only known fields) |
| 11. `afx peer grant --coordinator` refusals unspecified | Refused as `allow` is when no coordinator is named or it names this Tower; bound to the registration Tower holds |
| 12. HOW leakage | The local route is kept as an interface contract; "one builder function" is reworded as the requirement it was (local and remote shapes come from one projection) |

Claude's "what can be cut" notes are recorded for the owner's gate; nothing was cut, because the
architect's brief asks for the `machine` read's fields explicitly, paging replaced the trimming
machinery, and the "a person answered no" record is what lets a no stop the reminder (now guarded
by point 7).
