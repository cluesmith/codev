import type { AgentAddress, MachineHarnessName, MachineHarnessQuota, MachineManagerState, MachineQuotaAccount, MachineQuotaWindow } from '@cluesmith/codev-types';
import { QuotaAlarmConfigError } from '../../../lib/config.js';
import type { SessionAgent } from '../agent-profile.js';
import type { WorkspaceTerminals } from '../tower-types.js';

export type AlarmResult =
  | { outcome: 'accepted' }
  | { outcome: 'queued'; id: string }
  | { outcome: 'refused'; reason: string };

interface WatchPorts {
  now(): number;
  settings(): { lines: number[]; to: AgentAddress | null };
  send(to: AgentAddress | null, body: string): Promise<AlarmResult>;
  settled(ids: string[]): Map<string, Exclude<AlarmResult, { outcome: 'queued' }> | { outcome: 'dismissed' }>;
  poll(): void;
  warn(message: string): void;
}

interface SeenWindow {
  asOf: number;
  resetsAt: string | null;
  lines: Set<number>;
}

const MINUTE = 60_000;
// Leave room for refusal text and both the local and peer message caps.
const BATCH_BYTES = 24 * 1024;

/** Identify running quota harnesses from Tower's existing liveness and session profiles. */
export function runningQuotaHarnesses<T extends { status: string; awaitingRestart: boolean }>(
  workspaceTerminals: Iterable<[string, Pick<WorkspaceTerminals, 'builders' | 'architects'>]>,
  manager: Pick<MachineManagerState, 'terminalId' | 'harness'>,
  sessionOf: (id: string) => T | undefined,
  alive: (scope: string, name: string) => boolean,
  profileOf: (session: T, agent: SessionAgent) => string | undefined,
): Set<MachineHarnessName> {
  const running = new Set<MachineHarnessName>();
  const add = (harness: string | null | undefined) => {
    if (harness === 'claude' || harness === 'codex' || harness === 'gemini') running.add(harness);
    if (harness === 'agy') running.add('gemini');
  };
  const live = (id: string) => {
    const session = sessionOf(id);
    return session?.status === 'running' && !session.awaitingRestart ? session : null;
  };
  if (manager.terminalId !== null && live(manager.terminalId) !== null) add(manager.harness);
  for (const [scope, entry] of workspaceTerminals) {
    for (const kind of ['builder', 'architect'] as const) {
      for (const [name, id] of kind === 'builder' ? entry.builders : entry.architects) {
        if (running.size === 3) return running;
        if (!alive(scope, kind === 'builder' ? name.toLowerCase() : name)) continue;
        const session = live(id);
        if (session !== null) add(profileOf(session, { kind, scope, name }));
      }
    }
  }
  return running;
}

function describe(harness: MachineHarnessName, account: MachineQuotaAccount, label: string | null, window?: MachineQuotaWindow): string {
  return [
    harness, account.accountKey ?? 'account not known', label === null ? 'window unknown' : JSON.stringify(label.slice(0, 160)),
    window?.usedPercent == null ? 'share unknown' : `${window.usedPercent}% used`,
    `reset ${window?.resetsAt ?? 'unknown'}`, `read ${account.asOf}`, `current ${account.current ? 'yes' : 'no'}`,
  ].join(' · ');
}

/** Issue #2453: alarm history belongs to this process; accepted mail belongs to the inbox. */
export class QuotaWatch {
  private readonly windows = new Map<string, SeenWindow>();
  private readonly current = new Map<MachineHarnessName, string | null>();
  private readonly refused = new Set<string>();
  private readonly held: Map<string, string>;
  private readonly lines: string[] = [];
  private readonly failures: string[] = [];
  private readonly configNotices: string[] = [];
  private readonly configErrors = new Set<string>();
  private lastSend = -Infinity;
  private sending = false;

  constructor(private readonly ports: WatchPorts, restored: ReadonlyMap<string, string> = new Map()) {
    this.held = new Map(restored);
  }

  reading(reading: MachineHarnessQuota): void {
    const settings = this.settings();
    if (settings === null || reading.state !== 'read') return;
    const { harness } = reading;
    const active = reading.accounts.find((account) => account.current);
    if (active !== undefined) {
      const key = active.accountKey ?? null;
      const before = this.current.get(harness);
      if (key !== null && before != null && before !== key) {
        const group = active.groups.find((group) => group.windows.length > 0);
        const window = group?.windows[0];
        this.lines.push(`Quota watch: current account changed — ${describe(harness, active, window?.label ?? null, window)}`);
      }
      this.current.set(harness, key);
    }
    for (const account of reading.accounts) {
      const asOf = Date.parse(account.asOf);
      if (!Number.isFinite(asOf)) continue;
      for (const group of account.groups) {
        for (const window of group.windows) {
          const key = JSON.stringify([harness, account.accountKey ?? null, group.name, window.label]);
          const before = this.windows.get(key);
          // Codex and Claude can report a previously seen account's old reading again.
          if (before !== undefined && asOf <= before.asOf) continue;
          const label = group.name === null ? window.label : `${group.name} / ${window.label}`;
          const words = describe(harness, account, label, window);
          const reset = before?.resetsAt != null && before.resetsAt !== window.resetsAt && asOf >= Date.parse(before.resetsAt);
          if (reset && before.lines.size > 0) this.lines.push(`Quota watch: window reset — ${words}`);
          const lines = reset || before === undefined ? new Set<number>() : before.lines;
          // Some readings omit the reset even when a window is still open. Do not forget a
          // deadline we already know until a later reading confirms that window ended.
          this.windows.set(key, { asOf, resetsAt: window.resetsAt ?? (reset ? null : before?.resetsAt ?? null), lines });
          if (window.usedPercent === null) continue;
          let highest: number | undefined;
          for (const line of settings.lines) {
            if (window.usedPercent < line || lines.has(line)) continue;
            lines.add(line);
            highest = highest === undefined ? line : Math.max(highest, line);
          }
          if (highest !== undefined) {
            const first = before === undefined ? ' (first reading since Tower started)' : '';
            this.lines.push(`Quota watch: ${highest}% line${first} — ${words}`);
          }
        }
      }
    }
    this.flush(settings.to);
  }

  tick(): void {
    const settings = this.settings();
    if (settings === null) return;
    try {
      for (const [id, result] of this.ports.settled([...this.held.keys()])) {
        const body = this.held.get(id);
        if (body === undefined) continue;
        this.held.delete(id);
        if (result.outcome !== 'dismissed') this.noteResult(result, body);
      }
      this.flush(settings.to);
      this.ports.poll();
    } catch (err) {
      this.ports.warn(`Quota watch: ${(err as Error).message}`);
    }
  }

  private settings(): ReturnType<WatchPorts['settings']> | null {
    try {
      const settings = this.ports.settings();
      this.configErrors.clear();
      this.configNotices.length = 0;
      if (settings.lines.length > 0) return settings;
      this.lines.length = this.failures.length = 0;
      this.held.clear();
    } catch (err) {
      const message = (err as Error).message;
      if (!this.configErrors.has(message)) {
        this.configErrors.add(message);
        this.ports.warn(`Quota watch: ${message}`);
        if (err instanceof QuotaAlarmConfigError) {
          this.configNotices.push(`Quota watch: ${message}; the quota watch is off until it is fixed.`);
        }
      }
      // This is a configuration diagnostic, not a fallback destination for any alarm.
      this.flush(null, this.configNotices);
    }
    return null;
  }

  private noteResult(result: AlarmResult, body: string): void {
    if (result.outcome === 'accepted') this.refused.clear();
    if (result.outcome === 'queued') this.held.set(result.id, body);
    if (result.outcome === 'refused' && !this.refused.has(result.reason)) {
      this.refused.add(result.reason);
      // This is the alarm failing loudly, not a second delivery route. Never retry a refusal.
      this.failures.push(`${body}\nQuota watch: configured destination refused (${result.reason})`);
    }
  }

  private flush(to: AgentAddress | null, queue = this.failures.length > 0 ? this.failures : this.lines): void {
    const now = this.ports.now();
    if (this.sending || now - this.lastSend < MINUTE) return;
    if (queue.length === 0) return;
    let bytes = 0;
    let count = 0;
    while (count < queue.length && (count === 0 || bytes + Buffer.byteLength(queue[count]) + 1 <= BATCH_BYTES)) {
      bytes += Buffer.byteLength(queue[count++]) + 1;
    }
    const batch = queue.splice(0, count);
    const body = batch.join('\n');
    const destination = queue === this.failures ? null : to;
    this.lastSend = now;
    this.sending = true;
    void this.ports.send(destination, body)
      .then((result) => {
        if (destination === null) {
          if (result.outcome === 'refused') this.ports.warn(`Quota watch: Machine Manager inbox refused (${result.reason})`);
        } else {
          this.noteResult(result, body);
        }
      })
      .catch((err: unknown) => {
        // Only call again when the send threw before enqueue; a refusal or held result never retries here.
        queue.unshift(...batch);
        this.ports.warn(`Quota watch: alarm could not be stored; will try again (${(err as Error).message})`);
      })
      .finally(() => { this.sending = false; });
  }
}
