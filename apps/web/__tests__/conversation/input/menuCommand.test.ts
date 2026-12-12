/** Spec 2141 plan phase 8: the menu-command guard (Spec 2136 R10.2), as the box and the contract check read it. */

import { describe, expect, it } from 'vitest';
import { CLAUDE_MENU_COMMANDS, menuCommand } from '@cluesmith/codev-types';

describe('menuCommand (R10.2)', () => {
  it('holds the commands the spec lists for Claude Code', () => {
    expect([...CLAUDE_MENU_COMMANDS]).toEqual(['/model', '/config', '/resume', '/permissions', '/mcp', '/agents', '/hooks', '/login', '/logout']);
  });

  it('a bare menu command is held, whatever white space or case is around it', () => {
    for (const command of CLAUDE_MENU_COMMANDS) expect(menuCommand(command)).toBe(command);
    expect(menuCommand('  /model\n')).toBe('/model');
    expect(menuCommand('/Model')).toBe('/model');
  });

  it('the same command with arguments, another command, or prose is sent', () => {
    expect(menuCommand('/model haiku')).toBeNull();
    expect(menuCommand('/resume 1234')).toBeNull();
    expect(menuCommand('/models')).toBeNull();
    expect(menuCommand('/clear')).toBeNull();
    expect(menuCommand('model')).toBeNull();
    expect(menuCommand('use /model to switch')).toBeNull();
  });
});
