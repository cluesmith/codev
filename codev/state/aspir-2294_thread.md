# aspir-2294: a Stuck item for each stuck terminal (#2294)

## Specify

Read before writing: how Tower judges a terminal stuck today, the landing page's counts, and how a
request (Spec 2269) is drawn.

- **The count the owner means** is most likely "N asking", on the Workspaces tab, each workspace row and
  the Overview's table. It counts live architects and unfinished builders whose state is "needs input".
  The other number, "N waiting on you", counts decisions and requests and never counted terminals.
  Proposal: remove "N asking" everywhere, keep "N waiting on you", and let the Attention number include
  Stuck items.
- **The judgment is split today**: the served state, the "no input box" check and the stuck notice each
  decide alone, though they share words. The spec makes it one function with three readers.
- **Two parts of the issue disagree.** It asks for the conversation view first where the harness has
  one, and for one press that lets the person act. The conversation view cannot answer a dialog, so the
  spec shows the terminal first with the conversation one press away. Asked the architect.
- **Age**: the served "since" is the session's last output, so any redraw restarts it. The spec asks for
  the time Tower first read the cause.
