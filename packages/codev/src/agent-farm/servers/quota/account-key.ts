/**
 * Issue #2452: an account's key, which Tower's quota readings carry so that a reader can tell two
 * machines signed in to the same account apart from two that are not, without learning which account.
 *
 * It is the first 16 hex digits (64 bits) of SHA-256 over a fixed prefix, the harness and the
 * provider's own identifier for the account: Claude's `accountUuid` from Claude Code's credential,
 * Codex's account id from its session records. Never the address or any other name of the account:
 * the identifier is the provider's opaque id, so no list of addresses can be hashed to find a match,
 * and SHA-256 gives back no input. The same account gives the same key on every machine.
 */

import { createHash } from 'node:crypto';
import type { MachineHarnessName } from '@cluesmith/codev-types';

const ACCOUNT_KEY_PREFIX = 'codev-quota-account';
const ACCOUNT_KEY_HEX_DIGITS = 16;

/** The key of the account `accountId` names at `harness`; null when the provider gave no identifier. */
export function quotaAccountKey(harness: MachineHarnessName, accountId: string | null): string | null {
  if (accountId === null || accountId === '') return null;
  return createHash('sha256')
    .update(`${ACCOUNT_KEY_PREFIX}\u0000${harness}\u0000${accountId}`, 'utf8')
    .digest('hex')
    .slice(0, ACCOUNT_KEY_HEX_DIGITS);
}
