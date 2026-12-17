/**
 * Issue #2401: the terminal's code (`AgentPane`, and xterm with it) is loaded when a stuck session is first
 * opened on the Attention tab, never with the list: a host that embeds these views fetches it only then.
 * Nothing the list reaches imports `AgentPane` but through here.
 *
 * Not `React.lazy`, which keeps its first failure for good: a failed load is forgotten, so the next Open
 * asks again. A browser may keep a failed import's result itself, and after a deploy the old file never
 * answers again, so what the page offers on a failure is to load itself again (`StuckSession`).
 */

import type * as AgentPaneModule from '../components/AgentPane.js';

export type AgentPaneComponent = typeof AgentPaneModule.AgentPane;

let loading: Promise<AgentPaneComponent> | null = null;
let loaded: AgentPaneComponent | null = null;

/** `AgentPane`, once loaded; null before. */
export function loadedAgentPane(): AgentPaneComponent | null {
  return loaded;
}

/** What a failed load offers: the page loaded again, which fetches the files it names now. */
export function reloadPage(): void {
  window.location.reload();
}

/** Load `AgentPane`: one request however many sessions ask while it loads, and another after a failure. */
export function loadAgentPane(): Promise<AgentPaneComponent> {
  loading ??= import('../components/AgentPane.js').then(
    (module) => {
      loaded = module.AgentPane;
      return loaded;
    },
    (err: unknown) => {
      loading = null;
      throw err;
    },
  );
  return loading;
}
