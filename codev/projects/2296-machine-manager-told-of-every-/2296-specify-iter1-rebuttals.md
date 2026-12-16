# Answers to the specify reviews (iteration 1)

Both reviews read the spec at `3d8f1cf8a`. The changes named here are in `b10680c05`. No reviewer has read
the changed text: this was the one round.

Two changes went beyond what was asked, so they are named first:

- **Items are now named by a code Tower makes** (8 hex digits), not by `<workspace>:<id>`. See claude 1.
- **The new routes are `/api/notifications`**, not `/api/notify`. That route exists already (it broadcasts an
  event to open pages, and the SDK calls it). Neither reviewer saw this; I found it while checking.

## Codex (REQUEST_CHANGES)

1. **Messages are bounded by items, not bytes.** Agreed; the inbox's limit is 48 KB (`message-format.ts:124`).
   A line now shows an item's latest five changes and how many came before, and is cut at 600 bytes. A
   message stops at 50 items or 40 KB, whichever comes first. What is left over is told in the next message.
   One line always fits. A criterion tests it at the longest lines.
2. **"Within about 80 seconds" cannot hold for any burst.** Agreed. It now holds for what fits in the next
   message; each further 50 items take another minute.
3. **The page says "none will be sent" while Tower may send its own.** Agreed. The line has its own words for
   three states: not listening, off, and not told of changes. With the Machine Manager off, or changes turned
   off, Tower's own notification is never sent, and the spec says why.
4. **Tower's own notification and the limit.** Agreed. It counts, and when refused it is tried again until it
   is sent, for as long as the Machine Manager is not listening.
5. **Browsers that are off or cannot notify.** Agreed. `take` says how it will show what it takes
   (`browser-tab` or `page`). Any browser may take for the page. Only `PUT …/targets/<id>` turns one on. A
   test covers a browser that stays off after showing what waited.
6. **Cut Tower's own notification.** Not cut. It stays as the owner's choice, as the architect directed, with
   the recommendation and its reason. Claude's review argues for keeping it.

## Claude (REQUEST_CHANGES)

1. **`<workspace>:<id>` is ambiguous.** Agreed, and it is worse than reported: nothing limits what an id in a
   decisions file may hold (`decisions/thread.ts:82`), so splitting on the last colon fails too, and the
   message would put such an id into a shell command. An item is now named by a code made from the workspace's
   path and the id. It is one plain word to any shell. Two open items with one code are refused, naming both.
2. **The address name is not stable.** Agreed. Codes and rows go by the path. The name is only for reading,
   looked up when a message is written.
3. **The command cannot say that no browser is on.** Agreed. It has a third answer, which says where to turn
   them on.
4. **The Stuck read has no cost budget.** Agreed. Stuck items are compared every 15 seconds, not 5. The spec
   now has a cost paragraph (no process, no network call, no unchanged file read, under 1% of one core with 20
   workspaces and 40 terminals), and a criterion that it is measured.
5. **"Gives access to nothing" is wrong.** Agreed and reworded. The id is not logged.
6. **`enabled: false` is not the same as off.** Agreed; checked at `machine-manager.ts:149`. It goes by the
   state, with a criterion for a Machine Manager started by hand.
7. **What other hosts of the Attention view show.** Agreed. Neither the line nor the corner message, with a
   criterion.
8. **Two smaller holes.** Both closed. (a) as codex 4. (b) An item whose workspace has only stopped has not
   closed, so its notification still waits, and pressing it says the workspace is not running.
9. **The headline rests on #2294.** Agreed. The headline is now an answered request, and the Stuck rows are
   marked. The owner's own rule names stuck, so the plan is still to ship with it. If #2294 slips, leaving
   Stuck for a later PR is the architect's decision, and the spec says so.

**Suggested cuts**

- **The in-page corner messages: reduced, not cut.** They are now one message with at most three lines, shown
  only where the browser cannot notify or is off, and only when something waited. Cutting it would lose more
  than a nudge: a notification with no item is nowhere on the Attention page, and the list does not show which
  items the person's rule picked out. It is also the only thing a phone gets in this version.
- **The last 20 in `--status`: kept.** It is how anyone finds out what became of a notification the person
  says they never saw.

**Smaller notes**

- `afx machine attention --workspace`: the spec now says it gains the same things.
- `af-attention`: reserved in one place, codev-types, as the spec said. The plan will name the header label
  and the `supersedeKey` comment in `db/mailbox.ts` that still says cron only.
- A file under continuous editing: now stated with the limits of comparing.

## Codex's review of the first draft

That review read the draft before the owner chose the channel. Its points on the parts that stayed were
taken into `3d8f1cf8a`: changes while Tower is down, overflow, a removed workspace, what counts against the
limit, the order of lines, a rules file that cannot be read, and "not listening" in place of "stopped". Its
point on the push services no longer applies.

## Corrected by the author

The spec said no phone browser shows a notification from an open tab. MDN's support data lists Firefox on
Android as able to. The spec now says which phone browsers refuse. The conclusion is unchanged: a phone stops
a page it is not showing, so this version does not reach a phone in a pocket.
