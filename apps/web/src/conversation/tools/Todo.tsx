/** TodoWrite (Spec 2136, R5.5): the list with its states. */

import { inputFields, ToolResultView, type ToolProps } from './shared.js';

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
      <ul className="cv-todos">
        {todos.map((todo, index) => {
          const fields = inputFields(todo);
          const content = typeof fields.content === 'string' ? fields.content : '';
          const status = typeof fields.status === 'string' ? fields.status : '';
          const state = STATES[status] ?? { mark: '?', word: status === '' ? 'no state' : status };
          return (
            <li key={index} className={`cv-todo cv-todo-${status === '' ? 'unknown' : status.replace(/[^\w-]/g, '')}`}>
              <span className="cv-todo-mark" aria-hidden="true">{state.mark}</span>
              <span className="cv-todo-text">{content}</span>
              <span className="cv-todo-state">({state.word})</span>
            </li>
          );
        })}
      </ul>
      {item.result?.isError === true && <ToolResultView result={item.result} />}
    </>
  );
}
