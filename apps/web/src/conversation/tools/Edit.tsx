/** Edit and MultiEdit (Spec 2136, R5.5): the file path and a diff of `old_string` → `new_string`. */

import { ClippedLines, ClippedText, Pre } from '../Foldable.js';
import { CutMark } from '../OpenTerminal.js';
import { diffLineText, lineDiff, type DiffLine } from '../render/diff.js';
import type { ToolItem } from '../model/items.js';
import { cutAt, Field, inputFields, InputValue, stringField, ToolResultView, type ToolProps } from './shared.js';

const LINE_CLASS: Record<DiffLine['op'], string> = { same: 'cv-diff-same', removed: 'cv-diff-removed', added: 'cv-diff-added' };

function Diff({ oldText, newText }: { oldText: string; newText: string }) {
  const diff = lineDiff(oldText, newText);
  if (diff.kind === 'whole') {
    return (
      <>
        <p className="cv-note">Too large to compare line by line; the old and new text whole:</p>
        <Field label="Old"><ClippedText text={diff.old} /></Field>
        <Field label="New"><ClippedText text={diff.new} /></Field>
      </>
    );
  }
  return (
    <ClippedLines
      lines={diff.lines}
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

/** One edit's diff with its cut marks: a cut string's diff is of the part that was sent. */
function EditDiff({ oldText, newText, oldCut, newCut }: { oldText: string; newText: string; oldCut: number | null; newCut: number | null }) {
  return (
    <>
      <Diff oldText={oldText} newText={newText} />
      {oldCut !== null && <><p className="cv-note">The old text:</p><CutMark bytes={oldCut} /></>}
      {newCut !== null && <><p className="cv-note">The new text:</p><CutMark bytes={newCut} /></>}
    </>
  );
}

/** A MultiEdit's edits, drawn one by one; null when the call is drawn as one edit (`old_string` → `new_string`). */
export function multiEdits(item: ToolItem): unknown[] | null {
  const edits = inputFields(item.input).edits;
  return item.name === 'MultiEdit' && Array.isArray(edits) ? edits : null;
}

export function EditTool({ item }: ToolProps) {
  const path = stringField(item.input, 'file_path') ?? '';
  const edits = multiEdits(item);
  return (
    <>
      <InputValue label="File" value={path} cut={cutAt(item.cuts, ['file_path'])} />
      {edits === null ? (
        <EditDiff
          oldText={stringField(item.input, 'old_string') ?? ''}
          newText={stringField(item.input, 'new_string') ?? ''}
          oldCut={cutAt(item.cuts, ['old_string'])}
          newCut={cutAt(item.cuts, ['new_string'])}
        />
      ) : (
        edits.map((edit, index) => (
          <Field key={index} label={`Edit ${index + 1} of ${edits.length}`}>
            <EditDiff
              oldText={stringField(edit, 'old_string') ?? ''}
              newText={stringField(edit, 'new_string') ?? ''}
              oldCut={cutAt(item.cuts, ['edits', index, 'old_string'])}
              newCut={cutAt(item.cuts, ['edits', index, 'new_string'])}
            />
          </Field>
        ))
      )}
      <ToolResultView result={item.result} />
    </>
  );
}
