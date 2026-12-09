/** WebFetch and WebSearch (Spec 2136, R5.5): the URL or query, and the result. */

import { ClippedPlain } from '../Foldable.js';
import { cutAt, Field, InputValue, stringField, ToolResultView, UrlValue, type ToolProps } from './shared.js';

export function WebTool({ item }: ToolProps) {
  const url = stringField(item.input, 'url');
  const query = stringField(item.input, 'query');
  const prompt = stringField(item.input, 'prompt');
  return (
    <>
      {url !== null && <UrlValue label="URL" url={url} cut={cutAt(item.cuts, ['url'])} />}
      {query !== null && <InputValue label="Query" value={query} cut={cutAt(item.cuts, ['query'])} />}
      {prompt !== null && <Field label="Asked of the page"><ClippedPlain text={prompt} cut={cutAt(item.cuts, ['prompt'])} /></Field>}
      <ToolResultView result={item.result} />
    </>
  );
}
