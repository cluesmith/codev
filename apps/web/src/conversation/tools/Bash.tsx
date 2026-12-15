/** Bash (Spec 2136, R5.5): the command, the description when given, the output, an error result marked. */

import { Explain } from '../explain/Explain.js';
import { ClippedPlain } from '../Foldable.js';
import { cutAt, Field, InputText, stringField, ToolResultView, type ToolProps } from './shared.js';

export function BashTool({ item }: ToolProps) {
  const description = stringField(item.input, 'description');
  return (
    <>
      {description !== null && description !== '' && <Field label="Description"><ClippedPlain text={description} cut={cutAt(item.cuts, ['description'])} /></Field>}
      <InputText label="Command" text={stringField(item.input, 'command') ?? ''} cut={cutAt(item.cuts, ['command'])} />
      <Explain item={item} />
      <ToolResultView result={item.result} label="Output" />
    </>
  );
}
