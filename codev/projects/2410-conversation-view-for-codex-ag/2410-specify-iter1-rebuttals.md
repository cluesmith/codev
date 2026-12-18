# Spec 2410, specify iteration 1: answers to the reviews

Both reviewers asked for changes. Every point is answered below; where I agreed, the spec was revised in
commit "[Spec 2410] Specification with multi-agent review". Three points sent me back to Codex's public
source, which settled them (noted below).

## Codex (REQUEST_CHANGES)

1. **Resolve Q1–Q3 before planning.** Agreed. They are now decisions D1–D3 under "Decided here", labelled as
   the builder's, and the requirements state them as decided. The architect, who reads the spec before I
   build, may overrule any of them.
2. **R12 is an unenforced release prerequisite.** Agreed. R12 is now "before the merge": the PR merges only
   with R12 passed on its head (its report in the review folder, the version in Codex's passed list) or
   with the owner's recorded word to merge without it; a failed item is fixed in the PR, or the part relying
   on it is taken out. New criterion SC-R12.
3. **R4.5 does not prove compatibility.** Agreed, and it mattered more than it looked. Codex's source shows
   that an unknown `-c` key stops Codex before it starts, so a wrong guess would break every Codex agent.
   R4.5 is now a bounded probe of both features: `codex features list` (rows: key, stage, on or off, from the
   effective configuration; no sign-in, no model call) must show `hooks` on before any hook is declared;
   `--no-daemon` is added whenever `codex --help` lists it; a shared server that is on without the flag adds
   nothing; each probe has 5 s and any failure adds nothing. I also confirmed the `-c` keys R4.4 uses
   (`hooks.<Event>`, `hooks`, `type`, `command`, `async`, `timeout`) are in Codex's `-c` key list. SC-REP-2
   now tests each probe outcome.
4. **Keep Codex reports out of Claude's resume path.** Agreed. I checked: today the session follow skips a
   Codex session only because its record is not where Claude Code's resume looks, which is safe by accident.
   R4.7 now says the session follow never writes a Codex session to an architect's row or a builder's
   `.builder-session-id`; SC-REP-3 tests it.
5. **The misfit boundary.** Agreed. R6 now gives, per passed line and item kind, its required fields (by
   JSON name) and what is optional; the legacy tool names and the fallback for any other name; outputs with
   no call or a second output for a call (skipped and counted), a call with no output (drawn without a
   result); and R6.1 says a line of an unpassed type is skipped with or without `timestamp`, which is
   required only on lines that pass. The shapes were read from Codex's `items.rs`, `models.rs`,
   `user_input.rs` and `protocol.rs`.
6. **Cut R12's input-box measurements.** Partly. They are now marked optional (R12.6), in the same session
   only if the owner agrees: the point of keeping them is to spare the owner a second real session for the
   sending issue, not to weaken or widen this one.

## Claude (REQUEST_CHANGES)

1. **SC-SEAM-1 is wrong.** Agreed, and thank you for the list. R2.4 now names every existing test that
   changes (the stream's `hello` and the entries route's `404` for a Codex builder; `AgentPane.test.tsx`;
   `App.agent-pane-off.test.tsx`; the browser view scenarios) and the ones that must not (the Codex Machine
   Manager and the machine route's refusals, the input channel's rejection, the channel scenario, the agent
   directory). SC-SEAM-1 restated as you suggested.
2. **The page-side gate.** Agreed. R2.3: one table in the shared types package, keyed by harness id (name
   and capabilities), read by the page from the tab's harness at first render, before any stream; Tower
   reads the same table. `hello` gains nothing for capabilities.
3. **A Codex Machine Manager stays refused.** Agreed: R2.1 (Codex serves architect and builder only), R3.4,
   and SC-SEAM-4.
4. **R4.5 conflates two capabilities.** Agreed; see Codex point 3. Hooks and `--no-daemon` are now probed
   apart.
5. **A declined approval may strand needs-input.** Agreed it must be settled. New R4.8: after a decline
   Codex goes on (its next `PreToolUse`, `PostToolUse` or `Stop`) or is interrupted (`Interrupt`); R12
   confirms that one of these always follows, and if not a clearing rule is added before the merge. Also a
   row in the risk table.
6. **Two entries from one line need two ids.** Agreed. R6.8: `codex:<item id>:call` and `…:result`, and a
   legacy call and output keyed by `call_id`.
7. **The interrupt marker has no neutral shape.** Agreed. R8.2 adds a `system` entry of subtype
   `interrupted`, sent only for a harness other than Claude Code and drawn as "Interrupted"; Claude Code's
   stays as recorded. The Assumptions now name this one addition.

**Smaller points**
- Legacy's third category: added (R6.3, R6.4: unpassed `event_msg` types in each mode are skipped and
  counted), and SC-REC-3 tests all three.
- The head read: named as part of the shared reader (R2.2), read once per file identity and bounded like
  any line; its history mode applies to every line (R6.2).
- R5.6: cut, as you suggested. Issue #2274's check stays Claude Code's; a Codex record lies outside Claude
  Code's projects folder and is not judged, exactly as today.
- One Codex home: R5.2 now resolves it exactly as Spec 2093's readers do, with one shared function.
- R7.5 against R7.8: R7.5 now keeps the waiting card's existing words with the program's name changed.
- The hook timeout: Codev declares each hook `async` with a 3 s timeout (R4.4); a risk row covers `async`
  not being honoured (the script finishes in under a second and never decides, so the normal dialog
  follows), and R12 confirms.
- `CONVERSATION_PROTOCOL` stays 1: R8.1.
- R7.6's single text: kept single. Tower would need a new field to tell the page why there is no record,
  and the one text names each cause; I judged the gain too small for a new contract.
