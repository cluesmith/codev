# bugfix-2395 thread

## Investigate (2026-12-15)

Reproduced both faults on a trial Tower (the Machine Manager conversation suite's: scratch state,
socket and home folders, its own port, the scripted Claude Code stand-in as Machine Manager).

**1. The 404.** The Machine Manager pane runs inside Tower's landing page, so the box's upload
(`uploadPasteImage`, `apiUrl('api/paste-image')`, page-relative) is `POST /api/paste-image`. Tower
answers `paste-image` only under `/workspace/<enc>/` (`handleWorkspaceRoutes`); the root has no such
route and answers 404. Seen: every attach in the pane's box answered `404 /api/paste-image`. The same
holds for `/index.html`, `/?pane=manager` and Codev Cloud's `/t/<name>/` (all resolve to Tower's
root), and for the Attention view's conversation box (StuckSession: a workspace agent's view on
Tower's page, its upload also page-relative). The terminal views on Tower's page (Machine Manager,
machine shell, Attention view) had image paste turned off for this very reason.

The line side should take the image once uploaded: the root route's line channel takes images for
a Claude Code Machine Manager (`isClaudeCodeTerminal` with the machine scope) and checks only that
the file is one of Tower's own uploads (`ownPasteImage`, Tower's state folder). To be proven end to
end with the stand-in.

**2. The squashed box.** Not a width fault in Chromium's emulation: the box stays 216 px wide at
390 and 186 at 360. It is height: with the keyboard up the view is short (stood in for by
`--keyboard-inset`: a 179 px view at 390×844 with 480 px inset). Each failed image is ~124 px tall
in the strip (64 px thumb, the reason on two lines, a 44 px Try again) and takes a row of its own at
phone width. One failed image makes `.cv-input` 191 px, four make it 627 px. The box is sticky at the
view's foot, but sticky cannot hold a box taller than its view: its top is pinned at the view's top
and its foot (the text box) runs past the view's bottom: 4 px with one image, 400 px with four (gone).
Before-shots: `codev/reviews/bugfix-2395/before-390-*.png`.

**Plan.** One handler for both routes (the workspace route's body moved into a function, the root
route added to `ROUTES`, behind the key like the other machine routes that change something, not
tunnel-blocked). Image paste turned back on in the Machine Manager's and machine shells' terminals
(and the Attention view's, whose stated reason was this missing route). CSS: the box capped at the
view's height, the strip yielding and scrolling inside it, so the text row always shows. Tests:
route units (accepted, type, size, access, over the tunnel), web units for the terminals, and the
Machine Manager conversation suite (attach and send to the stand-in; the states measured at 390 and
360 with a short view; `?pane=manager`; through a prefix stand-in marked as the tunnel).

## Fix (2026-12-15)

**Route.** `handlePasteImageUpload` in `tower-routes.ts` holds the workspace route's former body word
for word; the workspace route and a new root entry `POST /api/paste-image` in `ROUTES` both call it.
Access: `isRequestAllowed`, the key and Host check every non-public route passes first, the same as
`POST /api/machine-shells`. Not in the tunnel blocklist, so it works through Codev Cloud as the
workspace route does. A peer Tower reaches this machine only at `/__tower/peer`, whose reads are
machine, agents and decisions: `/__tower/peer/api/paste-image` is refused there (tested), never proxied.

**Pages.** `allowImagePaste={false}` removed from the Machine Manager's terminal, machine shells and
the Attention view's terminal (its stated reason was the missing route). The prop stays: tested, and
still a terminal option.

**Box.** `.cv-input` gets `max-height: 100cqh` (the view is a size container); `.cv-attachments` gets
`min-height: 0; overflow-y: auto`. With little height the typed line and Send stay whole and the strip
scrolls, Try again still reachable in it. No new control or text.

**Width with the keyboard down (the architect's point 1).** At 390 the text box is 216 px wide and
"Type to the agent" measures well inside it; the test checks the placeholder's measured width against
the box's content width at both widths, keyboard up and down.

**Tests.** The new browser tests in the Machine Manager conversation suite failed 11 of 11 on the
build before the fix: 404 on every upload, and the box's foot below the view (368 > 364 at 390×364
with one failed image, 826 > 800 at 360×800 with four). On the fixed build: 11 of 11 pass. They attach
in the box and send (the stand-in's record names the file in Tower's folder with the picture's bytes,
and its reply names the picture's size), paste in the Machine Manager's terminal (the stand-in shows
`[Image #N]` and receives it with the next prompt), `?pane=manager`, through a prefix stand-in marked as
the tunnel (`/t/cloud/api/paste-image` 200), a machine shell paste (the kept path typed in), and the
box at 390 and 360, keyboard up and down: one and four images, failed, failed with a line typed (each
Try again tapped from inside the strip), uploading, uploaded.

Two test fixes on the way: the scripted stand-in now turns on bracketed paste as Claude Code does
(without it a terminal paste arrived unmarked and was not taken as a paste); and the terminal test
waits for the screen replayed on connect before watching for the placeholder.

Route units (new file): accepted, 415, 413, 401 for no key, a wrong key and a foreign Host, 200 over
the tunnel, and the root and workspace routes answering alike. Without the root entry: 5 of 8 fail
(the access ones pass either way: the key check runs before routing).

Pictures: `codev/reviews/bugfix-2395/` (before- and after-, 390 first; one at 360).

Also run: the whole Machine Manager conversation suite (27 of 27), the workspace conversation's image
scenarios on a real Tower (23 passed, the 6 stub-only skipped: unchanged), the codev unit suite
(18878 passed, 0 failed), the web unit suite and type check.

## PR (2026-12-15)

PR 2398. CMAP: codex APPROVE, claude APPROVE, no blocking issue. One point taken from the claude
review: making the strip a scroll container clipped the focus ring of Try again at its left and bottom
edge (seen on the trial Tower: the ring cut on two sides). Fixed with 3 px of padding inside the strip
given back by a -3 px margin, so nothing moves; the ring is whole
(`codev/reviews/bugfix-2395/after-390-try-again-focused.png`), and the 11 browser tests pass again on
that build. Left as is: `allowImagePaste` kept as a tested terminal option that no page passes; the
box's notices and notes do not shrink in a very short view (tens of pixels, never the 600 px the strip
reached), named in the gate message as not checked.

The Attention view's conversation box, the brief's third form of Tower's page: an image attached there
now goes to Tower's root route under Codev Cloud's prefix and is taken (`spec-2294-stuck.test.ts`, the
account dialog test, at 390 and 1440: 2 of 2 pass). Its conversation is read at the workspace's base,
but its box uploads relative to the page, so the root route is what it needed.

## Main merged after PR 2387 (2026-12-16)

On the architect's word, main merged once, after PR 2387 (the Tower page's tabs, the Machine Manager on
`?pane=manager`). One conflict, in the suite's `openPane`: main opens `?pane=both`, this branch had added
a base for the prefix test; kept both (`${base}?pane=both`). The `?pane=manager` test, now a phone's way to
the Machine Manager, also takes a failed image and checks the box whole at 390 px with the keyboard down
and up (`after-390-pane-manager-*.png`); the box check moved to the suite's top level to serve both. On the
merged build: the 11 #2395 cases pass, and the Attention view test 2 of 2. The dashboard run on c177e4c
was cancelled, its head superseded.
