/** Any other tool (Spec 2136, R5.5): its name, its primary argument, and its input and result. */

import { Explain } from '../explain/Explain.js';
import { primaryArgument } from '../model/items.js';
import { ClippedText } from '../Foldable.js';
import { Field, InputCuts, InputValue, ToolResultView, type ToolProps } from './shared.js';

/** The input as indented JSON (it arrived as JSON, so it can always be written as JSON again). */
function inputJson(input: unknown): string {
  return JSON.stringify(input, null, 2) ?? String(input);
}

export function GenericTool({ item }: ToolProps) {
  const argument = primaryArgument(item.name, item.input);
  return (
    <>
      <InputValue label="Tool" value={item.name} />
      {argument !== '' && <InputValue label="Argument" value={argument} />}
      <Field label="Input">
        <ClippedText text={inputJson(item.input)} />
        <InputCuts cuts={item.cuts} />
      </Field>
      <Explain item={item} />
      <ToolResultView result={item.result} />
    </>
  );
}
