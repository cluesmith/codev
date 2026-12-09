/**
 * The renderer an opened tool call is drawn with (Spec 2136, R5.5), by its kind and the tool's name.
 *
 * Every cut Tower made in a call's input is marked (R4.3): beside its value by the renderer, at
 * the paths the renderer declares in `marks`; any other cut (a field the renderer does not draw)
 * is listed by its path after the renderer's own body. Each cut is marked exactly once.
 */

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
import { InputCuts, type ToolProps } from './shared.js';

type InputPath = readonly (string | number)[];

/** In a path pattern: any index of an array. */
const EACH = Symbol('each index');
type PathPattern = readonly (string | typeof EACH)[];

interface ToolView {
  Renderer: ComponentType<ToolProps>;
  /** Whether the renderer marks a cut at this input path beside the value it draws. */
  marks(path: InputPath): boolean;
}

function matches(pattern: PathPattern, path: InputPath): boolean {
  return pattern.length === path.length
    && pattern.every((key, i) => (key === EACH ? typeof path[i] === 'number' : key === path[i]));
}

function view(Renderer: ComponentType<ToolProps>, ...patterns: PathPattern[]): ToolView {
  return { Renderer, marks: path => patterns.some(pattern => matches(pattern, path)) };
}

const EDIT = view(EditTool, ['file_path'], ['old_string'], ['new_string'], ['edits', EACH, 'old_string'], ['edits', EACH, 'new_string']);
const SEARCH = view(SearchTool, ['pattern'], ['path'], ['glob']);
const WEB = view(WebTool, ['url'], ['query'], ['prompt']);

const BY_NAME: Readonly<Record<string, ToolView>> = {
  Edit: EDIT,
  MultiEdit: EDIT,
  Write: view(WriteTool, ['file_path'], ['content']),
  Bash: view(BashTool, ['command'], ['description']),
  Read: view(ReadTool, ['file_path']),
  Grep: SEARCH,
  Glob: SEARCH,
  TodoWrite: view(TodoTool, ['todos', EACH, 'content']),
  WebFetch: WEB,
  WebSearch: WEB,
};

const SUBAGENT = view(SubagentTool, ['prompt']);
const QUESTION = view(QuestionTool, ['questions', EACH, 'question'], ['questions', EACH, 'options', EACH, 'description']);
const PLAN = view(PlanTool, ['plan']);
/** The generic renderer lists every cut of the input it shows whole. */
const GENERIC: ToolView = { Renderer: GenericTool, marks: () => true };

/** The view for a call; the agent's own `afx send` is drawn as a message, not here. */
function toolView(item: ToolItem): ToolView {
  switch (item.kind) {
    case 'subagent':
      return SUBAGENT;
    case 'question':
      return QUESTION;
    case 'plan':
      return PLAN;
    default:
      return Object.hasOwn(BY_NAME, item.name) ? BY_NAME[item.name] : GENERIC;
  }
}

export function ToolBody({ item }: ToolProps) {
  const { Renderer, marks } = toolView(item);
  const unmarked = item.cuts.filter(cut => !marks(cut.path));
  return (
    <>
      <Renderer item={item} />
      <InputCuts cuts={unmarked} />
    </>
  );
}
