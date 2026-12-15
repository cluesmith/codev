/**
 * Bash (Spec 2136, R5.5): the command, the output, an error result marked. A description is the call's
 * heading, "Bash: <description>" (Issue #2335), not a field of its own: the body starts with the
 * command, after the mark of a description Tower cut, so the mark sits under the heading it belongs to.
 */

import { CutMark } from '../OpenTerminal.js';
import { cutAt, InputText, stringField, ToolResultView, type ToolProps } from './shared.js';

export function BashTool({ item }: ToolProps) {
  const descriptionCut = cutAt(item.cuts, ['description']);
  return (
    <>
      {descriptionCut !== null && descriptionCut > 0 && <CutMark bytes={descriptionCut} />}
      <InputText label="Command" text={stringField(item.input, 'command') ?? ''} cut={cutAt(item.cuts, ['command'])} />
      <ToolResultView result={item.result} label="Output" />
    </>
  );
}
