# Phase 6, iteration 1: rebuttal

## Codex (REQUEST_CHANGES): a stopped workspace's unsent drafts become invisible

**Accepted, fixed** (e718f3945). Codex is right, and R3 decides it: a draft whose item left the list
before it was sent is held at the top of the list, with Discard, until the person discards it. When a
workspace stopped and left the decisions read, the Site list kept its drafts as active drafts (my "its
drafts wait for it"), with no row left to show them and no way to discard them.

- The ruling store (`useRulingState` / `reconcile` in workspace-views) now takes why there is no
  document when it is known to be gone, `'file-missing' | 'workspace-stopped'`, or null while there is
  simply nothing read yet (which keeps drafts, as before). It used to take a `fileMissing` boolean.
- `rulingInputs(null)` (a workspace the read no longer lists) gives `'workspace-stopped'`, so every
  unsent draft of that workspace is held at the top of the list under its name.
- A new held reason reads "Its workspace is no longer running, so this draft was not sent." The two
  existing wordings would be untrue here ("The decisions file is gone"; "no longer under `## Open`"). Only
  a page listing several workspaces can produce it, so the Decisions tab's behaviour and wording are
  unchanged (it passes `'file-missing'` where it passed `true`).
- Tests: workspace-views `decisionsPieces.test.tsx` ("holds a draft when its workspace stops, saying so,
  until it is discarded"); apps/web `DecisionsPanel.test.tsx` ("holds an unsent draft when its workspace
  stops and leaves the read, until discarded"), the case Codex described; `decisionsList.test.ts` covers
  `rulingInputs(null)`.

Left as it was, deliberately: a running workspace whose decisions file cannot be read (an I/O error)
keeps its drafts waiting rather than held. A passing read error should not move someone's draft out of
their hands; its note line says why that workspace's items are missing, and the drafts return with the
next good read.

## Claude (APPROVE): non-blocking notes

Taken in place (c43e0276f):

2. **The tree was rebuilt on every decisions read.** Each read is a new object, so the counts changed
   identity every 2 s. They are now kept while their content is the same (`sameDecisionCounts`, tested).
3. **The anchor counted occurrences, not listed rows.** An id's anchor is now its first listed row in its
   workspace, so a ruled first occurrence no longer leaves the id without one (tested).
4. **Initial expansion was fixed by the first list seen.** It is now decided when the list first holds
   items, so a lone decision arriving on an empty list opens (R3); once decided, what the person opens
   or closes stands (tested).
5. **An item with its own problem in the Site list.** Tested: a duplicated id shows read-only with the
   tab's words and no Submit.

Kept for the PR body (note 1): a stopped workspace's row carries no Dashboard or IDE icon. R7 lists its
row as name, chip and Start, and R9 says every workspace row has the two icons; the rows follow R7 (a
stopped workspace has no dashboard to open, and R19b's hatch also links only running ones). The PR
names it for the architect to rule on.

The "repository moved" warning on Claude's review is the codex fix (e718f3945), committed while it was
reviewing; its notes describe the commit before that one, and the fix touched only the held-draft path.
