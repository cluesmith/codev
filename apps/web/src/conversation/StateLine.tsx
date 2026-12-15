/**
 * The state line (Spec 2136, R7.1), where step 2's box will be: what the agent is doing, from the
 * state Tower serves (Spec 1595).
 *
 * - Working: the turn's teamwork word and the turn's elapsed time, "Coordinating · 12 s", the visible
 *   sign the agent is on it. The word is chosen from the agent's id and the turn's start, so it is the
 *   same on every page and for the whole turn; the accessible name stays plain, "Working, 12 seconds".
 * - Needs input: "Needs you: permission for Bash", "Needs you: a question", or "Needs you".
 * - Idle: "Idle", with "background task running" beside it when the agent left one running at its turn's
 *   end (Issue #2336). Before the agent has reported (after a Tower restart): "State not known yet".
 *
 * Its clock ticks every second without being announced: the line is not a live region.
 */

import type { ConversationStateEvent } from '@cluesmith/codev-types';
import { BACKGROUND_WORK_WORDS } from '@cluesmith/codev-sdk/builder-helpers';
import { teamworkWord } from './model/teamwork.js';
import { elapsedShort, elapsedSpoken } from './time.js';
import { useNow } from './useNow.js';

export interface StateLineText {
  kind: 'working' | 'needs-input' | 'idle' | 'unknown';
  text: string;
  /** The accessible name: plain words, never the teamwork word. */
  name: string;
}

/** "permission for Bash", "a question", or nothing. */
function needsWhat(needs: ConversationStateEvent['needsInput']): string {
  if (needs?.kind === 'permission') return needs.tool === undefined ? 'a permission' : `permission for ${needs.tool}`;
  if (needs?.kind === 'question') return 'a question';
  return '';
}

/** What the line says for a state, at `now` (epoch ms). */
export function stateLineText(state: ConversationStateEvent | null, agentId: string | null, now: number): StateLineText {
  switch (state?.activity ?? null) {
    case 'working': {
      // When the turn began chooses the word and starts the clock (issue #2340: kept when a typed line
      // goes in, as the live card keeps it); an older Tower sends the turn's latest start, or only when
      // working began.
      const start = state?.turnBegan ?? state?.turnStart ?? state?.since ?? null;
      if (start === null) return { kind: 'working', text: 'Working', name: 'Working' };
      const elapsed = now - start;
      return {
        kind: 'working',
        text: `${teamworkWord(agentId ?? '', start)} · ${elapsedShort(elapsed)}`,
        name: `Working, ${elapsedSpoken(elapsed)}`,
      };
    }
    case 'needs-input': {
      const what = needsWhat(state?.needsInput ?? null);
      const text = what === '' ? 'Needs you' : `Needs you: ${what}`;
      return { kind: 'needs-input', text, name: text };
    }
    case 'idle': {
      if (!state?.backgroundWork) return { kind: 'idle', text: 'Idle', name: 'Idle' };
      return { kind: 'idle', text: `Idle · ${BACKGROUND_WORK_WORDS}`, name: `Idle, ${BACKGROUND_WORK_WORDS}` };
    }
    default:
      return { kind: 'unknown', text: 'State not known yet', name: 'State not known yet' };
  }
}

export function StateLine({ state, agentId }: { state: ConversationStateEvent | null; agentId: string | null }) {
  const now = useNow(state?.activity === 'working');
  const line = stateLineText(state, agentId, now);
  return (
    <div className={`cv-state-line cv-state-${line.kind}`} role="group" aria-label={line.name} data-state={line.kind}>
      <span aria-hidden="true">{line.text}</span>
    </div>
  );
}
