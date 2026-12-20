/**
 * Issue #2508: the header's line while the conversation stream cannot be read.
 */

import { describe, expect, it } from 'vitest';
import { streamWords, UNREADABLE_WORDS } from '../../src/conversation/ConversationView.js';

const now = Date.parse('2026-12-20T00:00:00Z');

describe('the header line (issue #2508)', () => {
  it('says the view is behind, and to reload, while the stream cannot be read: live or reconnecting', () => {
    expect(streamWords({ status: 'reconnecting', retryAt: now + 4000, unreadable: true }, now)).toBe(UNREADABLE_WORDS);
    expect(streamWords({ status: 'live', retryAt: null, unreadable: true }, now)).toBe(UNREADABLE_WORDS);
    expect(UNREADABLE_WORDS).toMatch(/Reload the page/);
  });

  it('not over a view handed back to the terminal', () => {
    expect(streamWords({ status: 'misfit', retryAt: null, unreadable: true }, now)).toBe('');
    expect(streamWords({ status: 'unsupported', retryAt: null, unreadable: true }, now)).toBe('');
  });

  it('as before otherwise', () => {
    expect(streamWords({ status: 'reconnecting', retryAt: now + 4000, unreadable: false }, now)).toBe('Reconnecting in 4 s…');
    expect(streamWords({ status: 'live', retryAt: null, unreadable: false }, now)).toBe('');
    expect(streamWords({ status: 'connecting', retryAt: null, unreadable: false }, now)).toBe('Connecting…');
  });
});
