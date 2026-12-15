/**
 * Spec 2337: the notices that stop a script driving a real Claude Code with no further key
 * (`lib/screen-notices.mts`). The notices are those its real run met on 2.1.347, as they were drawn, with
 * made-up account names; the screens that must not stop it are ones the contract check passes through.
 */

import { describe, expect, it } from 'vitest';
import { notOurs } from '../screen-notices.mts';

describe('notOurs', () => {
  it('names the weekly usage notice, printed among the replies', () => {
    expect(notOurs([
      '⏺ Solid red square, flat and bright.',
      "  You've used 78% of your weekly limit · resets Dec 21 at 12am (America/Los_Angeles) · /usage-credits to ke…",
      '❯ ',
    ])).toBe('a usage or limit notice');
  });

  it('names the notices and the dialog of a session that belongs to another account', () => {
    expect(notOurs(["∷ Claude can't use thinking from another organization"])).toBe('an account notice');
    expect(notOurs(['∷ This session belongs to another account, so nothing was sent. Send a message to choose which account']))
      .toBe('an account notice');
    expect(notOurs([
      '  This session belongs to another account',
      '  Started as    someone@example.com',
      '  Logged in as  someone-else@example.com',
      '  ❯ Exit Claude Code',
      '  enter to confirm · esc to exit',
    ])).toBe('an account notice');
  });

  it('reads a phrase wrapped over two rows', () => {
    expect(notOurs(["  You've used 91% of your", '  weekly limit · resets Dec 21'])).toBe('a usage or limit notice');
    expect(notOurs(['This session belongs to', 'another account'])).toBe('an account notice');
  });

  it('names a limit reached, the sign-in and an update', () => {
    expect(notOurs(["  You've reached your usage limit · resets 3pm"])).toBe('a usage or limit notice');
    expect(notOurs(['  Not logged in · Please run /login'])).toBe('a sign-in notice');
    expect(notOurs(['  Update available! Run: claude update'])).toBe('an update notice');
  });

  it('lets the screens of an ordinary run go on', () => {
    expect(notOurs(['╭──────╮', '❯ ', '  ⏸ manual mode on · ? for shortcuts · ← 4 agents'])).toBeNull();
    expect(notOurs(['  Pasting…', '❯ [Image #2] Do not use any tools.'])).toBeNull();
    expect(notOurs(['  Accessing workspace:', '  Is this a project you created or one you trust?', '  ❯ 1. Yes, I trust this folder', '    2. No, exit'])).toBeNull();
    expect(notOurs(['  Do you want to proceed?', '  ❯ 1. Yes', '    2. No, and tell Claude what to do differently (esc)'])).toBeNull();
    // 2.1.346's /config lists this among its settings: a setting, not a notice.
    expect(notOurs(['  Continue automatically at usage limit    false'])).toBeNull();
  });
});
