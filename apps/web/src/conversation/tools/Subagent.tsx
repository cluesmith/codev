/**
 * A sub-agent (Task or Agent; Spec 2136, R5.10, step 1): its description (whole, opened), "Running" until it has a
 * result, then its result. Its own steps are step 3's (#2142): the card says they are not shown.
 */

import { ClippedMarkdown } from '../MarkdownText.js';
import { TerminalNote } from '../OpenTerminal.js';
import { ClippedPlain } from '../Foldable.js';
import { cutAt, Field, InputText, InputValue, stringField, ToolResultView, wholeTextResult, type ToolProps } from './shared.js';

export function SubagentTool({ item }: ToolProps) {
  const type = stringField(item.input, 'subagent_type');
  const description = stringField(item.input, 'description');
  const result = item.result;
  const whole = result === null ? null : wholeTextResult(result);
  return (
    <>
      {description !== null && description !== '' && (
        <Field label="Description"><ClippedPlain text={description} cut={cutAt(item.cuts, ['description'])} /></Field>
      )}
      {type !== null && type !== '' && <InputValue label="Agent" value={type} cut={cutAt(item.cuts, ['subagent_type'])} />}
      <InputText label="Asked" text={stringField(item.input, 'prompt') ?? ''} cut={cutAt(item.cuts, ['prompt'])} />
      {result === null ? (
        <p className="cv-note">Running.</p>
      ) : whole === null ? (
        <ToolResultView result={result} />
      ) : (
        <Field label="Result">
          <ClippedMarkdown text={whole} />
        </Field>
      )}
      <TerminalNote text="Its own steps are shown only in the terminal." />
    </>
  );
}
