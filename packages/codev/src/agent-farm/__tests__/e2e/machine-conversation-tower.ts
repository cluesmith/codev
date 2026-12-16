/**
 * Spec 2245, plan phase 4: the scratch Tower of `playwright.machine-conversation.config.ts`, whose
 * Machine Manager is Claude Code's scripted stand-in (`claude-stand-in-scripted.ts`), never a real
 * harness.
 *
 * The Tower is the conversation suite's main one (`conversation-towers.ts`): its own HOME, agent-farm and
 * socket directories under the run's root, its log there, and the claude check that answers Tower's
 * version and sign-in checks as a signed-in Claude Code, so the sign-in gate starts the Machine Manager.
 *
 * The Machine Manager's command (`CODEV_TOWER_MACHINE_MANAGER_COMMAND`) is a wrapper named `claude`, so
 * Tower identifies its harness as Claude Code from the command, as it would the real one. The wrapper
 * runs the stand-in with `CLAUDE_CONFIG_DIR` set to the scratch HOME's Claude directory, the one Tower
 * reads records from, so the stand-in writes its session's record where Tower looks for it. Tower adds
 * the Machine Manager's role, `--session-id` and its lifecycle reporter's `--settings`; the stand-in runs
 * that reporter's hooks, which post as the Machine Manager.
 *
 * A workspace architect for the isolation checks runs the conversation suite's echo stub named `claude`
 * (`conversation-tower-driver.ts`'s `Workspace`).
 *
 * A machine shell (Spec 2225) runs `/bin/sh` (`SHELL`) in the scratch HOME, and reads {@link
 * MachineConversationTower.shellStartup} first (`ENV`): a plain prompt, which names no machine or path.
 */

import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { conversationTowers, prepareConversationTower, type ConversationTower } from './conversation-towers.js';
import type { PeersDirs } from './peers-isolation.js';
import { writeAttentionChangesConfig } from '../helpers/attention-changes-config.js';
import { readCompleteJsonl } from '../../../__tests__/helpers/complete-jsonl.js';
import { machineManagerHome } from '../../utils/machine-manager-home.js';
import { encodeClaudeProjectDir } from '../../utils/claude-session-discovery.js';

const STAND_IN = fileURLToPath(new URL('./claude-stand-in-scripted.ts', import.meta.url));

export interface MachineConversationTower extends ConversationTower {
  /** The Machine Manager's command: the stand-in's wrapper, named `claude`. */
  machineManagerCommand: string;
  /** Claude Code's directory under the scratch HOME: the stand-in writes its records there, and Tower reads them. */
  claudeHome: string;
  /** Where the stand-in writes the Machine Manager's session records: its home's project directory. */
  recordDir: string;
  /** The stand-in's log, beside its Claude directory: what it ran, and which identity variables it was given. */
  standInLog: string;
  /** Every machine shell's startup file (`ENV`): a plain prompt. */
  shellStartup: string;
}

/** The suite's Tower on `port`, in the run's directories. */
export function machineConversationTower(runDirs: PeersDirs, port: number): MachineConversationTower {
  const { main } = conversationTowers(runDirs, port);
  const root = path.dirname(runDirs.agentFarm);
  const claudeHome = path.join(main.dirs.home, '.claude');
  return {
    ...main,
    machineManagerCommand: path.join(root, 'machine-manager-bin', 'claude'),
    claudeHome,
    recordDir: path.join(claudeHome, 'projects', encodeClaudeProjectDir(machineManagerHome(main.dirs.agentFarm))),
    standInLog: path.join(main.dirs.home, 'stand-in.log'),
    shellStartup: path.join(root, 'shell-startup.sh'),
  };
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

/**
 * Make the Tower's directories and claude check, and the stand-in's wrapper. Tower splits the Machine
 * Manager's command on whitespace, so the wrapper's path may contain none; what the wrapper runs is
 * quoted inside it.
 */
export function prepareMachineConversationTower(tower: MachineConversationTower): void {
  if (/\s/.test(tower.machineManagerCommand)) {
    throw new Error(`Tower splits the Machine Manager's command on whitespace, so its path may contain none: ${tower.machineManagerCommand}`);
  }
  prepareConversationTower(tower);
  // Spec 2296: no message of Attention changes in the Machine Manager's conversation.
  writeAttentionChangesConfig(tower.dirs.home, false);
  const tsx = createRequire(import.meta.url).resolve('tsx/cli');
  fs.mkdirSync(path.dirname(tower.machineManagerCommand), { recursive: true });
  fs.writeFileSync(tower.machineManagerCommand, [
    '#!/bin/sh',
    '# Spec 2245: the scratch Tower\'s Machine Manager is Claude Code\'s scripted stand-in, writing its',
    '# records under the scratch HOME\'s Claude directory, where Tower reads them. No real session.',
    `export CODEV_CLAUDE_STAND_IN=scripted CLAUDE_CONFIG_DIR=${shellQuote(tower.claudeHome)}`,
    `exec ${shellQuote(process.execPath)} ${shellQuote(tsx)} ${shellQuote(STAND_IN)} "$@"`,
    '',
  ].join('\n'), { mode: 0o755 });
  fs.writeFileSync(tower.shellStartup, [
    "# Spec 2245's suite: every machine shell on this Tower reads this first ($ENV): a plain prompt.",
    "PS1='$ '",
    '',
  ].join('\n'));
}

/** One entry of a session record, as far as the suite reads it. */
interface RecordEntry {
  type?: string;
  message?: { role?: string; content?: unknown };
}

/** The text of a record entry's message: a string, or its text blocks joined. */
function entryText(entry: RecordEntry): string {
  const content = entry.message?.content;
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map(block => (block !== null && typeof block === 'object' && (block as { type?: unknown }).type === 'text' ? String((block as { text?: unknown }).text ?? '') : ''))
    .join('');
}

/**
 * Every entry of the Machine Manager's session records, in file order (a `/clear` would start a second
 * record). A record directory not made yet holds none, and an entry still being written is not one yet
 * (#2396).
 */
export function machineManagerRecord(tower: MachineConversationTower): Array<{ type: string; role: string; text: string }> {
  if (!fs.existsSync(tower.recordDir)) return [];
  const entries: Array<{ type: string; role: string; text: string }> = [];
  for (const file of fs.readdirSync(tower.recordDir).filter(name => name.endsWith('.jsonl')).sort()) {
    for (const entry of readCompleteJsonl<RecordEntry>(path.join(tower.recordDir, file))) {
      entries.push({ type: entry.type ?? '', role: entry.message?.role ?? '', text: entryText(entry) });
    }
  }
  return entries;
}

/** The person's prompts in the Machine Manager's records. */
export function recordedPrompts(tower: MachineConversationTower): string[] {
  return machineManagerRecord(tower).filter(entry => entry.type === 'user' && entry.role === 'user').map(entry => entry.text);
}
