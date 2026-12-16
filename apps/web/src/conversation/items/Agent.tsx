/**
 * The agent's side of the conversation (Spec 2136, R5.1, R5.4, R5.5, R5.10, R5.14): its text
 * replies as markdown, an API error, "Thought for N s", and its tool calls, each with the agent look.
 */

import { useContext } from 'react';
import { bashDescription, closedLine, closedLineText, thoughtLabel } from '../model/defaults.js';
import type { TextItem, ThoughtItem, ToolItem } from '../model/items.js';
import { primaryArgument } from '../model/items.js';
import { codexToolLabel } from '../model/codexTools.js';
import { Foldable } from '../Foldable.js';
import { markdownLineText } from '../markdown.js';
import { Markdown } from '../MarkdownText.js';
import { ProgramContext } from '../program.js';
import { ToolBody } from '../tools/index.js';
import { ClosedLineView, Frame } from './Frame.js';
import { SentMessageView } from './Message.js';

/** A reply: open by default; closed (under Collapse all, or by itself) to its first line. */
export function TextView({ item }: { item: TextItem }) {
  const { replyLabel } = useContext(ProgramContext);
  if (item.kind === 'api-error') {
    return (
      <Frame id={item.id} kind={item.kind} timestamp={item.timestamp} look="error" label="API error">
        <p className="cv-error-text cv-plain">{item.text}</p>
      </Frame>
    );
  }
  const line = closedLine(item);
  return (
    <Frame id={item.id} kind={item.kind} timestamp={item.timestamp} look="agent" label={replyLabel}>
      <Foldable
        item={item}
        summary={<span className="cv-line-label">{markdownLineText(line?.label ?? '')}</span>}
        openSummary={null}
        openLabel="Close this reply"
      >
        {() => <Markdown text={item.text} />}
      </Foldable>
    </Frame>
  );
}

export function ThoughtView({ item }: { item: ThoughtItem }) {
  const { thoughtNote } = useContext(ProgramContext);
  const label = thoughtLabel(item.durationMs);
  return (
    <Frame id={item.id} kind={item.kind} timestamp={item.timestamp} look="agent" label={label}>
      <Foldable item={item} summary={<span className="cv-line-label">{label}</span>}>
        {() => <p className="cv-note">{thoughtNote}</p>}
      </Foldable>
    </Frame>
  );
}

function toolName(item: ToolItem): string {
  switch (item.kind) {
    case 'subagent': {
      const line = closedLine(item);
      return `Sub-agent: ${line?.label ?? item.name}`;
    }
    case 'question':
      return `Question: ${primaryArgument(item.name, item.input) || item.name}`;
    case 'plan':
      return 'Plan';
    default: {
      const codex = codexToolLabel(item.name);
      if (codex !== null) return `Tool call: ${codex}`;
      // A Bash call with a description is named as its heading reads: "Bash: <description>" (Issue #2335).
      const line = bashDescription(item) === null ? null : closedLine(item);
      return line === null ? `Tool call: ${item.name}` : closedLineText(line);
    }
  }
}

export function ToolView({ item }: { item: ToolItem }) {
  if (item.kind === 'sent-message') return <SentMessageView item={item} />;
  const line = closedLine(item);
  if (line === null) return null;
  // Opened, a Bash call's heading carries its description whole; its body starts with the command.
  const description = bashDescription(item);
  return (
    <Frame id={item.id} kind={item.kind} timestamp={item.timestamp} look="agent" label={toolName(item)}>
      <Foldable
        item={item}
        summary={<ClosedLineView line={line} />}
        openSummary={description === null ? undefined : <ClosedLineView line={{ ...line, detail: description.trim() }} whole />}
        error={line.error}
      >
        {() => <ToolBody item={item} />}
      </Foldable>
    </Frame>
  );
}
