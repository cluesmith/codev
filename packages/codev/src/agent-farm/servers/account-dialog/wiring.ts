/**
 * The account dialog's check on the live Tower (Spec 2320): its terminals, its setting, its start and stop.
 * The rules are in `check.ts`, which knows none of Tower's registries.
 */

import path from 'node:path';
import { loadMachineConfig } from '../../../lib/config.js';
import { resolveAgentForSession, screenPeers } from '../mailbox-wiring.js';
import { getTerminalManager } from '../tower-terminals.js';
import type { DialogTerminal } from './answer.js';
import { AccountDialogCheck, CHECK_MS, type AccountDialogCheckDeps } from './check.js';

/** The time between two checks: {@link CHECK_MS}, or `CODEV_ACCOUNT_DIALOG_CHECK_MS` for a test Tower. */
export function resolveCheckMs(env: NodeJS.ProcessEnv = process.env): number {
  const parsed = parseInt(env.CODEV_ACCOUNT_DIALOG_CHECK_MS ?? '', 10);
  return parsed > 0 ? parsed : CHECK_MS;
}

/** What the log and the notices call a terminal: its agent and workspace. */
function labelOf(terminalId: string): string {
  const owner = resolveAgentForSession(terminalId);
  if (owner === null) return `terminal ${terminalId}`;
  return owner.workspacePath === null ? 'the Machine Manager' : `${owner.toAgent} @ ${path.basename(owner.workspacePath)}`;
}

/** Every live terminal of this machine, as the check reads them. */
function dialogTerminals(): DialogTerminal[] {
  const manager = getTerminalManager();
  return screenPeers().flatMap(({ terminalId, sessionAgent }) => {
    const session = manager.getSession(terminalId);
    return session ? [{ id: terminalId, label: labelOf(terminalId), session, ...(sessionAgent ? { agent: sessionAgent } : {}) }] : [];
  });
}

let running: AccountDialogCheck | null = null;

export function startAccountDialogCheck(deps: Pick<AccountDialogCheckDeps, 'log' | 'notify' | 'logDir'>): void {
  if (running !== null) return;
  running = new AccountDialogCheck({
    ...deps,
    setting: () => loadMachineConfig().tower?.claudeAccountDialog,
    terminals: dialogTerminals,
  });
  running.start(resolveCheckMs());
}

export async function stopAccountDialogCheck(): Promise<void> {
  const stopping = running;
  running = null;
  await stopping?.stop();
}
