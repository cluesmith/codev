/**
 * The person's prompt (Spec 2136, R5.12): open, inline like every other item, with a look of its own
 * and an accessible name starting "You". A message carried inside it (a frame pasted with the person's
 * own text) is drawn within it, closed, with the message look.
 *
 * Its images come first, where Claude Code's own box puts them (Spec 2337 R6.3, R6.4): the page's
 * thumbnails on a line this page sent, else a note for each, "Image 1: shown only in the terminal." Its
 * documents follow (Issue #2460), by name: with its size from the page's copy on a line this page sent,
 * else by the name Tower kept it under.
 */

import { useContext, type ReactNode } from 'react';
import { uploadShownName } from '@cluesmith/codev-types';
import { Foldable } from '../Foldable.js';
import { BoxPromptsContext, LineFiles, LineImages, SentWord } from '../input/boxPrompts.js';
import type { LineImage } from '../input/lineChannel.js';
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

/**
 * `after`: drawn last inside the prompt, as a sent line's small word (Spec 2141 D3). `images`: the page's
 * copies of a sent line's images, before the record shows it; a recorded prompt's come from the context.
 */
export function PromptView({ item, after, images }: { item: PromptItem; after?: ReactNode; images?: readonly LineImage[] }) {
  // A line the box sent was drawn as sent, with its own word (Spec 2141 D3): its recorded prompt keeps
  // that shape, "Sent", without the note for a line typed at the terminal while Claude Code worked.
  const sent = useContext(BoxPromptsContext).get(item.uuid);
  const copies = images ?? sent?.images ?? [];
  const thumbnails = copies.filter(copy => copy.kind === 'image');
  const ownFiles = copies.filter(copy => copy.kind === 'document').map(copy => ({ name: copy.name, size: copy.file.size }));
  const files = ownFiles.length > 0 ? ownFiles : (item.documents ?? []).map(file => ({ name: uploadShownName(file), size: null }));
  // A prompt of whitespace alone has no parts: nothing to draw, so no empty box.
  if (item.parts.length === 0 && files.length === 0) return null;
  return (
    <Frame id={item.id} kind={item.kind} timestamp={item.timestamp} look="prompt" label="You">
      {item.queued && sent === undefined && <p className="cv-note">Typed while Claude Code was working.</p>}
      {thumbnails.length > 0
        ? <LineImages images={thumbnails} />
        : item.parts.map((part, index) => part.type === 'image' && <PartNote key={index} part={part} />)}
      {files.length > 0 && <LineFiles files={files} />}
      {item.parts.map((part, index) => part.type !== 'image' && <Part key={index} part={part} id={`${item.id}:part:${index}`} />)}
      {after ?? (sent !== undefined && <SentWord word="Sent" removed={sent.removed} />)}
    </Frame>
  );
}
