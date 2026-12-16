/**
 * Tells the Machine Manager what changed on the Attention page (Spec 2296), in one inbox message that waits:
 * a held one is replaced by one that carries every change not yet told, never joined by a second.
 *
 * - The message goes through the inbox and its gate like any other. Nothing here writes to a terminal.
 * - A change is told once a message naming it was delivered, or the person dismissed that message. That is
 *   read from the inbox on the next tick and kept on the change (`told_at`), since the inbox forgets its
 *   messages sooner. A message that is gone before it was read leaves its changes untold: telling one twice
 *   is allowed, losing one is not.
 * - A delivered message also ends Tower's own notification that the Machine Manager is not listening
 *   (`not-listening.ts`). One the person dismissed does not: it says nothing of who is listening.
 * - While the messages are off, one still held is withdrawn, so the Machine Manager is not given an old one
 *   as soon as it starts. Its changes stay untold, and are told, up to date, when they are on again.
 */

import type Database from 'better-sqlite3';
import { ATTENTION_CHANGES_SENDER } from '@cluesmith/codev-types';
import { MACHINE_MANAGER_ADDRESS } from '@cluesmith/codev-sdk/address';
import {
  firstUntoldAt,
  forgetMessages,
  markTold,
  nameInMessage,
  readUntold,
  untoldMessageIds,
} from '../../db/attention-changes.js';
import { endTowerNotification } from '../../db/notifications.js';
import { dismissHeldWithKey, findHeldWithKey, getById, lastDeliveredWithKey, supersede } from '../../db/mailbox.js';
import { getRegisteredWorkspaces } from '../../state.js';
import { machineManagerHome } from '../../utils/machine-manager-home.js';
import { formatAttentionChangesMessage } from '../../utils/message-format.js';
import { passed } from '../../utils/passed.js';
import { printableAddressName } from '../../utils/workspace-address.js';
import { getMailboxDrainer, notifyHeldStateChanged } from '../mailbox-wiring.js';
import { machineManagerPresence } from '../machine-manager-presence.js';
import { runningWorkspacePaths } from '../tower-messages.js';
import { entryTracked, entryWaits } from './compare.js';
import { attentionMessage, type WaitingNow } from './message.js';
import { readNotificationRules, type NotificationRules } from './rules.js';

/** How long changes are gathered before a message is written. */
export const ATTENTION_GATHER_MS = 5_000;
/** The least time between a delivered message and the next one. A held one is replaced without this wait. */
export const ATTENTION_MESSAGE_SPACING_MS = 60_000;
/** The messages' one supersede key, in machine scope. */
export const ATTENTION_MESSAGE_KEY = 'af-attention:changes';
/**
 * The gathering is as long as the timer's interval, and a tick can come a few milliseconds early. One that is
 * up but for this is up, so that a change does not wait another whole tick.
 */
const TICK_LENIENCY_MS = 500;

/** What the teller reads and does, so a test can stand in for Tower and the clock. */
export interface AttentionTellerDeps {
  db(): Database.Database;
  /** Epoch ms. */
  now(): number;
  /** The person's rules as they are now. */
  rules(): Promise<NotificationRules>;
  /** A lookup of workspaces' names as they are now: a workspace's path where it has none. */
  names(): (workspacePath: string) => string;
  /** The Machine Manager's live terminal, for the message's row; null with none. */
  terminalId(): string | null;
  /** One attempt to deliver the Machine Manager's mail through the gate. What stays held is the drainer's. */
  deliver(): void;
  /** The number of held messages changed. */
  heldChanged(): void;
  log(level: 'INFO' | 'WARN' | 'ERROR', message: string): void;
}

export class AttentionTeller {
  private stopped = false;
  /** The last message this Tower wrote, and the last change there was then, told in it or left for the next. */
  private written: { id: string; upTo: number } | null = null;

  constructor(private readonly deps: AttentionTellerDeps) {}

  /** Stop for good. A message being prepared is not written. */
  stop(): void {
    this.stopped = true;
  }

  /** Write the message that is due, if one is. `waitingNow` is asked only then. */
  async tell(waitingNow: () => WaitingNow): Promise<void> {
    const db = this.deps.db();
    this.settle(db);
    if (!this.isDue(db)) return;
    const rules = await this.deps.rules();
    if (this.stopped) return;
    const written = db.transaction(() => this.write(db, rules, waitingNow)).immediate();
    if (written === null) return;
    this.deps.log('INFO', `[attention] message ${written.id.slice(0, 8)}... to the Machine Manager names ${written.items} changed, ${written.left} left for the next`);
    this.deps.heldChanged();
    this.deps.deliver();
  }

  /** When the first change the Machine Manager has not been told of was found; null when it was told of all. */
  untoldSince(): number | null {
    const db = this.deps.db();
    this.settle(db);
    return firstUntoldAt(db, 0);
  }

  /** When the first untold change to a request the person tracks now was found (Spec 2299); null with none. */
  trackedUntoldSince(): number | null {
    const db = this.deps.db();
    this.settle(db);
    const found = readUntold(db).filter((change) => change.kind === 'request' && entryTracked(change.state)).map((change) => change.at);
    return found.length === 0 ? null : Math.min(...found);
  }

  /** The messages are off: withdraw a held one, leaving its changes untold. */
  withdraw(): void {
    const db = this.deps.db();
    const withdrawn = db.transaction(() => {
      this.settle(db);
      if (findHeldWithKey(db, null, ATTENTION_MESSAGE_KEY) === null) return false;
      dismissHeldWithKey(db, null, ATTENTION_MESSAGE_KEY, this.deps.now());
      // Withdrawn, not dismissed by the person: without this the changes would count as told.
      forgetMessages(db);
      return true;
    }).immediate();
    if (!withdrawn) return;
    this.deps.log('INFO', '[attention] the held message to the Machine Manager is withdrawn: it is off, or is not to be told of changes');
    this.deps.heldChanged();
  }

  /** Mark the changes told whose message was delivered, or dismissed by the person. */
  private settle(db: Database.Database): void {
    for (const messageId of untoldMessageIds(db)) {
      const status = getById(db, messageId)?.status;
      if (status !== 'delivered' && status !== 'dismissed') continue;
      const now = this.deps.now();
      db.transaction(() => {
        markTold(db, messageId, now);
        if (status === 'delivered') endTowerNotification(db, now);
      })();
    }
  }

  private isDue(db: Database.Database): boolean {
    const now = this.deps.now();
    const held = findHeldWithKey(db, null, ATTENTION_MESSAGE_KEY);
    // A held message is replaced for a change newer than it, not for one it had no room for. One that another
    // run of Tower wrote is replaced once, since how far it went is not known.
    const first = firstUntoldAt(db, held !== null && held.id === this.written?.id ? this.written.upTo : 0);
    if (first === null || !passed(first, ATTENTION_GATHER_MS - TICK_LENIENCY_MS, now)) return false;
    if (held !== null) return true;
    const delivered = lastDeliveredWithKey(db, null, ATTENTION_MESSAGE_KEY);
    return delivered === null || passed(delivered, ATTENTION_MESSAGE_SPACING_MS, now);
  }

  /** In the caller's transaction: replace the held message, and put the new one's id on the changes it names. */
  private write(db: Database.Database, rules: NotificationRules, waitingNow: () => WaitingNow): { id: string; items: number; left: number } | null {
    // The held one may have been delivered, or dismissed, while the rules were read.
    this.settle(db);
    if (!this.isDue(db)) return null;
    const changes = readUntold(db);
    const message = attentionMessage({
      changes: changes.map(({ state, ...change }) => ({ ...change, waits: entryWaits(state), tracked: entryTracked(state) })),
      waiting: waitingNow(),
      rules,
      nameOf: this.deps.names(),
    });
    const row = supersede(db, null, ATTENTION_MESSAGE_KEY, {
      workspacePath: null,
      toAgent: MACHINE_MANAGER_ADDRESS,
      terminalId: this.deps.terminalId(),
      body: message.body,
      formattedMessage: formatAttentionChangesMessage(MACHINE_MANAGER_ADDRESS, message.body),
      fromAgent: ATTENTION_CHANGES_SENDER,
    }, this.deps.now());
    nameInMessage(db, message.changeIds, row.id);
    this.written = { id: row.id, upTo: changes.at(-1)?.id ?? 0 };
    return { id: row.id, items: message.items, left: message.left };
  }
}

/** Tower's own: its database, the Machine Manager's directory and the inbox's drainer. */
export function towerAttentionTellerDeps(db: () => Database.Database, log: AttentionTellerDeps['log']): AttentionTellerDeps {
  return {
    db,
    now: () => Date.now(),
    rules: () => readNotificationRules(machineManagerHome()),
    names: () => {
      const registered = getRegisteredWorkspaces();
      const running = runningWorkspacePaths();
      return (workspacePath) => printableAddressName(workspacePath, registered, running).name ?? workspacePath;
    },
    terminalId: () => machineManagerPresence()?.terminalId() ?? null,
    deliver: () => void getMailboxDrainer().scheduleDrain(null, MACHINE_MANAGER_ADDRESS),
    heldChanged: notifyHeldStateChanged,
    log,
  };
}
