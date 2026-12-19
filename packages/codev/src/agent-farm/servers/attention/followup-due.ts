/** Spec 2462: a persistent due mark and one inbox entry, not an in-memory delayed send. */

import type Database from 'better-sqlite3';
import { ATTENTION_CHANGES_SENDER } from '@cluesmith/codev-types';
import { dueFollowups, noticeFollowupDue } from '../../db/attention-followups.js';
import { enqueue } from '../../db/mailbox.js';
import { formatAttentionChangesMessage } from '../../utils/message-format.js';
import { workspaceKey } from '../../utils/workspace-path.js';

interface DueFollowupPorts {
  running(): readonly string[];
  /** The opener is still registered and the workspace is not a copy awaiting cutover. */
  mayNotify(workspacePath: string, architect: string): boolean;
  queued(workspacePath: string, architect: string): void;
  warn(message: string): void;
}

/** Synchronous claim/save so a competing Done cannot slip in between the two. */
export function sweepFollowupDue(db: Database.Database, ports: DueFollowupPorts, now: number): void {
  const due = dueFollowups(db, now);
  if (due.length === 0) return;
  const running = new Set(ports.running().map(workspaceKey));
  for (const address of due) {
    if (!running.has(workspaceKey(address.workspacePath))) continue;
    let recipient: string | undefined;
    try {
      const queued = noticeFollowupDue(db, address, now, (row) => ports.mayNotify(row.workspace_path, row.architect), (row) => {
        const body = `DUE ${row.item_id}: ${row.title}`;
        enqueue(db, {
          workspacePath: row.workspace_path,
          toAgent: row.architect,
          body,
          formattedMessage: formatAttentionChangesMessage(row.architect, body),
          fromAgent: ATTENTION_CHANGES_SENDER,
        }, now);
        recipient = row.architect;
      });
      if (queued && recipient !== undefined) ports.queued(address.workspacePath, recipient);
    } catch (err) {
      ports.warn(`Could not process due follow-up ${address.itemId}: ${(err as Error).message}`);
    }
  }
}

/** Start after terminal reconciliation. Closing Tower cancels the sweep, not its durable work. */
export function startFollowupDue(
  db: Database.Database,
  ports: DueFollowupPorts,
  clock = Date.now,
  intervalMs = 5_000,
): () => void {
  const run = () => {
    try {
      sweepFollowupDue(db, ports, clock());
    } catch (err) {
      ports.warn(`Could not read due follow-ups: ${(err as Error).message}`);
    }
  };
  run();
  const timer = setInterval(run, intervalMs);
  timer.unref();
  return () => clearInterval(timer);
}
