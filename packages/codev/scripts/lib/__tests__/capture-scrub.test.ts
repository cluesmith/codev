/**
 * Spec 2141: the live-card captures' scrubber (`capture-scrub.mts`), on bytes made up here. Every value
 * is invented: the account "Avery Example" of "Northwind Studio" on the plan "Claude Zenith", and a usage
 * notice in an invented time zone.
 *
 * The shapes are the ones a real run showed: the start banner redrawn at 40 columns (the plan's words
 * wrapped, redrawn alone, split between two frames, or with colour changes between them), and Claude
 * Code's usage-credits notice with its reset time. Each is checked twice: in the saved bytes, and in the
 * rows an emulator draws from them, which is what the capture tool scans before it saves anything.
 */

import xtermHeadless from '@xterm/headless';
import { describe, expect, it } from 'vitest';
import { findSensitive, planWords, replaceAccount, scrubFrames, tokens, type Sensitive } from '../capture-scrub.mjs';

const { Terminal } = xtermHeadless;

const PLAN = 'Claude Zenith';
const ACCOUNT = ['Avery Example', 'Northwind Studio'];

function sensitive(): Sensitive {
  const replaced = [...ACCOUNT.flatMap(value => [value, ...tokens(value)]), PLAN, ...planWords(PLAN)];
  replaced.sort((a, b) => b.length - a.length);
  return { values: new Map([['account', replaced]]), replaced };
}

/** The rows an emulator of `cols` columns draws from `frames`, right-trimmed. */
async function rows(frames: readonly string[], cols: number): Promise<string[]> {
  const term = new Terminal({ cols, rows: 12, scrollback: 100, allowProposedApi: true });
  for (const frame of frames) await new Promise<void>(done => term.write(frame, done));
  const buffer = term.buffer.active;
  const out: string[] = [];
  for (let i = 0; i < buffer.length; i += 1) out.push(buffer.getLine(i)?.translateToString(true).trimEnd() ?? '');
  term.dispose();
  return out;
}

/** What the capture tool's scan finds in the scrubbed bytes and in the rows drawn from them. */
async function scanned(frames: readonly string[], cols: number): Promise<{ bytes: string[]; rows: string[]; drawn: string[] }> {
  const scrubbed = scrubFrames(frames, sensitive());
  const drawn = await rows(scrubbed, cols);
  return {
    bytes: scrubbed.flatMap(frame => findSensitive(frame, sensitive())),
    rows: drawn.flatMap(row => findSensitive(row, sensitive())),
    drawn,
  };
}

describe('the plan named on the start banner', () => {
  it('is the plan\'s own words, never "Claude"', () => {
    expect(planWords(PLAN)).toEqual(['Zenith']);
  });

  it('is replaced where the banner draws it whole, keeping every length', async () => {
    const frame = '▝▜██████▀  Haiku 5.5 · Claude Zenith\r\n';
    const [out] = scrubFrames([frame], sensitive());
    expect(out).toHaveLength(frame.length);
    expect(out).toContain('Haiku 5.5 · xxxxxx xxxxxx');
    expect(await scanned([frame], 110)).toMatchObject({ bytes: [], rows: [] });
  });

  it('is replaced at 40 columns: wrapped over two rows, redrawn alone, with colour between its words, cut with …', async () => {
    const shapes = [
      '▝▜██████▀  Haiku 5.5 · Claude\r\nZenith\r\n',
      '▝▜██████▀  Haiku 5.5 · Claude Old\x1b[1;30HZenith\x1b[K\r\n',
      '▝▜██████▀  Haiku 5.5 · \x1b[2mClaude\x1b[22m\x1b[2m Zenith\x1b[22m\r\n',
      '▝▜██████▀  Haiku 5.5 · Claude Zen…\r\n',
    ];
    for (const frame of shapes) {
      const found = await scanned([frame], 40);
      expect(found.bytes, JSON.stringify(frame)).toEqual([]);
      expect(found.rows, JSON.stringify(frame)).toEqual([]);
      expect(found.drawn.join('\n')).not.toMatch(/Zen/);
    }
  });

  it('is replaced when one frame ends inside it and the next goes on', async () => {
    const frames = ['▝▜██████▀  Haiku 5.5 · Claude Ze', 'nith\r\n', '❯ \r\n'];
    const scrubbed = scrubFrames(frames, sensitive());
    expect(scrubbed.map(frame => frame.length)).toEqual(frames.map(frame => frame.length));
    expect(scrubbed.join('')).not.toMatch(/Zenith|Ze$/m);
    expect(await scanned(frames, 40)).toMatchObject({ bytes: [], rows: [] });
  });

  it('a drawn row still holding a value is found, so the capture is not saved (redrawn one letter at a time)', async () => {
    // Nothing in the bytes holds a value whole; only the drawn row does. The scan over drawn rows is the
    // guard for shapes the replacement cannot see.
    const frame = '· Claude Z\x1b[1;11He\x1b[1;12Hn\x1b[1;13Hi\x1b[1;14Ht\x1b[1;15Hh\r\n';
    const found = await scanned([frame], 40);
    expect(found.rows).toContain('account');
  });
});

describe('the usage notices', () => {
  const NOTICE = "You're now using usage credits · Your weekly limit resets 9pm (Europe/Example)";

  it('are replaced whole, the reset time and time zone included, keeping every length', async () => {
    const shapes = [
      `${NOTICE}\r\n`,
      `${NOTICE.replace("'", '’')}\r\n`,
      `${NOTICE.replace(/ /g, '\x1b[1C')}\r\n`,
      '\x1b[2mYou\'re\x1b[22m now using usage credits \x1b[2m·\x1b[22m Your daily limit resets 11am (Asia/Example_City)\r\n',
      '  ⏸ manual mode on · ? for shortcuts\x1b[1;60HNow using usage credits\r\n',
      'Your 5-hour limit resets 4am (America/Example)\r\n',
    ];
    for (const frame of shapes) {
      const [out] = scrubFrames([frame], sensitive());
      expect(out, JSON.stringify(frame)).toHaveLength(frame.length);
      expect(out, JSON.stringify(frame)).not.toMatch(/credits|resets|Example|\d(?:am|pm)/);
      expect(await scanned([frame], 110), JSON.stringify(frame)).toMatchObject({ bytes: [], rows: [] });
    }
  });

  it('take no more than the time and zone after "resets": text drawn after them is left alone', () => {
    const frame = 'Your weekly limit resets 9pm (Europe/Example)\x1b[3;1H⏺ The windmill turns.\r\n';
    const [out] = scrubFrames([frame], sensitive());
    expect(out).toContain('⏺ The windmill turns.');
    expect(out).not.toMatch(/9pm|Europe/);
  });

  it('are replaced when cut short at the screen\'s edge with …', async () => {
    const shapes = [
      '  ⏸ manual mode on\x1b[1;30HNow using usage cre…\r\n',
      '  ⏸ manual mode on\x1b[1;30HNow using usag…\r\n',
      "You're now using usage credits · Your weekly limit res…\r\n",
      "You're now using usage credits · Your weekly…\r\n",
    ];
    for (const frame of shapes) {
      const [out] = scrubFrames([frame], sensitive());
      expect(out, JSON.stringify(frame)).toHaveLength(frame.length);
      expect(await scanned([frame], 60), JSON.stringify(frame)).toMatchObject({ bytes: [], rows: [] });
    }
  });

  it('are replaced word by word at their own columns, the status line before them left alone', async () => {
    const shapes = [
      '  ⏸ manual mode on · esc to interrupt · ← 2 agents\x1b[86GNow\x1b[90Gusing\x1b[96Gusage\x1b[102Gcredits\x1b[39m\r\r\n',
      "\x1b[26G\x1b[38;5;246mYou're\x1b[33Gnow\x1b[37Gusing\x1b[43Gusage\x1b[49Gcredits\x1b[57G·\x1b[59GYour\x1b[64Gweekly\x1b[71Glimit\x1b[77Gresets\x1b[84G9pm\x1b[88G(Europe/Example)\x1b[39m\r\r\n",
      '\x1b[16G\x1b[38;5;246mNow\x1b[20Gusing\x1b[26Gusage\x1b[32Gcredits\x1b[39m\r\r\n',
    ];
    for (const frame of shapes) {
      const [out] = scrubFrames([frame], sensitive());
      expect(out, JSON.stringify(frame)).toHaveLength(frame.length);
      expect(out, JSON.stringify(frame)).not.toMatch(/using|usage|credits|resets|9pm|Example/);
      expect(await scanned([frame], 110), JSON.stringify(frame)).toMatchObject({ bytes: [], rows: [] });
    }
    const [status] = scrubFrames([shapes[0]!], sensitive());
    expect(status).toContain('⏸ manual mode on · esc to interrupt · ← 2 agents');
  });

  it('are replaced in a redraw that writes only the cells that changed', async () => {
    // The notice drawn whole, then redrawn in pieces over it: "usag" and a jump over an unchanged "e",
    // and "N", "w", "using", "usage c", "edi", "s" with the unchanged cells skipped.
    const frames = [
      '\x1b[1;1H  ⏸ manual mode on\x1b[1;86HNow using usage credits\x1b[2;16HNow using usage credits\r\n',
      '\x1b[1;1H  ⏸ manual mode on\x1b[81G\x1b[39m     \x1b[38;5;246mNow using usag\x1b[101G credits\x1b[39m\r\n',
      '\x1b[2;1H             \x1b[38;5;246mN\x1b[18Gw\x1b[20Gusing\x1b[26Gusage c\x1b[34Gedi\x1b[38Gs\r\n',
    ];
    const out = scrubFrames(frames, sensitive());
    out.forEach((frame, i) => expect(frame).toHaveLength(frames[i]!.length));
    expect(out.join('')).not.toMatch(/using|usag|edi/);
    expect(out[1]).toContain('⏸ manual mode on');
    expect(await scanned(frames, 110)).toMatchObject({ bytes: [], rows: [] });
  });

  it('leave prose alone that only shares some of their words', () => {
    const prose = 'The sundial has real limitations; we are now using it, and its usage was wide.\r\n';
    expect(replaceAccount(prose, sensitive())).toBe(prose);
  });

  it('a time zone is replaced wherever it is drawn, and found if one is left', () => {
    expect(replaceAccount('clock set to Pacific/Example today', sensitive())).toBe('clock set to xxxxxxxxxxxxxxx today');
    expect(findSensitive('resets 9pm (Pacific/Example)', sensitive())).toContain('a time zone');
  });

  it('the scan reads words placed at their own columns as words', () => {
    expect(findSensitive('Now\x1b[90Gusing\x1b[96Gusage\x1b[102Gcredits', sensitive())).toContain('a usage notice');
    expect(findSensitive('Avery\x1b[40GExample', sensitive())).toContain('account');
  });

  it('a notice the replacement does not recognise is still found, so the capture is not saved', async () => {
    // Its words drawn right to left: no run of pieces is in the notice's order, only the drawn row is.
    const frame = '\x1b[1;17Hcredits\x1b[1;11Husage\x1b[1;5Husing\x1b[1;1HNow\r\n';
    const found = await scanned([frame], 60);
    expect(found.rows).toContain('a usage notice');
  });
});

describe('the scan', () => {
  it('finds what it always found: an e-mail-shaped string and a home path', () => {
    expect(findSensitive('mail someone@example.invalid', sensitive())).toEqual(['e-mail-shaped string']);
    expect(findSensitive('cd /Users/someone/project', sensitive())).toEqual(['home-directory path']);
    expect(findSensitive('a windmill grinds grain', sensitive())).toEqual([]);
  });

  it('an account value is replaced, and its truncation', () => {
    const out = replaceAccount('Avery Example · Northwind Stu…', sensitive());
    expect(out).toBe('xxxxx xxxxxxx · xxxxxxxxx xxx…');
  });

  it('refuses to cut frames when a replacement would change the length', () => {
    const astral = { values: new Map([['account', ['Zenith😀']]]), replaced: ['Zenith😀'] };
    expect(() => scrubFrames(['plan Zenith😀\r\n'], astral)).toThrow(/length/);
  });
});
