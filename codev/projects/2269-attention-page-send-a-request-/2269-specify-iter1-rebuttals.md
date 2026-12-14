# Spec 2269, iteration 1: answers to the reviews

Both "working tree changed" warnings name my own edits: while the lanes ran, I added the architect's
answers to the spec (the Done notice, the PR's list for the embedding page) and to my thread.

## codex (REQUEST_CHANGES)

1. **Random ids can collide; "can never" was wrong.** Agreed, changed. A new request's id is now
   drawn inside the recording transaction, and drawn again while any `attention_thread` or
   `attention_request_done` row of the workspace has it. The canonicalization sentence now gives the
   real odds (two random ids under two spellings matching) instead of "never". A success criterion
   and test scenario 1 force a collision through an injected generator.
2. **Turn-taking.** Agreed, stated. The owner may reply at any time while a request is open,
   including while `main` owes an answer. Each reply is the next number, and the request waits on
   `main` until its latest question is answered. A criterion and test scenario 2 cover it.
3. **Done vs idempotent retries.** Agreed, stated. A repeated press is resolved first, by its press
   id, before the Done check, as `ask` answers a repeat before it checks whether the item is open.
   So a repeat after Done answers as the first press did and records nothing. There is a new edge
   row and test scenario 2.
4. **Authorization.** Agreed, decided. Any architect registered in the workspace may answer a
   request, as for an item, and the thread names who answered. An unregistered name is refused
   `not-an-architect`. There is an edge row, and test scenario 4 covers `main`, another architect
   and an unregistered name.
5. **Screenshot order.** Kept. Phone width first is the architect's rule for this work.

## claude (COMMENT)

1. **Repeated press of a new request.** Right: `askedBefore` compares the stored `item_id`, which a
   new request mints per press. Changed. For a new request the press id is looked up first, and the
   found row's `item_id` is the request's id, so only the words are compared. The "Two presses at
   once" edge row and test scenario 1 now say this, and the spec no longer claims `recordQuestion`
   alone holds it.
2. **Silent merge on collision.** The same as codex 1: draw again until unused, inside the
   transaction.
3. **`GET api/decisions/requests` has no consumer; the stopped wording is missing.** It is read by
   `afx attention requests`, which the issue asks for ("`afx attention` gains what an architect needs
   to see open requests addressed to it"). The table now says so. The workspace-stopped guard's
   wording for the read, a send and Done is now in Contracts.
4. **Older `afx` against a newer Tower.** Added an edge row. The answer is recorded first, and the
   old command then fails to print its success line. `afx` and Tower ship in one package, so this
   arises only across installs. I did not put a stand-in document into the request's answer, since
   it would describe an item that does not exist.
5. **A broken config hides the tab's form.** Right, the claim held for the routes, not the view.
   Desired State now says the tab shows its error with no form and no Requests group, and that
   requests to that workspace are made and read on the landing page.
6. **Landing page plumbing.** Added one bullet: request rows sit beside item rows in the panel's
   list model; a workspace with only a request takes part in the menu and in its "more than one
   workspace" rule; and the lone-row rule counts request rows. The held line for a request ended
   elsewhere is named ("This request was ended, so your reply was not sent."). The row type itself
   is for the plan.
7. **Cuts.** `afx attention requests` stays: the issue asks for it. The reserved prefix: I took
   the cut in part. The new parser problem `reserved-id` is gone. What stays is the lint report (the
   issue asks for it, and the architect agreed it) and the overlay rule that gives such an item no
   recipient and no request thread. The box words the reason from the id's prefix. That also
   removes one new type the embedding page would have had to learn.
8. **Minor.** (a) One predicate, stated once: an id that begins `request.`, used by every branch.
   (b) The requests route reads its own body, because its `id` is optional. (c) Replying while `main`
   owes an answer is allowed (codex 2).
