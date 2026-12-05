/**
 * `afx hold` / `afx unhold` (Spec 1448): set and lift a recorded "this worktree is in use".
 *
 * A hold is a git worktree lock carrying Codev's record (`lib/worktree-hold.ts`). It belongs
 * to the architects and the owner: a builder, and the Site Manager, are refused for both
 * commands. The setter is `architect:<name>` (the name `afx whoami` resolves) or `human` when
 * no identity signal exists at all. Only the setter lifts a hold; anyone else, and anyone
 * lifting a lock set outside Codev, needs `--a-human-explicitly-approved-this`.
 *
 * Exit codes follow `codev check`: 0 done; 1 refused by these rules (already held, not the
 * setter, a caller who may not hold, nothing to lift); 2 the command failed (an invalid reason,
 * a target that cannot be resolved, an identity that cannot be told, a git failure).
 */

import { logger } from '../utils/logger.js';
import { getConfig } from '../utils/config.js';
import { resolveIdentity, WhoamiError, type WhoamiIdentity } from './whoami.js';
import { BuilderIdResolutionError } from './send.js';
import { resolveCleanupTarget, TargetError, targetLabel, type WorktreeTarget } from '../lib/cleanup-target.js';
import {
  currentLock,
  describeHold,
  holdTimestamp,
  isSetterSpelling,
  liftHold,
  parseHold,
  setHold,
  validateHoldReason,
} from '../lib/worktree-hold.js';

export type HoldExitCode = 0 | 1 | 2;

export interface HoldOptions {
  target: string;
  reason: string;
}

export interface UnholdOptions {
  target: string;
  /** `--a-human-explicitly-approved-this`: lift a hold someone else set, or a foreign lock. */
  humanApproved?: boolean;
}

export type HoldSetter = { ok: true; by: string } | { ok: false; code: 1 | 2; message: string };

/**
 * Who is asking, as a hold's `by`. No identity signal at all is the human at the keyboard;
 * contradictory signals are nobody and refuse.
 */
export function holdSetter(resolve: () => WhoamiIdentity = resolveIdentity): HoldSetter {
  let identity: WhoamiIdentity;
  try {
    identity = resolve();
  } catch (err) {
    if (err instanceof WhoamiError && err.kind === 'none') return { ok: true, by: 'human' };
    if (err instanceof WhoamiError || err instanceof BuilderIdResolutionError) {
      return { ok: false, code: 2, message: `cannot tell who is asking, so no hold is changed: ${err.message}` };
    }
    throw err;
  }
  if (identity.type === 'builder') {
    return { ok: false, code: 1, message: `a builder (${identity.name}) cannot set or lift a hold; holds belong to architects and the owner` };
  }
  if (identity.type === 'site-manager') {
    return { ok: false, code: 1, message: 'the Site Manager cannot set or lift a hold; holds belong to architects and the owner' };
  }
  const by = `architect:${identity.name}`;
  if (!isSetterSpelling(by)) {
    return { ok: false, code: 2, message: `the architect name ${JSON.stringify(identity.name)} cannot be recorded in a hold` };
  }
  return { ok: true, by };
}

/**
 * The worktree the target names, or the failure to print (exit 2). A hold is set only on a
 * worktree that exists. A lock git still lists for a directory that is gone can be lifted: it
 * still holds the row and branch at cleanup.
 */
async function resolveHoldTarget(target: string, command: 'afx hold' | 'afx unhold'): Promise<{ ok: true; target: WorktreeTarget } | { ok: false; message: string }> {
  try {
    const resolved = await resolveCleanupTarget({ project: target }, { workspaceRoot: getConfig().workspaceRoot, command });
    if (resolved.kind === 'no-worktree') return { ok: false, message: `${resolved.row.id} has no worktree to hold` };
    const usable = command === 'afx hold' ? resolved.present : resolved.listed;
    if (!usable) {
      return { ok: false, message: `${targetLabel(resolved)} no longer exists; there is no worktree to ${command === 'afx hold' ? 'hold' : 'unhold'}` };
    }
    return { ok: true, target: resolved };
  } catch (err) {
    if (err instanceof TargetError) return { ok: false, message: err.message };
    throw err;
  }
}

function whose(target: WorktreeTarget): string {
  return target.row ? `${targetLabel(target)} (${target.row.id})` : targetLabel(target);
}

/** `afx hold <target> --reason <text>`. */
export async function hold(options: HoldOptions): Promise<HoldExitCode> {
  const invalid = validateHoldReason(options.reason);
  if (invalid) {
    logger.error(invalid);
    return 2;
  }
  const setter = holdSetter();
  if (!setter.ok) {
    logger.error(setter.message);
    return setter.code;
  }
  const resolved = await resolveHoldTarget(options.target, 'afx hold');
  if (!resolved.ok) {
    logger.error(resolved.message);
    return 2;
  }
  const target = resolved.target;
  if (target.locked !== null) {
    logger.error(`${whose(target)} is already held: ${describeHold(parseHold(target.locked))}. To change the reason, unhold it and hold it again.`);
    return 1;
  }

  const record = { by: setter.by, at: holdTimestamp(), reason: options.reason };
  const written = await setHold(target.mainRoot, target.worktree, record);
  if (!written.ok) {
    logger.error(`could not hold ${whose(target)}: ${written.reason}`);
    return 2;
  }
  const after = await currentLock(target.mainRoot, target.worktree);
  if (!after.ok) {
    logger.error(`set a hold on ${whose(target)}, but could not read it back: ${after.reason}`);
    return 2;
  }
  const readBack = after.locked === null ? null : parseHold(after.locked);
  if (readBack?.kind !== 'codev' || readBack.record.by !== record.by || readBack.record.at !== record.at || readBack.record.reason !== record.reason) {
    logger.error(`set a hold on ${whose(target)}, but git now reports ${after.locked === null ? 'no lock' : describeHold(parseHold(after.locked))}`);
    return 2;
  }
  logger.success(`Held ${whose(target)}: ${describeHold(readBack)}`);
  logger.info('afx cleanup keeps this worktree until the hold is lifted (afx unhold).');
  return 0;
}

/** `afx unhold <target> [--a-human-explicitly-approved-this]`. */
export async function unhold(options: UnholdOptions): Promise<HoldExitCode> {
  const setter = holdSetter();
  if (!setter.ok) {
    logger.error(setter.message);
    return setter.code;
  }
  const resolved = await resolveHoldTarget(options.target, 'afx unhold');
  if (!resolved.ok) {
    logger.error(resolved.message);
    return 2;
  }
  const target = resolved.target;
  if (target.locked === null) {
    logger.error(`${whose(target)} has no hold to lift`);
    return 1;
  }

  const held = parseHold(target.locked);
  const approvalFlag = '--a-human-explicitly-approved-this';
  if (held.kind === 'foreign' && !options.humanApproved) {
    logger.error(`${whose(target)} is ${describeHold(held)}. A lock set outside Codev is lifted only on a human's explicit decision: ${approvalFlag}`);
    return 1;
  }
  if (held.kind === 'codev' && held.record.by !== setter.by && !options.humanApproved) {
    logger.error(
      `${whose(target)}: ${describeHold(held)}. Only ${held.record.by} lifts it; anyone else needs a human's explicit decision: ${approvalFlag}`,
    );
    return 1;
  }

  const lifted = await liftHold(target.mainRoot, target.worktree);
  if (!lifted.ok) {
    logger.error(`could not lift the hold on ${whose(target)}: ${lifted.reason}`);
    return 2;
  }
  const after = await currentLock(target.mainRoot, target.worktree);
  if (!after.ok) {
    logger.error(`lifted the hold on ${whose(target)}, but could not read the worktree back: ${after.reason}`);
    return 2;
  }
  if (after.locked !== null) {
    logger.error(`lifted the hold on ${whose(target)}, but git still reports it ${describeHold(parseHold(after.locked))}`);
    return 2;
  }
  const onApproval = held.kind === 'foreign' || held.record.by !== setter.by ? ' on a human\'s explicit approval' : '';
  logger.success(`Lifted${onApproval} from ${whose(target)}: ${describeHold(held)}`);
  return 0;
}
