/** One row of the conversation, drawn by its kind (Spec 2136, R5.1). */

import { memo } from 'react';
import type { ConversationRow } from '../model/items.js';
import { TextView, ThoughtView, ToolView } from './Agent.js';
import { MessageView } from './Message.js';
import {
  CompactedView,
  HiddenMessagesView,
  InterruptedView,
  QueuedView,
  SessionDividerView,
  SlashView,
  TerminalOnlyView,
  TimeLineView,
} from './Other.js';
import { PromptView } from './Prompt.js';

function Row({ row }: { row: ConversationRow }) {
  switch (row.kind) {
    case 'prompt':
      return <PromptView item={row} />;
    case 'message':
      return <MessageView item={row} />;
    case 'text':
    case 'api-error':
      return <TextView item={row} />;
    case 'thought':
      return <ThoughtView item={row} />;
    case 'tool':
    case 'subagent':
    case 'question':
    case 'plan':
    case 'sent-message':
      return <ToolView item={row} />;
    case 'slash':
      return <SlashView item={row} />;
    case 'compacted':
      return <CompactedView item={row} />;
    case 'interrupted':
      return <InterruptedView item={row} />;
    case 'terminal-only':
      return <TerminalOnlyView item={row} />;
    case 'queued':
      return <QueuedView item={row} />;
    case 'time':
      return <TimeLineView row={row} />;
    case 'session':
      return <SessionDividerView row={row} />;
    case 'hidden-messages':
      return <HiddenMessagesView row={row} />;
  }
}

export const ConversationRowView = memo(Row);
