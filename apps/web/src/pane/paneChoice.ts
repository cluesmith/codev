/**
 * Spec 2225: which terminal the machine page's Machine Manager pane shows (the Machine Manager's or a machine
 * shell's), and what becomes of that choice as the list of machine shells changes. Pure, so every
 * case is a unit test; the pane keeps the value and the browser remembers its key.
 *
 * - `manager`: the Machine Manager. `ended` names the last machine shell, which ended by itself
 *   while chosen: the strip has gone with it, so the Machine Manager is shown at once, with
 *   "<name> has ended." under its line until the person clicks or types in the pane.
 * - `shell`: a machine shell, by id; `name` is its name as last listed, for when it ends.
 * - `ended`: the chosen shell went from the list while other shells remain. Its line says so, and
 *   no entry is chosen, until the person chooses one or opens a shell.
 * - `remembered`: a shell id the browser remembered, before the first list is read. The Machine
 *   Manager is shown meanwhile; the first list chooses the shell, or the Machine Manager without a
 *   word if it is not listed.
 */

import type { MachineShell } from '@cluesmith/codev-types';

export type PaneChoice =
  | { kind: 'manager'; ended: string | null }
  | { kind: 'shell'; id: string; name: string }
  | { kind: 'ended'; name: string }
  | { kind: 'remembered'; id: string };

/** Where the browser remembers the chosen entry. */
export const PANE_CHOICE_KEY = 'codev-tower-terminal';

/** The remembered value that names the Machine Manager. */
export const MANAGER_KEY = 'machine-manager';

export const MANAGER: PaneChoice = { kind: 'manager', ended: null };

/** The choice a page starts with, from what the browser remembered (null: nothing, or unreadable). */
export function initialChoice(remembered: string | null): PaneChoice {
  if (remembered === null || remembered === '' || remembered === MANAGER_KEY) return MANAGER;
  return { kind: 'remembered', id: remembered };
}

/** What to remember for a choice; null for one that is not to be remembered (an ended shell's line). */
export function rememberedKey(choice: PaneChoice): string | null {
  switch (choice.kind) {
    case 'manager':
      return MANAGER_KEY;
    case 'shell':
      return choice.id;
    default:
      return null;
  }
}

/** A shell closed here, and the list as it was before: the entry to its left is chosen in its place. */
export interface ClosedHere {
  id: string;
  before: readonly MachineShell[];
}

/**
 * The choice once a list of machine shells has been read (or changed here): a chosen shell that is
 * still listed keeps its place under its current name; one that has gone has ended, unless it went
 * because it was closed here (`closedHere`), when the entry to its left is chosen.
 */
export function afterList(choice: PaneChoice, shells: readonly MachineShell[], closedHere: ClosedHere | null = null): PaneChoice {
  if (closedHere !== null && choice.kind === 'shell' && choice.id === closedHere.id && !shells.some((s) => s.id === closedHere.id)) {
    return afterCloseHere(choice, closedHere.before, closedHere.id);
  }
  switch (choice.kind) {
    case 'remembered': {
      const shell = shells.find((s) => s.id === choice.id);
      return shell ? { kind: 'shell', id: shell.id, name: shell.name } : MANAGER;
    }
    case 'shell': {
      const shell = shells.find((s) => s.id === choice.id);
      if (shell) return shell.name === choice.name ? choice : { kind: 'shell', id: shell.id, name: shell.name };
      return shells.length > 0 ? { kind: 'ended', name: choice.name } : { kind: 'manager', ended: choice.name };
    }
    case 'ended':
      // The strip has gone with the last shell: only the Machine Manager is left to show.
      return shells.length > 0 ? choice : { kind: 'manager', ended: choice.name };
    case 'manager':
      return choice;
  }
}

/** The person chose an entry in the strip: `null` for the Machine Manager. Any ended line goes. */
export function choose(shell: MachineShell | null): PaneChoice {
  return shell === null ? MANAGER : { kind: 'shell', id: shell.id, name: shell.name };
}

/**
 * The chosen shell was closed here: the entry to its left is chosen, the shell before it in the list
 * or the Machine Manager. `shells` is the list as it was before the close.
 */
export function afterCloseHere(choice: PaneChoice, shells: readonly MachineShell[], closedId: string): PaneChoice {
  if (choice.kind !== 'shell' || choice.id !== closedId) return choice;
  const index = shells.findIndex((s) => s.id === closedId);
  const left = index > 0 ? shells[index - 1] : null;
  return choose(left);
}

/** The person clicked or typed in the pane: the Machine Manager's "has ended" line goes. */
export function dismissEnded(choice: PaneChoice): PaneChoice {
  return choice.kind === 'manager' && choice.ended !== null ? MANAGER : choice;
}

/** The id of the chosen shell, or null when the Machine Manager (or an ended shell's line) is shown. */
export function chosenShellId(choice: PaneChoice): string | null {
  return choice.kind === 'shell' ? choice.id : null;
}
