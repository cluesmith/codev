# air-2460 thread: conversation input attachments beyond images

## 2026-12-18: read before building

The owner reported it from his phone: the attach control seems tied to images and rules out PDFs.
The architect's brief asks for the same control, no explaining text, a non-image shown in the strip
as its name and size, a per-harness answer on PDFs at the gate, and a report before building on
anything in the issue's design that is wrong.

What the code shows:

- **The conversation view's delivery is built on Claude Code's image placeholder.** Tower writes each
  image as a bracketed paste of its path, then waits for `[Image #N]` (`deliver-line.ts`,
  `waitForPlaceholders`). With no placeholder the line ends `image-not-attached`, with no Enter.
  Claude Code makes no placeholder for a PDF or a text path, so "the agent receives the path as it
  does for an image" cannot be the same write. A document has to go in as text in the line. The page
  then has to read it back: `pending.ts` matches a sent line to its record by the leading
  placeholders, and `Prompt.tsx` draws the record.
- **The terminal view pastes but has no drop handler.** Its own image list (`Terminal.tsx`, which
  also names BMP, a type Tower refuses) serves paste only.
- **Only Claude Code takes attachments in the conversation view.** The line channel refuses a line
  with attachments for any other agent. The terminal view's paste reaches any harness as a plain path.
- **Size:** across the shared list, the route, the own-upload check, delivery, record matching and
  drawing, the strip and tests, I estimate 700 to 900 lines, past AIR.

Sent to the architect: the delivery decision the issue does not make (I recommend a plain path on its
own line after the text; not `@path`, which would read the whole file into the prompt), the unmeasured
slash-command risk for a line that holds only a document, terminal drop left out, and a
recommendation to escalate to ASPIR. Waiting for the word before building.

## 2026-12-18: the ruling, and what was built

The architect's ruling: a document is written as text in the line, after the person's own text, one
per line as `Attached: <path>`. Never `@path`. The leading word settles the slash question, so it was
not measured. Images keep the placeholder path exactly as before. The terminal's paste takes the same
list; no terminal drop. The project stays on AIR at the larger size. Stop if delivery needs more than
one new write.

What was built:

- **One list in codev-types** (`ATTACHMENT_TYPES`). The picker's `accept`, the box's check, the
  terminal's paste and Tower's route all read it.
- **Tower decides by its own check** (`uploadExtension`): image and PDF by their first bytes; text
  only under a name with a text extension, valid UTF-8 and no NUL; anything else is a 415 that names
  what can be attached and says office files cannot.
- **The stored name:** a document is kept as `paste-<uuid>-<name made safe>.<ext>` (`uploadStem`:
  last path part, accents folded, anything else a dash, at most 60). The kind of a stored path is
  read from its name (`uploadKind`), by Tower and the page alike.
- **Delivery needed no new write.** `line-channel.ts` composes the line (`withAttached`) and passes
  only the images as images; `deliver-line.ts` types the composed text under the same lock and gate.
  Its only change is that `ENDS_IN_AT_WORD` moved to codev-types, so the composer and the writer share it.
- **Matching:** the page composes the same text to compare with the record. `items.ts` lifts the
  trailing `Attached:` lines out of a recorded prompt (`splitAttached`), only for paths named as the
  route names them, so a person typing "Attached: /etc/passwd" stays text.
- **Drawing:** a document is a chip with its name and size, in the strip and in the sent line. A
  recorded prompt shows the name from the path, and the size while the page still holds its copy.
  Nothing serves a document back, so the "served as an attachment" rule has nothing to act on.
- One cap of four attachments per line, images and documents together. Notices say "images" when
  every attachment is one, else "files".

Per harness, from their docs and our code: Claude Code's Read tool reads a PDF (long ones in page
ranges). OpenCode's `read` tool passes PDFs to the model. Codex documents image inputs only, and no
PDF reading. The conversation view sends attachments to Claude Code alone; the terminal's paste
gives any harness the plain path.

Found on a real Tower: the box sent the file's name for images too, so an image's upload URL gained
`?name=`. The real-Tower driver matches the route's URL exactly and its scripted failures stopped
firing. Images need no name (Tower keeps them by id alone), and the issue says images behave exactly
as before, so only a document is uploaded with its name, from the box and from the terminal.

Pictures for the gate: main's taken from a `git archive` snapshot of main in my scratch folder (no
git worktree), with a scratch-only copy of the same steps; mine from `conversation-screenshots.spec.ts`.
Both in `codev/reviews/air-2460/`, phone width first.

## 2026-12-18: PR #2463 and its consultation

Codex REQUEST_CHANGES, Claude COMMENT. Fixed:
- The 64 KiB line limit now holds for the line as written (text plus each document's path), on the
  page and on Tower, with boundary tests (Codex).
- A typed `Attached:` line is lifted as a document only when its path is in a folder named as Tower's
  uploads folder (`paste-images`), as well as named as Tower names a document (Codex).
- The page's check takes text only by a listed extension, as Tower does, so a `README` stated as
  `text/plain` is refused in the box, not after an upload (Claude).
- A queued line draws its documents by name, not the raw `Attached:` lines (Claude).
- A stray blank line in `deliver-line.ts` (Claude).
Not changed: the terminal's clipboard-read path uploads a PDF with no name (a clipboard blob has
none), so it is kept as `paste-<uuid>-file.pdf`. A path with spaces in the account's folder stays
one line after `Attached: `, so it is not ambiguous.

## 2026-12-18: the gate runs

- dashboard-e2e on the first gate head failed its terminal paste-limit step: `bugfix-2161-paste-limit`
  still expected Tower's old refusal ("Not an image: PNG, JPEG, GIF or WebP only"). My miss: I grepped
  the unit tests for the old wording, not the e2e folder. Fixed, with the page tests that mocked the
  old text; the suite passes on a throwaway Tower (12/12). That run was cancelled and dispatched again.
- Windows (on demand): one unit test times out on Windows, twice in a row:
  `spec-2296-tell.test.ts` > "Issue #2448 — a made-up day replayed" (43 s against 30 s). It came with
  #2448 on main and touches nothing of this change. Left running; named in the PR. The ARM probe failed
  once (a PowerShell process query) and passed on the re-run.

## 2026-12-19: integration review
Fast-forwarded to the remote builder head on the new machine. Restored the draft-token
JSDoc, kept nameless image labels and gave nameless documents the file fallback, numbered
duplicate document controls, and corrected the document preflight and generic route 413
wording. Added regression coverage and documented ownership sniffing and bracketed paste.
The PR gate remains pending; #2474 must land before the post-merge check and dashboard run.

## 2026-12-19: owner approval
Merged main after #2474 and dispatched Dashboard E2E on aedd6dcf4 (run 50470466093).
The build and focused attachment suites passed locally; the broad local suite hit
three pre-existing PATH expectations with /usr/bin/node and the unchanged stream
window-queue assertion (reproduced on retry). The architect reported CLEAR with
12 checks on aedd6dcf4 and relayed the owner's explicit merge approval (main-429).
Recheck the final Porch head against live main before merging.
