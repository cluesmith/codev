/**
 * Messages (Spec 2136, R5.2, R5.8): an `afx` message received, a task notification, a prompt
 * something other than the person injected, and the agent's own `afx send`. Each is drawn closed
 * by default as one line, with the message look; opened, it shows the whole message under its heading.
 */

import { closedLine } from '../model/defaults.js';
import type { MessageItem, PromptPart, ToolItem } from '../model/items.js';
import type { ReceivedMessage } from '../model/messages.js';
import { verdictText } from '../model/messages.js';
import { Foldable, Pre } from '../Foldable.js';
import { Markdown } from '../MarkdownText.js';
import { TERMINAL_ONLY_TEXT, TerminalNote, WITHHELD_TEXT, imageText } from '../OpenTerminal.js';
import { fullTime } from '../time.js';
import { ToolResultView } from '../tools/shared.js';
import { ClosedLineView, Frame } from './Frame.js';

/** Who a received message is from, as its heading and accessible name say it. */
export function receivedHeading(message: ReceivedMessage): string {
  switch (message.source) {
    case 'afx':
      return `From ${message.from}`;
    case 'task':
      return `Task notification: ${message.summary}`;
    case 'injected':
      return `From ${message.origin}`;
  }
}

/**
 * A task notification's fields: the `<name>value</name>` pairs it opens with, in turn; then the
 * text after them, kept as written (a tag-shaped piece of that text is text, not a field).
 */
function notificationFields(body: string): { fields: Array<{ name: string; value: string }>; rest: string } {
  const fields: Array<{ name: string; value: string }> = [];
  const field = /\s*<([a-z][\w-]*)>([\s\S]*?)<\/\1>/iy;
  let end = 0;
  let match: RegExpExecArray | null;
  while ((match = field.exec(body)) !== null) {
    fields.push({ name: match[1], value: match[2].trim() });
    end = field.lastIndex;
  }
  return { fields, rest: body.slice(end).trim() };
}

/** `task-id` as "Task id". */
function fieldName(name: string): string {
  const words = name.replace(/[-_]+/g, ' ').trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/**
 * A received message, whole. `heading` false when the item's own line already says who it is from
 * (the item's first message): the body then names only where it went and when.
 */
export function ReceivedMessageBody({ message, heading = true }: { message: ReceivedMessage; heading?: boolean }) {
  switch (message.source) {
    case 'afx': {
      const time = fullTime(message.time);
      const to = heading ? `${receivedHeading(message)} to ${message.to}` : `To ${message.to}`;
      return (
        <div className="cv-message-body">
          <p className="cv-message-heading">{time === '' ? to : `${to}, ${time}`}</p>
          <Markdown text={message.body} />
          {message.reply !== null && <p className="cv-note">{message.reply}</p>}
        </div>
      );
    }
    case 'task': {
      const { fields, rest } = notificationFields(message.body);
      return (
        <div className="cv-message-body">
          {heading && <p className="cv-message-heading">{receivedHeading(message)}</p>}
          <dl className="cv-fields">
            {fields.filter(field => field.name !== 'summary').map((field, index) => (
              <div key={index} className="cv-fields-row">
                <dt>{fieldName(field.name)}</dt>
                <dd className="cv-plain">{field.value}</dd>
              </div>
            ))}
          </dl>
          {rest !== '' && <p className="cv-plain">{rest}</p>}
        </div>
      );
    }
    case 'injected':
      return (
        <div className="cv-message-body">
          {heading && <p className="cv-message-heading">{receivedHeading(message)}</p>}
          <p className="cv-plain">{message.text}</p>
        </div>
      );
  }
}

/** A part of a prompt or message the page cannot show itself. */
export function PartNote({ part }: { part: Extract<PromptPart, { type: 'image' | 'withheld' | 'unknown' }> }) {
  switch (part.type) {
    case 'image':
      return <TerminalNote text={imageText(part.number)} />;
    case 'withheld':
      return <TerminalNote text={WITHHELD_TEXT} />;
    case 'unknown':
      return <TerminalNote text={TERMINAL_ONLY_TEXT} />;
  }
}

function messageName(item: MessageItem): string {
  const first = item.parts.find(part => part.type === 'message');
  if (first?.type === 'message') {
    const heading = receivedHeading(first.message);
    return first.message.source === 'task' ? heading : `Message ${heading.charAt(0).toLowerCase()}${heading.slice(1)}`;
  }
  return item.origin === null ? 'Message' : `Message from ${item.origin}`;
}

export function MessageView({ item }: { item: MessageItem }) {
  const line = closedLine(item);
  if (line === null) return null;
  // The item's line names its first message's sender, so that message's body does not again.
  const firstMessage = item.parts.findIndex(part => part.type === 'message');
  return (
    <Frame id={item.id} kind={item.kind} timestamp={item.timestamp} look="message" label={messageName(item)}>
      <Foldable item={item} summary={<ClosedLineView line={line} />} openSummary={<span className="cv-line-label">{line.label}</span>}>
        {() => item.parts.map((part, index) =>
          part.type === 'message' ? <ReceivedMessageBody key={index} message={part.message} heading={index !== firstMessage} />
            : part.type === 'text' ? <p key={index} className="cv-plain">{part.text}</p>
              : <PartNote key={index} part={part} />)}
      </Foldable>
    </Frame>
  );
}

/** The agent's own `afx send`, from its Bash call, with what Tower answered. */
export function SentMessageView({ item }: { item: ToolItem }) {
  const line = closedLine(item);
  if (line === null) return null;
  const sent = item.sent;
  const verdict = verdictText(item.verdict);
  const heading = `To ${sent?.to ?? 'unknown'}`;
  return (
    <Frame id={item.id} kind={item.kind} timestamp={item.timestamp} look="message" label={`Message ${heading.charAt(0).toLowerCase()}${heading.slice(1)}`}>
      <Foldable
        item={item}
        summary={<ClosedLineView line={line} />}
        openSummary={<span className="cv-line-label">{verdict === '' ? heading : `${heading} · ${verdict}`}</span>}
        error={line.error}
      >
        {() => (
          <div className="cv-message-body">
            {sent?.message != null
              ? <Markdown text={sent.message} />
              : <p className="cv-note">{sent?.messageFile != null ? `The message was read from ${sent.messageFile}.` : 'The message could not be read from the command.'}</p>}
            {item.result === null
              ? <p className="cv-note">Not sent yet.</p>
              // Tower's verdict is on the line above; an answer the page cannot read is shown as
              // `afx send` printed it, never dropped.
              : verdict === '' && <ToolResultView result={item.result} label="What afx send printed" />}
          </div>
        )}
      </Foldable>
    </Frame>
  );
}
