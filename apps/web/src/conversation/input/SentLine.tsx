/**
 * A line the page sent, drawn as the person's prompt from the moment it is sent (Spec 2141 D3; R8.7,
 * R8.8): the prompt item's own component, on the left with the prompts' background, and under it a
 * small word: Sending…, Waiting to send, Sent or Queued, with "N control characters removed" beside it
 * when the page removed any (detail 3). When the record shows the line, the recorded prompt takes its
 * place, drawn the same and saying "Sent" (`boxPrompts.tsx`), so the item keeps its shape.
 */

import type { PromptItem } from '../model/items.js';
import { PromptView } from '../items/Prompt.js';
import { SentWord } from './boxPrompts.js';

/** A line the view draws as sent. */
export interface DrawnLine {
  key: number;
  text: string;
  removed: number;
  /** When the page sent it (epoch ms): the item's time. */
  sentAt: number;
  word: string;
}

export function SentLineView({ line }: { line: DrawnLine }) {
  const item: PromptItem = {
    id: `sent:${line.key}`,
    uuid: '',
    timestamp: new Date(line.sentAt).toISOString(),
    kind: 'prompt',
    queued: false,
    origin: null,
    parts: [{ type: 'text', text: line.text }],
  };
  return (
    <PromptView
      item={item}
      after={<SentWord word={line.word} removed={line.removed} sentKey={line.key} />}
    />
  );
}
