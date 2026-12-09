/** What the per-tool renderers share (Spec 2136, R5.5): reading an input, a cut's mark, a result. */

import type { ReactNode } from 'react';
import type { ConversationInputCut, ConversationResultPart } from '@cluesmith/codev-types';
import type { ToolItem, ToolResult } from '../model/items.js';
import { ClippedText, CutMark } from '../Foldable.js';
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
export function Field({ label, children }: { label: string; children: ReactNode }) {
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

/** A short value from the input, on one line. */
export function InputValue({ label, value }: { label: string; value: string }) {
  return (
    <Field label={label}>
      <code className="cv-value">{value}</code>
    </Field>
  );
}

/** A URL: a link when its scheme is one a link may open (R5.4), else its text. */
export function UrlValue({ label, url }: { label: string; url: string }) {
  return (
    <Field label={label}>
      {isAllowedLink(url)
        ? <a className="cv-value" href={url} target="_blank" rel="noopener noreferrer">{url}</a>
        : <code className="cv-value">{url}</code>}
    </Field>
  );
}

function ResultPart({ part }: { part: ConversationResultPart }) {
  switch (part.type) {
    case 'text':
      return <ClippedText text={part.text} cut={part.cut ?? null} />;
    case 'image':
      return <p className="cv-note">An image: shown only in the terminal.</p>;
    case 'withheld':
      return <p className="cv-note">Hidden: it held text Tower does not pass. Shown only in the terminal.</p>;
    case 'unknown':
      return <p className="cv-note">Shown only in the terminal.</p>;
  }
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
