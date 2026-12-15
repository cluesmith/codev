/**
 * Spec 2337: how the contract check's image item and the real-session harness judge what Claude Code
 * recorded for a line sent with images (`claude-record.mts`), on entries made up here in the shapes the
 * measurement found (`codev/experiments/2337-image-measurements/`).
 */

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { imagePrompt, isOneImagePrompt, readRecord, replyAfter, textOf, type Json } from '../claude-record.mjs';

const LINE = 'what is in this? (a made-up line)';
const IMAGE = { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } };

const user = (content: unknown, extra: Json = {}): Json => ({ type: 'user', message: { role: 'user', content }, ...extra });
const prompt = (text: string, images: number, extra: Json = {}): Json => user([{ type: 'text', text }, ...Array<unknown>(images).fill(IMAGE)], extra);
const note = user([{ type: 'text', text: '[Image: source: /scratch/paste-images/paste-0.png]' }], { isMeta: true });
const reply: Json = { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: `You asked: ${LINE}` }] } };

describe('a line sent with images, in Claude Code\'s record', () => {
  it('is one prompt: the placeholders, the line, and as many images', () => {
    const record = [prompt('an earlier prompt', 0), prompt(`[Image #3] [Image #4] ${LINE}`, 2), note, reply];
    const found = imagePrompt(record, LINE, 2);
    expect(found).toEqual({ prompts: 1, images: 2, placeholders: 2, asSent: true, at: 1 });
    expect(isOneImagePrompt(found, 2)).toBe(true);
  });

  it('is found however its white space is recorded', () => {
    expect(isOneImagePrompt(imagePrompt([prompt(`[Image #1]\n${LINE.replace(' ', '\n')}`, 1)], LINE, 1), 1)).toBe(true);
  });

  it('a line with no words, which any prompt would match, is refused', () => {
    expect(() => imagePrompt([prompt('[Image #7]', 1)], ' \n', 1)).toThrow('cannot be told from another prompt');
  });

  it('not recorded at all is no prompt', () => {
    const found = imagePrompt([prompt('another line', 1), note, reply], LINE, 1);
    expect(found).toEqual({ prompts: 0, images: 0, placeholders: 0, asSent: false, at: -1 });
    expect(isOneImagePrompt(found, 1)).toBe(false);
  });

  it.each([
    ['recorded twice', [prompt(`[Image #1] ${LINE}`, 1), prompt(`[Image #2] ${LINE}`, 1)], 1],
    ['its path sent as words', [prompt(`/scratch/paste-images/paste-0.png${LINE}`, 0)], 1],
    ['its image left out', [prompt(`[Image #1] ${LINE}`, 0)], 1],
    ['one image of two', [prompt(`[Image #1] ${LINE}`, 1)], 2],
    ['an image more than it had', [prompt(`[Image #1] [Image #2] ${LINE}`, 2)], 1],
    ['its image after its text', [prompt(`${LINE} [Image #1]`, 1)], 1],
    ['words added to it', [prompt(`[Image #1] ${LINE} and more`, 1)], 1],
  ])('is not one prompt: %s', (_, record, count) => {
    const found = imagePrompt(record, LINE, count);
    expect(found.prompts).toBeGreaterThan(0);
    expect(isOneImagePrompt(found, count)).toBe(false);
  });

  it('only the person\'s own entries count: not a reply, a queued copy, or Claude Code\'s own note', () => {
    const queued: Json = { type: 'queue-operation', operation: 'enqueue', content: `[Image #1] ${LINE}` };
    expect(imagePrompt([queued, user(LINE, { isMeta: true }), reply], LINE, 1).prompts).toBe(0);
  });
});

describe('reading a record', () => {
  it('a prompt\'s reply is every word of Claude Code\'s after it, up to the person\'s next prompt', () => {
    const says = (...content: unknown[]): Json => ({ type: 'assistant', message: { role: 'assistant', content } });
    const record = [
      says({ type: 'text', text: 'before' }), prompt(LINE, 1), note,
      says({ type: 'thinking', thinking: 'unsaid' }), says({ type: 'text', text: 'a red' }), says({ type: 'text', text: 'square' }),
      prompt('the next', 0), says({ type: 'text', text: 'after' }),
    ];
    expect(replyAfter(record, 1)).toBe('a red\nsquare');
    expect(replyAfter(record, 6)).toBe('after');
    expect(replyAfter([prompt(LINE, 1)], 0)).toBe('');
  });

  it('reads every whole line, and passes over one still being written', () => {
    const folder = mkdtempSync(join(tmpdir(), 'claude-record-'));
    try {
      const record = join(folder, 'session.jsonl');
      writeFileSync(record, `${JSON.stringify(prompt(LINE, 0))}\n\n${JSON.stringify(reply).slice(0, 20)}`);
      expect(readRecord(record).map(textOf)).toEqual([LINE]);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });
});
