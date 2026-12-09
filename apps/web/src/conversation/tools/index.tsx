/** The renderer an opened tool call is drawn with (Spec 2136, R5.5), by its kind and the tool's name. */

import type { ComponentType } from 'react';
import type { ToolItem } from '../model/items.js';
import { BashTool } from './Bash.js';
import { EditTool } from './Edit.js';
import { ReadTool, SearchTool, WriteTool } from './Files.js';
import { GenericTool } from './Generic.js';
import { PlanTool, QuestionTool } from './Question.js';
import { SubagentTool } from './Subagent.js';
import { TodoTool } from './Todo.js';
import { WebTool } from './Web.js';
import type { ToolProps } from './shared.js';

const BY_NAME: Readonly<Record<string, ComponentType<ToolProps>>> = {
  Edit: EditTool,
  MultiEdit: EditTool,
  Write: WriteTool,
  Bash: BashTool,
  Read: ReadTool,
  Grep: SearchTool,
  Glob: SearchTool,
  TodoWrite: TodoTool,
  WebFetch: WebTool,
  WebSearch: WebTool,
};

/** The renderer for a call; the agent's own `afx send` is drawn as a message, not here. */
export function toolRenderer(item: ToolItem): ComponentType<ToolProps> {
  switch (item.kind) {
    case 'subagent':
      return SubagentTool;
    case 'question':
      return QuestionTool;
    case 'plan':
      return PlanTool;
    default:
      return Object.hasOwn(BY_NAME, item.name) ? BY_NAME[item.name] : GenericTool;
  }
}

export function ToolBody({ item }: ToolProps) {
  const Renderer = toolRenderer(item);
  return <Renderer item={item} />;
}
