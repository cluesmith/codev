/**
 * A sub-agent (Task or Agent; Spec 2136, R5.10, step 1): its description, "Running" until it has a
 * result, then its result. Its own steps are step 3's (#2142): the card says they are not shown.
 */

import { ClippedMarkdown } from '../MarkdownText.js';
import { TerminalNote } from '../OpenTerminal.js';
import { resultText } from '../model/items.js';
import { cutAt, Field, InputText, stringField, ToolResultView, type ToolProps } from './shared.js';

export function SubagentTool({ item }: ToolProps) {
  const type = stringField(item.input, 'subagent_type');
  const result = item.result;
  return (
    <>
      {type !== null && type !== '' && <Field label="Agent"><code className="cv-value">{type}</code></Field>}
      <InputText label="Asked" text={stringField(item.input, 'prompt') ?? ''} cut={cutAt(item.cuts, ['prompt'])} />
      {result === null ? (
        <p className="cv-note">Running.</p>
      ) : result.isError || result.content.some(part => part.type !== 'text' || part.cut !== undefined) ? (
        // Anything but whole text (an error, a cut, an image) keeps the plain result with its marks.
        <ToolResultView result={result} />
      ) : (
        <Field label="Result">
          <ClippedMarkdown text={resultText(result)} />
        </Field>
      )}
      <TerminalNote text="Its own steps are shown only in the terminal." />
    </>
  );
}
