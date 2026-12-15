# Measurements for sending an image from the conversation view (Spec 2337)

Runs on a scratch Tower, 2026-12-14, for `codev/specs/2337-conversation-view-send-an-imag.md`: how an
image and a line reach Claude Code as **one** prompt, measured rather than assumed from the terminal
view's paste. The architect gave the word for a real Claude Code session for this measurement.

## Method

- `packages/codev/scripts/lib/scratch-claude-tower.mts` (Spec 2136's helper): a scratch Tower on its own
  port, with its own HOME, state folder and shellper socket folder in a run folder under `/tmp`, the
  Machine Manager off, a fresh neutral workspace. Never the live Tower.
- The person's own unmodified Claude Code **2.1.347**, `--model haiku` on its command line (never
  `/model`), normal permission mode, `--setting-sources project,local`, `--strict-mcp-config`;
  `~/.claude/settings.json`'s `model` key checked unchanged after each run.
- `measure.mts`: two PNGs drawn pixel by pixel in the script (a red square, a blue triangle; nothing
  downloaded), uploaded through the scratch Tower's own `POST api/paste-image`, the terminal view's
  route. The returned path is written into the terminal as the terminal view writes it: one bracketed
  paste of the path alone. Text is typed as Tower types a line (100-byte pieces 15 ms apart). Every
  prompt asks for no tools.
- Keys only to a screen identified first: the folder-trust question for the run's own folder, the empty
  composer, a box the run wrote into. Anything else stops the run with no key.
- Results (`results.json`) are kinds, counts, times, the invented prompts and the model's short replies.
  Upload paths are written as `<upload>`, other temporary paths as `<path>`; image data is reduced to its
  length. The uploads were removed at the end of each run, and the run folders after.

## Runs

| Run | Turns | What happened |
|---|---|---|
| 1 | 11 | `one-image` to `not-an-image`: clean, no stop. |
| 2 | 1 | `large-image` alone (`--skip` the rest): clean. |

The machine's 1-minute load was near 25–30 during both runs.

## Results

| Turn | Written | Claude Code's box before Enter | Record | Reply |
|---|---|---|---|---|
| `one-image` | path; placeholder awaited (22 ms); text; Enter | `[Image #1] marker-a …` | one `user` entry: a `text` block `[Image #1] marker-a …`, then an `image` block (base64, `image/png`) | "Solid red square on a white background." |
| `one-image-no-wait` | path; text 15 ms later; Enter | `[Image #2] marker-b …` | the same shape | "Red square on white." |
| `two-images` | path (64 ms), path (66 ms), text, Enter | `[Image #3] [Image #4] marker-c …` | one entry: the text, then both images in the order pasted | "1. Red square 2. Blue triangle" |
| `two-images-no-wait` | two pastes 15 ms apart, text, Enter | `[Image #5] [Image #6] marker-d …` | the same, in order | "1. Blue triangle 2. Red square" |
| `image-only` | path (107 ms), Enter | `[Image #7]` | text `[Image #7]` and the image: sent | "Blue triangle on white." |
| `file-removed-before-enter` | path (64 ms), the file deleted, text, Enter | `[Image #8] marker-e …` | still attached: read at the paste | "Red square on white." |
| `queued` | while a reply streamed: path (40 ms), text, Enter, file deleted | `[Image #9] marker-f …` | `enqueue` with the string `[Image #9] marker-f …`; `dequeue` after the turn; then a `user` entry with text and image | "Blue triangle on white." |
| `stop-hand-back` | path (21 ms), text, Enter, Esc 250 ms later | after Esc: `[Image #10] marker-g …` back in the box | the prompt, text and image | (stopped) |
| `stop-hand-back: cleared` | Ctrl+U, then Backspace and Ctrl+U (Tower's `clear-composer`) | emptied in 2 presses | | |
| `after-clear` | a new path | `[Image #11]`: numbering goes on | | |
| `missing-file` | a path to no file | the path as text; no placeholder in 2.5 s | | |
| `not-an-image` | a path to an uploaded text file | the path as text; no placeholder in 2.5 s | | |
| `large-image` | a 9.7 MB PNG of noise, placeholder awaited (2,209 ms), text, Enter | `[Image #1] marker-h …` | one entry; the image re-encoded by Claude Code as JPEG (about 0.5 MB) | "Colorful static noise over gray." |

Each prompt with images is followed in the record by an `isMeta` `user` entry, `[Image: source: <path>]`,
one text block per image. Spec 2136's allowlist drops `isMeta` entries, so no path reaches a page.

## What it settles

1. Each path pasted alone, then the text, then Enter, is **one prompt**: one record entry, the
   placeholders at the start of its text, the images after it in the order pasted.
2. Claude Code reads the image **at the paste**: a file deleted before Enter, or right after a queued
   line's Enter, was still sent.
3. A path Claude Code cannot attach (no file, not an image) **stays as text** in its box; Enter would send
   it as words. The placeholder is the only sign of an attached image, so Tower waits for it.
4. The time to attach: 21–107 ms for small images; 2.2 s for one near the 10 MiB limit, which Claude Code
   re-encodes first.
5. A queued line's `enqueue` holds its text with the placeholders and no image; its later prompt holds the
   images. Stop hands `[Image #N] text` back to the box; Tower's Clear it keys empty it.

## Left behind

- Claude Code's own records of the scratch sessions, under `~/.claude/projects/` for the scratch paths
  (read only for the turns' own entries, not edited), and one folder-trust entry per scratch path in
  `~/.claude.json`. Not edited.
