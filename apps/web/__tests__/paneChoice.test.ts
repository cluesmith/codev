/**
 * Spec 2225: which terminal the Machine Manager's pane shows, and what becomes of that choice as the machine shells'
 * list changes: remembered, gone before the first read, gone later, closed here.
 */
import { describe, it, expect } from 'vitest';
import type { MachineShell } from '@cluesmith/codev-types';
import {
  afterCloseHere,
  afterList,
  choose,
  chosenShellId,
  dismissEnded,
  initialChoice,
  MANAGER,
  MANAGER_KEY,
  PANE_CHOICE_KEY,
  rememberedKey,
} from '../src/pane/paneChoice.js';

function shell(n: number, name = `Shell ${n}`): MachineShell {
  return { id: `id-${n}`, name, state: 'running' };
}

describe('Spec 2225 — the remembered entry', () => {
  it('is kept under codev-tower-terminal', () => {
    expect(PANE_CHOICE_KEY).toBe('codev-tower-terminal');
  });

  it.each([null, '', MANAGER_KEY])('nothing remembered (%j) starts at the Machine Manager', (stored) => {
    expect(initialChoice(stored)).toEqual(MANAGER);
  });

  it('a remembered shell waits for the first list, the Machine Manager shown meanwhile', () => {
    const choice = initialChoice('id-2');
    expect(choice).toEqual({ kind: 'remembered', id: 'id-2' });
    expect(chosenShellId(choice)).toBeNull();
  });

  it('the first list chooses it when it is listed, under its current name', () => {
    expect(afterList(initialChoice('id-2'), [shell(1), shell(2, 'build')])).toEqual({ kind: 'shell', id: 'id-2', name: 'build' });
  });

  it('gone before the first read: the Machine Manager, with no word about it', () => {
    expect(afterList(initialChoice('id-9'), [shell(1)])).toEqual(MANAGER);
    expect(afterList(initialChoice('id-9'), [])).toEqual(MANAGER);
  });

  it('what is remembered: the Machine Manager, or the chosen shell; nothing for an ended line or before the first list', () => {
    expect(rememberedKey(MANAGER)).toBe(MANAGER_KEY);
    expect(rememberedKey({ kind: 'manager', ended: 'Shell 1' })).toBe(MANAGER_KEY);
    expect(rememberedKey(choose(shell(3)))).toBe('id-3');
    expect(rememberedKey({ kind: 'ended', name: 'Shell 3' })).toBeNull();
    expect(rememberedKey({ kind: 'remembered', id: 'id-3' })).toBeNull();
  });
});

describe('Spec 2225 — a chosen shell as the list changes', () => {
  it('still listed: it stays chosen, and takes a new name', () => {
    const choice = choose(shell(2));
    expect(afterList(choice, [shell(1), shell(2)])).toBe(choice);
    expect(afterList(choice, [shell(1), shell(2, 'renamed')])).toEqual({ kind: 'shell', id: 'id-2', name: 'renamed' });
  });

  it('gone later, other shells listed: it has ended, by the name it last had', () => {
    const choice = afterList(choose(shell(2)), [shell(1), shell(2, 'build')]);
    expect(afterList(choice, [shell(1)])).toEqual({ kind: 'ended', name: 'build' });
  });

  it('gone later, the last shell: the Machine Manager, saying the shell has ended', () => {
    expect(afterList(choose(shell(1)), [])).toEqual({ kind: 'manager', ended: 'Shell 1' });
  });

  it('an ended line stays while shells are listed, and becomes the Machine Manager once none is', () => {
    const ended = { kind: 'ended', name: 'Shell 2' } as const;
    expect(afterList(ended, [shell(1)])).toBe(ended);
    expect(afterList(ended, [])).toEqual({ kind: 'manager', ended: 'Shell 2' });
  });

  it('the Machine Manager stays chosen whatever the list does', () => {
    expect(afterList(MANAGER, [shell(1)])).toBe(MANAGER);
    expect(afterList(MANAGER, [])).toBe(MANAGER);
  });

  it('choosing any entry, or opening a shell, ends an ended line', () => {
    expect(choose(null)).toEqual(MANAGER);
    expect(choose(shell(1))).toEqual({ kind: 'shell', id: 'id-1', name: 'Shell 1' });
  });

  it("a click or a key in the pane takes the Machine Manager's ended line away, and nothing else", () => {
    expect(dismissEnded({ kind: 'manager', ended: 'Shell 1' })).toEqual(MANAGER);
    expect(dismissEnded(MANAGER)).toBe(MANAGER);
    const ended = { kind: 'ended', name: 'Shell 2' } as const;
    expect(dismissEnded(ended)).toBe(ended);
    const chosen = choose(shell(1));
    expect(dismissEnded(chosen)).toBe(chosen);
  });
});

describe('Spec 2225 — closed here', () => {
  const before = [shell(1), shell(2), shell(3)];

  it('the entry to the left is chosen: the shell before it', () => {
    expect(afterCloseHere(choose(shell(3)), before, 'id-3')).toEqual(choose(shell(2)));
    expect(afterCloseHere(choose(shell(2)), before, 'id-2')).toEqual(choose(shell(1)));
  });

  it('the first shell: the Machine Manager, with no ended line', () => {
    expect(afterCloseHere(choose(shell(1)), before, 'id-1')).toEqual(MANAGER);
  });

  it('closing a shell that is not the chosen one changes nothing', () => {
    const choice = choose(shell(1));
    expect(afterCloseHere(choice, before, 'id-3')).toBe(choice);
  });

  it('the list that drops a shell closed here chooses the entry to its left, not an ended line', () => {
    const closedHere = { id: 'id-2', before };
    expect(afterList(choose(shell(2)), [shell(1), shell(3)], closedHere)).toEqual(choose(shell(1)));
    expect(afterList(choose(shell(1)), [], { id: 'id-1', before: [shell(1)] })).toEqual(MANAGER);
  });

  it('a shell closed here earlier is no reason to call another shell that goes anything but ended', () => {
    const closedHere = { id: 'id-2', before };
    expect(afterList(choose(shell(3)), [shell(1)], closedHere)).toEqual({ kind: 'ended', name: 'Shell 3' });
  });
});
