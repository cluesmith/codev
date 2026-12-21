/**
 * Spec 2496: an item put on ice until a date comes back by itself at that date. On the clock it is back at
 * once (`iceNow` stops counting a record whose date has come); this sweep claims the record and saves its
 * one `OFF ICE <id>: its date came` line to the item's architect, in one transaction, as the owner's own
 * line from the Attention tab, like the lines of the owner's presses. Pattern of `followup-due.ts`.
 */

import type Database from 'better-sqlite3';
import { claimDueIce, dueIce } from '../../db/attention-ice.js';
import { workspaceKey } from '../../utils/workspace-path.js';
import { iceMessages } from '../decisions/ice-lines.js';
import { questionRecipient } from '../decisions/thread.js';

export interface IceDuePorts {
  running(): readonly string[];
  /** A copy of another workspace awaiting cutover: its lines wait for the cutover. */
  isCopy(workspacePath: string): boolean;
  /** The workspace's registered architects, by name. */
  architects(workspacePath: string): readonly string[];
  /** Save a line in the architect's inbox, synchronously, inside the claim's transaction; throws to undo the claim. */
  save(workspacePath: string, architect: string, message: string): void;
  /** A line was saved: offer it. */
  queued(workspacePath: string, architect: string): void;
  warn(message: string): void;
}

/** Claim every record whose date has come by `now` in a running workspace, each with its line. */
export function sweepIceDue(db: Database.Database, ports: IceDuePorts, now: number): void {
  const due = dueIce(db, now);
  if (due.length === 0) return;
  const running = new Set(ports.running().map(workspaceKey));
  for (const record of due) {
    if (!running.has(workspaceKey(record.workspacePath)) || ports.isCopy(record.workspacePath)) continue;
    const saved: string[] = [];
    try {
      const architects = ports.architects(record.workspacePath);
      // An item with no architect to tell comes back all the same, with no line.
      const claimed = claimDueIce(db, record, (events) => {
        for (const [to, message] of iceMessages(events, (id) => questionRecipient(id, architects))) {
          ports.save(record.workspacePath, to, message);
          saved.push(to);
        }
      });
      if (claimed) for (const to of saved) ports.queued(record.workspacePath, to);
    } catch (err) {
      ports.warn(`Could not bring back ${record.itemId} from ice at its date: ${(err as Error).message}`);
    }
  }
}

/** Start after terminal reconciliation. Closing Tower cancels the sweep, not its durable work. */
export function startIceDue(
  db: Database.Database,
  ports: IceDuePorts,
  clock = Date.now,
  intervalMs = 5_000,
): () => void {
  const run = () => {
    try {
      sweepIceDue(db, ports, clock());
    } catch (err) {
      ports.warn(`Could not read items due back from ice: ${(err as Error).message}`);
    }
  };
  run();
  const timer = setInterval(run, intervalMs);
  timer.unref();
  return () => clearInterval(timer);
}
