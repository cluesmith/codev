# Spec 2337, review iteration 1: answers to the reviews

Claude approved, with notes and nothing blocking. Codex asked for changes on four points. One is a
requirement this project leaves to the release's contract check, by the architect's decision. It is
answered below and named in the gate message for the architect and the human to accept or refuse. The
other three are done.

## Codex (REQUEST_CHANGES)

1. **SC13 is unmet.** True, and the review says so. `input-line-image` passes on the stand-in. The one
   real contract run, made on the architect's word, stopped at its fourth prompt on an account dialog,
   before it reached this item. After that run, the architect decided there would be no further real run
   in this project, so I cannot close SC13 here.

   Two things make shipping safe without it:
   - **R4.2.** A Claude Code that does not attach a pasted path gets `image-not-attached`, with no text
     and no Enter written. A path is never sent as words.
   - **The release's contract check.** It runs `input-line-image` against each Claude Code version
     before the page treats that version as checked.

   SC12, the real session from the page, did pass on a real Claude Code: one prompt holding the image,
   and a reply naming it. I have not amended the approved spec myself. Whether SC13 may be left to the
   release's check is the gate's question, and the gate message asks it in words.
2. **No CI on the head after the merge of main.** Done. dashboard-e2e (Chromium, Firefox, WebKit, stub
   and real Tower), Tests and CLI Integration run on the PR's head. The PR body and the thread give their
   results.
3. **No Windows run for the platform code.** Done. `windows.yml` was dispatched on the head with
   `suites=true`; it covers the folder's mode and owner checks (skipped on Windows by design), the boot
   sweep, and the attachment path checks (`realpathSync`, `path.isAbsolute`). The run is linked in the
   PR.
4. **The review's consultation section was a placeholder.** Filled in.

## Claude (APPROVE), notes

- **`holdsOnlyImages` is exact.** Kept as it is, on purpose: it was tightened in phase 5 so that an
  image Claude Code attaches late, after a Stop, cannot stand in for the next line's. If a later Claude
  Code drew something beside the placeholder, good lines would be refused rather than sent wrong, and the
  release's contract check would show it.
- **A sweep resets the folder's mode.** A line on `sweepPasteImages` now says so.
- **SC13 needs explicit acceptance.** Named in the gate message.
