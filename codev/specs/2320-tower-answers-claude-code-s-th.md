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
- It is read again at each check (R3), never kept from Tower's start, so an edit takes effect without a
  restart.
- A malformed value (not an object, a missing or unknown `choose`, `accounts` not a list of non-empty
  strings) is an error that names the key and never prints the accounts. While it is malformed Tower
  answers no dialog. The commands that already check the `tower` section report it as they report its
  other keys.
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

So Tower does nothing when a word differs, a choice is added, removed or moved, the choices are
numbered, the footer differs, the dialog is only quoted in a reply, or the terminal is so narrow that a
line is wrapped or cut. In a terminal too narrow for line 7 (about 70 columns with short addresses)
Tower therefore leaves the dialog to the person. How Claude Code draws it there has not been recorded,
so reading it would be a guess.

The whole text after "Logged in as" must be in `accounts`.

### R3. When Tower looks

While the setting is present, Tower checks every live terminal on the machine every 10 seconds: agents
of every active workspace, the Machine Manager, and any other terminal Tower identifies as running
Claude Code. So it also finds dialogs that were already up when the setting was added or Tower started.

A check that is still running is not started again. Terminals are answered one after another, never two
at once.

### R4. What must hold before the first key

All of these, read together in the same step as the write of the first key, under the terminal's submit
lock:

- the screen is R2's, with every byte the terminal has sent already read into Tower's copy;
- the mark is on `Exit Claude Code`, where Claude Code draws it. Anywhere else, someone has moved it,
  and the dialog is theirs;
- nothing was put into the terminal in the last 5 seconds;
- Tower has not already answered this appearance (R7);
- the record file (R8) has been opened and the screen as it is now written to it.

If another writer holds the lock, or the screen is still being drawn, nothing is sent and Tower looks
again at the next check. That is not an attempt.

### R5. The keys

| Step | Key | Bytes | What the screen must show before the next key |
|---|---|---|---|
| 1 | Down | `ESC [ B` | R2's dialog, the mark on `Change login` |
| 2 | Down | `ESC [ B` | R2's dialog, the mark on `Copy to <B> and continue` |
| 3 | Down | `ESC [ B` | R2's dialog, the mark on `Continue, and don't ask again for <A> → <B>` |
| 4 | Enter | `CR` | (R6) |

These are the bytes Codev's own terminal page sends for those keys. After each Down, Tower waits for
the screen to show exactly the next state, with the same `<A>` and `<B>`. The reading that permits a key
and the write of that key are one step, with nothing able to run between them.

Tower sends nothing more, Enter included, when:

- the mark is anywhere but where it was or where it must now be;
- the dialog is no longer R2's once the screen has finished drawing, or names other accounts;
- anything else was put into the terminal since the first key;
- the expected screen does not come within 5 seconds of the first key, for the whole sequence;
- a write fails or the session ends.

Tower does not move the mark back: that would be another key on a screen it no longer trusts.

Because every Enter follows a mark that Tower has just seen move, a copy of the screen that has fallen
behind the real one cannot lead to an Enter: the mark would not move as expected.

### R6. What came of it

After the Enter the lock is released, and Tower only reads. It looks for up to 30 seconds and records
one outcome:

- **closed**: the dialog is gone and Claude Code's input box is on the screen, empty or not;
- **still there**: after 30 seconds the account dialog is still on the screen;
- **something else**: after 30 seconds neither is so (another dialog, a sign-in screen, a screen Tower
  cannot read), or the session has ended. The record says which.

An attempt that stopped before Enter has the outcome **stopped**, with the step and the reason.

### R7. Once per appearance, and no loop

- An attempt begins with the first key. One appearance of the dialog gets at most one attempt, whatever
  came of it. The appearance ends when Tower has read Claude Code's input box on that terminal again.
- If the dialog comes back on the same terminal within 10 minutes of an attempt, Tower does not answer
  it and says so: the choice did not hold. After 10 minutes a new appearance is answered as any other.
- After an outcome other than "closed", Tower answers no further terminal on this machine, so an
  unexpected effect is not repeated on every agent. The exception is an attempt that stopped because
  someone else put input into that terminal. Tower starts answering again when the setting's value is
  changed, or removed and put back (with a check in between), or when Tower restarts.

What enforces these is Tower's memory. After a Tower restart, an appearance that was already attempted
may be attempted once more, and only if the mark is again on `Exit Claude Code`. An attempt leaves the
mark elsewhere, so that takes a fresh drawing of the dialog.

### R8. The record

No one here has seen what the choice does, so the first real use is the proof and must leave enough to
judge by. For each attempt Tower appends to `account-dialog-<terminal id>.log` in its terminal log
folder (`~/.agent-farm/logs/`), readable only by the user:

- the time, the workspace, the agent, the terminal, the two accounts and the choice;
- the screen as text before the first key;
- each key with its time, and where the mark was when it was sent;
- the outcome, and the screen as text at that moment;
- the screen as text 30 seconds after the Enter, when Tower is still running;
- where the terminal's own log stood at the start and at the end, so the exact bytes can be replayed.

If the dialog comes back on that terminal, that is added too, with the accounts it names.

This is the same kind of content the terminal's own log in that folder already holds. Like that log, the
file is deleted when nothing has been added to it for the folder's retention time (30 days by default).

If the record cannot be written, no key is sent.

### R9. What is said

- **Tower's log**, one line for each attempt, naming the agent, its workspace, the terminal, the choice,
  the outcome and the record file. It is a warning when the outcome is not "closed".
- **Tower's log**, one line when Tower sees the dialog and leaves it, with the reason: the account now
  logged in is not listed; the dialog is not exactly the known one; the mark was moved; someone is using
  the terminal; it came back too soon; Tower has stopped answering, and after which terminal; the
  setting is malformed. It is said once, and again only when the reason changes.
- **A notice**, one for each check in which a key was sent, as the short message Tower's page already
  shows for its own events (and as a browser notification where the person allowed those). It names up
  to three agents and counts the rest, and says what came of it. It is not a new panel, and it is gone
  after a few seconds, like the others. The log and the record are what stays.

Neither the log lines nor the notice print an account. The record does.

### R10. Held messages

- While Tower holds the lock, a message delivery does not wait: it leaves the message held, as it does
  behind any other writer. The gate reads `dialog:account` until the dialog is gone, so nothing could be
  delivered there anyway.
- An `afx interrupt` or `afx send --interrupt` sent in those seconds waits for the lock (5 seconds at
  most), then reads the screen again and goes by what it then shows.
- After the Enter nothing is written for any message. Once the dialog is gone, held messages go by the
  ordinary gate, each onto an input box seen empty, oldest first, as after a person's own answer.

### R11. Agents still never write into this dialog

Every refusal of today stays, with the setting present or absent. Tower's own answer is the only write
made into this dialog on the person's behalf, and no command, route or message can ask for it.

### R12. What the person sees

| | Before Tower acts | After |
|---|---|---|
| **Setting absent** | As today: the agent is shown at the dialog, the Stuck item (#2294) names it, and after a while the stuck notice goes to the owner's architect. | A person answers it. |
| **Account listed** | The same, for the seconds until the next check: at most about 10, plus the agents answered before this one. The stuck notice comes minutes later, so it is normally never sent. | **Closed:** the agent's state and the Stuck item go by themselves, since both are read off the screen. A short notice appears on Tower's page. |
| **Account not listed, or not exactly the known dialog** | As today. | The Stuck item stays, with today's words. The log says why Tower left it. |
| **Attempt not closed** | | The Stuck item stays for whatever the screen then shows: for "still there", this dialog, with today's words. The notice says Tower tried and that a person must look. |

No words of the Stuck item, the stuck notice or the agent states change.

### R13. Documentation

Both trees' command reference gains a short section on the setting, next to what it already says of this
dialog: the setting, that it is the machine's alone, what Tower does and does not act on, and where the
record is. It says plainly that:

- what "Continue, and don't ask again" does after it is taken (for the session or for good, and which
  account the session then uses) **has not been observed by Codev**. The dialog's line names a pair of
  accounts, which suggests it is remembered for that pair, but that is a reading of the words;
- the list goes by the name the dialog shows. If one address is used for both a subscription and a
  pay-per-use account, Tower cannot tell them apart, and the person should not list it.

`arch.md`'s paragraph on Claude Code's dialogs says that Tower may answer this one, and by which rules.

## Success Criteria

- [ ] With the setting absent, no key is ever sent into the dialog and nothing is read, logged or shown
      for it beyond today.
- [ ] With the setting present and the account listed, a program that draws the recorded dialog receives
      exactly Down, Down, Down, Enter, once, and nothing else.
- [ ] With the account not listed, it receives nothing, and the Stuck words are today's.
- [ ] From the recorded screens at both sizes, Tower acts. It acts with the known line under the dialog.
      It does not act for: the mark on any other choice, any changed word, a fifth choice, a missing
      choice, numbered choices, a different footer, an unknown line under the footer, accounts that
      differ between lines, a wrapped or cut line, or the quoted dialog.
- [ ] If the dialog changes, the mark moves elsewhere, or input arrives between two keys, no further key
      is sent, Enter included.
- [ ] One appearance gets one attempt, also when it ends "still there" or "stopped". The dialog returning
      within 10 minutes is not answered.
- [ ] After an outcome other than "closed", no other terminal is answered until the setting changes or
      Tower restarts.
- [ ] Every attempt leaves a record with the screens before and after, a log line and a notice. No log
      line or notice holds an account.
- [ ] A project's config that sets the key has no effect. An edit to the machine's config takes effect at
      the next check.
- [ ] `afx send`, `afx interrupt`, `afx send --interrupt` and the conversation view refuse or wait at this
      dialog exactly as before, with the setting present.
- [ ] A message held while the dialog was up is delivered after it closes, once, onto an empty input box.
- [ ] The terminal and gate suites pass on Windows on this branch.

## Constraints

- The issue has no "Baked Decisions" section. Its *What is wanted* is followed as written; the
  architect's brief adds: use the existing recogniser and do not write a second one; a machine setting
  read when the dialog is seen; write under the terminal's submit lock; no new panel or page.
- No real Claude Code login is changed and no key is sent to a real account dialog, in development or in
  testing. Everything is checked against the recorded screens and a stand-in program.
- Every key goes under the terminal's submit lock. The lock is held for at most 5 seconds and never
  during the 30-second look at the outcome.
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

## Solution Approaches

### Approach 1: A periodic check in Tower, stepping and reading after each key (recommended)

One small part of Tower looks at each live terminal every 10 seconds while the setting is present, and
answers as above.

- **For:** one trigger covers a new dialog, one already up when the setting is added, and one found
  after a restart. Each key is sent on a screen just read. Nothing runs when the setting is absent.
- **Against:** up to 10 seconds' delay, which does not matter here. Reading after every key makes the
  sequence a little longer than sending all at once.
- **Risk:** low. What cannot be tested here (what the choice does) is contained by R7 and R8.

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

## Open Questions

**Critical:** none.

**Important (decided here, open to the architect's word):**

1. *The mark must still be on "Exit Claude Code" (R4).* The issue says a person moving the selection
   means nothing is sent, so a mark found elsewhere is read as a person's.
2. *The one known line under the dialog is allowed (R2).* Claude Code draws it whenever an update is
   waiting, which is often, and it is outside the dialog.
3. *Tower stops answering after the first attempt that does not end "closed" (R7).* The issue asks for
   no retry on one terminal. This adds that a surprise on one agent is not repeated on all of them.
4. *"Copy to <account> and continue" is not offered (R1).*

**Nice to know (cannot be answered here):** what the choice does to the session afterwards. The record of
the first real use is meant to answer it.

## Test Scenarios

**Reading the dialog** (from the recorded screens and variants written from them): both recorded sizes;
the known line under it; an unknown line under it; the mark on each of the four choices; each line's
wording changed in turn; a fifth choice; a missing one; choices in another order; numbered choices;
accounts that differ between lines; a narrower terminal with line 7 wrapped, and cut; the quoted dialog;
another app showing the same text; a half-drawn screen.

**The setting:** absent; present; each malformed form; an empty list; letter case; set in a project only;
added while the dialog is up; removed while it is up; changed after Tower stopped answering.

**The keys:** the exact sequence and its order; the mark not moving; the mark moving two lines; the dialog
closing after a Down; the accounts changing after a Down; input arriving between two keys; another writer
holding the lock; the session ending; the 5-second limit; the record file not writable.

**After the Enter:** closed with an empty box; closed with text in the box; still there; another dialog;
a sign-in screen; the session ended; the dialog back after one minute, and after eleven.

**Several terminals:** answered in turn; the second not answered after the first went wrong; two checks
never running at once.

**A trial Tower with a stand-in program,** which draws the recorded dialog and writes down every key it is
sent: listed, not listed, absent, and a message held before and delivered after. On its own port, its own
folders and its own home, never the machine's Tower. Screenshots of the notice, and of the Stuck item
before and after when #2294 is on the default branch, at phone width first.

**Refusals unchanged:** the existing tests of `afx interrupt`, `afx send --interrupt` and the conversation
view's keys at this dialog, run again with the setting present.

**Windows:** the on-demand workflow on this branch.

## Risks and Mitigation

| Risk | Probability | Impact | Mitigation |
|------|-------------|--------|------------|
| The choice has an effect no one expected (the session ends, or runs under the wrong account) | Low | High | Only listed accounts; one terminal at a time; Tower stops after the first outcome that is not "closed"; the record shows what happened. An effect that still looks "closed" (such as the account used afterwards) is not seen by this, and the docs say so |
| Enter lands on "Exit Claude Code" | Very low | High: the session ends | Enter only in the same step as a reading of the whole dialog with the mark on line 7, after three moves each seen on the screen |
| A person is at the terminal at that moment | Low | Medium | Nothing sent within 5 s of any input, with the mark moved, or after input between two keys |
| A new Claude Code version draws the dialog differently | Medium, over time | Low | Nothing is sent; the log says the dialog is not the known one; the Stuck item stays |
| The dialog returns again and again | Low | Medium | Not answered within 10 minutes of the last answer, and recorded as returned |
| The terminal is at phone width, so Tower leaves it | Medium | Low | Said in the docs and in the log line; opening the terminal on a wider screen lets Tower read it at the next check |
| A neighbouring branch lands and changes the recogniser | High | Low | This builds on the recogniser's answer and adds its own stricter reading; main is merged in as they land |

## References

- Issues #2146 and #2286 (recognising the dialog), #2291 (machine settings), #2294 (the Stuck item),
  #2300, #2310 (neighbouring work), #1365 and Spec 2141 (the submit lock), Spec 1313 (message delivery).
- `codev/resources/arch.md`: "Claude Code dialogs", and Agent Farm Internals on delivery and the lock.
- The recorded screens in the dialog fixtures of the agent-farm tests.
