/**
 * A recorded AskUserQuestion or ExitPlanMode call (Spec 2136, R5.5, R5.14): the questions and the
 * answers given; the plan as markdown. Both are drawn open by default; their texts keep the size rule.
 */

import { ClippedPlain } from '../Foldable.js';
import { ClippedMarkdown } from '../MarkdownText.js';
import { resultText } from '../model/items.js';
import { Field, inputFields, stringField, ToolResultView, type ToolProps } from './shared.js';

export function QuestionTool({ item }: ToolProps) {
  const questions = inputFields(item.input).questions;
  const list = Array.isArray(questions) ? questions : [];
  return (
    <>
      {list.map((question, index) => {
        const fields = inputFields(question);
        const header = typeof fields.header === 'string' ? fields.header : null;
        const options = Array.isArray(fields.options) ? fields.options : [];
        return (
          <Field key={index} label={header ?? `Question ${index + 1}`}>
            <ClippedPlain text={typeof fields.question === 'string' ? fields.question : ''} />
            {options.length > 0 && (
              <ul className="cv-options">
                {options.map((option, optionIndex) => {
                  const label = stringField(option, 'label') ?? '';
                  const description = stringField(option, 'description');
                  return (
                    <li key={optionIndex}>
                      <span className="cv-option-label">{label}</span>
                      {description !== null && description !== '' && <span className="cv-option-description"> — {description}</span>}
                    </li>
                  );
                })}
              </ul>
            )}
          </Field>
        );
      })}
      {item.result === null
        ? <p className="cv-note">Not answered yet.</p>
        : item.result.isError
          ? <ToolResultView result={item.result} label="Answer" />
          : <Field label="Answer"><ClippedPlain text={resultText(item.result)} /></Field>}
    </>
  );
}

export function PlanTool({ item }: ToolProps) {
  return (
    <>
      <ClippedMarkdown text={stringField(item.input, 'plan') ?? ''} />
      <ToolResultView result={item.result} label="Outcome" />
    </>
  );
}
