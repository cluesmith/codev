/**
 * `afx machine [--json]` (Spec 2041): how the machine stands, in one call. It prints Tower's machine
 * status (`GET /api/machine`): load, memory and fleet RSS, disk per volume, the workspaces with their
 * live agents, repositories and open decisions, the Codev version, the harnesses and the Machine
 * Manager. Numbers, not verdicts. Named for the machine so it is not confused with `afx manager`, the
 * agent.
 */

import type { MachineHarness, MachineStatus, MachineWorkspace } from '@cluesmith/codev-types';
import { formatAge } from '@cluesmith/codev-sdk/builder-helpers';
import { formatBytes } from '../../lib/migration-backup-audit.js';
import { getTowerClient } from '../lib/tower-client.js';
import { describeMachineManagerState } from './manager.js';

export interface MachineOptions {
  json?: boolean;
  /** Tower's port; absent, `CODEV_TOWER_PORT`, else 4100 (Spec 2041). */
  port?: number;
}

/** A figure, or its reason when it could not be read. */
function orReason(value: string | null, reason: string | null): string {
  return value ?? `unknown (${reason ?? 'no reason given'})`;
}

function harnessLine(h: MachineHarness): string {
  const why = h.reason ? ` (${h.reason})` : '';
  let state: string;
  if (h.installed === null) state = `not known${why}`;
  else if (!h.installed) state = h.reason ?? 'not installed';
  else if (h.signedIn === true) state = 'installed, signed in';
  else if (h.signedIn === false) state = `installed, not signed in${why}`;
  else state = `installed, sign-in not known${why}`;
  const parts = [`${h.name.padEnd(9)} ${state}`];
  if (h.checkedAt) {
    const age = formatAge(h.checkedAt);
    parts.push(`[checked ${age === null ? h.checkedAt : age === 'just now' ? age : `${age} ago`}]`);
  }
  if (h.error) parts.push(`[last check failed: ${h.error}]`);
  return parts.join(' ');
}

/**
 * A workspace's open decisions (Spec 2045): the count, or why it is not known. None for a workspace
 * with no Decisions file, which is not an error.
 */
function decisionsLine(w: MachineWorkspace): string | null {
  if (w.openDecisions !== null) return `${w.openDecisions} open`;
  if (w.decisionsFile === false) return null;
  return orReason(null, w.decisionsReason);
}

/** The status as lines for a person. Pure. */
export function renderMachineStatus(machine: MachineStatus): string[] {
  const lines: string[] = [];
  lines.push(`Machine (Codev ${machine.codevVersion})`);

  const load = machine.load ? `${machine.load.one.toFixed(2)} ${machine.load.five.toFixed(2)} ${machine.load.fifteen.toFixed(2)} (1, 5, 15 min)` : null;
  lines.push(`  Load:        ${orReason(load, machine.loadReason)}; ${machine.cpus} CPUs`);

  const m = machine.memory;
  lines.push(m.available === null
    ? `  Memory:      available not known (${m.availableReason ?? 'no reason given'}); ${formatBytes(m.total)} in all`
    : `  Memory:      ${formatBytes(m.available)} available of ${formatBytes(m.total)}, by ${m.availableBasis}`);
  lines.push(`  Fleet RSS:   ${orReason(m.fleetRss === null ? null : formatBytes(m.fleetRss), m.reason)}`);
  for (const w of m.byWorkspace ?? []) lines.push(`    ${formatBytes(w.rss).padStart(9)}  ${w.workspace}`);

  lines.push('');
  lines.push('Volumes');
  for (const v of machine.volumes) {
    const space = v.free !== null && v.total !== null ? `${formatBytes(v.free)} free of ${formatBytes(v.total)}` : orReason(null, v.reason);
    const holds = [
      ...(v.agentFarm ? ['the agent-farm directory'] : []),
      ...(v.workspaces.length > 0 ? [`${v.workspaces.length} workspace${v.workspaces.length === 1 ? '' : 's'}`] : []),
    ];
    lines.push(`  ${v.path}: ${space}${holds.length > 0 ? ` (${holds.join(', ')})` : ''}`);
    for (const w of v.workspaces) lines.push(`    ${w}`);
  }

  lines.push('');
  lines.push('Workspaces');
  if (machine.workspaces.length === 0) lines.push('  none');
  for (const w of machine.workspaces) {
    lines.push(`  ${w.name} (${w.running ? 'running' : 'stopped'}): ${w.path}`);
    // Issue #2156: nothing of a stopped workspace is read, so there is nothing more to show.
    if (!w.running) continue;
    lines.push(`    repository: ${w.repository ?? `none (${w.repositoryReason ?? 'no reason given'})`}`);
    if (w.agents.length > 0) lines.push(`    agents: ${w.agents.map((a) => `${a.kind} ${a.name}`).join(', ')}`);
    const decisions = decisionsLine(w);
    if (decisions !== null) lines.push(`    decisions: ${decisions}`);
  }

  lines.push('');
  lines.push('Harnesses');
  for (const h of machine.harnesses) lines.push(`  ${harnessLine(h)}`);

  lines.push('');
  const mm = machine.machineManager;
  lines.push(`Machine Manager: ${describeMachineManagerState(mm)}${mm.reason ? ` (${mm.reason})` : ''}`);
  // Spec 2104 S1: started without a sign-in check, its command naming no harness Codev knows.
  if (mm.signInNotChecked) lines.push(`  ${mm.signInNotChecked}`);
  return lines;
}

/** `afx machine [--json]`. Fails (non-zero exit, with the reason) when Tower cannot be asked. */
export async function machineStatus(options: MachineOptions = {}): Promise<void> {
  const result = await getTowerClient(options.port).getMachineStatus();
  if (!result.ok) {
    if (result.unknownRoute) {
      throw new Error('this Tower is older: its Codev has no /api/machine (4.0.0 named it /api/site). Update it, then restart Tower');
    }
    if (result.unanswered) throw new Error(`Tower did not answer (${result.error}); is it running? Start it with \`afx tower start\``);
    throw new Error(`Tower refused: ${result.error}`);
  }
  if (options.json) {
    console.log(JSON.stringify(result.machine, null, 2));
    return;
  }
  for (const line of renderMachineStatus(result.machine)) console.log(line);
}
