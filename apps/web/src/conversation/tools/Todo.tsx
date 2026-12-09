/**
 * TodoWrite (Spec 2136, R5.5): the list with its states, then the result. The list keeps the size
 * rule (each item a line), as does each item's text, and a cut text or state its mark beside it (R4.3).
 */

import { ClippedInline, ClippedLines, ClippedPlain } from '../Foldable.js';
import { CutMark } from '../OpenTerminal.js';
import { cutAt, inputFields, ToolResultView, type ToolProps } from './shared.js';

const STATES: Record<string, { mark: string; word: string }> = {
  pending: { mark: '○', word: 'to do' },
  in_progress: { mark: '◐', word: 'in progress' },
  completed: { mark: '●', word: 'done' },
};

export function TodoTool({ item }: ToolProps) {
  const todos = inputFields(item.input).todos;
  if (!Array.isArray(todos)) return <ToolResultView result={item.result} />;
  return (
    <>
      <ClippedLines
        lines={todos}
        render={shown => (
          <ul className="cv-todos">
            {shown.map((todo, index) => {
              const fields = inputFields(todo);
              const content = typeof fields.content === 'string' ? fields.content : '';
              const status = typeof fields.status === 'string' ? fields.status : '';
              const state = STATES[status] ?? { mark: '?', word: status === '' ? 'no state' : status };
              const stateCut = cutAt(item.cuts, ['todos', index, 'status']);
              return (
                <li key={index} className={`cv-todo cv-todo-${status === '' ? 'unknown' : status.replace(/[^\w-]/g, '')}`}>
                  <span className="cv-todo-mark" aria-hidden="true">{state.mark}</span>
                  <div className="cv-todo-text">
                    <ClippedPlain text={content} cut={cutAt(item.cuts, ['todos', index, 'content'])} />
                  </div>
                  {/* A div, as a cut state's mark (a block) sits in it beside the word. */}
                  <div className="cv-todo-state">
                    (<ClippedInline text={state.word} />)
                    {stateCut !== null && stateCut > 0 && <CutMark bytes={stateCut} />}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      />
      <ToolResultView result={item.result} />
    </>
  );
}
