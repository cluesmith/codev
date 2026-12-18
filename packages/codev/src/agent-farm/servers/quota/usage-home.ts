/**
 * Spec 2093 (R11): where Tower's usage readers look, and whether they may look at all. One helper,
 * shared by the quota readers (Phase 3) and the session-token reader (Phase 5), so a test can never
 * reach the developer's real records through one reader that forgot the rule.
 *
 * Keyed on `CODEV_TOWER_USAGE_HOME`'s presence, not only on `isUnderTest()`: a Tower a browser suite
 * starts is not "under test" (`isUnderTest()` is `VITEST`, `CODEV_TEST_ISOLATION` or
 * `NODE_ENV=test`, and those configs set none of them), so each of them names a fixture home.
 *
 * - **Fixture** (`CODEV_TOWER_USAGE_HOME` set, under a test or not): every home path comes from it;
 *   the Keychain is never read (Claude's credential comes only from its `.claude/.credentials.json`);
 *   the Claude endpoint is `CODEV_TOWER_CLAUDE_USAGE_URL` when it names a loopback host, and is
 *   refused otherwise; agy is only `CODEV_AGY_BIN`.
 * - **Off** (under a test without it, or with it set but empty): the usage read answers
 *   `usage: null` with the reason ("not read: under a test", or that the variable is empty), and
 *   nothing is read, called or spawned. Set but empty fails closed: it is never taken as absent,
 *   which would fall through to the real home on a Tower that is not under test.
 * - **Real** (a real Tower): the real home, Keychain, endpoint and agy.
 */

import { createHash } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { agyAuthCacheDir } from '../../../commands/consult/agy-auth-cache.js';
import { isUnderTest } from '../../../lib/test-env.js';
import { codexHome } from '../../utils/codex-home.js';

/** Names a fixture home that stands in for the home directory. */
export const USAGE_HOME_ENV = 'CODEV_TOWER_USAGE_HOME';
/** With a fixture home: the stub usage endpoint, which must be on a loopback host. */
export const CLAUDE_USAGE_URL_ENV = 'CODEV_TOWER_CLAUDE_USAGE_URL';
/** Claude's usage endpoint (undocumented; R7b). */
export const CLAUDE_USAGE_URL = 'https://api.anthropic.com/api/oauth/usage';
/** Why the usage read answers no usage under a test without a fixture home. */
export const NOT_READ_UNDER_TEST = 'not read: under a test';
/** Why the usage read answers no usage when the fixture home's variable is set but empty. */
export const NOT_READ_EMPTY_USAGE_HOME = `not read: ${USAGE_HOME_ENV} is set but empty`;

/** The hosts a fixture home's usage endpoint may name. */
const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(['127.0.0.1', '[::1]', 'localhost']);

/** Claude Code's macOS Keychain item. */
export interface ClaudeKeychainItem {
  service: string;
  account: string;
}

export interface UsagePaths {
  /** Claude Code's config directory: its `.credentials.json` (off macOS) and `projects/`. */
  claudeConfigDir: string;
  /** Claude Code's account file, `.claude.json`. */
  claudeAccountFile: string;
  /** The Keychain item holding Claude Code's credential; null when the Keychain is not read. */
  claudeKeychain: ClaudeKeychainItem | null;
  /** The usage endpoint, or why it may not be called. */
  claudeUsageUrl: { url: string } | { refused: string };
  /** Codex's home: `sessions/` and `auth.json`. */
  codexHome: string;
  /** Where the consult lane keeps its agy verdict (`agy-auth.json`). */
  agyAuthCacheDir: string;
  /** How agy is found: the consult lane's resolver, or only the `CODEV_AGY_BIN` pin. */
  agyBin: 'resolve' | 'pinned-only';
}

export type UsageHome =
  | { kind: 'real' | 'fixture'; paths: UsagePaths }
  | { kind: 'off'; reason: string };

/**
 * The Keychain service Claude Code names its credential with: `Claude Code-credentials`, suffixed
 * `-<first 8 hex of sha256>` of the NFC form of `CLAUDE_SECURESTORAGE_CONFIG_DIR` when it is set,
 * else of `CLAUDE_CONFIG_DIR` when it is set. The raw value is hashed, never a resolved path.
 */
export function claudeKeychainService(env: NodeJS.ProcessEnv): string {
  const dir = env.CLAUDE_SECURESTORAGE_CONFIG_DIR || env.CLAUDE_CONFIG_DIR;
  if (!dir) return 'Claude Code-credentials';
  const digest = createHash('sha256').update(dir.normalize('NFC'), 'utf8').digest('hex').slice(0, 8);
  return `Claude Code-credentials-${digest}`;
}

/** The Keychain account Claude Code uses: `$USER`, else the OS user name. */
export function claudeKeychainAccount(env: NodeJS.ProcessEnv): string {
  if (env.USER) return env.USER;
  try {
    return os.userInfo().username;
  } catch {
    return 'claude-code-user';
  }
}

/** The fixture home's endpoint, when it names a loopback host. */
function fixtureUsageUrl(env: NodeJS.ProcessEnv): UsagePaths['claudeUsageUrl'] {
  const raw = env[CLAUDE_USAGE_URL_ENV];
  if (!raw) return { refused: `not called: with ${USAGE_HOME_ENV} set, Tower calls only a loopback stub named by ${CLAUDE_USAGE_URL_ENV}` };
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { refused: `not called: ${CLAUDE_USAGE_URL_ENV} is not a URL` };
  }
  if ((url.protocol !== 'http:' && url.protocol !== 'https:') || !LOOPBACK_HOSTS.has(url.hostname)) {
    return { refused: `not called: ${CLAUDE_USAGE_URL_ENV} must name a loopback host (127.0.0.1, ::1 or localhost)` };
  }
  return { url: url.href };
}

/** Where the usage readers look, by R11's three cases. */
export function resolveUsageHome(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): UsageHome {
  const fixture = env[USAGE_HOME_ENV];
  if (fixture !== undefined) {
    // Keyed on presence (R11): set but empty is a broken fixture, never the real home.
    if (fixture.trim() === '') return { kind: 'off', reason: NOT_READ_EMPTY_USAGE_HOME };
    const root = path.resolve(fixture);
    return {
      kind: 'fixture',
      paths: {
        claudeConfigDir: path.join(root, '.claude'),
        claudeAccountFile: path.join(root, '.claude.json'),
        claudeKeychain: null,
        claudeUsageUrl: fixtureUsageUrl(env),
        codexHome: path.join(root, '.codex'),
        agyAuthCacheDir: path.join(root, '.cache', 'codev'),
        agyBin: 'pinned-only',
      },
    };
  }
  if (isUnderTest()) return { kind: 'off', reason: NOT_READ_UNDER_TEST };

  const home = os.homedir();
  const claudeConfigDir = env.CLAUDE_CONFIG_DIR;
  return {
    kind: 'real',
    paths: {
      claudeConfigDir: claudeConfigDir || path.join(home, '.claude'),
      claudeAccountFile: claudeConfigDir ? path.join(claudeConfigDir, '.claude.json') : path.join(home, '.claude.json'),
      claudeKeychain: platform === 'darwin' ? { service: claudeKeychainService(env), account: claudeKeychainAccount(env) } : null,
      claudeUsageUrl: { url: CLAUDE_USAGE_URL },
      codexHome: codexHome(env, home),
      agyAuthCacheDir: agyAuthCacheDir(),
      agyBin: 'resolve',
    },
  };
}
