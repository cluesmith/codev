/** Recorded text drawn as markdown (Spec 2136, R5.4), through `markdown.ts`'s rules. */

import { useMemo } from 'react';
import { ClippedLines, textLines } from './Foldable.js';
import { renderMarkdown } from './markdown.js';

export function Markdown({ text }: { text: string }) {
  const html = useMemo(() => renderMarkdown(text), [text]);
  // Safe: `renderMarkdown` interprets no raw HTML and its output passed DOMPurify's allowlist.
  return <div className="cv-md" dangerouslySetInnerHTML={{ __html: html }} />;
}

/** Markdown under the size rule (R5.5): its first 20 source lines, then "Show all". */
export function ClippedMarkdown({ text }: { text: string }) {
  return <ClippedLines lines={textLines(text)} render={shown => <Markdown text={shown.join('\n')} />} />;
}
