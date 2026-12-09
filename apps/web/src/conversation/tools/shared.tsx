/** What the per-tool renderers share (Spec 2136, R5.5): reading an input, a cut's mark, a result. */

import type { ReactNode } from 'react';
import type { ConversationInputCut, ConversationResultPart } from '@cluesmith/codev-types';
import { resultText, type ToolItem, type ToolResult } from '../model/items.js';
import { ClippedLines, ClippedText, textLines } from '../Foldable.js';
import { CutMark, IMAGE_TEXT, TERMINAL_ONLY_TEXT, TerminalNote, WITHHELD_TEXT } from '../OpenTerminal.js';
import { isAllowedLink } from '../markdown.js';

export interface ToolProps {
  item: ToolItem;
}

/** A tool call's input as fields; an input that is not an object has none. */
export function inputFields(input: unknown): Record<string, unknown> {
  return typeof input === 'object' && input !== null && !Array.isArray(input) ? input as Record<string, unknown> : {};
}

export function stringField(input: unknown, key: string): string | null {
  const value = inputFields(input)[key];
  return typeof value === 'string' ? value : null;
}

export function numberField(input: unknown, key: string): number | null {
  const value = inputFields(input)[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/** The bytes Tower cut from the input string at `path` (R4.3), or null when it was sent whole. */
export function cutAt(cuts: readonly ConversationInputCut[], path: readonly (string | number)[]): number | null {
  const found = cuts.find(cut => cut.path.length === path.length && cut.path.every((key, i) => key === path[i]));
  return found === undefined ? null : found.cut;
}

/** A labelled part of an opened call. */
export function Field({ label, children }: { label: ReactNode; children: ReactNode }) {
  return (
    <div className="cv-field">
      <div className="cv-field-label">{label}</div>
      {children}
    </div>
  );
}

/** A string from the input, preformatted, with the size rule and its cut mark. */
export function InputText({ label, text, cut }: { label: string; text: string; cut: number | null }) {
  return (
    <Field label={label}>
      <ClippedText text={text} cut={cut} />
    </Field>
  );
}

/** A value from the input, usually one line; a longer one keeps the size rule, and a cut its mark. */
export function InputValue({ label, value, cut = null }: { label: string; value: string; cut?: number | null }) {
  return (
    <Field label={label}>
      <ClippedLines lines={textLines(value)} render={shown => <code className="cv-value">{shown.join('\n')}</code>} />
      {cut !== null && <CutMark bytes={cut} />}
    </Field>
  );
}

/**
 * A URL: a link when its scheme is one a link may open (R5.4) and it is whole and one line; else its
 * text, with the size rule and a cut's mark.
 */
export function UrlValue({ label, url, cut = null }: { label: string; url: string; cut?: number | null }) {
  if (isAllowedLink(url) && cut === null && !url.includes('\n')) {
    return (
      <Field label={label}>
        <a className="cv-value" href={url} target="_blank" rel="noopener noreferrer">{url}</a>
      </Field>
    );
  }
  return <InputValue label={label} value={url} cut={cut} />;
}

function ResultPart({ part }: { part: ConversationResultPart }) {
  switch (part.type) {
    case 'text':
      return <ClippedText text={part.text} cut={part.cut ?? null} />;
    case 'image':
      return <TerminalNote text={IMAGE_TEXT} />;
    case 'withheld':
      return <TerminalNote text={WITHHELD_TEXT} />;
    case 'unknown':
      return <TerminalNote text={TERMINAL_ONLY_TEXT} />;
  }
}

/**
 * A result's text when it is whole text and no error, so a renderer may draw it its own way (plain,
 * markdown); null for anything else (an error, a cut, an image, a withheld or unknown part, nothing), which
 * `ToolResultView` draws with its parts and marks.
 */
export function wholeTextResult(result: ToolResult): string | null {
  if (result.isError || result.content.some(part => part.type !== 'text' || part.cut !== undefined)) return null;
  const text = resultText(result);
  // An empty result is `ToolResultView`'s "No output.", not an empty field.
  return text === '' ? null : text;
}

/** A call's result, its parts in order; an error result is labelled so (R5.5). */
export function ToolResultView({ result, label = 'Result' }: { result: ToolResult | null; label?: string }) {
  if (result === null) return <p className="cv-note">No result yet.</p>;
  return (
    <Field label={result.isError ? `${label}: error` : label}>
      <div className={result.isError ? 'cv-result cv-result-error' : 'cv-result'}>
        {result.content.length === 0
          ? <p className="cv-note">No output.</p>
          : result.content.map((part, index) => <ResultPart key={index} part={part} />)}
      </div>
    </Field>
  );
}

/** Every cut in an input, for a renderer that shows the input whole (R4.3). */
export function InputCuts({ cuts }: { cuts: readonly ConversationInputCut[] }) {
  if (cuts.length === 0) return null;
  return (
    <>
      {cuts.map(cut => (
        <div key={cut.path.join('.')} className="cv-cut-field">
          <code className="cv-value">{['input', ...cut.path].join('.')}</code>
          <CutMark bytes={cut.cut} />
        </div>
      ))}
    </>
  );
}
