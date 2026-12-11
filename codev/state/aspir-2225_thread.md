# aspir-2225: a shell on the machine, from Tower's machine page

## 2026-12-11: specify

- The issue's design assumes a shell's record with no workspace fits the table. It does not: the
  table's CHECK allows that only for the Machine Manager. Told the architect, who agreed to a step
  that relaxes the CHECK and changes nothing else. Number 30, or 31 if the Attention tab's step
  reaches main first; settled at the merge.
- The danger in this work is not the new code but the readers of the records. The Machine Manager's
  reconnect takes every record with no workspace as its own and ends all but the first, so a machine
  shell would be ended at the next Tower start.
- Found on the way: a workspace shell is not given `CODEV_TOWER_PORT`, so `afx` in one on a Tower off
  the default port talks to the default one. In the spec as an adjacent fix.
- Spec written: shells live in the left pane beside the Machine Manager, in a strip with New shell.
- The architect read the spec and changed two things: an ended shell goes from the list and its
  record is deleted (no Remove, no "ended" entry); and the control is "+ Shell", as in a workspace's
  dashboard, not "New shell". Both in the spec. So the risk moves: deleting a record on a lost
  connection, or on Tower stopping, would lose a running shell. The spec says neither is an end.
