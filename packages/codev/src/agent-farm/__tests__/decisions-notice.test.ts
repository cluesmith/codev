// The hub architect's notice of a ruling from the Attention tab (#1828): its text and its frame.

import { describe, it, expect } from 'vitest';
import { rulingNotice } from '../servers/decisions/notice.js';
import { formatUserViaAttentionTabMessage } from '../utils/message-format.js';

describe('rulingNotice', () => {
  it('is RULED <id>: <word> for a bare word', () => {
    expect(rulingNotice({ id: 'main-11', word: 'accept', fingerprint: 'f' })).toBe('RULED main-11: accept');
  });

  it('puts the comment on the lines after the word', () => {
    expect(rulingNotice({ id: 'main-11', word: 'accept', comment: 'but keep the limit\nand ship it', fingerprint: 'f' }))
      .toBe('RULED main-11: accept\nbut keep the limit\nand ship it');
  });

  it("is ANSWERED <id> in the owner's own words: with the words after it for a submit with no word (Issue #2443)", () => {
    expect(rulingNotice({ id: 'main-4', word: '', comment: 'neither: do both', fingerprint: 'f' }))
      .toBe("ANSWERED main-4 in the owner's own words:\nneither: do both");
    expect(rulingNotice({ id: 'main-4', comment: 'neither: do both', fingerprint: 'f' }))
      .toBe("ANSWERED main-4 in the owner's own words:\nneither: do both");
  });

  it('never heads an answer as a question: QUESTION is only for a question asked on the tab (Issue #2443)', () => {
    expect(rulingNotice({ id: 'main-4', comment: 'why not both?', fingerprint: 'f' })).not.toMatch(/^QUESTION/);
  });

  it('trims the comment as the file does and gives every line break as \\n', () => {
    expect(rulingNotice({ id: 'main-11', word: 'hold', comment: '  \r\nfirst\r\nsecond\rthird\n\n', fingerprint: 'f' }))
      .toBe('RULED main-11: hold\nfirst\nsecond\nthird');
  });

  it('drops a whitespace-only comment', () => {
    expect(rulingNotice({ id: 'main-11', word: 'accept', comment: ' \n ', fingerprint: 'f' })).toBe('RULED main-11: accept');
  });
});

describe('formatUserViaAttentionTabMessage', () => {
  it('frames the notice as the owner relayed by the Attention tab, naming the hub', () => {
    const frame = formatUserViaAttentionTabMessage('main', 'RULED main-11: accept\nship it');
    expect(frame).toMatch(/^### \[USER via Attention tab → main \| \d{4}-\d{2}-\d{2}T[^\]]+\] ###\nRULED main-11: accept\nship it\n#+$/);
  });

  it('leaves a raw notice unframed', () => {
    expect(formatUserViaAttentionTabMessage('main', 'RULED main-11: accept', true)).toBe('RULED main-11: accept');
  });

  it('refuses to frame a notice with no recipient', () => {
    expect(() => formatUserViaAttentionTabMessage('', 'RULED main-11: accept')).toThrow(/recipient/);
  });
});
