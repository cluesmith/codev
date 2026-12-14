/**
 * A panel open in Claude Code is not its input box (Issue #2290).
 *
 * Claude Code echoes a command above the panel it opens (`❯ /config`), and the panel's top rule under
 * that echo is drawn like a box's, so the gate's locator finds "a box holding `/config`" on an open
 * panel. Press Enter then wrote an Enter into the panel, and Clear it a Ctrl+U, when the last line sent
 * was that command. The cursor is in the panel, not in that row, and the view goes by it.
 *
 * The screens are Claude Code 2.1.346's own, from contract checks: `/config` just opened (the cursor shown
 * in its search field) and after one Esc (shown in its list); and `/rewind`, which draws no echo, selects a
 * row with the box's own marker (`❯ (current)`) and hides the cursor, as most panels do.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { SessionScreen } from '../../../../../terminal/session-screen.js';
import { CLAUDE_PROFILE } from '../../../gate-profiles.js';
import { classifyBuffer, isLocated, locateComposerRegion } from '../../../render-gate.js';
import { resetSubmissionChains } from '../../../session-submit.js';
import { cursorInBox, readBox } from '../composer.js';
import { deliverLine, type LineSession } from '../deliver-line.js';
import { putDraft, takeDraft } from '../draft.js';
import { pressKey, type PressedKey } from '../keys.js';

const PANELS = join(import.meta.dirname, '..', '..', '..', '..', '__tests__', 'fixtures', 'panels');
const CONFIG = ['claude-2.1.346-config-open-110x40.txt', 'claude-2.1.346-config-after-one-esc-110x40.txt'];
const REWIND = 'claude-2.1.346-rewind-110x40.txt';

async function panel(file: string): Promise<{ screen: SessionScreen; session: LineSession; writes: string[] }> {
  const screen = new SessionScreen(110, 40);
  screen.feed(readFileSync(join(PANELS, file), 'utf8'));
  await screen.read();
  const writes: string[] = [];
  const session = {
    id: `panel-${file}`,
    gateScreen: screen,
    lastInputAt: 0,
    inputSeq: 0,
    writable: true,
    write: (data: string) => { writes.push(data); return true; },
    lineTyped: () => undefined,
  } as unknown as LineSession;
  return { screen, session, writes };
}

afterEach(() => resetSubmissionChains());

const NO_BOX = { settled: true, box: 'none', working: false, screen: null, ask: false };

describe.each(CONFIG)('the echo over /config: %s', file => {
  it('is a box holding the command to the gate\'s locator, with the cursor below it', async () => {
    const { screen } = await panel(file);
    const view = screen.peek()!;
    const located = locateComposerRegion(view.term, view.rows, CLAUDE_PROFILE);
    expect(isLocated(located) && located.lines[located.markerRow].trim()).toBe('❯ /config');
    expect(isLocated(located) && cursorInBox(located)).toBe(false);
    expect(screen.cursorHidden).toBe(false);
  });

  it('reads no box by the cursor alone, with a footer the view does not know', async () => {
    const { screen, session } = await panel(file);
    // The same screen, its last row's words gone; the cursor put back where it was.
    const { cursorY, cursorX } = screen.peek()!.term.buffer.active;
    screen.feed(`${footerRow(screen)}\x1b[${cursorY + 1};${cursorX + 1}H`);
    await screen.read();
    expect(readBox(session, 1e12)).toEqual(NO_BOX);
  });
});

/** Keys that blank the row holding the panel's footer. */
function footerRow(screen: SessionScreen): string {
  const { term, rows } = screen.peek()!;
  const buffer = term.buffer.active;
  for (let i = rows - 1; i >= 0; i -= 1) {
    if (/esc to/i.test(buffer.getLine(buffer.viewportY + i)?.translateToString(true) ?? '')) return `\x1b[${i + 1};1H\x1b[2K`;
  }
  throw new Error('no footer on this screen');
}

describe.each([...CONFIG, REWIND])('Claude Code with a panel open: %s', file => {
  it('reads no box', async () => {
    expect(readBox((await panel(file)).session, 1e12)).toEqual(NO_BOX);
  });

  it('the delivery gate still holds mail there, by its own reading', async () => {
    const view = (await panel(file)).screen.peek()!;
    const detail = file === REWIND ? 'no-composer-marker' : 'user-text';
    expect(classifyBuffer(view.term, view.cols, view.rows, CLAUDE_PROFILE)).toMatchObject({ clean: false, detail });
  });

  it.each<PressedKey>(['escape', 'enter', 'clear-composer'])('%s writes nothing, even when the last line sent was /config', async key => {
    const { session, writes } = await panel(file);
    expect(await pressKey(session, key, { text: '/config', pasted: false })).toEqual({ status: 'not-ready', refusal: 'no-box' });
    expect(writes).toEqual([]);
  });

  it('a line, the same command again too, is refused and nothing is written', async () => {
    for (const text of ['hello', '/config']) {
      const { session, writes } = await panel(file);
      expect(await deliverLine(session, text)).toBe('not-ready');
      expect(writes).toEqual([]);
    }
  });

  it('a draft is neither taken from it nor put into it', async () => {
    const { session, writes } = await panel(file);
    expect(await takeDraft(session, { own: '' })).toEqual({ status: 'not-ready' });
    expect(await takeDraft(session, { own: '/config' })).toEqual({ status: 'not-ready' });
    expect(await putDraft(session, '/config')).toEqual({ status: 'not-ready' });
    expect(writes).toEqual([]);
  });
});
