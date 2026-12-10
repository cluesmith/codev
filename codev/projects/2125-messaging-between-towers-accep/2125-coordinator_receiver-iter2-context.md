### Iteration 1 Reviews
- codex: REQUEST_CHANGES — Coordinator authorization is largely complete, but held mail can cross registration/account boundaries after a role grant is rebound.
- claude: APPROVE — Phase 3 is complete and faithful — per-request check 3 on the verified statement, held-mail roles, the registration-scoped holder memory with its change log, and the discovery union with `reads` — with unit and e2e tests covering every acceptance line.

### Builder Response to Iteration 1
# Phase coordinator_receiver, iteration 1: responses

## Codex (REQUEST_CHANGES)

**Held coordinator mail is not bound to the registration under which it arrived.** Agreed and
fixed. The issue was real. A row kept the roles its statement vouched for, but `remoteMailAllowed`
judged them under the Tower's *current* registration. After this Tower registered again (possibly
to another account), a person rebinding the role grant under the new registration would have made
the old account's coordinator mail covered again. The rebind's own withdrawal scan would have found
it allowed.

- `MailboxRemoteSender` gains `registration`: the registration this Tower held when the roles were
  vouched (`listingScope`). It is stored exactly when `roles` is. `checkRemoteSender` refuses roles
  without it and it without roles, on write and on read.
- The receiver stores roles only with a registration (`vouchedRoles`). Without one, no role grant
  could count, so none is stored.
- `remoteMailAllowed` counts the stored roles only while this Tower holds that same registration
  (`rolesUnder`). Under another registration the row is judged on the sending Tower's own grants
  alone. So the rebind's withdrawal, which already runs in the grant transaction, moves the row to
  held for release.
- Regression test (`peer-commands.test.ts`, "never lets a role grant under a new registration
  cover mail the role was vouched for under the old one"). It holds coordinator mail under
  registration A, then registers again as B and rebinds the role grant through the real grant
  route. The row ends `held` with `release_hold = 1` and is not allowed under B. The
  `peer-inbox.test.ts` tests pin the stored pairing and its refusals. `peer-receiver.test.ts`
  asserts the registration is stored on admitted rows.

## Claude (APPROVE), notes

1. **Listing observation gated on `self.roles` while `cachedCoordinator` is not.** Fixed. A listing
   is now observed when it states `roles` on `self` *or on any Tower*. That is the same rule
   `coordinatorAmong` reads the cached copy by, so `grant --coordinator` and the remembered holder
   can't disagree. Tested with a cloud that states roles only on the holder.
2. **The e2e never delivers coordinator mail into a live prompt.** Correct: the e2e reaches
   `held/no-profile`. Delivery through the gate is covered by the unit fixture's real mailbox, its
   paced write and its locks. Carried to phase 8 in the thread log: the walkthrough must assert a
   real delivery from the coordinator.
3. **Discovery's `admittedBy` from all counted grants.** Changed. An answer now records the subject
   whose grants put something in it: grants covering a listed address, plus the read grants (each
   adds what may be read). An answer with nothing in it records every grant that counted, as does a
   rate-limited refusal. `discoverAddresses` returns the covering grants alongside the addresses.
   Tested: a Tower grant covering nothing beside the role's grant is recorded `coordinator`, and a
   Tower read grant beside it is recorded `tower`.
4. **`forgetListingUnlessFor`'s single boolean.** Fixed. It returns `{ listing, coordinator }`, and
   the peer list's log line names what it dropped, the list, the remembered holder, or both.
   Tested, including the coordinator-only case.

The "working tree changed during the claude review" warning names my own edits for the codex fix,
made while that lane was still running. No consultant wrote to the tree.


### IMPORTANT: Stateful Review Context
This is NOT the first review iteration. Previous reviewers raised concerns and the builder has responded.
Before re-raising a previous concern:
1. Check if the builder has already addressed it in code
2. If the builder disputes a concern with evidence, verify the claim against actual project files before insisting
3. Do not re-raise concerns that have been explained as false positives with valid justification
4. Check package.json and config files for version numbers before flagging missing configuration
