/**
 * The person's prompt (Spec 2136, R5.12): open, inline like every other item, with a look of its own
 * and an accessible name starting "You". A message carried inside it (a frame pasted with the person's
 * own text) is drawn within it, closed, with the message look.
 */

import { useContext, type ReactNode } from 'react';
import { Foldable } from '../Foldable.js';
import { BoxPromptsContext, SentWord } from '../input/boxPrompts.js';
import { receivedMessageLine } from '../model/messages.js';
import type { PromptItem, PromptPart } from '../model/items.js';
import { Frame } from './Frame.js';
import { PartNote, ReceivedMessageBody, receivedHeading } from './Message.js';

function Part({ part, id }: { part: PromptPart; id: string }) {
  switch (part.type) {
    case 'text':
      return <p className="cv-plain cv-prompt-text">{part.text}</p>;
    case 'message':
      return (
        <div className="cv-look-message cv-inner-message">
          <Foldable
            item={{ id, kind: 'message' }}
            summary={<span className="cv-line-label">{receivedMessageLine(part.message)}</span>}
            openSummary={<span className="cv-line-label">{receivedHeading(part.message)}</span>}
          >
            {() => <ReceivedMessageBody message={part.message} heading={false} />}
          </Foldable>
        </div>
      );
    default:
      return <PartNote part={part} />;
  }
}

/** `after`: drawn last inside the prompt, as a sent line's small word (Spec 2141 D3). */
export function PromptView({ item, after }: { item: PromptItem; after?: ReactNode }) {
  // A line the box sent was drawn as sent, with its own word (Spec 2141 D3): its recorded prompt keeps
  // that shape, "Sent", without the note for a line typed at the terminal while Claude Code worked.
  const removed = useContext(BoxPromptsContext).get(item.uuid);
  const fromBox = removed !== undefined;
  // A prompt of whitespace alone has no parts: nothing to draw, so no empty box.
  if (item.parts.length === 0) return null;
  return (
    <Frame id={item.id} kind={item.kind} timestamp={item.timestamp} look="prompt" label="You">
      {item.queued && !fromBox && <p className="cv-note">Typed while Claude Code was working.</p>}
      {item.parts.map((part, index) => <Part key={index} part={part} id={`${item.id}:part:${index}`} />)}
      {after ?? (fromBox && <SentWord word="Sent" removed={removed} />)}
    </Frame>
  );
}
