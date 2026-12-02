# Phase 5, iteration 1: response to review

The fix is in the commit after the phase commits 44bc3bd11 and a62729372.

## claude (COMMENT)

### 1. With the Site Manager off, the immediate send did not say it is off: **fixed**

Agreed. Only the registry resolver checked for *off*. On the immediate path the route falls back
to the live resolver's answer, which was "has no live terminal". So `afx send manager` gave a
person neither the cause nor the remedy, while `--delay` gave both. The thread claimed the better
wording for both.

- `resolveSiteManager` now refuses an *off* Site Manager with the same `siteManagerOffMessage`
  the registry uses ("…is off on this Tower (<reason>), so nothing was sent. Start it for this
  Tower session with `afx manager start`."). The two paths now agree.
- New route tests go through the real resolvers (`tower-routes.test.ts`, "the Site Manager
  (Spec 2041)"):
  - *Off*: a send now and a `--delay` send are both refused with that text, and no row is
    written.
  - *Stopped*: the mail is held `no-live-pty` in machine scope, and the response's
    `recipientNote` says it is stopped and how to start it.
- The two stale comments are corrected: the one in `resolveSiteManager`, and the
  "Until mail reaches it (plan phase 5)" in `tower-routes.test.ts`.

Minor notes: no action. The trust model for `from: manager` is #1214's, as the spec accepts.
The escalation event is skipped by design.

## Disputed: `--interrupt` to or from the Site Manager bypasses the render gate (codex, REQUEST_CHANGES)

**Not changed.**

The spec's requirement is that the mailbox and the render gate "work for it **exactly as for any
agent**". For every agent, `--interrupt` is the one documented bypass of the gate (Spec 1313,
from Spec 403). It is the operator's way to stop an agent mid-turn and tell it something now.

- The message is still persisted as a row (claimed delivered, for audit). The row is claimed
  synchronously, so the drainer never delivers it a second time.
- The Ctrl+C and the body are written as one section under the recipient terminal's submit lock,
  so it never fuses with a gated delivery. That lock is keyed by terminal id, so the Site
  Manager's terminal is serialised as any agent's is.
- The delayed `--delay --interrupt` writes only the Ctrl+C at due time. Its body is delivered
  through the gate by the drainer (`scheduleDrain(null, 'manager')` in machine scope), as for
  any agent.

Refusing it for the Site Manager would make it the one agent an operator cannot interrupt: for
example, one stuck in a long turn, which is the case the bypass exists for. It would also stop
the Site Manager from doing what an architect can do to a builder. The plan's line "delivery goes
through the gate and the submit lock as for any agent" is about the mailbox delivery path, and
that path does both.

Whether a machine-scope agent should be allowed to interrupt a workspace's agent is a policy
question about the Site Manager's authority, not a defect in this phase. The spec does not raise
it, and the role doc already tells it never to send an architect anything that would change its
work. I am raising it with the architect as an owner decision, and not adding a restriction the
spec did not ask for.
