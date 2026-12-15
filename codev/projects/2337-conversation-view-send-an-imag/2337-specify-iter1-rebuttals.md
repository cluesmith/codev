# Spec 2337, specify iteration 1: answers to the reviews

Both reviewers asked for changes; every point was taken and the spec revised. The architect's answers of
2026-12-15 (four images and up to 5 s each accepted; look at Stop again; keep the terminal view and VS Code
working with a test each; never sweep a fresh paste) were folded in at the same time.

## Codex (REQUEST_CHANGES)

1. **R1.3 not implementable on Windows.** Agreed. R1.3 now says the mode and owner checks are for macOS
   and Linux, and that on Windows the folder takes the private access of the account's profile it lies
   in, with no mode or owner checked. SC7 skips those cases on Windows.
2. **R3.8 keeps a stale capability after a downgrade.** Agreed. Each connection's `input-ready` now
   decides afresh: the last answer stands only while a new connection has not answered (no flicker on a
   reconnect), and an answer without `images: true` disables the button at once.
3. **Literal `[Image #N]` in the person's text.** Agreed. Matching (R5.2), Press Enter (R5.7) and drawing
   (R6.3, R6.4) now take off exactly as many **leading** placeholders as the line has images (Tower pastes
   the images first, so they lead); a placeholder anywhere else stays text and must match.
4. **A predictable `/tmp` folder can be squatted.** Agreed, and the fix is stronger than a caveat: uploads
   now go to `<Tower's state folder>/paste-images` (`AGENT_FARM_DIR`, `~/.agent-farm` by default), inside
   the account's own folder, which no other account can create first or read. The shared temporary
   folder is no longer used; the old `codev-paste` files are left as they are. E5 and R1.3 say so.
5. **Drop has no success criterion.** Kept, and SC2 now drops two image files on the box and expects both
   attached. It is the paste path's own code (the issue allows it "if it costs little").

## Claude (REQUEST_CHANGES)

1. **Placeholder count over a word-wrapped box.** Agreed. R4.1 now counts placeholders with all white
   space taken out of the box's text (as `holdsLine` compares), since `[Image` and `#3]` can fall on two
   rows; SC6 and the test scenarios add four placeholders wrapped at 40 columns.
2. **A path drawn as text is no reason to stop early.** Agreed. R4.2 now says so in as many words: a good
   image shows that way until Claude Code has read it (2.2 s measured for the large one); Tower waits the
   whole `IMAGE_ATTACH_WAIT_MS`, and only a cancel, an operator passing or a failed write ends it sooner.
   SC6 checks it.
3. **R4.4 left out Tower's own input settle.** Agreed. R4.4 now counts each image's paste, the 300 ms
   input settle and the readings: about 0.4 s for a small image, about 2.5 s near the limit; four small
   about 3.5 s, four large about 12 s, 21.8 s at the very worst. The 5 s is measured from the paste, the
   settle inside it.
4. **R1.3 overstated that accounts cannot block each other.** Superseded by codex point 4: the folder is
   now inside the account's own state folder, which another account cannot create or squat. R1.3 still
   fails loudly (no fallback) if the folder is a link or another owner's.
5. **What the existing callers show for the new 415.** Agreed. R1.2 now says: VS Code already shows the
   route's reason (`Image upload failed: <reason>`); the terminal view's notice gains it too where today
   it says only "Image upload failed". SC7a tests both callers against the new route (also the
   architect's ask).
6. **Trimmed `/` test on the page, untrimmed at Tower.** Agreed. R2.2 and R3.7 both test the text as
   `cleanLine` leaves it, trimmed.

**Cuts suggested:** `image-missing` is kept: the files are now swept after a day (the architect's ask
keeps the sweep), so an image attached in a page left open that long does go missing, and Try again from
the page's own copy is the cheap way back. R6.3 is kept, for the reason the reviewer gives (D3's
unchanging shape).

## The architect's answers, folded in

- **The limit said in place** (R3.5): "photo-5.jpg not attached: at most 4 images in one line". Never
  dropped silently.
- **Stop while the page's own line is still attaching** (R4.8, E6, SC14): decided to cancel, because it
  costs little (the hold already checks between images for an operator passing; emptying uses the existing
  Clear it keys). The line writes nothing more, empties what it wrote, answers `cancelled`, and comes back
  with its images; no Esc is written. After its Enter, Stop is an ordinary Stop; another page's Stop never
  cancels it.
- **The terminal view and VS Code keep working** (R1.2, SC7a), with a test each.
- **A fresh paste is never swept** (R1.5, SC7): a file's age is its own, from its upload; a sweep a moment
  after a paste leaves it.
