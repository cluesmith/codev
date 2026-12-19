/**
 * A line the page sent, drawn as the person's prompt from the moment it is sent (Spec 2141 D3; R8.7,
 * R8.8): the prompt item's own component, on the left with the prompts' background, and under it a
 * small word: Sending…, Waiting to send, Sent or Queued, with "N control characters removed" beside it
 * when the page removed any (detail 3). When the record shows the line, the recorded prompt takes its
 * place, drawn the same and saying "Sent" (`boxPrompts.tsx`), so the item keeps its shape. Its images
 * are thumbnails above its text, then and after (Spec 2337 R5.1).
 *
 * A line Claude Code has not taken 3 s after Tower wrote it says so, with **Press Enter in the
 * terminal** (R8.11, C4): never pressed by itself. One the view cannot place says that, with **Open
 * terminal** (Issue #2274).
 */

import type { PromptItem, PromptPart } from '../model/items.js';
import { PromptView } from '../items/Prompt.js';
import { OpenTerminalButton } from '../OpenTerminal.js';
import { SentWord } from './boxPrompts.js';
import type { LineImage } from './lineChannel.js';
import type { LineDoubt } from './pending.js';

/** A line the view draws as sent. */
export interface DrawnLine {
  key: number;
  /** Empty on a line of images alone. */
  text: string;
  /** The page's copies of its images, in the order attached. */
  images: readonly LineImage[];
  removed: number;
  /** When the page sent it (epoch ms): the item's time. */
  sentAt: number;
  word: string;
  /**
   * Not shown in the record 3 s after it was written: Claude Code has not taken it (R8.11), so Press
   * Enter in the terminal is offered; or the view cannot tell (Issue #2274), so the terminal is.
   */
  doubt: LineDoubt | null;
}

export function SentLineView({ line, pressEnter }: { line: DrawnLine; pressEnter?: () => void }) {
  const parts: PromptPart[] = line.images.filter(file => file.kind === 'image').map((_, index) => ({ type: 'image', number: index + 1 }));
  if (line.text !== '') parts.push({ type: 'text', text: line.text });
  const item: PromptItem = {
    id: `sent:${line.key}`,
    uuid: '',
    timestamp: new Date(line.sentAt).toISOString(),
    kind: 'prompt',
    queued: false,
    origin: null,
    parts,
  };
  return (
    <PromptView
      item={item}
      images={line.images}
      after={(
        <>
          <SentWord word={line.word} removed={line.removed} sentKey={line.key} />
          {line.doubt === 'not-taken' && pressEnter !== undefined && (
            <button type="button" className="cv-control cv-press-enter" onClick={pressEnter}>Press Enter in the terminal</button>
          )}
          {line.doubt === 'cannot-tell' && <OpenTerminalButton />}
        </>
      )}
    />
  );
}
