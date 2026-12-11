/**
 * The file tools (Spec 2136, R5.5):
 * - Write: the path and the content;
 * - Read: the path and line range, and the content;
 * - Grep and Glob: the pattern and path, and the result.
 */

import { cutAt, InputText, InputValue, numberField, stringField, ToolResultView, type ToolProps } from './shared.js';

export function WriteTool({ item }: ToolProps) {
  return (
    <>
      <InputValue label="File" value={stringField(item.input, 'file_path') ?? ''} cut={cutAt(item.cuts, ['file_path'])} />
      <InputText label="Content" text={stringField(item.input, 'content') ?? ''} cut={cutAt(item.cuts, ['content'])} />
      <ToolResultView result={item.result} />
    </>
  );
}

/** "Lines 10–49", "From line 10", "Lines 1–40", or "The whole file", from Read's `offset` and `limit`. */
export function readRange(offset: number | null, limit: number | null): string {
  if (offset === null && limit === null) return 'The whole file';
  const first = offset ?? 1;
  if (limit === null) return `From line ${first}`;
  return `Lines ${first}–${first + limit - 1}`;
}

export function ReadTool({ item }: ToolProps) {
  const pages = stringField(item.input, 'pages');
  return (
    <>
      <InputValue label="File" value={stringField(item.input, 'file_path') ?? ''} cut={cutAt(item.cuts, ['file_path'])} />
      <InputValue
        label="Range"
        value={pages !== null ? `Pages ${pages}` : readRange(numberField(item.input, 'offset'), numberField(item.input, 'limit'))}
      />
      <ToolResultView result={item.result} label="Content" />
    </>
  );
}

export function SearchTool({ item }: ToolProps) {
  const glob = item.name === 'Grep' ? stringField(item.input, 'glob') : null;
  return (
    <>
      <InputValue label="Pattern" value={stringField(item.input, 'pattern') ?? ''} cut={cutAt(item.cuts, ['pattern'])} />
      <InputValue label="In" value={stringField(item.input, 'path') ?? 'the working directory'} cut={cutAt(item.cuts, ['path'])} />
      {glob !== null && <InputValue label="Files" value={glob} cut={cutAt(item.cuts, ['glob'])} />}
      <ToolResultView result={item.result} />
    </>
  );
}
