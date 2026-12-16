# Answers to the plan reviews (iteration 1)

Both reviews read the plan at `db606923c`. Every point was taken, two of them differently from how they were
put. No reviewer has read the changed text: this was the one round.

One change goes beyond what was asked, so it is named first. **Claude's point 1 showed that the plan broke the
spec's cost rule**, not only its own criterion. I fixed the read instead of narrowing the criterion.

## Codex (REQUEST_CHANGES)

1. **A held message when the Machine Manager is switched off.** Agreed, and it was a real fault: the drainer
   could have delivered an old message as soon as the Machine Manager started. D5 now covers both ways of
   turning off. On each tick while `attentionChanges` is false or the state is `off`, a held message is
   withdrawn and its changes stay untold. The test asked for (held, off, more changes, on) is in Phase 2, on a
   trial Tower and with an injected clock.
2. **`last_seen_at`.** Agreed. Phase 3 says every take from a browser that is on sets it, also when nothing
   waits, and that a page takes each time its stream connects. Tests: a browser added 40 days ago and seen an
   hour ago is kept, one last seen 31 days ago goes.

## Claude (COMMENT)

1. **A file with a time-only stamp is parsed on every read.** Right, and checked in `parse-cache.ts`. The
   suggestion was to narrow the criterion. The spec says a comparison that finds nothing reads no file whose
   date and size are unchanged, with no exception. So D13: the comparison may reuse such a parse, because it
   uses no times from the file, and its digest holds none. The page's reads stay as they are. The criterion now
   names this case, and half the files in Phase 7's measurement hold such a stamp.
2. **Which cache, and what decides that a file is unchanged.** Agreed. It is Tower's one shared cache. The
   digest alone decides. The same object only saves working it out again. On eviction: every caller reads
   running workspaces only, so none drops an entry another needs. The plan now says so.
3. **The press and the `reveal` mechanism.** Agreed. `decisionsChanged()` already drops an answer on its way and
   reads again, so no new marker is needed for when a read began. The view keeps the press pending until the
   first good answer after it, and only then lands, with a row that is already in the list. Four tests in
   `MachineView.test.tsx` cover it.
4. **D4 and the two 30-day windows.** Agreed. D4 now says that `told_at`, once set, is never cleared, and that
   the mailbox row is looked at only while it is empty. One test covers it.
5. **Phase 3 was too large.** Agreed, and split where suggested: the record, limit and routes in Phase 3, the
   command and Tower's own notification in Phase 4. There are now eight phases.
6. **"In the page only".** The wording belongs to the command (Phase 4, tested with such an answer). A real page
   first gives that answer in Phase 6, whose browser test checks the printed line.
7. **`--with-deps`.** Agreed. It goes on the step that installs Chromium, so the first step that needs the full
   browser finds its libraries.
8. **Tower's own notification tried on every tick.** Agreed. The refusal already names when the next may be
   sent, so it is tried again then.
