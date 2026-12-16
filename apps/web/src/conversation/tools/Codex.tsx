/**
 * Codex's tool steps (Spec 2410, R7.2), by the names Tower gives them (`model/codexTools.ts`): a command
 * as the command card draws one, with its exit code when not zero; a file change as one diff per file; a
 * patch as its text, monospaced; a plan as text; an MCP call and any other tool as the generic card draws
 * a tool. A web search is the web card (`Web.tsx`).
 */

import { ClippedLines, ClippedText, Pre } from '../Foldable.js';
import { CutMark } from '../OpenTerminal.js';
import { codexFileChanges, type CodexFileChange } from '../model/codexTools.js';
import { diffLineText, unifiedDiffLines, type DiffLine } from '../render/diff.js';
import { cutAt, Field, inputFields, InputCuts, InputText, InputValue, numberField, stringField, ToolResultView, type ToolProps } from './shared.js';

export function CodexCommandTool({ item }: ToolProps) {
  const exitCode = numberField(item.input, 'exit_code');
  return (
    <>
      <InputText label="Command" text={stringField(item.input, 'command') ?? ''} cut={cutAt(item.cuts, ['command'])} />
      {exitCode !== null && exitCode !== 0 && <InputValue label="Exit code" value={String(exitCode)} />}
      <ToolResultView result={item.result} label="Output" />
    </>
  );
}

const LINE_CLASS: Record<DiffLine['op'], string> = { same: 'cv-diff-same', removed: 'cv-diff-removed', added: 'cv-diff-added' };
const KIND_WORD: Record<CodexFileChange['kind'], string> = { add: 'Added', delete: 'Deleted', update: 'Changed' };

function UnifiedDiff({ text }: { text: string }) {
  return (
    <ClippedLines
      lines={unifiedDiffLines(text)}
      render={shown => (
        <Pre className="cv-diff">
          {shown.map((line, index) => (
            <span key={index} className={LINE_CLASS[line.op]}>{diffLineText(line)}{'\n'}</span>
          ))}
        </Pre>
      )}
    />
  );
}

export function CodexFileChangeTool({ item }: ToolProps) {
  const changes = codexFileChanges(item.input);
  // Index in the input's `changes`, for each file's cut marks.
  const all = inputFields(item.input).changes;
  const indexOf = (change: CodexFileChange) => (Array.isArray(all) ? all.findIndex(each => inputFields(each).path === change.path) : -1);
  return (
    <>
      {changes.length === 0 && <p className="cv-note">No files named.</p>}
      {changes.map((change, position) => {
        const index = indexOf(change);
        const pathCut = cutAt(item.cuts, ['changes', index, 'path']);
        const diffCut = cutAt(item.cuts, ['changes', index, 'diff']);
        return (
          <Field key={position} label={`${KIND_WORD[change.kind]}: ${change.path}`}>
            {pathCut !== null && <CutMark bytes={pathCut} />}
            {change.diff !== null && <UnifiedDiff text={change.diff} />}
            {diffCut !== null && <CutMark bytes={diffCut} />}
          </Field>
        );
      })}
      <ToolResultView result={item.result} />
    </>
  );
}

export function CodexPatchTool({ item }: ToolProps) {
  return (
    <>
      <InputText label="Patch" text={stringField(item.input, 'patch') ?? ''} cut={cutAt(item.cuts, ['patch'])} />
      <ToolResultView result={item.result} />
    </>
  );
}

export function CodexPlanTool({ item }: ToolProps) {
  const text = stringField(item.input, 'text');
  const explanation = stringField(item.input, 'explanation');
  const steps = inputFields(item.input).steps;
  return (
    <>
      {text !== null && <InputText label="Plan" text={text} cut={cutAt(item.cuts, ['text'])} />}
      {explanation !== null && <InputText label="Why" text={explanation} cut={cutAt(item.cuts, ['explanation'])} />}
      {Array.isArray(steps) && steps.length > 0 && (
        <Field label="Steps">
          <ol className="cv-plan-steps">
            {steps.map((step, index) => {
              const said = stringField(step, 'step') ?? '';
              const status = stringField(step, 'status');
              const cut = cutAt(item.cuts, ['steps', index, 'step']);
              return (
                <li key={index}>
                  {status !== null && <span className="cv-plan-status">{status.replaceAll('_', ' ')}: </span>}
                  {said}
                  {cut !== null && <CutMark bytes={cut} />}
                </li>
              );
            })}
          </ol>
        </Field>
      )}
      {item.result !== null && <ToolResultView result={item.result} />}
    </>
  );
}

/** The input as indented JSON, or its text when it is text. */
function shown(value: unknown): string {
  return typeof value === 'string' ? value : JSON.stringify(value, null, 2) ?? String(value);
}

/** An MCP call or any other tool, as the generic card draws a tool: what it is, its input whole, its result. */
export function CodexGenericTool({ item }: ToolProps) {
  const given = inputFields(item.input);
  const mcp = item.name === 'codex.mcp';
  const tool = mcp
    ? [stringField(given, 'server'), stringField(given, 'tool')].filter(part => part !== null).join('.')
    : stringField(given, 'name') ?? '';
  const status = mcp ? stringField(given, 'status') : null;
  const input = mcp ? given.arguments : 'arguments' in given ? given.arguments : given.input;
  return (
    <>
      <InputValue label={mcp ? 'MCP tool' : 'Tool'} value={tool} />
      {status !== null && status !== 'completed' && <InputValue label="Status" value={status} />}
      {input === undefined ? <InputCuts cuts={item.cuts} /> : (
        <Field label="Input">
          <ClippedText text={shown(input)} />
          <InputCuts cuts={item.cuts} />
        </Field>
      )}
      <ToolResultView result={item.result} />
    </>
  );
}
