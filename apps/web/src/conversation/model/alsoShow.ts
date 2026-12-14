/**
 * View options' "Also show" (Issue #2258): the kinds of item drawn only when the person chooses, each its
 * own per-device choice, in the menu's order. Apart from the item model, so the per-device storage,
 * which the dashboard's main bundle loads, does not bring the model with it.
 */

export type ShowGroup = 'tools' | 'thinking' | 'messages' | 'compaction';

export const SHOW_GROUPS: readonly ShowGroup[] = ['tools', 'thinking', 'messages', 'compaction'];

export type AlsoShow = Readonly<Record<ShowGroup, boolean>>;

/** A first visit: all four hidden, so the list is what the person and the agent say to each other. */
export const SHOW_NONE: AlsoShow = { tools: false, thinking: false, messages: false, compaction: false };
