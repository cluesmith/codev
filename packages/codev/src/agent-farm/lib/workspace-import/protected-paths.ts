/**
 * Spec 2104, X3 and I3a: the folders where credentials, sign-ins and machine state live, which a
 * workspace may not be or hold (X3), and which an imported workspace may not be put in (I3a).
 * One list, read by export's refusal and import's, so the two cannot drift. A leaf module.
 * The list depends on the platform: `~/Library` on macOS (its LaunchAgents are loaded at login),
 * `~/AppData` on Windows (Roaming, Local, LocalLow).
 *
 * Paths are compared by their real path, found through the deepest ancestor that exists, so a
 * symbolic link on the way (or, on macOS, a different spelling of a folder's case) cannot dodge
 * a rule. A path that cannot be resolved is not taken as allowed: the caller refuses.
 */

import fs from 'node:fs';
import path from 'node:path';
import { hostPlatform } from '../../../lib/platform.js';
import { isWithin } from '../workspace-removal-contract.js';
import { workspaceKey } from '../../utils/workspace-path.js';

export interface ProtectedDirectory {
  dir: string;
  /** How a refusal names it, e.g. "the home directory". */
  what: string;
  /**
   * Import also refuses any path inside it (I3a). Not the home directory itself, and not the
   * dot-folders, which I3a's dot-folder rule already covers.
   */
  refuseInside: boolean;
}

export interface ProtectedMatch extends ProtectedDirectory {
  relation: 'is' | 'holds' | 'inside';
}

/** X3: the directories a workspace may not be or hold, on this platform. */
export function protectedDirectories(homeDir: string, stateDir: string): ProtectedDirectory[] {
  const list: ProtectedDirectory[] = [
    { dir: homeDir, what: 'the home directory', refuseInside: false },
    { dir: stateDir, what: 'the Tower state directory', refuseInside: true },
    { dir: path.join(homeDir, '.claude'), what: "Claude Code's home (~/.claude)", refuseInside: false },
    { dir: path.join(homeDir, '.codex'), what: "Codex's home (~/.codex)", refuseInside: false },
    { dir: path.join(homeDir, '.config'), what: '~/.config', refuseInside: false },
    { dir: path.join(homeDir, '.ssh'), what: '~/.ssh', refuseInside: false },
  ];
  const platform = hostPlatform();
  if (platform === 'darwin') list.push({ dir: path.join(homeDir, 'Library'), what: '~/Library', refuseInside: true });
  if (platform === 'win32') list.push({ dir: path.join(homeDir, 'AppData'), what: '~/AppData', refuseInside: true });
  return list;
}

function errnoCode(err: unknown): string | undefined {
  return (err as NodeJS.ErrnoException | null)?.code;
}

/**
 * The real path of `p`: the real path of its deepest existing ancestor (`p` itself when it
 * exists), with the missing rest appended as written. Throws when a path on the way cannot be
 * read, or a link on it loops.
 */
export function realPathThroughAncestors(p: string): string {
  const missing: string[] = [];
  let current = path.resolve(p);
  for (;;) {
    try {
      fs.lstatSync(current);
      break;
    } catch (err) {
      const code = errnoCode(err);
      if (code !== 'ENOENT' && code !== 'ENOTDIR') throw err;
    }
    const parent = path.dirname(current);
    if (parent === current) break;
    missing.unshift(path.basename(current));
    current = parent;
  }
  return path.join(fs.realpathSync.native(current), ...missing);
}

/** `p` as written and as its real path, without repeats. */
function spellings(p: string): string[] {
  const written = path.resolve(p);
  const real = realPathThroughAncestors(p);
  return workspaceKey(real) === workspaceKey(written) ? [written] : [written, real];
}

function same(a: string, b: string): boolean {
  return workspaceKey(a) === workspaceKey(b);
}

/**
 * Each protected directory the folder at `p` is, holds (X3), or lies inside (I3a, for an entry
 * that refuses that), compared as written and by real path on both sides. Throws when a path
 * cannot be resolved.
 */
export function protectedMatches(p: string, homeDir: string, stateDir: string): ProtectedMatch[] {
  const candidates = spellings(p);
  const matches: ProtectedMatch[] = [];
  for (const protectedDir of protectedDirectories(homeDir, stateDir)) {
    const dirs = spellings(protectedDir.dir);
    if (candidates.some((c) => dirs.some((d) => same(c, d)))) matches.push({ ...protectedDir, relation: 'is' });
    else if (candidates.some((c) => dirs.some((d) => isWithin(c, d)))) matches.push({ ...protectedDir, relation: 'holds' });
    else if (protectedDir.refuseInside && candidates.some((c) => dirs.some((d) => isWithin(d, c)))) matches.push({ ...protectedDir, relation: 'inside' });
  }
  return matches;
}

/** The names in `homeDir` that start with a dot; none when there is no home directory. */
function dotEntries(homeDir: string): string[] {
  try {
    return fs.readdirSync(homeDir).filter((name) => name.startsWith('.'));
  } catch (err) {
    if (errnoCode(err) === 'ENOENT') return [];
    throw err;
  }
}

/**
 * The dot-folder of the home directory that `p` is or lies inside, or null. A dot-folder that is
 * a symbolic link counts at its target too, so a path under `~/.config`'s target is inside it.
 */
function homeDotFolder(candidates: readonly string[], homeDir: string): { folder: string; is: boolean } | null {
  for (const home of spellings(homeDir)) {
    for (const candidate of candidates) {
      if (!isWithin(home, candidate)) continue;
      const segments = path.relative(home, candidate).split(path.sep);
      if (segments[0].startsWith('.')) return { folder: path.join(home, segments[0]), is: segments.length === 1 };
    }
  }
  for (const name of dotEntries(homeDir)) {
    const entry = path.join(homeDir, name);
    if (!fs.lstatSync(entry).isSymbolicLink()) continue;
    const target = realPathThroughAncestors(path.resolve(homeDir, fs.readlinkSync(entry)));
    const inside = candidates.find((c) => isWithin(target, c));
    if (inside !== undefined) return { folder: entry, is: same(inside, target) };
  }
  return null;
}

/**
 * I3a: why an archive may not put its workspace at `workspacePath`, one line per rule broken:
 * a path X3 would refuse; any path inside the Tower state directory, `~/Library` (macOS) or
 * `~/AppData` (Windows); and any path that is or lies inside a dot-folder of the home directory.
 * Empty when none applies.
 */
export function importPathRefusals(workspacePath: string, homeDir: string, stateDir: string): string[] {
  const why = 'an archive may not choose to put a workspace where sign-ins, settings and machine state live';
  try {
    const candidates = spellings(workspacePath);
    const real = candidates.length > 1 ? ` (its real path is ${candidates[1]})` : '';
    const refusals = protectedMatches(workspacePath, homeDir, stateDir).map((m) => {
      const where = m.relation === 'is' ? `is ${m.what}` : `${m.relation === 'holds' ? 'holds' : 'is inside'} ${m.what} (${m.dir})`;
      return `${workspacePath}${real} ${where}; ${why}`;
    });
    const dot = homeDotFolder(candidates, homeDir);
    if (dot !== null) {
      const where = !dot.is ? `is inside ${dot.folder}, a dot-folder` : same(dot.folder, workspacePath) ? 'is a dot-folder' : `is ${dot.folder}, a dot-folder`;
      refusals.push(`${workspacePath}${real} ${where} of the home directory; ${why}`);
    }
    return refusals;
  } catch (err) {
    return [`${workspacePath} could not be checked against the home directory and the Tower state directory (${errnoCode(err) ?? String(err)}); `
      + 'import refuses a path it cannot check'];
  }
}
