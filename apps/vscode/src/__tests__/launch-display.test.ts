/**
 * Spec 2178 (R7): the profile on a sidebar row: its name in the row's description, the profile with
 * its harness in its tooltip, and nothing new for an agent served by a Tower that predates them.
 */

import { describe, it, expect } from 'vitest';
import { withLaunchDescription, withLaunchTooltip } from '../views/launch-display.js';

describe('withLaunchDescription', () => {
  it('puts the profile name first, before what the row already shows', () => {
    expect(withLaunchDescription({ profile: 'codex', harness: 'codex' })).toBe('codex');
    expect(withLaunchDescription({ profile: 'codex', harness: 'codex' }, '2 held')).toBe('codex · 2 held');
    expect(withLaunchDescription({ profile: null, harness: null })).toBe('unrecorded');
    expect(withLaunchDescription({ profile: null, harness: null, launchUnreadable: 'bad' })).toBe('unreadable');
  });

  it('leaves the description as it was without launch fields', () => {
    expect(withLaunchDescription({}, '2 held')).toBe('2 held');
    expect(withLaunchDescription({})).toBeUndefined();
  });
});

describe('withLaunchTooltip', () => {
  it('adds the profile and its harness on a line of their own', () => {
    expect(withLaunchTooltip({ profile: 'default', harness: null }, 'Open the main architect terminal'))
      .toBe('Open the main architect terminal\nProfile: default · (none named)');
  });

  it('leaves the tooltip as it was without launch fields', () => {
    expect(withLaunchTooltip({}, 'No builders')).toBe('No builders');
  });
});
