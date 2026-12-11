/**
 * Spec 2136, plan phase 9: the conversation suite's two scratch Towers
 * (`playwright.conversation.config.ts`). The main one on `TOWER_TEST_PORT`, and one on the next port
 * with live extraction off (`CODEV_CONVERSATION_LIVE_EXTRACTION=off`), for the fallback the card
 * shows when Tower may not read the screen. Each has its own HOME (where Claude Code's records are
 * written), agent-farm and socket directories, all under the run's root, and its log file there.
 *
 * Tower checks the claude harness's version and sign-in before it starts an architect named for it
 * (Spec 2104's sign-in gate), running `CODEV_CLAUDE_BIN`, else the `claude` on PATH. Each Tower is
 * given a stand-in that answers those two checks as a signed-in Claude Code: the person's own Claude
 * Code never runs inside the suite, and a machine with one installed (whose sign-in lives under the
 * real HOME, not the scratch one) starts the architects as a machine without one does.
 */

import fs from 'node:fs';
import path from 'node:path';
import type { PeersDirs } from './peers-isolation.js';

const LIVE_TOWER_PORT = 4100;

export interface ConversationTower {
  port: number;
  url: string;
  dirs: PeersDirs;
  /** Where the suite makes this Tower's workspaces. */
  workspaces: string;
  /** Tower's log (`--log-file`), read for SC1.17's warning. */
  logFile: string;
  /** The stand-in Tower runs for its claude harness checks (`CODEV_CLAUDE_BIN`). */
  claudeCheck: string;
}

/** Answers Tower's two harness checks, `--version` and `auth status --json`, as a signed-in Claude Code. */
const CLAUDE_CHECK = `#!/bin/sh
case "$1" in
  --version) echo '2.1.341 (Claude Code)' ;;
  auth) echo '{"loggedIn":true,"authMethod":"claude.ai"}' ;;
  *) echo "the conversation suite's claude check answers only --version and auth status" >&2; exit 2 ;;
esac
`;

function tower(port: number, dirs: PeersDirs): ConversationTower {
  if (port > 65535 || port === LIVE_TOWER_PORT) throw new Error(`The conversation suite's Towers may not run on port ${port}`);
  const root = path.dirname(dirs.agentFarm);
  return {
    port,
    url: `http://localhost:${port}`,
    dirs,
    workspaces: path.join(root, 'ws'),
    logFile: path.join(root, 'tower.log'),
    claudeCheck: path.join(root, 'claude-check', 'claude'),
  };
}

/** The main Tower on the run's own directories, and the extraction-off Tower beside them. */
export function conversationTowers(runDirs: PeersDirs, mainPort: number): { main: ConversationTower; off: ConversationTower } {
  const offRoot = path.join(path.dirname(runDirs.agentFarm), 'off-extraction');
  return {
    main: tower(mainPort, runDirs),
    off: tower(mainPort + 1, { agentFarm: path.join(offRoot, 'agent-farm'), socket: path.join(offRoot, 'socket'), home: path.join(offRoot, 'home') }),
  };
}

/** Make a Tower's directories, its HOME's Claude Code folder, and its claude check. */
export function prepareConversationTower(target: ConversationTower): void {
  for (const dir of Object.values(target.dirs)) fs.mkdirSync(dir, { recursive: true });
  fs.mkdirSync(target.workspaces, { recursive: true });
  fs.mkdirSync(path.join(target.dirs.home, '.claude', 'projects'), { recursive: true });
  fs.mkdirSync(path.dirname(target.claudeCheck), { recursive: true });
  fs.writeFileSync(target.claudeCheck, CLAUDE_CHECK, { mode: 0o755 });
}

/** The Tower's local key, which it writes when it starts. */
export function towerKey(target: ConversationTower): string {
  return fs.readFileSync(path.join(target.dirs.agentFarm, 'local-key'), 'utf-8').trim();
}
