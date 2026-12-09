/**
 * A recorded AskUserQuestion or ExitPlanMode call (Spec 2136, R5.5, R5.14): the questions and the
 * answers given; the plan as markdown. Both are drawn open by default; their texts and the list of
 * options keep the size rule, and a cut its mark beside the value: a header, a question, an option's
 * label or description, the plan (R4.3).
 */

import { ClippedInline, ClippedLines, ClippedPlain } from '../Foldable.js';
import { ClippedMarkdown } from '../MarkdownText.js';
import { CutMark } from '../OpenTerminal.js';
import { cutAt, Field, inputFields, stringField, ToolResultView, wholeTextResult, type ToolProps } from './shared.js';

export function QuestionTool({ item }: ToolProps) {
  const questions = inputFields(item.input).questions;
  const list = Array.isArray(questions) ? questions : [];
  const answer = item.result === null ? null : wholeTextResult(item.result);
  return (
    <>
      {list.map((question, index) => {
        const fields = inputFields(question);
        const header = typeof fields.header === 'string' ? fields.header : null;
        const headerCut = cutAt(item.cuts, ['questions', index, 'header']);
        const options = Array.isArray(fields.options) ? fields.options : [];
        return (
          <Field key={index} label={header === null ? `Question ${index + 1}` : <ClippedInline text={header} />}>
            {/* A cut header's mark, first under it: the label's own style is not the mark's. */}
            {headerCut !== null && headerCut > 0 && <CutMark bytes={headerCut} />}
            <ClippedPlain
              text={typeof fields.question === 'string' ? fields.question : ''}
              cut={cutAt(item.cuts, ['questions', index, 'question'])}
            />
            {options.length > 0 && (
              <ClippedLines
                lines={options}
                render={shown => (
                  <ul className="cv-options">
                    {shown.map((option, optionIndex) => {
                      const description = stringField(option, 'description');
                      return (
                        <li key={optionIndex}>
                          <ClippedInline
                            text={stringField(option, 'label') ?? ''}
                            className="cv-option-label"
                            cut={cutAt(item.cuts, ['questions', index, 'options', optionIndex, 'label'])}
                          />
                          {description !== null && description !== '' && (
                            <ClippedPlain
                              text={description}
                              className="cv-option-description"
                              cut={cutAt(item.cuts, ['questions', index, 'options', optionIndex, 'description'])}
                            />
                          )}
                        </li>
                      );
                    })}
                  </ul>
                )}
              />
            )}
          </Field>
        );
      })}
      {item.result === null
        ? <p className="cv-note">Not answered yet.</p>
        : answer === null
          ? <ToolResultView result={item.result} label="Answer" />
          : <Field label="Answer"><ClippedPlain text={answer} /></Field>}
    </>
  );
}

export function PlanTool({ item }: ToolProps) {
  return (
    <>
      <ClippedMarkdown text={stringField(item.input, 'plan') ?? ''} cut={cutAt(item.cuts, ['plan'])} />
      <ToolResultView result={item.result} label="Outcome" />
    </>
  );
}
