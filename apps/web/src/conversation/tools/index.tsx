/**
 * The renderer an opened tool call is drawn with (Spec 2136, R5.5), by its kind and the tool's name.
 *
 * Every cut Tower made in a call's input is marked (R4.3): beside its value by the renderer, at
 * the paths the renderer declares it draws for this call (`marked`); any other cut (a field the
 * renderer does not draw) is listed by its path after the renderer's own body. Each cut is marked
 * exactly once.
 */

import type { ComponentType } from 'react';
import type { ToolItem } from '../model/items.js';
import { BashTool } from './Bash.js';
import { CodexCommandTool, CodexFileChangeTool, CodexGenericTool, CodexPatchTool, CodexPlanTool } from './Codex.js';
import { EditTool, multiEdits } from './Edit.js';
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
  /** The input paths at which the renderer, drawing this call, marks a cut beside the value; `all` for every path. */
  marked(item: ToolItem): readonly PathPattern[] | 'all';
}

function matches(pattern: PathPattern, path: InputPath): boolean {
  return pattern.length === path.length
    && pattern.every((key, i) => (key === EACH ? typeof path[i] === 'number' : key === path[i]));
}

/** A renderer that marks the same paths whatever the call. */
function view(Renderer: ComponentType<ToolProps>, ...patterns: PathPattern[]): ToolView {
  return { Renderer, marked: () => patterns };
}

/** Edit and MultiEdit: the file, then one edit or each of a MultiEdit's (as `EditTool` draws them). */
const EDIT: ToolView = {
  Renderer: EditTool,
  marked: item => multiEdits(item) === null
    ? [['file_path'], ['old_string'], ['new_string']]
    : [['file_path'], ['edits', EACH, 'old_string'], ['edits', EACH, 'new_string']],
};
const WEB = view(WebTool, ['url'], ['query'], ['prompt']);

const BY_NAME: Readonly<Record<string, ToolView>> = {
  Edit: EDIT,
  MultiEdit: EDIT,
  Write: view(WriteTool, ['file_path'], ['content']),
  Bash: view(BashTool, ['command'], ['description']),
  Read: view(ReadTool, ['file_path']),
  // `SearchTool` draws a glob for Grep only.
  Grep: view(SearchTool, ['pattern'], ['path'], ['glob']),
  Glob: view(SearchTool, ['pattern'], ['path']),
  TodoWrite: view(TodoTool, ['todos', EACH, 'content'], ['todos', EACH, 'status']),
  WebFetch: WEB,
  WebSearch: WEB,
  // Spec 2410: Codex's steps, by the names Tower gives them (`model/codexTools.ts`).
  'codex.command': view(CodexCommandTool, ['command']),
  'codex.file-change': view(CodexFileChangeTool, ['changes', EACH, 'path'], ['changes', EACH, 'diff']),
  'codex.patch': view(CodexPatchTool, ['patch']),
  'codex.plan': view(CodexPlanTool, ['text'], ['explanation'], ['steps', EACH, 'step']),
  'codex.web-search': WEB,
  // Shown whole, as the generic card shows a tool's input, so every cut is listed there.
  'codex.mcp': { Renderer: CodexGenericTool, marked: () => 'all' },
  'codex.tool': { Renderer: CodexGenericTool, marked: () => 'all' },
};

const SUBAGENT = view(SubagentTool, ['prompt'], ['description'], ['subagent_type']);
const QUESTION = view(
  QuestionTool,
  ['questions', EACH, 'header'],
  ['questions', EACH, 'question'],
  ['questions', EACH, 'options', EACH, 'label'],
  ['questions', EACH, 'options', EACH, 'description'],
);
const PLAN = view(PlanTool, ['plan']);
/** The generic renderer lists every cut of the input it shows whole. */
const GENERIC: ToolView = { Renderer: GenericTool, marked: () => 'all' };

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
  const { Renderer, marked } = toolView(item);
  const patterns = marked(item);
  const unmarked = patterns === 'all' ? [] : item.cuts.filter(cut => !patterns.some(pattern => matches(pattern, cut.path)));
  return (
    <>
      <Renderer item={item} />
      <InputCuts cuts={unmarked} />
    </>
  );
}
