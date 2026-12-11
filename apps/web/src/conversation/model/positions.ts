/**
 * The fold control's three positions (Spec 2136, R5.13), apart from the fold rules so the per-device
 * storage, which the dashboard's main bundle loads, does not bring the item model with it.
 */

export type FoldPosition = 'default' | 'expanded' | 'collapsed';

export const FOLD_POSITIONS: readonly FoldPosition[] = ['default', 'expanded', 'collapsed'];
