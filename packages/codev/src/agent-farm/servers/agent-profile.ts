/**
 * What identifies the app an agent's terminal runs, for the mailbox's render gate (Issue #2083):
 * the sources a live session offers to {@link resolveAgentProfile}, and the warning for an agent
 * whose mail will be held `no-profile`.
 *
 * Free of Tower's registries on purpose: the launch sites that warn (architect launch, which
 * `tower-terminals` imports, and the Machine Manager) must not import the mailbox wiring that
 * imports them.
 */

import { loadConfig, loadMachineConfig, type CodevConfig } from '../../lib/config.js';
import {
  buildContextFsPort,
  harnessFromLaunchScript,
  harnessInvokedIn,
  type ContextFsPort,
} from '../commands/reset/context.js';
import type { MailScope } from '../db/mailbox.js';
import { getArchitectByName } from '../state.js';
import { readBuilderLaunchRecord } from '../utils/builder-launch-record.js';
import { expandEnvVars } from '../utils/config.js';
import { isLaunchRecord, mailboxHarnessOf, programOf } from '../utils/launch-profiles.js';
import {
  configuredHarnessIn,
  heldMailNotice,
  type AgentProfileSources,
  type ConfiguredAgentKind,
} from './gate-profiles.js';

type LogFn = (level: 'INFO' | 'ERROR' | 'WARN', message: string) => void;

/**
 * The shared node-fs adapter for {@link ContextFsPort}.
 *
 * Was a hand-rolled copy — one of three identical ones. A stub in any copy
 * silently nulls the porch context for that path, and a regression test can only
 * observe the copy it imports, so the implementations are now one.
 */
const NODE_FS_PORT: ContextFsPort = buildContextFsPort();

/** The parts of a live session that say what it runs. A `PtySession` satisfies it. */
export interface SessionIdentity {
  readonly command: string;
  readonly launchArgs: string[];
  readonly cwd: string;
}

/**
 * Which agent a session serves, for the record and config tiers of profile resolution: the kind
 * decides which `shell.*Harness` setting names its harness, the scope which config holds it. A
 * `null` kind (a plain shell) has no such setting. `name` is the agent's name in its scope, by
 * which an architect's launch record is read (Spec 2178): required, so that no reader of an agent's
 * screen can leave it out and judge the agent by config instead; null for one with no record.
 */
export interface SessionAgent {
  kind: ConfiguredAgentKind | null;
  scope: MailScope;
  name: string | null;
}

/**
 * The harness the owner's config names for an agent, read at each resolution so a setting added
 * while mail is held takes effect on the next delivery pass, with no restart. A config that
 * cannot be read identifies nothing: the mail holds `no-profile`, the fail-safe direction, and
 * the launch that reads the same config reports the error itself.
 */
function configuredHarnessFor(agent: SessionAgent | undefined): string | null {
  if (!agent?.kind) return null;
  try {
    if (agent.kind === 'machine-manager') return configuredHarnessIn(loadMachineConfig(), agent.kind);
    return agent.scope === null ? null : configuredHarnessIn(loadConfig(agent.scope), agent.kind);
  } catch {
    return null;
  }
}

/**
 * The harness an agent's launch record names (Spec 2178, R5), read at each resolution: an
 * architect's from its row, a builder's from `.builder-launch.json` in its worktree (the session's
 * directory). A builder's terminal runs its launch script, never the program, so its record's
 * program stands in for the running command: the harness that program identifies, else the
 * recorded harness, as R4f judges it at the start. A default's command is a shell line whose program
 * need not come first (`env X=1 codex`), so its script is read before the harness the config named for
 * it, as it was before records. Null for any other agent, for one with no record
 * or whose record names no harness, and when the record cannot be read: the script and config tiers
 * then apply, as they did before records.
 */
function recordedHarnessFor(agent: SessionAgent | undefined, session: SessionIdentity): string | null {
  if (agent?.kind === 'builder') {
    if (!session.cwd) return null;
    const read = readBuilderLaunchRecord(session.cwd);
    if (!('record' in read)) return null;
    const { record } = read;
    const byProgram = mailboxHarnessOf(programOf(record.command));
    if (byProgram !== null || record.profile !== 'default') return byProgram ?? record.harness;
    return harnessFromLaunchScript(NODE_FS_PORT, session.cwd) ?? record.harness;
  }
  if (agent?.kind !== 'architect' || agent.scope === null || !agent.name) return null;
  try {
    const launch = getArchitectByName(agent.scope, agent.name)?.launch;
    return launch !== undefined && isLaunchRecord(launch) ? launch.harness : null;
  } catch {
    return null;
  }
}

/**
 * The sources a live session offers: its command, its agent's launch record, its launch script,
 * its agent's configured harness.
 */
export function sessionProfileSources(session: SessionIdentity, agent: SessionAgent | undefined): AgentProfileSources {
  return {
    command: session.command,
    args: session.launchArgs,
    recordedHarness: () => recordedHarnessFor(agent, session),
    scriptHarness: () => harnessFromLaunchScript(NODE_FS_PORT, session.cwd),
    configuredHarness: () => configuredHarnessFor(agent),
  };
}

/**
 * Say once, as an agent starts, that its mail will be held `no-profile` and which setting fixes
 * it: a Tower log warning, and the line returned for the caller to show the person who started
 * it. `null` when its mail can be delivered.
 */
export function warnIfMailWillBeHeld(
  log: LogFn,
  session: SessionIdentity | null | undefined,
  agent: SessionAgent & { kind: ConfiguredAgentKind },
  who: string,
): string | null {
  if (!session) return null;
  // A builder's terminal runs its launch script under a shell, never the harness: name the script.
  const shown = agent.kind === 'builder' ? `its launch script (${BUILDER_LAUNCH_SCRIPT})` : undefined;
  const notice = heldMailNotice(agent.kind, who, sessionProfileSources(session, agent), shown);
  if (notice) log('WARN', `[inbox] ${notice}`);
  return notice;
}

const BUILDER_LAUNCH_SCRIPT = '.builder-start.sh';

/**
 * The start notice for a workspace's default architect (its `shell.architect`), or null when its
 * mail can be delivered. An architect runs its command's first word directly, with no launch script.
 * Shared by `codev doctor` and `afx profiles` (Spec 2178), so both say the same thing.
 */
export function defaultArchitectMailNotice(workspace: CodevConfig): string | null {
  return heldMailNotice('architect', 'the architect', {
    command: commandOf(workspace.shell?.architect, 'claude'),
    scriptHarness: () => null,
    configuredHarness: () => configuredHarnessIn(workspace, 'architect'),
  });
}

/**
 * The start notice for a workspace's default builders (their `shell.builder`), or null when their
 * mail can be delivered. A builder's terminal runs its launch script, which identifies only a
 * harness named exactly in command position. Shared by `codev doctor` and `afx profiles`.
 */
export function defaultBuilderMailNotice(workspace: CodevConfig): string | null {
  const builder = commandLine(workspace.shell?.builder, 'claude');
  return heldMailNotice('builder', 'builders', {
    command: BUILDER_LAUNCH_SCRIPT,
    scriptHarness: () => harnessInvokedIn(builder),
    configuredHarness: () => configuredHarnessIn(workspace, 'builder'),
  }, `"${commandOf(builder, 'claude')}"`);
}

/** A configured command as the launch side runs it: joined, with environment variables expanded. */
function commandLine(line: string | string[] | undefined, fallback: string): string {
  const joined = Array.isArray(line) ? line.join(' ') : line;
  return expandEnvVars(joined ?? '').trim() || fallback;
}

/** A configured command line's command: the first word, as Tower launches it. */
function commandOf(line: string | string[] | undefined, fallback: string): string {
  return commandLine(line, fallback).split(/\s+/)[0];
}

/**
 * What `codev doctor` reports (Issue #2083): the start notice for each configured agent whose
 * mail the mailbox will hold `no-profile`, read from the persisted config as doctor's other shell
 * checks are (no CLI or environment overrides). `workspace` is the project's merged config and
 * `machine` the machine config the Machine Manager reads; the Machine Manager is skipped when off.
 *
 * Each agent is described by the sources its running terminal will offer: an architect or the
 * Machine Manager runs its command's first word directly; a builder's terminal runs its launch script,
 * which identifies only a harness named exactly in command position.
 */
export function configuredMailNotices(workspace: CodevConfig, machine: CodevConfig): string[] {
  const notices: Array<string | null> = [];
  notices.push(defaultArchitectMailNotice(workspace));
  notices.push(defaultBuilderMailNotice(workspace));
  if (machine.machineManager?.enabled !== false) {
    notices.push(heldMailNotice('machine-manager', 'the Machine Manager', {
      command: commandOf(machine.shell?.machineManager ?? machine.shell?.architect, 'claude'),
      scriptHarness: () => null,
      configuredHarness: () => configuredHarnessIn(machine, 'machine-manager'),
    }));
  }
  return notices.filter((n): n is string => n !== null);
}
