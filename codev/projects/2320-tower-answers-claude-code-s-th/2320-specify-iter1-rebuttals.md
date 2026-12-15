# Specify, iteration 1: answers to the reviews

Both reviewers asked for changes. Every point was checked against the code, and all were taken; three of
them (the idle attach, the 5-second hold, the stop lost on a restart) by stating the limit and why it is
accepted. The architect also asked for narrow terminals to be handled. That is the new R3, so old R3 to
R13 are now R4 to R14.

## Codex

1. **`afx attach` goes past the lock and the input counter.** True (`session-submit.ts`, and arch.md on
   the delivery gate). An attach does take the terminal's size when it is typed in, and keeps it for ten
   minutes, so R5 now refuses to start, and R6 stops, while an attach holds the size. What is left is a
   first key in an idle attach in the milliseconds before Tower's Enter. R6 and the risk table name it as
   accepted. Closing it needs a change in the session process, which old ones would not have. A test with
   a real attach is in the scenarios.
2. **"Nothing able to run between them" overstated the lock.** R6 now says nothing else *in Tower* can
   run between a reading and its key, and says which writers the lock covers, which are only seen, and
   which are not seen.
3. **The criterion left out R8's exception.** It now has it.
4. **The "user only" file access was not tested.** R9 says how the file is created, what happens to an
   existing one, what a path that is not an ordinary file means, and what Windows does. It is now in the
   criteria and the scenarios.
5. **"Setting changed" was unclear.** It means another choice or another set of accounts. Order, case
   and spacing are not a change.
6. **The same screen stored twice.** An outcome decided at 30 seconds is stored once.

## Claude

1. **The 5-second hold and the shipped 2 seconds.** True, and the spec did not name the kind of hold. R6
   now says Tower holds the lock as an operator does, for 5 seconds at most, and what each other writer
   sees in that time, the conversation view's "busy" after 2 seconds included. The hold is not brought
   under 2 seconds, because R3's widening has to fit in it and a loaded machine redraws slowly; the
   architect agreed to 5. At this dialog all those writers are held or refused anyway. The criterion no
   longer says "exactly as before". On the 300 ms settle: that is the delivery's rule, and Tower's steps do not use
   it. Telling Tower's own keys from a person's is for the plan.
2. **#2294 is not on the default branch.** R13 now says what "the Stuck item" means until it is, and the
   criterion compares with what Tower says without the setting.
3. **The stop is lost on a restart.** The risk row now says so, and why it is accepted: at worst one more
   agent for each restart, each with a notice.
4. **The same address on both lines.** Tower now leaves that dialog (R2).
5. **The shipped words "no key may be sent to it".** R12 names both strings, says they stay, and why they
   stay true for the agents and senders who read them.
6. **0600 is new, not inherited.** R9 says so, and what it means on Windows.

Comments: R1 now says an error elsewhere in the machine's config also keeps Tower from answering. R6 says
which counters define "anything else was put into the terminal". Reading only terminals whose verdict is
already remembered was not taken: that verdict exists only for agents with held mail or a page open, so
dialogs would be missed, and the measured cost of reading all is small (the plan has it). The notice was
not cut: the issue asks for one that makes the act visible, and it uses the message Tower's page has.
