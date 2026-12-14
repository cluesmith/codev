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
  Codex had finished; its points on the parts that stayed were taken in. Claude's run was stopped. Both
  then reviewed the rewritten text, and both asked for changes; nearly all were taken.
- **Items are named by a code Tower makes**, not by `<workspace>:<id>` as first written. Nothing limits what
  an id in a decisions file may hold, a Windows path holds a colon, and a workspace's name can change.
- **`POST /api/notify` already exists** (it broadcasts an event to open pages), so the new routes are
  `/api/notifications`.
- **A behaviour that shipped stops**: Spec 0081's browser notification for every Tower event. The spec lists
  what is lost and what stays. Its gate, blocked and build-failed notices are never sent: nothing calls them.
- **Wrong in an earlier version, corrected:** "no phone browser shows a notification from a tab". Firefox on
  Android is listed as able to. A phone stops a page it is not showing, so the conclusion stands.
- **Tracked requests added at the gate, on the architect's word.** #2299 adds Track on a request. Tracked and
  no longer tracked are told, and every line about a tracked request says so. The spec works without #2299.
- **Tracked needs no rule.** I first wrote that a tracked request notifies only when a rule covers it. The
  architect reads the owner's words otherwise: pressing Track is the word. The message and the role text say
  so, judgment still applies, and it stops at Done.
- **Spec approved by the owner, 14 December**, as it stands and with Tower's own notification when the
  Machine Manager is not listening. That word covers the spec gate only.
