import type { ReactNode } from 'react';
import type { LaunchTag } from '@cluesmith/codev-sdk/builder-helpers';

/**
 * Issue #2229: generic shapes drawn for this tag, none of them a vendor's artwork. Claude Code is a
 * terminal prompt; Codex an open book (a codex is one); Gemini the twins' sign; any other program a
 * plain hexagon; a record that could not be read a warning sign.
 */
const SHAPES: Record<LaunchTag['icon'], ReactNode> = {
  'claude-code': (
    <>
      <path d="M3 4l4 4-4 4" />
      <path d="M8.5 12.5H13" />
    </>
  ),
  codex: (
    <>
      <path d="M8 4.5C6.5 3.4 4.3 3 2 3.4v9c2.3-.4 4.5 0 6 1.1 1.5-1.1 3.7-1.5 6-1.1v-9C11.7 3 9.5 3.4 8 4.5z" />
      <path d="M8 4.5v9" />
    </>
  ),
  gemini: (
    <>
      <path d="M2.5 2.8c3.5 1.4 7.5 1.4 11 0" />
      <path d="M2.5 13.2c3.5-1.4 7.5-1.4 11 0" />
      <path d="M5.5 3.9v8.2" />
      <path d="M10.5 3.9v8.2" />
    </>
  ),
  other: <path d="M8 1.8l5.4 3.1v6.2L8 14.2l-5.4-3.1V4.9z" />,
  unreadable: (
    <>
      <path d="M8 2.2l6.2 11H1.8z" />
      <path d="M8 6.5v3" />
      <path d="M8 11.5v.1" />
    </>
  ),
};

/**
 * A launch tag as every compact place shows it (an architect's tab, the terminal toolbar, a
 * builder's row): the program's icon, with the words it replaces as its accessible name and its
 * hover title. `className` is the place's own, for its spacing and colour.
 */
export function LaunchIcon({ tag, className }: { tag: LaunchTag; className: string }) {
  return (
    <span
      role="img"
      aria-label={tag.iconLabel}
      title={tag.iconLabel}
      className={`${className} launch-icon launch-icon--${tag.icon}`}
    >
      <svg
        viewBox="0 0 16 16"
        width="12"
        height="12"
        aria-hidden="true"
        focusable="false"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        {SHAPES[tag.icon]}
      </svg>
    </span>
  );
}
