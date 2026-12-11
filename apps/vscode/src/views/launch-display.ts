/**
 * Spec 2178 (R7): what an agent was started on, as the sidebar shows it on every builder and
 * architect row: the profile's name in the row's description when it is out of the ordinary
 * (Issue #2226: not `default`, nor `unrecorded`), and the profile with its harness in its tooltip.
 * The dashboard marks every recorded agent, `default` included, with its program's icon (Issue
 * #2229); a tree row's description holds text only, and its icon is the row's state, so here the
 * tag stays the profile's name, and only where it is out of the ordinary (the sdk's `launchWord`).
 * Kept free of any `vscode` import so it is unit-tested under vitest.
 *
 * The words come from the sdk's `launchLabel`, which the web dashboard and `afx status` also use.
 * An agent served by a Tower that predates the fields shows nothing new.
 */

import type { AgentLaunchFields } from '@cluesmith/codev-types';
import { launchLabel, launchWord } from '@cluesmith/codev-sdk/builder-helpers';

/**
 * A row's description with the agent's profile name first: `codex`, `codex · 2 held`, or the
 * description alone when the profile is the ordinary one or Tower serves no launch fields.
 * Undefined when there is neither.
 */
export function withLaunchDescription(agent: AgentLaunchFields, description?: string): string | undefined {
  const parts = [launchWord(launchLabel(agent)), description].filter((part): part is string => !!part);
  return parts.length > 0 ? parts.join(' · ') : undefined;
}

/** A row's tooltip with a `Profile: <profile> · <harness>` line after it; the tooltip alone when Tower serves no launch fields. */
export function withLaunchTooltip(agent: AgentLaunchFields, tooltip: string): string {
  const label = launchLabel(agent);
  if (label === null) { return tooltip; }
  return `${tooltip}\nProfile: ${label.full}`;
}
