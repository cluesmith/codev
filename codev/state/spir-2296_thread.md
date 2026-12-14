# spir-2296: the Machine Manager is told of Attention changes, and can notify the person (#2296)

## Specify

- **Changes are found by comparing lists, not by hooking writers.** Items are filed and closed by
  editing a file, which passes no Tower route, so a comparison is needed whatever else is done.
- **One held message, replaced, never a queue.** The inbox already has an atomic replace for cron mail.
  A change counts as told only once its message was delivered.
- **The rules are quoted in every message.** A long or new conversation forgets a file it read once;
  a message that carries the rules cannot be forgotten.
- **Channel, decided by the owner (14 December): "For now use web browser tab notifications."** The first
  draft recommended browser push. The spec now builds only notifications from an open Tower page, and
  says plainly that this does not reach a phone. The command names no channel.
- **Found on the way, and missed in the first draft:** the Tower page already asks for notification
  permission on loading and shows every Tower event from every open tab (Spec 0081). The spec replaces
  both: asked on a press only, and only what the Machine Manager sends.
- **Only the Tower page shows them.** A workspace dashboard closes its event stream while hidden, so a
  background dashboard tab would never hear of one.
- **Once per browser, decided by Tower.** Each browser gets its own, since Tower cannot know which
  computer the person is at.
- **`afx machine attention` prints no requests**, so the Machine Manager cannot see them today. The spec
  fixes it.
- **#2294** has agreed the four things needed for Stuck items: a read that needs no page, ids
  `stuck.<kind>.<agent>`, the cause and since when. The same agent stuck again has the same id, so the
  start time is compared too.
- **The review ran twice.** The channel decision arrived while the first round was reading the old draft.
  Codex had finished; its points on the parts that stayed are taken in. Claude's run was stopped. Both
  then review the text that goes to the gate.
