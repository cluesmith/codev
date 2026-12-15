# Specification: Conversation view: send an image by paste or upload

Issue #2337. The owner's words: "We need to support image upload and paste in conversation mode."

This takes image paste (Spec 2136's R8.12, planned for step 3, issue #2142) out of step 3 so it does
not wait for the rest of that step, and adds upload from the device, which Spec 2136 does not have.
Spec 2136's and Spec 2141's numbers (R8.8, detail 4, C4, D1, SC2.18) are theirs; this spec does not copy
their text, so it cannot drift from it. Where this spec changes approved text, the table below says so.

## Changes to approved text

| # | The approved text | Here | Why |
|---|---|---|---|
| **E1** | Spec 2136 R8.12: paste only, a "chip" in the box | Paste **and** a button that opens the device's own picker, and drop onto the box; each image a thumbnail with a remove control (Desired State) | The issue: on a phone no image can be pasted, so upload is the way there |
| **E2** | R8.12: "While disconnected the image is not uploaded and the box says so" | An image is uploaded when it is attached, whatever the state of the terminal's connection; only sending needs that connection | The upload is an HTTP request of its own (the terminal view's route), not a frame on the terminal's connection: refusing an upload that would succeed helps nobody, and the line itself is still refused while not connected (R8.9) |
| **E3** | R8.12: Tower pastes each path "then the text, then Enter" | The same order, and Tower also **waits, after each path, until Claude Code shows the image attached** before writing on, and refuses rather than presses Enter when it does not (R4) | Measured, not assumed (Measurements) |
| **E4** | Spec 2141 detail 7: the line's hold of the lock is under 2 s, and the page waits 10 s for its answer | A line with images holds it under 2 s plus up to 5 s per image (R4.4), and the page waits 10 s plus 5 s per image | Measured: Claude Code takes 0.1 s to attach a small image and 2.2 s for one near the size limit, inside the same hold |
| **E5** | The paste route today accepts any body, writes to a shared temporary folder readable by other local accounts where it is shared, and keeps files indefinitely | It takes only PNG, JPEG, GIF and WebP, writes owner-only files in Tower's own state folder, and removes them after a day (R1) | The issue's "a file that is not an image" refusal, and its "how long an uploaded file is kept, and that nothing of it is served to anyone but the owner's own page" |
| **E6** | Spec 2141 C3 and D1: Stop is enabled only while the agent works, and always sends Esc (when the screen shows it working) | Stop is also enabled while this page's own line with images is still being written, and then **cancels that line** instead (R4.8) | The architect (2026-12-15): a person who presses Stop while their line is still attaching images most likely wants that line not sent. Without it, Stop would answer "try again" for up to about 10 s, and then, if the agent was working, stop the agent's turn rather than the line |

## Problem Statement

A person using the conversation view (Spec 2136) cannot send the agent an image. The terminal view takes
a pasted image (issue #252): the page uploads it to Tower and pastes the returned path into Claude Code,
which attaches the image. The conversation view's box (Spec 2141) takes only text. On a phone, where the
conversation view is the usable view and the terminal is a narrow screen of wrapped text, this means no
image can be sent at all: no screenshot of a bug, no photo of a whiteboard, no picture of a design.

## Current State

- **The terminal view** handles a paste holding an image (`Terminal.tsx`): it uploads the image's bytes to
  `POST <workspace>/api/paste-image`, shows `[Uploading image...]`, then pastes the returned path into the
  terminal with xterm's paste (a bracketed paste of the path alone). Claude Code shows `[Image #1]` in its
  box. An image over `PASTE_IMAGE_MAX_BYTES` (10 MiB, `packages/types/src/paste-image.ts`) is refused by
  the page before sending and by Tower with 413 (#2161). The VS Code extension and the SDK use the same
  route and limit.
- **The route** (`tower-routes.ts`) writes the body to `<os temp folder>/codev-paste/paste-<uuid>.<ext>`,
  the extension taken from the `Content-Type` header (`.png` for anything it does not know), and answers
  `{ "path": … }`. It does not check that the body is an image. Nothing ever removes the files. They are
  created with the default modes (folder 0755, file 0644 under the usual umask): where the temporary
  folder is shared between accounts (`/tmp` on Linux), another local account can read them. No route
  serves them.
- **The conversation view's box** (`InputBox.tsx`) sends a `line` frame on the terminal's own connection.
  `LinePayload` already has `attachments?: string[]`, reserved for step 3: Tower answers a `line` that
  carries any with `rejected` ("attachments are not taken"). Tower writes a line under the per-terminal
  lock, on a settled reading of an empty box, typed in pieces (Spec 2141 detail 11), then Enter.
- **Images in the conversation.** Tower passes an image block in the record as a placeholder, never its
  data (Spec 2136 R4.3). The page draws each as "An image: shown only in the terminal."
- **A paste into the box** today puts text only: a pasted image is ignored by the textarea.

## Measurements: how an image and a line reach Claude Code as one prompt

Measured 2026-12-14 on a real session, not assumed from the terminal view: the person's own unmodified
Claude Code **2.1.347**, `--model haiku` on its command line, on a scratch Tower (its own port, state
folder and shellper socket folder; never the live Tower), driven over the terminal's socket. Each image
was uploaded through the scratch Tower's own `paste-image` route, and its path written as the terminal
view writes it: one bracketed paste holding the path alone. The script and results are in
`codev/experiments/2337-image-measurements/`.

| Turn | Written | Claude Code's box before Enter | Record | Reply |
|---|---|---|---|---|
| `one-image` | path; placeholder awaited (**22 ms**); text typed; Enter | `[Image #1] marker-a …` | **one** `user` entry: a `text` block `[Image #1] marker-a …`, then one `image` block (base64, `image/png`) | "Solid red square on a white background." |
| `one-image-no-wait` | path; text typed 15 ms later; Enter | `[Image #2] marker-b …` | the same shape | "Red square on white." |
| `two-images` | path, placeholder (**64 ms**), path, placeholder (**66 ms**), text, Enter | `[Image #3] [Image #4] marker-c …` | one `user` entry: the text block, then both `image` blocks **in the order pasted** | "1. Red square 2. Blue triangle" |
| `two-images-no-wait` | two pastes 15 ms apart, text, Enter | `[Image #5] [Image #6] marker-d …` | the same, in order | "1. Blue triangle 2. Red square" |
| `image-only` | path (**107 ms**), Enter, no text | `[Image #7]` | a `text` block `[Image #7]` and the `image` block: sent | "Blue triangle on white." |
| `file-removed-before-enter` | path (64 ms); the file deleted; text; Enter | `[Image #8] marker-e …` | **still attached**: the image was read at the paste | "Red square on white." |
| `queued` | while a reply streamed: path (40 ms), text, Enter; the file deleted at once | `[Image #9] marker-f …` | `enqueue` whose `content` is the string `[Image #9] marker-f …` (no image in it); `dequeue` after the turn; then a `user` entry with the text block and the image | "Blue triangle on white." |
| `stop-hand-back` | path (21 ms), text, Enter, Esc 250 ms later | after Esc: `[Image #10] marker-g …`, back in the box | the prompt (text and image) | — (stopped) |
| (Clear it) | Ctrl+U, then Backspace and Ctrl+U, as Tower's `clear-composer` | emptied in **2** presses | — | — |
| `after-clear` | a new path | `[Image #11]`: numbering goes on; the cleared image is gone | — | — |
| `missing-file` | a path to no file | the **path as text**; no placeholder in 2.5 s | — | — |
| `not-an-image` | a path to an uploaded text file | the **path as text**; no placeholder in 2.5 s | — | — |
| `large-image` | a 9.7 MB PNG of noise (just under the 10 MiB limit), placeholder awaited (**2,209 ms**), text, Enter | `[Image #1] marker-h …` | one `user` entry, the image **re-encoded by Claude Code as JPEG** (about 0.5 MB) | "Colorful static noise over gray." |

Every prompt was also followed by an `isMeta` `user` entry, `[Image: source: <path>]`, one text block per
image. Spec 2136's allowlist drops `isMeta` entries (R4.1), so a path never reaches a page.

**What this settles:**

1. **One prompt.** Each path pasted alone, then the text, then Enter, is one prompt: one record entry, the
   placeholders at the start of its text and the images after it, in the order pasted. Approach 1 below.
2. **Read at the paste.** Claude Code reads the file when the path is pasted, not at Enter; a queued line
   and a handed-back prompt hold the image without the file. So removing an upload later (R1.5) changes
   nothing already pasted.
3. **The placeholder is the proof.** A path to no file, or to a file that is not an image, stays in the box
   as text, which Enter would send as words. Waiting for the placeholder (R4.1) is what tells attached
   from not. Claude Code showed it within 21–107 ms for small images, and after **2.2 s** for one near the
   size limit, which it re-encodes first (the machine was busy for both runs). Not waiting worked for
   small images, but nothing then tells a path Claude Code did not take; so Tower waits.
4. **Queued and handed back.** A queued line's `enqueue` holds only its text with the placeholders; its
   later prompt holds the images. Stop hands `[Image #N] text` back to Claude Code's box; Clear it's keys
   empty it, image included.

## Desired State

At the bottom of the conversation, on a phone and on a desktop:

1. **Paste.** An image pasted into the box is attached to the line being written. Text pasted with it goes
   into the box as text, at the caret, as a plain-text paste would.
2. **Upload.** One button at the start of the box's row opens the device's own picker (on a phone:
   photos, camera, files), for one or more images. No panel, no settings.
3. **Drop.** An image dropped onto the box is attached as a pasted one is (desktop; it is the same path).
4. **Before sending,** each attached image shows in the box, above the text, as a small thumbnail with a
   control that removes it, in the order attached. Up to the limit (R3.5) may be attached.
5. **Send** sends the text and its images together, as one prompt, under the same per-terminal lock and
   the same refusals as any line from the box. A line may be images alone.
6. **After sending,** the person's prompt in the conversation shows its images as thumbnails beside its
   text, from the moment it is sent (Sending, Queued, Sent: Spec 2141 D3), and still when the record
   shows the prompt. After a reload, the page no longer holds the images: the prompt then says, for each
   image, that one was sent (R6.4).
7. **Refusals are loud and in place**: an image over 10 MiB, a file that is not a PNG, JPEG, GIF or WebP,
   an upload that fails, too many images. The text the person wrote is never lost by a refused image, and
   a line refused for any reason comes back with its images.
8. **Where images cannot go,** the button says so instead of seeming to work: a Tower too old to take
   images, or an agent that cannot take them.

## Requirements

### R1. The upload route (the terminal view's, reused)

1. **Unchanged:** `POST <workspace prefix>/api/paste-image`, the same key, the body the image's bytes, the
   answer `200 { "path": "<absolute path>" }`, the same limit (`PASTE_IMAGE_MAX_BYTES`, refused with
   413 as #2161 made it). One limit, one place: the page, the SDK and Tower read the one constant.
2. **Only images Claude Code takes.** Tower reads the body's first bytes: PNG (`89 50 4E 47 0D 0A 1A 0A`),
   JPEG (`FF D8 FF`), GIF (`GIF87a` or `GIF89a`), WebP (`RIFF`, 4 bytes, `WEBP`). Anything else, an empty
   body included, is refused with `415 { "error": "Not an image: PNG, JPEG, GIF or WebP only" }` and
   nothing is written. The file's extension comes from what the bytes are, not from `Content-Type`.
   These are the four types the Claude API takes; the terminal view and VS Code get the same check
   (today a non-image body is stored as `.png` and pasted into Claude Code). What they show for it: VS
   Code already shows the route's reason (`Image upload failed: <reason>`); the terminal view's notice
   gains it too (`[Image upload failed: Not an image: PNG, JPEG, GIF or WebP only]`) where today it says
   only "Image upload failed". VS Code always sends PNG, and the terminal view sends what the clipboard
   holds, so both keep working for every image they send today.
3. **Owner-only, in Tower's own state folder.** Uploads go to `<Tower's state folder>/paste-images`
   (`AGENT_FARM_DIR`: `~/.agent-farm` unless `CODEV_AGENT_FARM_DIR` names another), not the shared
   temporary folder: a folder inside the account's own, which no other account can create first or read.
   On macOS and Linux it is created with mode 0700 and each file with 0600; an existing one is used only if
   it is a real folder (not a link) owned by Tower's account, and Tower sets its mode to 0700; otherwise
   the upload fails with 500 and an error naming the folder, and nothing is written (no fallback folder).
   On Windows the folder takes the private access of the account's profile it lies in; no mode or owner is
   checked there. Files the route wrote before this change, in `<temporary folder>/codev-paste`, are left
   as they are. Claude Code attaches an image from any path a paste names (the real session, SC12, runs
   with this folder).
4. **Never served.** No Tower route reads that folder; the route's answer is the path alone. The page
   draws thumbnails from its own copy of the image (R6), never by fetching it back.
5. **Kept one day.** Tower removes files in that folder whose names are the route's own
   (`paste-<uuid>.<png|jpg|gif|webp>`, as it names them today and after this change) and whose last
   change is more than 24 hours old: when Tower starts, and then every hour while it runs. So a file lives
   at most about 25 hours while Tower runs; one left while Tower is stopped goes at its next start.
   Nothing else in the folder, or in the temporary folder, is touched. Claude Code reads an image when
   its path is pasted (Measurements), so a file removed after that changes nothing for a prompt already
   sent, queued or handed back. Uploads from the terminal view and VS Code are the same route's files and
   get the same bound. **A fresh upload is never swept:** the age is the file's own, from its upload, so an
   image pasted into a terminal a moment before a sweep is a moment old and stays, under any prompt still
   being written (and a harness other than Claude Code, which might read the file only when its prompt is
   sent, has a day).

### R2. The line carries its images

1. `LinePayload.attachments` (exists, reserved): the paths the upload returned, in the order attached, at
   most `LINE_IMAGES_MAX` (R3.5). `text` may then be empty: a line of images alone. Without attachments a
   line is as today.
2. **Tower takes only its own uploads.** Each entry must be a string naming a file directly inside
   Tower's paste folder (compared after resolving links: the folder may be reached through a link, as
   macOS's `/var` is), named as the route names files, a regular file and not a link, at most
   `PASTE_IMAGE_MAX_BYTES`, whose first bytes still read as one of R1.2's types. An entry that is not a
   string, or names any other file, or more entries than the limit, or attachments on a line whose text,
   as `cleanLine` leaves it and trimmed, starts with `/` (the page's test, R3.7): `rejected`, nothing
   written. A file of Tower's own that is gone (swept, removed): the
   new status `image-missing`, nothing written.
3. `input-ready` (Spec 2141's answer to `line-hello`) gains `images: true` when Tower takes attachments on
   that terminal: its agent is Claude Code (Spec 2141 detail 6). An older Tower says nothing of images;
   the page then offers no working attach control (R3.8).
4. **Logged:** each line's id, length, number of images, status and time. Never its text, never a path.
5. **New statuses** (`LineStatus`): `image-missing` (R2.2), `image-not-attached` (R4.2) and `cancelled`
   (R4.8), each with nothing of the line sent. A page that never sends attachments never receives one.

### R3. Attaching, in the box

1. **Paste** (the box's `paste` event): every file the clipboard holds whose type is an image is attached,
   in order; the clipboard's plain text, if any, is inserted at the caret as a text paste would be. A
   paste holding no image is the browser's own, unchanged.
2. **The button**, the first control in the box's row, opens the device's file picker for images, more than
   one at a time. Its accessible name is "Attach an image". At least 44 px high (Spec 2141 SC2.18).
3. **Drop**: files dropped on the box are attached as pasted ones are; anything else dropped is the
   browser's.
4. **Checked on the device, before any upload:** a file that is not PNG, JPEG, GIF or WebP by its type
   ("photo.heic: not an image Claude Code takes (PNG, JPEG, GIF or WebP)"); larger than the limit (the
   existing `pasteImageTooLargeMessage`, with the file's name). Such a file is not attached, and the box's
   notice says why, in place. Other files of the same paste or pick are attached.
5. **At most 4 images on one line** (`LINE_IMAGES_MAX`, R4.4; accepted by the architect). Attaching more
   attaches up to the limit and says so in place, naming what was left out: "photo-5.jpg not attached:
   at most 4 images in one line". Never dropped silently.
6. **Uploaded at once.** Each attached image is uploaded as it is attached. Its thumbnail shows
   "Uploading" until the request ends, then is ready. A failed upload (a network error, or a refusal by
   Tower: its error is the reason shown) leaves the thumbnail in place marked "Not uploaded", with the
   reason and **Try again**. Remove works in every state, and removing an image still uploading abandons
   its request. Send is not enabled while an image is uploading or not uploaded; the button's accessible
   description says why. No timer of the page's own ends an upload: a slow phone link may need minutes
   for 10 MiB, and the person can remove it.
7. **A line whose text, as `cleanLine` leaves it and trimmed, starts with `/`** (a command) carries no
   images: Claude Code reads a command only at the
   start of its box, where the images would be. Send then says "A command cannot carry images" and sends
   nothing. A bare menu command is refused first, as today (R10.2).
8. **Where images cannot go:** the button is always drawn in its place (Spec 2141 D1), enabled only while
   the latest `input-ready` said `images: true`. Each connection's `input-ready` decides afresh: while a
   new connection has not answered yet, the last answer stands (so the button does not flicker on a
   reconnect); a new answer without `images: true` (an older Tower, after a downgrade or a replaced
   Tower) disables it at once. Before any answer it is disabled, described "Connecting"; disabled by an
   answer, described "This Tower cannot take images yet: update Tower". A pasted or dropped image is then
   not attached, and the notice says the same.
9. **Removing** an image takes it off the line. Its uploaded file stays on Tower until R1.5 removes it.
10. **Never kept on the device.** Images live in the page's memory only: never in the typing history,
    never in the saved draft (R8.3, R8.4). A reload keeps the draft's text and drops its images. Walking
    the history recalls text only.

### R4. Writing a line with images (Tower)

1. **One hold of the lock**, the line's own (`'line'` holder, Spec 2141 detail 7): on a settled reading of
   an **empty** box (as today), Tower writes each path as one bracketed paste of the path alone, then
   waits for a settled reading that shows Claude Code's placeholder for that image (`[Image #N]`, one more
   than before), then the next; then the text, typed as detail 11 types it; then Enter. Images first, as
   the terminal view's paste puts them (Measurements). **Placeholders are counted with all white space
   taken out** of the box's text (as `holdsLine` compares text): Claude Code word-wraps its box, and on a
   narrow terminal `[Image` and `#3]` fall on two rows. The box held nothing before the first paste, so
   every placeholder in it is this line's.
2. **An image not shown attached** within `IMAGE_ATTACH_WAIT_MS` (R4.4) of its paste: Tower writes nothing
   more (no text, no Enter) and answers the new status `image-not-attached`. What it wrote stays in Claude
   Code's box: the page says so and offers **Clear it** and **Open terminal** (Spec 2141 C4: Tower empties
   that box only on the person's own press). **The path drawn as text is no reason to stop early:** a good
   image shows that way too until Claude Code has read it (2.2 s for the large one, measured). Tower waits
   the whole `IMAGE_ATTACH_WAIT_MS`; only a cancel (R4.8), an operator passing (R4.5) or a failed write
   ends the wait sooner.
3. **Every other outcome is a line's**: `busy`, `composer-busy`, `not-ready`, `not-writable` before the
   first byte; `dropped` when a write fails partway; `interrupted` when an operator passed the lock.
4. **Bounds, from the measurement.** `IMAGE_ATTACH_WAIT_MS` is **5 s** (Claude Code took 2.2 s for an
   image near the size limit on a busy machine; about twice that), measured from the paste, Tower's own
   settle included. `LINE_IMAGES_MAX` is **4**. Each image costs its paste, then Tower's input settle
   (300 ms with no write before a reading counts, Spec 2141 detail 8), then the readings until the
   placeholder shows: about 0.4 s for a screenshot-sized image, about 2.5 s for one near the limit. A
   line's hold is then at most the look (1 s) + each image's time, each at most 5 s + the text's 0.8 s:
   about 3.5 s for four small images, about 12 s for four near the limit, 21.8 s at the very worst (the
   architect accepted this, 2026-12-15). Tower answers within 2 s more (the lock's wait). The
   page waits `LINE_ANSWER_WAIT_MS` (10 s) plus `IMAGE_ATTACH_WAIT_MS` for each image (so 30 s with four)
   before it counts the connection stale (Spec 2141 detail 1); the plan's test holds Tower's worst answer
   below that.
5. **While a line with images holds the lock** (the person's own act, as long as Claude Code takes):
   a mailbox delivery declines and is retried by the mailbox, as behind any line; another page's line, and
   a key from another page (its Stop included), waits its 2 s and answers `busy` ("Not stopped: try
   again"); the sending page's own Stop cancels the line (R4.8); an operator action (`afx interrupt`)
   waits its 2 s ceiling and then passes the lock, as it passes a line today. Tower checks after each
   image, and before the text and before Enter, whether an operator passed it: if one did, it writes
   nothing more and answers `interrupted`.
6. **Counted as typing,** as a line is: the input signal advances with each write, and `lineTyped()` runs
   once the hold ends with a written line.
7. **The release contract check** (Spec 2136's, run per Claude Code release) gains one input item: a line
   with one image, sent through Tower, taken as one prompt holding that image. A release that stops
   attaching a pasted path fails it there, and meanwhile R4.2 refuses such a line rather than sends it.
8. **Stop cancels the page's own line while it is still attaching** (E6; the architect's ask, decided
   here because it costs little: the hold already checks between images for R4.5, and emptying uses
   Tower's existing Clear it keys). A `key` `escape` from the connection whose line with images has not
   yet had its Enter written does not wait for the lock: it marks that line cancelled at once. The line
   then, at its next check (each reading while it waits for a placeholder, before the text, before
   Enter): writes nothing more; if it wrote anything, empties Claude Code's box with the Clear it keys
   (Spec 2141 C4: the person's own press; the box held nothing before the line's first byte) and looks
   for a settled reading of an empty box within 1 s; and answers the new status `cancelled`, or
   `dropped` when the box could not be seen empty (the page then offers Clear it). The key is answered
   `written` with `cancelled: true` (a new field of `key-result`) once the line is answered; no Esc is
   written. A Stop that arrives after the line's Enter was written is an ordinary Stop (Spec 2141 C3). A
   Stop from another page never cancels this page's line. A line without images is unchanged: it is
   written within about 2 s, and Stop is not enabled by sending one.

### R5. A line with images, from sent to taken

1. **Sent:** the box empties (text and images). The sent line (Spec 2141 D3) draws its thumbnails above
   its text, with its small word: Waiting to send, Sending…, Sent, Queued. While it is Sending…, Stop is
   enabled whatever the agent's state, and cancels it (R4.8).
2. **Taken** (Spec 2141 detail 4) when the record shows a prompt or an enqueued line whose text begins
   with exactly as many image placeholders as the line has images, and whose text after them is the
   line's text (white space aside, as detail 4 compares); a prompt must also hold that many `image`
   blocks (an `enqueue` holds none, Measurements). Only those leading placeholders are taken off: a
   person's own text that reads `[Image #1]` stays text and must match. A line of images alone matches
   one with nothing after its placeholders.
3. **Refused, or of unknown fate** (R8.8, detail 1): its images come back into the box with it, in order,
   after any the box holds; its text follows today's rule (into the box if it is empty, else the history).
   If the box then holds more than the limit, it says so and Send waits until some are removed. Nothing is
   sent again by itself.
4. `image-missing`: the line comes back; the missing images are marked "Not uploaded" with Try again,
   which uploads them again from the page's copy; the notice says "Not sent: an image was no longer on
   Tower. Try again on it, then Send."
5. `image-not-attached`: the line comes back; the notice says "Not sent: Claude Code did not take an
   image. Its input box holds what was written.", with Clear it and Open terminal. `cancelled` (R4.8): the
   line comes back; the notice says "Not sent: you stopped it. Your line and its images are back in the
   box." Stop's "Stopping…" ends with the key's answer.
6. **Stop's hand-back** (R7.3): when Claude Code hands back a prompt that was this connection's last line,
   that line comes back to the box with its images, from the page's copy. Claude Code's own box then holds
   its placeholders and the text; **Clear it** empties that box, its images with it (Measurements). Clear
   it never touches the view's box: the images there are the page's own copy and stay.
7. **Press Enter in the terminal** (R8.11, C4): Enter is written only when Claude Code's box holds that
   line: exactly as many leading image placeholders as the line has images, then its text, compared with
   white space aside (R4.1).
8. **Drafts** (issue #2260): with images attached, the view's draft is not put into the terminal on
   flipping to it; the notice says "Your draft and its images stay in the conversation view". Taking the
   terminal's draft into the view is unchanged (a terminal draft holding an image placeholder is
   `unreadable`, as today).

### R6. Drawing images in the conversation

1. Thumbnails come from the page's own copy of each image; nothing is fetched to draw one. They load under
   Codev Cloud's content policy (Spec 2136 R12) and through the prefix stand-in with no violation.
2. A thumbnail is at most 64 px on its long side in the box and 96 px in a sent prompt, keeping its
   proportions, with its position as its accessible name ("Image 1 of 2").
3. A recorded prompt that is a line this page sent draws that line's thumbnails in place of the record's
   image notes, and its text without its leading image placeholders (as many as it has images; R5.2).
4. Any other recorded prompt with images, and a page's own after a reload, draws one note per image,
   numbered: "Image 1: shown only in the terminal" (today's wording, numbered), and its text without as
   many leading placeholders as it has images; a placeholder anywhere else stays text.

### R7. Mixed versions

- A page that never sends attachments sees no change from a newer Tower (`images` in `input-ready` is
  ignored by it).
- A newer page on an older Tower: no `images: true`, so no working attach control (R3.8), and no line
  with attachments is sent.

## Success Criteria

- [ ] SC1 (auto, browser, 390×844 with touch first, then desktop) Paste an image into the box: its
      thumbnail shows, "Uploading", then ready; text pasted with it is in the box.
- [ ] SC2 (auto, browser) The attach button opens the file chooser; choosing two images attaches both, in
      order; dropping two image files on the box attaches both; each can be removed; the row's controls
      keep their places (D1) and every control is at least 44 px high (SC2.18).
- [ ] SC3 (auto, browser) Send with text and two images: Tower receives one `line` with both paths in
      order; Claude Code's stand-in shows both placeholders then the text, then takes one prompt; the sent
      item shows both thumbnails from "Sending…" to "Sent" and keeps them when the record's prompt
      replaces it.
- [ ] SC4 (auto, browser) Refusals, in place, with the text kept: an image over 10 MiB, a file that is not
      an image, an upload that fails (then Try again succeeds), more than the limit.
- [ ] SC5 (auto) Tower: attachments naming any file but its own uploads are `rejected`; a removed upload is
      `image-missing`; a line starting with `/` with attachments is `rejected`; nothing is written in any
      of these.
- [ ] SC6 (auto) Tower, on a controlled clock: paste, placeholder, paste, placeholder, text, Enter, in one
      hold; an image whose placeholder never shows is `image-not-attached` with no text and no Enter
      written, and no earlier than `IMAGE_ATTACH_WAIT_MS` though the path shows as text; an operator
      passing the lock between two images stops the line (`interrupted`, nothing more written); four
      placeholders wrapped across rows of a 40-column box count as four; the hold and the answer stay
      within R4.4's bound, below the page's wait for four images.
- [ ] SC7 (auto) The route: PNG, JPEG, GIF and WebP stored with their own extension in
      `<state folder>/paste-images`; anything else 415 and nothing stored; on macOS and Linux the folder
      0700 and files 0600, and a folder that is a link or another account's refused (these mode and owner
      cases are skipped on Windows); the sweep, at start and hourly, removes the route's files older than
      24 h and nothing else, and a file uploaded a moment before a sweep stays.
- [ ] SC7a (auto) The route's other callers keep working: the terminal view's image paste (as the page
      sends it) and the VS Code extension's upload (as it sends it, PNG) each get a path in the new folder
      and paste it; a non-image is refused with the route's reason shown in each.
- [ ] SC8 (auto, browser) Queued: a line with an image sent while the agent works shows "Queued" with its
      thumbnail, then its prompt. Refused while Claude Code's box holds text: the line and its image come
      back to the box. Stop's hand-back: the line and its image come back, and Clear it empties Claude
      Code's box. Press Enter in the terminal is written only when Claude Code's box holds the line's text
      and as many image placeholders as it has.
- [ ] SC9 (auto, browser) An older Tower (no `images: true`): the button is disabled with its reason, and a
      pasted image is not attached and the notice says why.
- [ ] SC10 (auto) Every browser test above also passes through the prefix stand-in with zero requests
      outside the prefix and zero content-policy violations.
- [ ] SC11 (auto) A reload keeps the draft's text and no image; the history holds the text of a line sent
      with images and no image; a recorded prompt with images draws numbered notes when the page holds
      none; flipping to the terminal with images attached puts no draft and says why.
- [ ] SC12 (evidence) One real session: an image sent from the page in the conversation view, to a real
      Claude Code on a scratch Tower, and the agent's reply says what is in it. Proposed to the architect
      before it runs (commands, model, folders).
- [ ] SC13 (contract check, evidence) R4.7's item passes on the Claude Code version the plan is built
      against.
- [ ] SC14 (auto, Tower and browser) Stop while the page's own line is attaching its second image: nothing
      more is written, Claude Code's box is emptied and seen empty, the line is `cancelled` and comes back
      to the box with both images, and no Esc was written; a Stop after its Enter is an ordinary Stop; a
      Stop from another page answers `busy` and leaves the line alone.

## Constraints

- Everything in Spec 2136's and Spec 2141's Constraints, in particular: Claude Code runs unmodified;
  lines never go through the mailbox; the per-terminal lock's order is unchanged; Tower never logs a
  line's text; message delivery, the render gate and interrupt are untouched.
- **The architect's design choices (issue #2337):** reuse the terminal view's upload route and size limit
  (one limit, one place); one control (drag and drop only if it costs little); Claude Code first.
- **Who can reach it.** The upload route and the `line` frame need the key that typing into the terminal
  needs, and grant nothing that typing there does not: a page could already paste any path into the
  terminal. The attachments channel is narrower still: it pastes only Tower's own uploads.
- **Codev Cloud** (Spec 2136 R12): the upload is relative to the page's base, as the terminal view's is;
  every browser test passes through the prefix stand-in.
- **With the conversation view off, nothing changes** but the route's checks, folder, modes and sweep
  (R1), which the terminal view shares.
- **Versions.** Measured on Claude Code 2.1.347; later releases are guarded by R4.2 and R4.7. The page
  uses the browser's paste and drop events' files and a file input asking for several images, which
  current Chrome, Safari and Firefox (desktop and phone) all have.
- Phone width first, in tests and in screenshots.

## Assumptions

- Claude Code attaches an image when its path is pasted alone as a bracketed paste, and reads it then
  (measured on 2.1.347). A later release that changes this is caught by R4.2 (the line is refused, never
  sent as a path) and by Spec 2136's contract check, whose input items gain an image (plan).
- Claude Code takes whatever the terminal view's paste takes today: the same route, files and limit. It
  re-encodes a large image itself (measured: a 9.7 MB PNG became a JPEG of about 0.5 MB).
- A phone's picker, asked for PNG, JPEG, GIF and WebP, offers photos converted to JPEG (iOS converts HEIC
  for such a request). A HEIC that arrives anyway is refused with R3.4's message.

## Solution Approaches

### Approach 1: the line carries Tower's upload paths; Tower pastes them in the line's own hold (recommended)

The page uploads each image as it is attached (the terminal view's route); the `line` frame names the
returned paths; Tower, holding the per-terminal lock as for any line, pastes each path alone, waits to
see Claude Code attach it, types the text, presses Enter. It is the terminal view's mechanism (paste the
path), driven by Tower under the line's existing guarantees: one delivery, one lock, a settled empty box
first, never into a dialog, the same refusals and results. Cost: a longer hold of the lock per image, and
two new statuses.

### Approach 2: the page pastes the paths over the terminal's connection, then sends the line

The page writes each path as raw terminal input (as `term.paste` does), then sends the text as a line.
Two deliveries, not one: another write can land between them, a line refused after the paths leaves them
in Claude Code's box, and raw input counts as using the terminal, which takes its size (Spec 2202). The
issue requires one delivery. Not chosen.

### Approach 3: the path in the text, for the agent to read

The line says "see /tmp/…/paste-x.png" and the model reads the file with a tool. No attachment: a tool
call, a permission in some modes, a different record, and a different prompt than the terminal view's.
Not chosen.

### Approach 4: a separate HTTP route that sends text and image together

The page posts the image and the text to one route. A second path for lines, with its own idea of who may
type, and no order against the lines and keys on the connection (Spec 2141's Approach 2, rejected
there for the same reasons). Not chosen.

## Open Questions

**Critical:** none; the one that decides everything (how the image and the line reach Claude Code as one
prompt) is measured below.

**Important (settled here):**
1. How long Claude Code takes to show an image attached, and whether it reads the file at the paste or at
   Enter: measured (0.1 s small, 2.2 s near the limit; at the paste), which set `IMAGE_ATTACH_WAIT_MS`,
   `LINE_IMAGES_MAX` and R1.5's safety.
2. What a queued line with an image is in the record, and what Clear it does to an image in Claude Code's
   box: measured (Measurements, item 4).
3. 4 images on one line, and holds of about 12 s for four large images (R4.4, R4.5): **accepted by the
   architect** (2026-12-15), with the limit said in place (R3.5) and Stop looked at again (R4.8).
   Shrinking images on the device before upload would shorten the hold, but changes the image the agent
   sees and the issue's "over the size limit" refusal, so this spec does not do it.

**Nice to know:** how Claude Code shrinks a large image; whether a phone's picker can hand over a HEIC
despite the request.

## Test Scenarios

- **Headline, at 390×844 with touch:** attach two images with the button; remove one; paste one with text;
  Send; the item shows both thumbnails, Sending…, Sent; the stand-in took one prompt with two images.
- **Refusals:** too large; not an image (by type on the page; by bytes at Tower, with a file whose type
  lies); upload failed (then Try again); too many; a command with images; an older Tower.
- **Lines that come back:** `composer-busy`, `not-ready`, `busy`, `image-missing`, `image-not-attached`,
  a dropped connection, Stop's hand-back: text and images back, notices as R5 says.
- **Tower:** attachments that are not its own (another folder, a link, a name not its own, too many); a
  file removed between upload and send; the order of writes and the waits on a controlled clock; a path
  drawn as text for 2.5 s then attached; placeholders wrapped at 40 columns; Stop cancelling between
  images and during the wait; the route's sniffing, folder, modes and sweep; the terminal view's and VS
  Code's uploads.
- **Drawing:** thumbnails in the box and in the sent prompt; the record's prompt replacing the sent item;
  a reload (numbered notes); a prompt with images typed at the terminal (numbered notes).
- **Through the prefix stand-in:** all of the browser scenarios.
- **Evidence:** SC12, one real session.

## Risks and Mitigation

| Risk | Probability | Impact | Mitigation |
|---|---|---|---|
| The text lands before Claude Code has attached the image, and the path is sent as text | Medium | High | R4.1 waits for the placeholder after each paste; R4.2 refuses rather than presses Enter |
| A non-image or broken image reaches Claude Code and every later turn fails on it | Low | High | R1.2 and R2.2 check the bytes, at upload and before writing |
| A line with several large images holds the lock for seconds: a Stop pressed then answers busy | Medium | Low | R4.4's measured bound and the limit of 4; the operator's existing ceiling; the Stop's refusal says "try again" |
| Uploaded images readable by other accounts, or kept forever | Low | Medium | R1.3 (Tower's own state folder, owner-only), R1.5 |
| A sweep removes an image under a prompt still being written | Low | Medium | R1.5: only files a day old; Claude Code reads at the paste (measured) |
| A placeholder wrapped across rows is miscounted, and a good line refused | Medium | Medium | R4.1 counts with white space taken out; SC6's 40-column case |
| A phone's picker hands over HEIC | Low | Low | Asked for the four types; refused in place otherwise |
| A Claude Code update changes how a pasted path is attached | Medium | Medium | Refuses (`image-not-attached`) rather than sends; the contract check's input items |

## References

- [Spec 2136](2136-a-conversation-view-for-agent-.md) (R4.3, R8, R12, R13.7; SC3.1),
  [Spec 2141](2141-conversation-view-step-2-type-.md) (details 1–11, C4, D1, D3), issue #2260 (drafts)
- Issue #252 (image paste in the terminal), #2161 (the size limit and its refusal before sending), #2142
  (step 3)
- `codev/experiments/2337-image-measurements/` (this spec's measurement)
