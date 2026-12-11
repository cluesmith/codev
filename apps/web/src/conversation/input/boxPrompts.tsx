/**
 * The small word on a line the box sent (Spec 2141 D3), and the record's prompts that are such lines.
 * A line is drawn as the person's prompt from the moment it is sent, with Sending…, Waiting to send,
 * Sent or Queued under its text; the recorded prompt that takes its place keeps "Sent", so the item
 * does not change shape. The record's prompts that are lines this page sent are given by entry uuid,
 * with the control characters the page removed from each (detail 3).
 */

import { createContext } from 'react';

export const BoxPromptsContext = createContext<ReadonlyMap<string, number>>(new Map());

export function SentWord({ word, removed, sentKey }: { word: string; removed: number; sentKey?: number }) {
  return (
    <p className="cv-sent-word" data-sent-key={sentKey}>
      <span className="cv-sent-word-text">{word}</span>
      {removed > 0 && (
        <span className="cv-sent-removed">
          {' · '}{removed} control {removed === 1 ? 'character' : 'characters'} removed
        </span>
      )}
    </p>
  );
}
