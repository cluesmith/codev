/**
 * A workspace's git `origin` URL, for machine status (Spec 2041): read from the repository's own
 * config file, with no `git` process and no network call, and with any credential removed before
 * it leaves Tower.
 */

import fs from 'node:fs/promises';
import path from 'node:path';

/**
 * `url` with any userinfo removed, so a credential in a remote URL is never shown:
 *
 * - URL form: everything up to the last `@` of the authority goes
 *   (`https://user:token@host/org/repo.git` becomes `https://host/org/repo.git`), whatever the
 *   scheme, a `<transport>::` prefix included.
 * - scp form: everything up to the last `@` before the first `/` goes (`git@host:org/repo.git`
 *   becomes `host:org/repo.git`).
 *
 * A URL or path with no userinfo comes back unchanged. Pure.
 */
export function stripUserinfo(url: string): string {
  const schemeEnd = url.indexOf('://');
  if (schemeEnd !== -1) {
    const authorityStart = schemeEnd + 3;
    const rest = url.slice(authorityStart);
    const authorityEnd = rest.search(/[/?#]/);
    const authority = authorityEnd === -1 ? rest : rest.slice(0, authorityEnd);
    const at = authority.lastIndexOf('@');
    if (at === -1) return url;
    return url.slice(0, authorityStart) + rest.slice(at + 1);
  }
  const slash = url.indexOf('/');
  const head = slash === -1 ? url : url.slice(0, slash);
  const at = head.lastIndexOf('@');
  if (at === -1) return url;
  return url.slice(at + 1);
}

/** The origin URL as git's config holds it, or null with the reason. */
export interface OriginRead {
  url: string | null;
  reason: string | null;
}

/** The config file of the repository at `workspacePath`, or null when it is not a repository. */
async function gitConfigPath(workspacePath: string): Promise<string | null> {
  const dotGit = path.join(workspacePath, '.git');
  let stat;
  try {
    stat = await fs.stat(dotGit);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
  if (stat.isDirectory()) return path.join(dotGit, 'config');

  // A worktree or a submodule: `.git` is a file naming the git directory.
  const pointer = (await fs.readFile(dotGit, 'utf-8')).trim();
  const match = /^gitdir:\s*(.+)$/m.exec(pointer);
  if (!match) throw new Error(`${dotGit} names no git directory`);
  const gitDir = path.resolve(workspacePath, match[1].trim());
  // A worktree shares its main repository's config, which its `commondir` names.
  try {
    const common = (await fs.readFile(path.join(gitDir, 'commondir'), 'utf-8')).trim();
    return path.join(path.resolve(gitDir, common), 'config');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    return path.join(gitDir, 'config');
  }
}

/** A config value: quotes removed, escapes read, and a comment outside quotes dropped. */
function configValue(raw: string): string {
  let value = '';
  let quoted = false;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch === '\\' && i + 1 < raw.length) {
      const next = raw[++i];
      value += next === 'n' ? '\n' : next === 't' ? '\t' : next === 'b' ? '\b' : next;
    } else if (ch === '"') {
      quoted = !quoted;
    } else if (!quoted && (ch === '#' || ch === ';')) {
      break;
    } else {
      value += ch;
    }
  }
  return value.trim();
}

/**
 * The first `url` of `[remote "origin"]` in git config text, or null. Section names are
 * case-insensitive and the subsection is not (git's rules); the old `[remote.origin]` form is
 * read too.
 */
export function originUrlFromConfig(text: string): string | null {
  let inOrigin = false;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line === '' || line.startsWith('#') || line.startsWith(';')) continue;
    const section = /^\[\s*([A-Za-z0-9.-]+)(?:\s+"((?:[^"\\]|\\.)*)")?\s*\]/.exec(line);
    if (section) {
      const name = section[1].toLowerCase();
      inOrigin = section[2] !== undefined
        ? name === 'remote' && section[2].replace(/\\(.)/g, '$1') === 'origin'
        : name === 'remote.origin';
      // A variable may follow the header on the same line.
      const after = line.slice(section[0].length).trim();
      if (!inOrigin || after === '') continue;
      const inline = /^([A-Za-z][A-Za-z0-9-]*)\s*=(.*)$/.exec(after);
      if (inline && inline[1].toLowerCase() === 'url') return configValue(inline[2]);
      continue;
    }
    if (!inOrigin) continue;
    const variable = /^([A-Za-z][A-Za-z0-9-]*)\s*=(.*)$/.exec(line);
    if (variable && variable[1].toLowerCase() === 'url') return configValue(variable[2]);
  }
  return null;
}

/** The workspace's origin URL with userinfo removed, or null with the reason. Never throws. */
export async function readOriginUrl(workspacePath: string): Promise<OriginRead> {
  let configPath: string | null;
  try {
    configPath = await gitConfigPath(workspacePath);
  } catch (err) {
    return { url: null, reason: `could not read the repository: ${(err as Error).message}` };
  }
  if (configPath === null) return { url: null, reason: 'not a git repository' };
  let text: string;
  try {
    text = await fs.readFile(configPath, 'utf-8');
  } catch (err) {
    return { url: null, reason: `could not read ${configPath}: ${(err as Error).message}` };
  }
  const url = originUrlFromConfig(text);
  if (url === null || url === '') return { url: null, reason: 'no origin remote' };
  return { url: stripUserinfo(url), reason: null };
}
