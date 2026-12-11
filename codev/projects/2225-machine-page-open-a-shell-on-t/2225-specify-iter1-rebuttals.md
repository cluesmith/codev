# Specify, iteration 1: answers to the reviews

Codex: REQUEST_CHANGES. Claude: COMMENT. The spec is changed at c53dc5bfc.

## Codex

1. **Closing through the older terminal route conflicts with the safety rules.** Right, and the most
   useful finding: that route deletes the record even when the process outlived the kill. The spec now
   says `DELETE /api/terminals/<id>` does exactly what the new route does for a machine shell, and a
   criterion asserts it keeps the record of one that can't be ended.
2. **Numbering and order after a rename.** Accepted. A shell keeps its number whatever it is renamed
   to; the list is ordered by number; the number is stored as the role. Renames are one at a time, and
   a first name that clashes with a renamed shell's takes the next free number.
3. **Cut the workspace-shell port fix.** Kept. The architect accepted it. It is one line, and without
   it `afx` in a scratch Tower's shell talks to the live Tower.

## Claude

1. **Requirements with no criterion.** Accepted: rename, deletion by the existing route, the adjacent
   fix and the remembered entry each have one now.
2. **The home directory isn't pinned.** Accepted: the account Tower runs as, `$HOME` or `USERPROFILE`,
   and not the Machine Manager's own directory.
3. **Numbering after a rename.** As Codex 2.
4. **The limit is checked before anything starts.** Accepted, said.
5. **"+ Shell" with the accessible name "Open a shell on this machine".** Kept: the architect asked
   for that wording. The point (a voice user says what they see) is put to the architect.
6. **"Not signed in" against "Not started".** Accepted: the strip uses the words the Machine Manager's
   line begins with.
7. **201 where the workspace route gives 200.** Deliberate; no change.

Cuts offered: the 30-second wait between retries is kept, and the spec now says why (Tower holds a lost
connection's terminal for 30 seconds, and a reconnect inside that would be dropped with it). The
16-character figure is gone. The "has ended" line stays, as the reviewer advises.

The note that `GET /api/terminals/<id>` serves any terminal to a key-holder is now in the spec.
