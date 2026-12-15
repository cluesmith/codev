/**
 * Reading Claude Code's own record of a session, for the release contract check (Specs 2136, 2141) and the
 * real-session image harness (Spec 2337): its entries, their text, and how it holds a prompt sent with
 * images. Read, never written.
 */

import { readFileSync } from 'node:fs';
import { IMAGE_PLACEHOLDER, leadingImagePlaceholders } from '@cluesmith/codev-types';

export type Json = Record<string, unknown>;
export interface Block { type?: string; [key: string]: unknown }

export function readRecord(path: string): Json[] {
  return readFileSync(path, 'utf8').split('\n').filter(line => line.trim() !== '').flatMap(line => {
    try {
      return [JSON.parse(line) as Json];
    } catch {
      return [];
    }
  });
}

export function blocksOf(entry: Json): Block[] {
  const content = (entry.message as Json | undefined)?.content;
  return Array.isArray(content) ? content as Block[] : [];
}

export function textOf(entry: Json): string {
  const content = (entry.message as Json | undefined)?.content;
  if (typeof content === 'string') return content;
  if (entry.type === 'attachment') {
    const prompt = (entry.attachment as Json | undefined)?.prompt;
    if (typeof prompt === 'string') return prompt;
    if (Array.isArray(prompt)) return prompt.map(part => (part as Block).text ?? '').join('\n');
  }
  if (entry.type === 'system' && typeof entry.content === 'string') return entry.content;
  return blocksOf(entry).filter(block => block.type === 'text').map(block => String(block.text ?? '')).join('\n');
}

/** How a record holds one line sent with images (Spec 2337 R5.2): counts only, never its words or the images. */
export interface ImagePrompt {
  /** The person's prompts holding the line: one, when the line and its images went as one. */
  prompts: number;
  /** The images in the last of them. */
  images: number;
  /** The image placeholders in its text. */
  placeholders: number;
  /** Its text is exactly as many placeholders as the line had images, then the line: what the page matches. */
  asSent: boolean;
  /** The last prompt's place in the record, or -1. */
  at: number;
}

/** Claude Code's words after the entry at `at`, up to the person's next prompt. */
export function replyAfter(record: readonly Json[], at: number): string {
  const after = record.slice(at + 1);
  const next = after.findIndex(entry => entry.type === 'user' && entry.isMeta !== true && !blocksOf(entry).some(block => block.type === 'tool_result'));
  return (next === -1 ? after : after.slice(0, next))
    .filter(entry => entry.type === 'assistant')
    .map(textOf)
    .filter(text => text !== '')
    .join('\n');
}

const bare = (text: string): string => text.replace(/\s+/gu, '');

/** Where and how `record` holds `line`, sent with `count` images. The line must have words to find it by. */
export function imagePrompt(record: readonly Json[], line: string, count: number): ImagePrompt {
  if (bare(line) === '') throw new Error('a line with no words cannot be told from another prompt');
  const person = (entry: Json): boolean => entry.type === 'user' && entry.isMeta !== true;
  const holding = record.flatMap((entry, index) => (person(entry) && bare(textOf(entry)).includes(bare(line)) ? [index] : []));
  const at = holding.at(-1) ?? -1;
  const prompt = at === -1 ? null : record[at];
  const text = prompt === null ? '' : textOf(prompt);
  const rest = prompt === null ? null : leadingImagePlaceholders(text, count);
  return {
    prompts: holding.length,
    images: prompt === null ? 0 : blocksOf(prompt).filter(block => block.type === 'image').length,
    placeholders: text.match(IMAGE_PLACEHOLDER)?.length ?? 0,
    asSent: rest !== null && bare(rest) === bare(line),
    at,
  };
}

/** Whether a line and its `count` images are one prompt as the page and Tower take one to be. */
export function isOneImagePrompt(found: ImagePrompt, count: number): boolean {
  return found.prompts === 1 && found.images === count && found.asSent;
}
