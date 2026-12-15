# bugfix-2310: the delivery gate reads a command echoed above its panel as typed text

## Investigate

- **Root cause.** `classifyBuffer` (`servers/render-gate.ts`) calls every located box that holds
  normal-intensity text `user-text`. Claude Code echoes a command above the panel it opens (`❯ /config`), and
  the panel's top rule bounds that echo like a box. #2290 taught the conversation view the difference (the cursor is
  in a box that holds text; a panel's last row says what Esc does) in `composer.ts`, after the gate's verdict. So
  the view says "no box" and everything that goes by the gate's `detail` says "a person is typing": the hold reason,
  the owner notice (an architect's is dropped), the served state and #2294's Stuck item.
- **Measured** on every recorded Claude Code screen, chunk by chunk, macOS and Windows:
  - where a person typed, the settled screen always has the cursor shown and in the box;
  - 20 chunks of one recording are half-drawn frames over a real draft, the cursor hidden and elsewhere. So the
    gate may use the cursor only while it is shown. The footer holds either way;
  - no panel reads as an empty box, and nothing here changes which screens are empty;
  - a permission prompt has the same fault while the turn's prompt is still on screen above it.
- **What a panel is called.** `no-composer-marker`, as `/rewind` already is: "no input box". No new code: #2214's
  words, the notice, the state and the Stuck item already go by it, and older CLIs know it.

## Fix

- The two rules of #2290 are now the gate's (`isTypedText` in `render-gate.ts`, asked only of a screen that is already
  held), and `readBox` takes the gate's word. One copy. `GateProfile.echoesAbovePanels` keeps it to Claude Code, the only
  app it was measured on.
- The cursor counts only while it is shown. A test pins it on the recording with a draft in half-drawn frames.
- Found on the way: an "update waiting" line that Claude Code can draw under an open panel (#2286 recorded it) hid the
  footer from the old last-row rule. The footer is now looked for as #2286 looks for a dialog's.
- 2,214 readings of every recorded screen (Claude Code, codex, agy), before and after: held or deliverable is the same on
  all of them. Five labels change: the two `/config` screens, and three frames of one permission prompt under its echo.
- Eight synthetic gate tests left the cursor shown and outside the box, which no recorded screen with typed text has. Five
  say they model Windows' hidden parked cursor; now they hide it. Their expectations are unchanged.
- The contract check now also asks the gate at each menu it opens. The architect allowed one run on the real
  Claude Code, after the reviews.
- First full run: one failure in 17,363, `bugfix-1871-cloud-identity.test.ts`, which waits on how soon the system reports a
  file write (#2313; nothing to do with this fix). Took its test-only fix, c7b6a8d12, from the sibling branch on the
  architect's word.
- Browser test on a throwaway Tower with the stand-in: a message to an agent at an echoed panel is held as no input box,
  the phone page lists the agent as "No input box found", no key reaches the panel, and the message goes once it closes.
- Seen, not changed: when the forge cannot be read, the Work tab draws that error in place of the whole list, so the
  agents waiting at a dialog disappear from it too. Told the architect.

## Review (PR #2317)

- Codex: approve, no issues. Claude: approve, with points I checked in the code and took:
  - A test now pins that the panel rules never turn an empty box into a hold. Breaking the order fails it.
  - After about 15 s with mail held, a permission prompt under its echo would have been served as "no input box found" in
    place of the agent's own "wants to run ...". That would have been new with this fix. An agent's own ask now wins;
    #2294 has the same rule in its judgment.
  - `afx inbox show` says to close the panel first, and keeps "will not clear on its own" for everything else.
  - Noted in the PR: after a Tower restart, an adopted session with such a panel open can now get the one-row redraw
    request (at most twice) that `/rewind` already got. It is a resize, not a key.
- Second round on the merged tree: both approve. Claude's one useful point taken: an ask that arrives with no words does not
  stand before "no input box found", which says more.

## Checks on the final tree

- Full suite after merging main: 17,410 passed, none failed.
- Contract check, one run on the real Claude Code 2.1.347 (haiku by `--model`, a scratch Tower): every item passes. It
  opened and closed 11 real panels (/resume, /permissions, /mcp, /hooks, /help, /theme, /memory, /export, /tasks,
  /workflows, /config) and the gate called each one `no-composer-marker`. No limit or account dialog came up. 2.1.347 is
  now on the list of checked versions. `/agents` opens no menu on this version.
- Run folders removed; nothing left running.
- Dashboard browser suite and the Windows suites on the merged tree: green.
- The PR's Tower integration tests found one more hand-made draft with the cursor left outside its box
  (`attention.e2e.test.ts`): still held, under the other label. Porch's suite does not run the end-to-end files, so it had
  not shown. That screen and the same one in `send-integration.e2e.test.ts` now put the cursor where the text ends;
  expectations unchanged.
- All PR checks green on the head with that test fix. Requested the `pr` gate; waiting for the human's word.
- The owner approved (main-290), on the condition that main is merged in and every check is green first time. Main merged
  with no conflict. On the merged tree: the hash generator changed nothing; the type check is clean; the 10 test files
  around the change (413 tests), both end-to-end files (12) and the two browser tests at a panel pass; all 2,214 recorded
  readings give the same held or deliverable as before the fix, with the same five labels. Waiting for the architect to
  read the merge before `porch approve`.
- Main moved (PR 2297, a guard against tests that write executables). Merged again, no conflict. On that tree: the guard,
  the type check, the 10 test files around the change, both end-to-end files and the two browser tests pass; the 2,214
  readings are unchanged. The bugfix-1871 cherry-pick stays: main's copy of that test is still the old one.

## Merge

- Every PR check on 77d52e958 green on its first attempt. The `pr` gate approved on the human's word (main-290, relayed by
  the architect), and porch's final record written. Main had moved again (PR 2318) and merged cleanly; on the architect's
  word it was not taken. Merging with a merge commit, at the head porch names after this entry.
