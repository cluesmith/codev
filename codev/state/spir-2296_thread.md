# spir-2296: the Machine Manager is told of Attention changes, and can notify the person (#2296)

## Specify

Read before writing: the Attention reads, the inbox and gate, the Machine Manager's home and role, and
what Codev Cloud's proxy allows a Tower page to do.

- **Changes are found by comparing lists, not by hooking writers.** Items are filed and closed by
  editing a file, which passes no Tower route, so a comparison is needed whatever else is done.
- **One held message, replaced, never a queue.** The inbox already has an atomic replace for cron mail.
  A change counts as told only once its message was delivered.
- **The rules are quoted in every message.** A long or new conversation forgets a file it read once;
  a message that carries the rules cannot be forgotten.
- **Channel: browser push from Tower's own page is recommended.** Codev Cloud's content policy already
  allows the worker and the manifest, so it needs no change there. An iPhone needs the page on its Home
  Screen first. The owner chooses at the gate.
- **Found on the way:** `afx machine attention` prints no requests, so the Machine Manager cannot see
  them today. The spec fixes it.
- **Depends on #2294** for Stuck items. Its builder has been sent what is needed (one server-side read, a
  stable id, the cause, since when).
- **Known iPhone fault:** on some versions a pressed notification opens the app's start page instead of
  the link. The page therefore also looks up what was pressed. Only a real phone proves it, so the
  spec asks for that before the merge.
