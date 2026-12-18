import Database from 'better-sqlite3';
import { expect, it, vi } from 'vitest';
import { endFollowup, openFollowup } from '../db/attention-followups.js';
import { GLOBAL_SCHEMA } from '../db/schema.js';
import { startFollowupDue } from '../servers/attention/followup-due.js';

it('sweeps after startup and cutover, only for a registered opener, and can stop without losing pending work', () => {
  vi.useFakeTimers();
  const db = new Database(':memory:');
  db.exec(GLOBAL_SCHEMA);
  try {
    const workspacePath = '/workspace';
    let running = false;
    let isCopy = true;
    let openerRegistered = false;
    let now = 20;
    const fields = { workspacePath, architect: 'review', title: 'Check the migration', owes: 'Tell the owner', dueAt: 10 };
    const id = openFollowup(db, fields, { now: 5 });
    const ended = openFollowup(db, fields, { now: 5 });
    endFollowup(db, { workspacePath, itemId: ended }, { architect: 'review' }, 9);
    const queued = vi.fn();
    const warn = vi.fn();
    const ports = {
      running: () => running ? [workspacePath] : [],
      mayNotify: (workspace: string, architect: string) => workspace === workspacePath && architect === 'review' && !isCopy && openerRegistered,
      queued, warn,
    };
    const stop = startFollowupDue(db, ports, () => now, 100);
    running = true;
    openerRegistered = true;
    vi.advanceTimersByTime(100); // Still a copy.
    isCopy = false;
    openerRegistered = false;
    vi.advanceTimersByTime(100);
    expect(queued).not.toHaveBeenCalled();
    openerRegistered = true;
    vi.advanceTimersByTime(200);
    expect(queued).toHaveBeenCalledExactlyOnceWith(workspacePath, 'review');
    expect(db.prepare('SELECT body, to_agent, status FROM mailbox').all()).toEqual([
      { body: `DUE ${id}: Check the migration`, to_agent: 'review', status: 'held' },
    ]);
    const later = openFollowup(db, { ...fields, dueAt: 25 }, { now: 20 });
    stop();
    now = 30;
    vi.advanceTimersByTime(200);
    expect(queued).toHaveBeenCalledTimes(1);
    startFollowupDue(db, ports, () => now, 100)();
    expect(queued).toHaveBeenCalledTimes(2);
    expect(db.prepare('SELECT body FROM mailbox WHERE body = ?').get(`DUE ${later}: Check the migration`)).toBeDefined();
    expect(warn).not.toHaveBeenCalled();
  } finally {
    db.close();
    vi.useRealTimers();
  }
});
