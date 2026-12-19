# Spec 2105, iteration 1: answers to review

Both reviewers asked for changes. Every point was taken; the spec was revised in commit
"[Spec 2105] Specification with multi-agent review".

## Codex (REQUEST_CHANGES)

1. **Playwright verification of the Peers panel sentence.** Agreed. Test scenario 20 and a success
   criterion now require the Peers panel in a browser at phone width first, then desktop, beside
   `main`'s, and the dashboard browser suite dispatched once on the gate head.
2. **Coverage of the `from: null` sender path.** Agreed. Scenario 18 and a success criterion: a send
   with no agent identity to `afx://b/manager` under a grant is delivered and its footer says there
   is no reply address.
3. **`GET /api/peer/show`'s `manager`, truncation keeping it, an older reader dropping it.** Agreed.
   Scenarios 15 and 19 and the matching criteria cover all three. The older reader is the current
   reader's code path for an unknown top-level field (the field is not read; the rest is returned),
   which a test pins.
4. **Cut the `codev doctor` and "matches nothing now" discussion.** Agreed in part. The
   "matches nothing now" item is removed. The doctor line is kept as one sentence in Desired State,
   because the design named doctor among the displays and the architect needs to see why nothing
   changes there.

## Claude (REQUEST_CHANGES)

1. **The may-sentence composition rule.** Agreed: the comma join would give "every architect here,
   the Machine Manager here". The spec now states one three-step rule (other phrases joined as
   today = O; the Machine Manager's phrase = M; merged only for exactly every-architect plus
   `manager` in the same mode, else `O and M`) and gives four example sentences, including
   `all` + `manager`, one architect + `manager`, and mixed modes.
2. **The last success criterion was wrong.** Agreed. It now names every class of assertion the spec
   changes: the Spec 2041 refusals, the bundle's may sentence, `RETIRED_MACHINE_MANAGER_KIND_DETAIL`,
   the grantable-recipients words, the allow confirmation and help, and the migration version.
3. **The migration mirrors `every-architect` but not `all`.** Agreed: a role given more must not be
   given less. Sources are now role mail grants to `every-architect` or `all`; one twin per
   registration, hold if any source holds, earliest created and latest updated times (so the
   sentence's date is unchanged). The upgrade table has an `--all` row; scenario 13 covers it. The
   rationale no longer claims the privilege is unchanged: it says the detour is removed along with
   the relaying architect's judgement, which the role text answers.
4. **`afx peer show` when only the Machine Manager is reachable.** Agreed. A reachable Machine
   Manager counts; "Nothing on <tower> that this Tower may message now" is printed only when
   neither is reachable (scenario 15).
5. **Step 16 omitted `no-profile`.** Agreed. Held answers are the gate's reason as for any remote
   message (`busy`, `no-profile`, `no-live-pty`), with the hold note as `detail` when it is not
   running.
6. **The builder-rule refusal had no words.** Agreed. The sentence is pinned: "A builder cannot
   write to the Machine Manager on <tower>. Ask your architect to send it: afx send architect "…"".
7. **The upgrade table omitted two states.** Agreed. Added: the role granted `--all`, and yes then
   every role grant revoked (unchanged: nothing stored, nothing added).
8. **`manager` beside other addresses in one grant.** Confirmed as intended and stated:
   `afx peer grant b manager codev:architect` makes two grants.

## From the architect (2026-12-18), folded in

- The migration is idempotent, touches coordinator rows only, and logs its count; the version moves
  36 → 37 and is named at the gate.
- What the build before this one does with a `manager` row (its grant reads throw), and how a
  person recovers, is stated in the spec and will be checked against that build and written in the
  PR (scenario 21).
- A current Tower whose Machine Manager is off or not running never answers something its sender
  reads as `peer-too-old` (success criterion and scenario 17).
