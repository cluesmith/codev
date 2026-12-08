/**
 * Spec 2093 (R8): Gemini (the Antigravity CLI, `agy`) in Tower's harness checks.
 *
 * - **Installed:** the consult lane's resolver (`resolveAgyBin`), which takes the trusted
 *   `~/.local/bin/agy` without running it and runs `agy --version` (read-only) only for a PATH
 *   candidate. That is the only agy command this check can cause: never a model call, never
 *   `agy usage`. Under a test, or with a fixture home, only the `CODEV_AGY_BIN` pin is used.
 * - **Signed in:** Tower's latest `agy usage` that answered (yes), else the consult lane's cached
 *   verdict with its age, else not known.
 *
 * It lives beside the quota readers rather than in `lib/harness-checks.ts`, which `codev doctor`
 * shares and which does not import from `commands/`.
 */

import type { MachineHarness } from '@cluesmith/codev-types';
import { isRealAgyCli, resolveAgyBin } from '../../../commands/consult/agy-bin.js';
import type { AgySignIn } from './agy-quota.js';
import { AGY_NOT_INSTALLED_REASON, AGY_SIGN_IN_UNKNOWN_REASON } from './agy-quota.js';

/** A harness check's result, before the refresher stamps it. */
export type HarnessCheckResult = Omit<MachineHarness, 'checkedAt' | 'error'>;

export const AGY_NOT_CHECKED_UNDER_TEST = 'not checked: under a test or with a fixture usage home, Tower runs no agy unless CODEV_AGY_BIN names a stub';

export interface GeminiHarnessPorts {
  /** Set when agy must not be looked for at all (a test without a pin): the row says why. */
  notCheckedReason: string | null;
  /** Epoch ms. */
  now(): number;
  /** The installed agy; null when there is none. */
  agyBin(): string | null;
  /** Whether agy is signed in, as Tower knows it (`AgyQuotaReader.signIn`). */
  signIn(agyBin: string | null): AgySignIn;
}

/** "4 min", "3 h", "2 d": how long ago, coarsely. */
export function ageText(ms: number): string {
  const minutes = Math.max(0, Math.floor(ms / 60_000));
  if (minutes < 60) return minutes < 1 ? 'under a minute' : `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours} h`;
  return `${Math.floor(hours / 24)} d`;
}

export async function checkGeminiHarness(ports: GeminiHarnessPorts): Promise<HarnessCheckResult> {
  if (ports.notCheckedReason !== null) {
    return { name: 'gemini', installed: null, signedIn: null, plan: null, reason: ports.notCheckedReason };
  }
  const bin = ports.agyBin();
  if (bin === null) return { name: 'gemini', installed: false, signedIn: null, plan: null, reason: AGY_NOT_INSTALLED_REASON };
  const known = ports.signIn(bin);
  if (known.source === null) return { name: 'gemini', installed: true, signedIn: null, plan: null, reason: AGY_SIGN_IN_UNKNOWN_REASON };
  if (known.source === 'usage') return { name: 'gemini', installed: true, signedIn: known.signedIn, plan: null, reason: null };
  const age = known.at === null ? '' : `, ${ageText(ports.now() - known.at)} ago`;
  return {
    name: 'gemini',
    installed: true,
    signedIn: known.signedIn,
    plan: null,
    reason: `as the Gemini consult lane last recorded it${age}`,
  };
}

/** The agy a fixture home or a test may use: only the `CODEV_AGY_BIN` pin, and only a real CLI there. */
export function pinnedAgyBin(env: NodeJS.ProcessEnv = process.env): string | null {
  const pinned = env.CODEV_AGY_BIN;
  return pinned && isRealAgyCli(pinned) ? pinned : null;
}

export { resolveAgyBin };
