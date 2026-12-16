# Spec 2402, plan iteration 1: answers to the reviews

The tree and HEAD moved during the round because I committed the thread and edited the plan for
Codex's points while Claude's lane ran. No consultant wrote.

## Codex (REQUEST_CHANGES)

1. **Phase 2 removed fields that Phase 3's contract still had.** Agreed. Phase 2 now keeps
   `coordinatorView`'s response shape (`bundleWhole`, `answer`, `reminder` computed as today), and
   only `may` reads the rule. Phase 3 changes the contract and removes them.
2. **A cycle between `grants.ts` and `consent.ts`.** Agreed. The rule moves to a new
   `peer/coordinator-access.ts`, which imports only `store.ts` and the types. `grants.ts` and
   `consent.ts` both import it, and the bundle constants move there too.
3. **The Playwright peers harness has no real tunnel.** Agreed. Phase 5 now tests the panel drawn
   as through the cloud, with requests carrying the mark the tunnel client stamps, and says plainly
   that this is not a real tunnel. Phase 6 path 9 sends the turn-off down `beta`'s real tunnel with
   the stand-in's `tunnelRequest`, as the cloud's `/t/` proxy does. It checks:
   - `same-origin` JSON is accepted;
   - `cross-site` gives `403`, a form `415`, and `allow` `403 NOT_OVER_TUNNEL`.
4. **No proof that nothing is written.** Agreed. There are now database-state checks:
   - Phase 2, at unit level: after default admission, discovery, reads, a role move and opening a
     4.0.0-shaped database;
   - Phase 6 path 10, end to end: after a fresh connect, the upgrade, and a role move made while
     the role has the default;
   - and that a turned-off switch stays off, with its time, across a new registration.

## Claude (APPROVE), precision gaps, all taken

1. **The Phase 7 grep would fail on untracked spawn files.** It now uses `git grep` (tracked files
   only). `--deny-coordinator` stays where it is documented on purpose.
2. **`postRevoke`'s empty-set 404 fires before the bundle is stored.** Spelled out: the set chosen
   from is what the role has now, the bundle as if stored while the role has the default.
3. **Connect's short-circuits.** Spelled out: steps 2 and 3 apply to every listing outcome but
   `self`, and the running Tower is asked in the cases where today it is not.
4. **Connect recomposes the sentence.** `coordinatorSentence` is one pure function, parameterised
   over the subject and whether to include the connecting why. It is fed from `access.why`,
   `access.since`, `maySentence` and `remoteMessaging`. Times use `toISOString()`, as `peer.ts`'s
   `at()` does.
5. **`afx peer list`: a row or the sentence?** The row, as the spec says. Its coordinator line
   becomes `<may sentence>: <why>`.
6. **Phases 2 and 3 are not separately shippable.** Noted in the summary, with the reason.
7. **`spec-2041-machine-scope-readers.test.ts`** is added to Phase 2's list.
8. **The guard is on the coordinator route only.** The PR body will say so as a decision.

**Suggested cuts:** both kept. Path 2's second run checks that a switch a person turned on under
4.0.0 reads on. G4's rewritten database is cheap at unit level, as the reviewer says.
