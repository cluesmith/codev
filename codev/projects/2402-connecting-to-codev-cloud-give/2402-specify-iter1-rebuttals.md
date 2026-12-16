# Spec 2402, specify iteration 1: answers to the reviews

The working-tree warnings on both lanes came from my own edits during the round. While the reviews
ran, the architect sent five changes, and I made them at the same time. Those are listed last.

## Claude (REQUEST_CHANGES)

1. **A revoke after a deny widened the role.** Agreed; this was a real hole. The revoke row now
   says: with a no recorded, a revoke stores, removes and records nothing, and is refused
   `NOT_FOUND` with the denied sentence, so a revoke can never clear a no. Test 11 covers it.
   Under the architect's rule (below), "the role has the default" means no answer and nothing
   stored under this registration. So a denied role, or one with any answer, never gets the bundle
   stored by a revoke.
2. **The connect table's order contradicted what it needed.** Agreed. The table is replaced by a
   real order:
   1. the listing names this Tower;
   2. the running Tower cannot say (one sentence, with a reason slot), whatever the listing said;
   3. otherwise, the display's own composed sentence (subject from the listing, may and why from
      the rule, the command), with the switch note appended when the switch reads off.

   This resolves both unresolved pairs: listing unreadable with Tower down falls to step 2, and a
   no with the switch off shows both.
3. **`Sec-Fetch-Site` through the tunnel.** Agreed. Assumptions now state:
   - the page and its call share one origin under `/t/<slug>/`;
   - the cloud forwards the header, as the Spec 1869 tunnel tests show;
   - the stand-in cannot prove what the live service does, so the PR names that as not checked
     (this work runs no Tower against the live service);
   - if the header were dropped, the JSON check still refuses a form;
   - why `none` is refused for this POST, unlike 1869's page load.
4. **Connect's `--a-human-explicitly-approved-this` left dangling.** Agreed: removed with
   `--allow-coordinator`, stated in the connect section.
5. **`gamma` and the other owner's Tower under "two scratch Towers".** Agreed. They are now
   described as Tower records at the stand-in, whose relay calls the test makes with their own
   keys. The Assumptions name the stand-in methods (`addAccount`, `addTower`, `setCoordinator`), and
   the plan confirms that a relay call can be made for a record with no Tower process.
6. **`access.why: "off"` collides with the switch.** Agreed: renamed `denied`, with a note that it
   says nothing of the switch. (Codex raised the same.)
7. **The default-on switch also widens sending.** Agreed: the risk row says so.
8. **`REMOTE_OFF_NOTE` is reworded but called existing.** Agreed: the spec now says it rewords
   today's note wherever it is printed.

**Suggested cuts:**
- **The pre-sign-in check for `--deny-coordinator`.** Kept. The option exists so a person can
  connect with the coordinator off. Without the check, a connect with Tower stopped would leave a
  window, when Tower next starts, in which the default applies against the person's stated no. The
  check is one call to a Tower that is not yet signed in anywhere.
- **`<time>` in the whys.** Kept. The architect accepted these words, and others repeat them. The
  time is the recorded answer's time, which already exists, or the latest `updatedAt` of the
  stored grants. `since` is one field on one object that two responses embed.
- **The three not-running clauses.** Taken in part: one sentence with a `<reason>` slot.

## Codex (COMMENT)

1. **Which response gains `coordinator`.** Clarified: `PeerTowersResponse` gains it, which
   `PeerPanelResponse` extends, and `PeerStatusResponse` gains it for `afx tower status`. So
   `afx peer list --json` carries it too, on purpose.
2. **`access.since` with several grants.** Defined: the recorded answer's time when there is an
   answer (which covers the 2125-era allow-then-revoke rows), else the latest `updatedAt`, else
   `null`.
3. **`off` means denial, not the switch.** Renamed `denied`, as above.
4. **Media-type parameters.** Stated: compared case-insensitively without parameters, so
   `application/json; charset=utf-8` is accepted.
5. **Cut the "guard tests against a deliberately wrong rule".** Not cut. The architect asked for
   exactly this: write the never-happen tests first and watch them fail against a wrong rule. Its
   cost is one run during development, and it shows the tests can fail.

## The architect's five changes (2026-12-16, during the round)

1. **The stricter rule.** If any answer is recorded under this registration, or any role grant is
   stored under it, the role may do exactly what is stored, and nothing stored means nothing.
   Otherwise the bundle. It closes the two ways a choice fell back to the bundle:
   - a workspace removed under the role's only grant;
   - a yes followed by a revoke of everything.

   `allow` stores the bundle, as under 2125. Success criteria and tests cover both.
2. **Released Towers do change.** A 4.0.0 Tower that upgrades gets the default when its account
   names a coordinator, and its untouched switch reads on. The problem statement says so, and the
   release notes' upgrade part (now required) names both changes with their turn-off commands.
3. **The undo is the short command.** `afx peer coordinator allow` confirms at a terminal and needs
   the flag only off one. Every line names the short command. `afx peer on` keeps its flag, since
   it needs it at a terminal today.
4. **`allow` with messaging off** prints one line saying the coordinator is still refused and
   naming `afx peer on`.
5. **After an upgrade, nothing prints.** `afx tower status` and the Peers panel carry the sentence;
   the release notes carry the rest. No Attention item.
