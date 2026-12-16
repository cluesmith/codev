/**
 * The Machine Manager's state in a word or two, apart from its pane, so the Workspaces tree can say it
 * without loading the pane's terminal.
 */

import type { MachineManagerState } from '@cluesmith/codev-types';

/**
 * Spec 2225: the Machine Manager's state in a word or two, the words its own line begins with, for
 * its entry in the strip while a machine shell is chosen, and for its row in Workspaces (Issue #2376).
 * None while it is running, or before its state has been read.
 */
export function machineManagerStateWord(state: MachineManagerState | null): string | null {
  switch (state?.state) {
    case 'starting':
      return 'Starting';
    case 'not-ready':
      return 'Not ready';
    case 'not-signed-in':
      return 'Not started';
    case 'stopped':
      return 'Stopped';
    case 'off':
      return 'Off';
    case 'failed':
      return 'Failed';
    default:
      return null;
  }
}
