/**
 * Issue #2257: the program icons are the programs' own marks, copied unchanged from Simple Icons:
 * Claude's and Gemini's from 16.41.0, OpenAI's (for Codex) from 15.22.0, the last release that had
 * it. Everything else about the icon (its accessible name, title, size, which program a tag maps to)
 * is #2229's.
 */
import { createHash } from 'node:crypto';
import { describe, it, expect, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import { launchLabel, launchTag, type LaunchTag } from '@cluesmith/codev-sdk/builder-helpers';
import { CLAUDE_MARK, GEMINI_MARK, LaunchIcon, OPENAI_MARK } from '../components/LaunchIcon.js';

afterEach(() => {
  cleanup();
});

/** The SHA-256 of each `d` attribute as Simple Icons publishes it: the artwork, unmodified. */
const PUBLISHED = {
  /** icons/claude.svg at 16.41.0 */
  claude: '0442033dcc3824e52ffb0a07849c46becbeeacd75d1287f9081c00510e3bbf84',
  /** icons/googlegemini.svg at 16.41.0 */
  googlegemini: 'a27790dcbe07c23d88893d72097191599ebac4883fba370ea021f952fb75237f',
  /** icons/openai.svg at 15.22.0 */
  openai: '3fae9b38d571a5ab5aa662bc279dcda580855d6ca6b35330e4b4ba171367ffb1',
};

const MARKS = [CLAUDE_MARK, GEMINI_MARK, OPENAI_MARK];

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

function tagFor(harness: string | null, profile = 'mine'): LaunchTag {
  const tag = launchTag(launchLabel({ profile, harness, launchUnreadable: null }));
  if (!tag) throw new Error('expected a tag');
  return tag;
}

function drawn(tag: LaunchTag) {
  render(<LaunchIcon tag={tag} className="builder-profile" />);
  const icon = screen.getByRole('img', { name: tag.iconLabel });
  const svg = icon.querySelector('svg');
  if (!svg) throw new Error('expected an svg');
  return { icon, svg, paths: [...svg.querySelectorAll('path')].map((p) => p.getAttribute('d')) };
}

describe('LaunchIcon — the programs\' own marks (#2257)', () => {
  it('holds each mark exactly as Simple Icons publishes it', () => {
    expect(sha256(CLAUDE_MARK)).toBe(PUBLISHED.claude);
    expect(sha256(GEMINI_MARK)).toBe(PUBLISHED.googlegemini);
    expect(sha256(OPENAI_MARK)).toBe(PUBLISHED.openai);
  });

  it('copies nothing but path commands and numbers', () => {
    for (const d of MARKS) {
      expect(d).toMatch(/^[MmLlHhVvCcSsQqTtAaZz0-9.,\s-]+$/);
    }
  });

  it('draws Claude Code as Claude\'s mark and Codex as OpenAI\'s, one path filled in the place\'s text colour', () => {
    for (const [harness, d] of [['claude', CLAUDE_MARK], ['codex', OPENAI_MARK]] as const) {
      const { svg, paths } = drawn(tagFor(harness));
      expect(paths).toEqual([d]);
      expect(svg.getAttribute('viewBox')).toBe('0 0 24 24');
      expect(svg.getAttribute('fill')).toBe('currentColor');
      expect(svg.getAttribute('stroke')).toBeNull();
      cleanup();
    }
  });

  it('draws Gemini as Gemini\'s mark, for every harness the sdk maps to Gemini', () => {
    for (const harness of ['gemini', 'agy', 'antigravity']) {
      const { icon, svg, paths } = drawn(tagFor(harness));
      expect(icon.classList.contains('launch-icon--gemini')).toBe(true);
      expect(paths).toEqual([GEMINI_MARK]);
      expect(svg.getAttribute('viewBox')).toBe('0 0 24 24');
      expect(svg.getAttribute('fill')).toBe('currentColor');
      cleanup();
    }
  });

  it('keeps its own outline shapes for any other program, a default naming none, and an unreadable record', () => {
    const unreadable = launchTag(launchLabel({ launchUnreadable: 'bad json' }));
    for (const tag of [tagFor('opencode'), tagFor(null, 'default'), unreadable!]) {
      const { svg, paths } = drawn(tag);
      expect(svg.getAttribute('viewBox')).toBe('0 0 16 16');
      expect(svg.getAttribute('fill')).toBe('none');
      expect(svg.getAttribute('stroke')).toBe('currentColor');
      for (const d of MARKS) expect(paths).not.toContain(d);
      cleanup();
    }
  });

  it('changes only the artwork: every icon is 12 px, its words its name and title, its drawing hidden', () => {
    for (const harness of ['claude', 'codex', 'gemini', 'opencode']) {
      const tag = tagFor(harness);
      const { icon, svg } = drawn(tag);
      expect(icon.getAttribute('title')).toBe(tag.iconLabel);
      expect(icon.textContent).toBe('');
      expect(icon.className).toBe(`builder-profile launch-icon launch-icon--${tag.icon}`);
      expect(svg.getAttribute('width')).toBe('12');
      expect(svg.getAttribute('height')).toBe('12');
      expect(svg.getAttribute('aria-hidden')).toBe('true');
      expect(svg.getAttribute('focusable')).toBe('false');
      cleanup();
    }
  });
});
