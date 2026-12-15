# Specification: Tower answers Claude Code's account dialog on a machine setting

<!--
SPEC vs PLAN BOUNDARY:
This spec defines WHAT and WHY. The plan defines HOW and WHEN.
-->

## Problem Statement

When the machine's Claude Code login changes account, every Claude Code session started under the
earlier account stops at a dialog:

```
────────────────────────────────────────────────────────────────
  This session belongs to another account

  Started as    dana@example.org
  Logged in as  robin@example.com

  ❯ Exit Claude Code
    Change login
    Copy to robin@example.com and continue
    Continue, and don't ask again for dana@example.org → robin@example.com


  enter to confirm · esc to exit
```

Enter takes the preselected "Exit Claude Code" and Esc exits too. On a machine with many agents the
person has to open every terminal and move to the right line by hand, and approved work waits behind
the dialog until they do.

The person who runs the machine wants one choice, "Continue, and don't ask again", taken for them.

(All accounts in this document are made up. The wording and layout are from a recording of Claude Code
2.1.340.)

## Current State

- Tower recognises the dialog (`dialog:account`, #2146, #2286). It holds messages for that agent, names
  the dialog wherever the hold or the agent's state is shown, and tells the owner after a while that
  delivery is stuck.
- No agent can write into it: `afx send` waits, `afx interrupt` and `afx send --interrupt` are refused
  unless forced, and the conversation view's keys refuse.
- Nothing in Tower ever answers it. A person does, once per terminal.

## Desired State

A person who wants it adds one setting to the machine's own config. From then on, when the dialog
appears on a terminal and the account now logged in is one the person listed, Tower moves to the
configured choice, checks at each step that the screen is what it must be, and presses Enter. It does
that at most once for each time the dialog appears. It writes down what the screen showed before and
after, and shows a short notice.

Without the setting nothing changes. With the setting, every dialog Tower is not sure of is left as it
is today.

## Requirements

### R1. The setting

In `~/.codev/config.json`, the machine's config, under `tower`:

```json
{
  "tower": {
    "claudeAccountDialog": {
      "choose": "Continue, and don't ask again",
      "accounts": ["robin@example.com"]
    }
  }
}
```

- `choose` (required): the choice to take, in the dialog's own words up to the account names. One value
  is supported: `"Continue, and don't ask again"`.
- `accounts` (required): the accounts Tower may continue **under**, that is, what the dialog may name
  after "Logged in as". Each is compared with the whole text the dialog shows there, ignoring only
  letter case. An empty list is valid and allows none.
- Absent, the feature does not exist: no screen is read for it and no key is sent.
- It is read from the machine's config only. A project's config, a project's local config and a synced
  framework cannot set it (the rule of #2291).
- It is read again at each check (R4), never kept from Tower's start, so an edit takes effect without a
  restart.
- A malformed value (not an object, a missing or unknown `choose`, `accounts` not a list of non-empty
  strings) is an error that names the key and never prints the accounts. While it is malformed Tower
  answers no dialog. The commands that already check the `tower` section report it as they report its
  other keys. The machine's config is read as a whole, so an error in another machine setting also keeps
  Tower from answering until it is put right, and the log says which key it is.
- A Codev version without this feature ignores the key.

**The other three choices are not offered.** "Exit Claude Code" and "Change login" are never taken by
Tower. "Copy to <account> and continue" is left out of this version: it appears to make a second copy
of the session, and whether Tower's records would still point at the right one is not known and cannot
be tried here. Adding it later is one more accepted value of `choose`.

### R2. Which screen Tower acts on

Tower acts only on a terminal whose app it identifies as Claude Code, whose gate verdict is
`dialog:account` (the existing recogniser), and whose dialog is, in addition, **exactly** the recorded
one. From the dialog's top rule to its footer, ignoring blank lines and column spacing, the lines must
be these eight and no others, in this order:

1. `This session belongs to another account`
2. `Started as <A>`
3. `Logged in as <B>`
4. `Exit Claude Code`
5. `Change login`
6. `Copy to <B> and continue`
7. `Continue, and don't ask again for <A> → <B>`
8. `enter to confirm · esc to exit`

with the same `<A>` and `<B>` in every place they appear, and the `❯` mark on exactly one of lines 4 to
7. Under the footer there may be nothing but the one line Claude Code is known to draw there,
`Background update waiting while this panel is open` (#2286).

So Tower sends no key when a word differs, a choice is added, removed or moved, the choices are
numbered, the footer differs, a line is wrapped or cut, or the dialog is only quoted in a reply.

The whole text after "Logged in as" must be in `accounts`, and `<A>` and `<B>` must differ. Where both
lines show the same text (one address used for two kinds of account), the dialog does not say which
account is which, so Tower leaves it.

### R3. Narrow terminals

Line 7 takes 41 columns plus the length of both addresses: 74 in the recording, and more with longer
addresses. Many terminals are narrower, because the last window to use one sets its width, a phone
included. How Claude Code draws the dialog there has not been recorded, so Tower does not read it there.
It makes the terminal wide for the moment of the answer, and reads the layout it knows.

**When.** All of these: the recogniser names the account dialog; it is not R2's; the terminal has fewer
than 168 columns; what it shows after "Logged in as" is a listed account or the beginning of one (the
line may be wrapped); and everything in R5 that can be known before the widening holds. A dialog whose
account is not listed is never widened.

**How.** Under the submit lock, Tower sets the terminal to 168 columns and the same number of rows. 168
is the width at which Claude Code was recorded drawing this dialog whole after a resize. Tower waits
until the program has redrawn and gone quiet, then reads. From there the rules are the same as for any
other terminal: only R2's dialog, with the whole account listed and the mark on `Exit Claude Code`, gets
a key. If Tower cannot read the mark on the full choice, there is no Enter.

**Putting the width back.** Always to the size the windows last asked for:

- when no Enter was sent, at once;
- after the Enter, as soon as the dialog is gone from the screen, and at the latest when Tower stops
  looking (R7). Not sooner: a resize makes Claude Code draw again, and nobody has recorded whether the
  mark stays where it was. The size therefore does not change between the last reading and the moment the
  Enter has been taken.

If it cannot be sent, it is tried again for some seconds and then at the next resize or reconnect, as
Tower already does for its own one-row resize (#2164).

**What someone watching sees.** For about a second, the wide drawing wrapped in their window; then
whatever Claude Code draws next, at their window's own width. Their window is not told of the temporary
size, so it does not change its font or say that another window set the size. A few wrapped rows can
stay in that window's scroll history until the terminal is opened again. In the conversation view a
resize ends the card of a reply in progress; none is in progress while this dialog is up.

**A window's own resize meanwhile** (a phone opens the terminal, a browser is made wider) is harmless. It
applies at once, as always, and is the size the terminal stays at. Tower sees that the size changed and
sends no further key.

**How often.** When the widened dialog was read in full and is not one Tower answers, it is not widened
again. When it could not be read (the program did not redraw in time, or a window resized it), Tower
tries again at the next checks, three times in all for one appearance. Then it leaves the dialog, and
says so in a notice the person can act on (R10).

**What stays out of reach.** Below 41 columns the dialog's heading itself is wrapped, and with fewer rows
than the dialog its top is off the screen. Tower's recogniser then does not name it as the account
dialog, and it is left as today.

### R4. When Tower looks

While the setting is present, Tower checks every live terminal on the machine every 10 seconds: agents
of every active workspace, the Machine Manager, and any other terminal Tower identifies as running
Claude Code. So it also finds dialogs that were already up when the setting was added or Tower started.

A check that is still running is not started again. Terminals are answered one after another, never two
at once.

Tower has no periodic reading of every screen that this could share. An agent's state and the Stuck item
are read off the screen when a page asks for them; the message drainer reads only the screens of agents
with a held message; the sweep every 5 seconds looks at processes, not screens. So this is one new timer.
A check only looks at the copy of each screen that Tower already keeps, and the plan gives its measured
cost. With the setting absent it reads the setting and nothing else.

### R5. What must hold before the first key

All of these, read together in the same step as the write of the first key, under the terminal's submit
lock:

- the screen is R2's (after R3's widening where that was needed), with every byte the terminal has sent
  already read into Tower's copy;
- the mark is on `Exit Claude Code`, where Claude Code draws it, or, when Tower goes on with its own
  unfinished attempt (R8), where its own Downs put it. Anywhere else, someone has moved it, and the dialog
  is theirs;
- nothing was put into the terminal through Tower in the last 5 seconds;
- no `afx attach` holds the terminal's size. Tower does not see an attach's keys, but typing in one takes
  the size, and it keeps it for 10 minutes after the last key unless another window takes it;
- Tower has not already answered this appearance (R8);
- the record file (R9) has been opened and the screen as it is now written to it.

If another writer holds the lock, or the screen is still being drawn, nothing is sent and Tower looks
again at the next check. That is not an attempt.

### R6. The keys

| Step | Key | Bytes | What the screen must show before the next key |
|---|---|---|---|
| 1 | Down | `ESC [ B` | R2's dialog, the mark on `Change login` |
| 2 | Down | `ESC [ B` | R2's dialog, the mark on `Copy to <B> and continue` |
| 3 | Down | `ESC [ B` | R2's dialog, the mark on `Continue, and don't ask again for <A> → <B>` |
| 4 | Enter | `CR` | (R7) |

These are the bytes Codev's own terminal page sends for those keys. After each Down, Tower waits for
the screen to show exactly the next state, with the same `<A>` and `<B>`. The reading that permits a key
and the write of that key are one step: nothing else in Tower can run between them.

**The lock.** Tower takes it as an operator's write does, the kind no other writer passes, and holds it
for 5 seconds at most. That is longer than the 2 seconds other holders keep to, and normally it is about
one second. Behind it, for that time:

- a message delivery declines and leaves its message held;
- `afx interrupt`, `afx send --interrupt` and `--escape` wait for the lock, then read the screen;
- the conversation view's line and keys answer "busy" once they have waited 2 seconds, as behind any
  other writer.

At this dialog every one of them is held or refused anyway, so the wait keeps nobody from anything they
could have done.

**What that covers, and what it does not.** Tower's own writers take the submit lock, so none of them
can write during the sequence. Keys typed in a browser or VS Code window, and raw writes over Tower's API,
do not take the lock, but they pass through Tower, so Tower sees each of them and stops. `afx attach`
writes to the session's process directly. Tower sees those keys only by what they do to the screen and by
the size the attach takes. So a key typed in an `afx attach` that was not typed in for ten minutes, in the
few milliseconds between Tower's last reading and its Enter, can still move the mark before the Enter
arrives. That would take the choice the person moved to. Closing this needs a change in the session
process, and old session processes would not have it; it is accepted and named under Risks.

Tower sends nothing more, Enter included, when:

- the mark is anywhere but where it was or where it must now be;
- the dialog is no longer R2's once the screen has finished drawing, or names other accounts;
- anything but Tower's own keys was put into the terminal since the first key, counted by the terminal's
  input counter and by the lock's count of writes that went past it, or an `afx attach` took its size;
- the terminal's size changed since the last reading;
- the Enter has not been reached 5 seconds after Tower took the lock, the widening included;
- a write fails or the session ends.

Tower does not move the mark back: that would be another key on a screen it no longer trusts.

Because every Enter follows a mark that Tower has just seen move, a copy of the screen that has fallen
behind the real one cannot lead to an Enter: the mark would not move as expected.

### R7. What came of it

After the Enter the lock is released, and Tower only reads. It looks for up to 30 seconds and records
one outcome:

- **closed**: the dialog is gone and Claude Code's input box is on the screen, empty or not;
- **still there**: after 30 seconds the account dialog is still on the screen;
- **something else**: after 30 seconds neither is so (another dialog, a sign-in screen, a screen Tower
  cannot read), or the session has ended. The record says which.

An attempt that stopped before Enter has the outcome **stopped**, with the step and the reason. One whose
time ran out and that will be gone on with (R8) is recorded as **not finished**.

### R8. Once per appearance, and no loop

- An attempt begins with the first key. One appearance of the dialog gets at most one attempt, whatever
  came of it. The appearance ends when Tower has read Claude Code's input box on that terminal again.
- **An attempt whose time ran out before any Enter is not over.** On a busy machine many terminals are
  slow at once, and leaving each to the person would bring back the walk through all of them. Tower goes
  on with it at a later check, from where it was, when all of this holds: the dialog is the same, with the
  same accounts; every Down Tower sent has landed, so the mark is exactly where they put it; nothing else
  was put into the terminal since; and the rest of R5. While a Down has not landed, Tower sends nothing: it
  could still move the mark after Tower's last reading. Three tries in all for one appearance, then the
  dialog is left, and a notice says so. No Enter is ever sent twice.
- If the dialog comes back on the same terminal within 10 minutes of an attempt, Tower does not answer
  it and says so: the choice did not hold. After 10 minutes a new appearance is answered as any other.
- After an outcome other than "closed", Tower answers no further terminal on this machine, so an
  unexpected effect is not repeated on every agent. There are two exceptions, both before any Enter: an
  attempt that stopped because someone else put input into that terminal or resized it, and one whose time
  ran out with the dialog unchanged but for Tower's own moves of the mark, also after its third try.
  Nothing was chosen, so nothing unexpected can have followed.
- Tower starts answering again when the setting is changed, or removed and put back (with a check in
  between), or when Tower restarts. "Changed" means another choice or another set of accounts. Reordering
  the list, letter case and spacing in the file are not a change.

What enforces these is Tower's memory. After a Tower restart, an appearance that was already attempted
may be attempted once more, and only if the mark is again on `Exit Claude Code`. An attempt leaves the
mark elsewhere, so that takes a fresh drawing of the dialog.

### R9. The record

No one here has seen what the choice does, so the first real use is the proof and must leave enough to
judge by. For each attempt Tower appends to `account-dialog-<terminal id>.log` in its terminal log
folder (`~/.agent-farm/logs/`). The file is created readable and writable by the user only, and an
existing one is set so before anything is added. (The terminal logs themselves are created with the
system's default access; this is stricter because the record puts accounts and a screen together.) On
Windows it has the folder's access, as the terminal logs have. Anything at that path that is not an
ordinary file counts as a record that cannot be written. The record holds:

- the time, the workspace, the agent, the terminal, the two accounts and the choice;
- the screen as text before the first key, and before the widening where there was one;
- the terminal's size, and each change Tower made to it;
- each key with its time, and where the mark was when it was sent;
- the outcome, and the screen as text at that moment;
- the screen as text 30 seconds after the Enter, when Tower is still running and the outcome was known
  before that (an outcome decided at 30 seconds has the one screen);
- where the terminal's own log stood at the start and at the end, so the exact bytes can be replayed.

If the dialog comes back on that terminal, that is added too, with the accounts it names.

This is the same kind of content the terminal's own log in that folder already holds. Like that log, the
file is deleted when nothing has been added to it for the folder's retention time (30 days by default).

If the record cannot be written, no key is sent.

### R10. What is said

- **Tower's log**, one line for each attempt, naming the agent, its workspace, the terminal, the choice,
  the outcome and the record file. It is a warning when the outcome is not "closed".
- **Tower's log**, one line when Tower sees the dialog and leaves it, with the reason: the account now
  logged in is not listed; the dialog is not exactly the known one; the terminal is too narrow and the
  widening did not help; the mark was moved; someone is using the terminal; it came back too soon; Tower
  has stopped answering, and after which terminal; the setting is malformed. It is said once, and again
  only when the reason changes.
- **A notice**, one for each check in which a key was sent, as the short message Tower's page already
  shows for its own events (and as a browser notification where the person allowed those). It names up
  to three agents and counts the rest, and says what came of it. It is not a new panel, and it is gone
  after a few seconds, like the others. The log and the record are what stays.
- **A notice when Tower leaves a dialog for its width**, once for that appearance: "Tower could not read
  every choice of Claude Code's account dialog in <agent>'s terminal, which is too narrow. Open it in a
  wider window, or answer it there."

Neither the log lines nor the notice print an account. The record does.

### R11. Held messages

- While Tower holds the lock, a message delivery does not wait: it leaves the message held, as it does
  behind any other writer. The gate reads `dialog:account` until the dialog is gone, so nothing could be
  delivered there anyway.
- An `afx interrupt` or `afx send --interrupt` sent in those seconds waits for the lock (5 seconds at
  most), then reads the screen again and goes by what it then shows.
- The lock is let go after the Enter, also when the terminal is still wide. A delivery goes by the gate
  at that width, as at any other.
- After the Enter nothing is written for any message. Once the dialog is gone, held messages go by the
  ordinary gate, each onto an input box seen empty, oldest first, as after a person's own answer.

### R12. Agents still never write into this dialog

Every refusal of today stays, with the setting present or absent. Tower's own answer is the only write
made into this dialog on the person's behalf, and no command, route or message can ask for it.

The words that say so stay as they are too: "a person must choose in its terminal" and "no key may be
sent to it: which account the session runs under is the person's choice". They are told to agents and
senders, for whom they stay true. With the setting, the person has made that choice beforehand.

### R13. What the person sees

The Stuck item is the one of #2294, which is not on the default branch yet. Until it is, read "the Stuck
item" here as the agent shown as waiting for a person at this dialog, which Tower does today. Both are
read off the screen, so nothing here depends on which lands first.

| | Before Tower acts | After |
|---|---|---|
| **Setting absent** | As today: the agent is shown at the dialog, the Stuck item (#2294) names it, and after a while the stuck notice goes to the owner's architect. | A person answers it. |
| **Account listed** | The same, for the seconds until the next check: at most about 10, plus the agents answered before this one. The stuck notice comes minutes later, so it is normally never sent. | **Closed:** the agent's state and the Stuck item go by themselves, since both are read off the screen. A short notice appears on Tower's page. |
| **Terminal too narrow for the last choice** | The same, and for about a second the terminal is drawn wide (R3). | As "Closed". If Tower could not read it even so: the Stuck item stays, and a notice says to open the terminal in a wider window or to answer it there. |
| **Account not listed, or not exactly the known dialog** | As today. | The Stuck item stays, with today's words. The log says why Tower left it. |
| **Attempt not closed** | | The Stuck item stays for whatever the screen then shows: for "still there", this dialog, with today's words. The notice says Tower tried and that a person must look. |

No words of the Stuck item, the stuck notice or the agent states change.

### R14. Documentation

Both trees' command reference gains a short section on the setting, next to what it already says of this
dialog: the setting, that it is the machine's alone, what Tower does and does not act on, and where the
record is. It says plainly that:

- what "Continue, and don't ask again" does after it is taken (for the session or for good, and which
  account the session then uses) **has not been observed by Codev**. The dialog's line names a pair of
  accounts, which suggests it is remembered for that pair, but that is a reading of the words;
- in a narrow terminal Tower makes the terminal wide for a moment, what that looks like, and from how
  many columns it works (41);
- an `afx attach` in use keeps Tower from answering;
- the list goes by the name the dialog shows. If one address is used for both a subscription and a
  pay-per-use account, Tower cannot tell them apart, and the person should not list it.

`arch.md`'s paragraph on Claude Code's dialogs says that Tower may answer this one, and by which rules.

## Success Criteria

- [ ] With the setting absent, no key is ever sent into the dialog and nothing is read, logged or shown
      for it beyond today.
- [ ] With the setting present and the account listed, a program that draws the recorded dialog receives
      exactly Down, Down, Down, Enter, once, and nothing else.
- [ ] With the account not listed, it receives nothing, and what Tower says of the agent is word for word
      what it says without the setting.
- [ ] From the recorded screens at both sizes, Tower acts. It acts with the known line under the dialog.
      It does not act for: the mark on any other choice, any changed word, a fifth choice, a missing
      choice, numbered choices, a different footer, an unknown line under the footer, accounts that
      differ between lines, a wrapped or cut line, or the quoted dialog.
- [ ] In a terminal too narrow for the last choice (checked at 47 and 70 columns), the stand-in program
      receives the same four keys, after one redraw at 168 columns, and the terminal ends at the size its
      window asked for. When the program does not redraw, it receives no key, the size is put back, and
      the notice says to open a wider window.
- [ ] A window's own resize during the widening applies, stays, and stops the keys.
- [ ] If the dialog changes, the mark moves elsewhere, the size changes, or input arrives through Tower
      between two keys, no further key is sent, Enter included. With an `afx attach` holding the size, no
      key is sent at all.
- [ ] One appearance gets one attempt, also when it ends "still there" or "stopped". The dialog returning
      within 10 minutes is not answered.
- [ ] An attempt whose time ran out after one Down, or two, is finished at a later check with only the keys
      still missing, so the program receives the same four keys in all. It is not gone on with while a Down
      has not landed, after anyone's input, or with the mark anywhere else; and not more than three tries.
- [ ] After an outcome other than "closed", no other terminal is answered until the setting changes or
      Tower restarts, except after an attempt that stopped because of someone's own input or resize, or
      because the time ran out with the dialog unchanged.
- [ ] Every attempt leaves a record with the screens before and after, a log line and a notice. No log
      line or notice holds an account. The record is readable by the user only, also when the file was
      there before with wider access.
- [ ] A project's config that sets the key has no effect. An edit to the machine's config takes effect at
      the next check.
- [ ] With the setting present, `afx send`, `afx interrupt`, `afx send --interrupt` and the conversation
      view are held or refused at this dialog with the same words as without it, and none of them puts a
      byte into it that it would not put there without the setting. While Tower holds the lock they
      answer as R6 says.
- [ ] A message held while the dialog was up is delivered after it closes, once, onto an empty input box.
- [ ] The terminal and gate suites pass on Windows on this branch.

## Constraints

- The issue has no "Baked Decisions" section. Its *What is wanted* is followed as written; the
  architect's brief adds: use the existing recogniser and do not write a second one; a machine setting
  read when the dialog is seen; write under the terminal's submit lock; no new panel or page.
- No real Claude Code login is changed and no key is sent to a real account dialog, in development or in
  testing. Everything is checked against the recorded screens and a stand-in program.
- Every key goes under the terminal's submit lock. The lock is held for at most 5 seconds, the widening
  included, and never during the 30-second look at the outcome.
- Other branches are changing the files around this: the panel rules of the delivery gate (#2310), the
  words refusing `afx send --interrupt` (#2300) and the Stuck item (#2294). This change adds beside them
  and changes none of their words or rules.
- Who can turn it on: whoever can edit the user's `~/.codev/config.json`. An agent running as that user
  can edit that file too, as it can every other machine setting; this feature adds no protection there.

## Assumptions

- The dialog in use is the one recorded on 2.1.340. A version that draws it differently gets no keys, and
  the feature then does nothing until it is taught the new screen.
- Down moves the mark by one line and redraws it in the same form. This has not been recorded on the real
  dialog. If it is not so, Tower stops after the first Down with nothing chosen, and the record shows
  what was drawn instead.
- The mark starts on "Exit Claude Code". Both recordings show it there.
- A resize makes Claude Code draw the dialog whole again, with the mark still on "Exit Claude Code". The
  168-column recording is of exactly that. If it does not redraw, or the mark is elsewhere, no key is sent.

## Solution Approaches

### Approach 1: A periodic check in Tower, stepping and reading after each key (recommended)

One small part of Tower looks at each live terminal every 10 seconds while the setting is present, and
answers as above.

- **For:** one trigger covers a new dialog, one already up when the setting is added, and one found
  after a restart. Each key is sent on a screen just read. Nothing runs when the setting is absent.
- **Against:** up to 10 seconds' delay, which does not matter here. Reading after every key makes the
  sequence a little longer than sending all at once.
- **Risk:** low. What cannot be tested here (what the choice does) is contained by R8 and R9.

### Approach 2: Act on the moment the terminal goes quiet

Tower already knows when a terminal's output stops, and delivers messages on it. The dialog could be
answered on that signal.

- **For:** it would act within a second.
- **Against:** it misses the dialogs already up when the person adds the setting, which is the likeliest
  first use, so a periodic check would be needed as well. Two triggers for one action.

### Approach 3: Send all three Downs and Enter together

- **For:** shorter.
- **Against:** Enter would follow a screen nobody read. This is what the issue rules out.

### Approach 4: Avoid the dialog, by starting sessions again under the new account

- **For:** no keys.
- **Against:** it ends running sessions and their turns, on every agent at once, and it is not what was
  asked.

### The narrow terminal: widening it, or joining wrapped lines

The other way to handle R3 is to read a wrapped last choice by joining its continuation lines.

- **For:** no resize, so nothing for a watcher to see.
- **Against:** nobody has recorded how Claude Code draws a choice that does not fit. It may wrap with an
  indent, cut the line, or end it in "…", and a cut line cannot be joined at all. The builder looked for
  the dialog at a narrow width in this workspace's own terminal logs and found none.

Widening reads only a layout that was recorded, and uses a kind of resize Tower already makes. If the
first real use records a narrow drawing (R9 keeps the screen before the widening), joining can be judged
then.

## Open Questions

**Critical:** none.

**Important (decided here; the architect agreed to all four):**

1. *The mark must still be on "Exit Claude Code" (R5).* The issue says a person moving the selection
   means nothing is sent, so a mark found elsewhere is read as a person's.
2. *The one known line under the dialog is allowed (R2).* Claude Code draws it whenever an update is
   waiting, which is often, and it is outside the dialog.
3. *Tower stops answering after the first attempt that does not end "closed" (R8).* The issue asks for
   no retry on one terminal. This adds that a surprise on one agent is not repeated on all of them.
4. *"Copy to <account> and continue" is not offered (R1).*

**Nice to know (cannot be answered here):** what the choice does to the session afterwards. The record of
the first real use is meant to answer it.

## Test Scenarios

**Reading the dialog** (from the recorded screens and variants written from them): both recorded sizes;
the known line under it; an unknown line under it; the mark on each of the four choices; each line's
wording changed in turn; a fifth choice; a missing one; choices in another order; numbered choices;
accounts that differ between lines; a narrower terminal with line 7 wrapped, and cut; the quoted dialog;
another app showing the same text; a half-drawn screen; the same address on both account lines.

**Narrow terminals:** 47, 60 and 70 columns, with the last choice wrapped, and cut; an address so long
that "Logged in as" is wrapped, listed and not listed; the program redrawing at once, late, and not at
all; the mark elsewhere after the widening; another dialog after the widening; a window's resize before
the first key, between two keys and after the Enter; the width put back after each outcome; putting it
back failing the first time; three widenings and no fourth; two viewers attached at different widths.

**The setting:** absent; present; each malformed form; an empty list; letter case; set in a project only;
added while the dialog is up; removed while it is up; after Tower stopped answering: accounts added, the
list reordered, letter case changed, removed and put back.

**The keys:** the exact sequence and its order; the mark not moving; the mark moving two lines; the dialog
closing after a Down; the accounts changing after a Down; input arriving between two keys; an `afx
attach` holding the size before the first key, and taking it between two keys; a key typed in a real `afx
attach` during the sequence, which moves the mark; another writer holding the lock; the session ending;
the 5-second limit, and going on with the attempt afterwards; the record file not writable, already there with wider access, and not an ordinary
file.

**After the Enter:** closed with an empty box; closed with text in the box; still there; another dialog;
a sign-in screen; the session ended; the dialog back after one minute, and after eleven.

**Several terminals:** answered in turn; the second not answered after the first went wrong; two checks
never running at once.

**A trial Tower with a stand-in program,** which draws the recorded dialog and writes down every key it is
sent: listed, not listed, absent, at a phone's width with a window open on it, and a message held before
and delivered after. On its own port, its own folders and its own home, never the machine's Tower.
Screenshots of the notice, of a phone-width window during and after the widening, and of the Stuck item
before and after when #2294 is on the default branch, at phone width first.

**Refusals unchanged:** the existing tests of `afx interrupt`, `afx send --interrupt` and the conversation
view's keys at this dialog, run again with the setting present.

**Windows:** the on-demand workflow on this branch.

## Risks and Mitigation

| Risk | Probability | Impact | Mitigation |
|------|-------------|--------|------------|
| The choice has an effect no one expected (the session ends, or runs under the wrong account) | Low | High | Only listed accounts; one terminal at a time; Tower stops after the first outcome that is not "closed"; the record shows what happened. An effect that still looks "closed" (such as the account used afterwards) is not seen by this, and the docs say so. The stop is in Tower's memory, so a restart clears it: at worst one more agent is affected for each restart, with a notice each time. That is accepted, because a person who sees the notice removes the setting, and a stop kept on disk would need a way to lift it |
| Enter lands on "Exit Claude Code" | Very low | High: the session ends | Enter only in the same step as a reading of the whole dialog with the mark on line 7, after three moves each seen on the screen |
| A person is at the terminal at that moment | Low | Medium | Nothing sent within 5 s of any input through Tower, with the mark moved, after input between two keys, or while an `afx attach` holds the size |
| A key typed in an idle `afx attach` lands in the milliseconds between the last reading and the Enter | Very low | Medium: the choice the person moved to is taken | Accepted and said in R6: Tower cannot see those keys. The record shows what followed |
| A new Claude Code version draws the dialog differently | Medium, over time | Low | Nothing is sent; the log says the dialog is not the known one; the Stuck item stays |
| The dialog returns again and again | Low | Medium | Not answered within 10 minutes of the last answer, and recorded as returned |
| The widened terminal is not put back | Very low | Low: the terminal is drawn wide | Retried, and put right by the next resize, reconnect or use of the terminal in a window; the record and the log say so |
| A terminal is widened again and again | Low | Low: a flicker | Three times at most for one appearance, and only for a listed account |
| A neighbouring branch lands and changes the recogniser | High | Low | This builds on the recogniser's answer and adds its own stricter reading; main is merged in as they land |

## References

- Issues #2146 and #2286 (recognising the dialog), #2291 (machine settings), #2294 (the Stuck item),
  #2300, #2310 (neighbouring work), #1365 and Spec 2141 (the submit lock), Spec 1313 (message delivery).
- `codev/resources/arch.md`: "Claude Code dialogs", and Agent Farm Internals on delivery and the lock.
- The recorded screens in the dialog fixtures of the agent-farm tests.
