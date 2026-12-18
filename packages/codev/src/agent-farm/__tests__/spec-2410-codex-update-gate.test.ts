/**
 * Spec 2410, R12a: Codex's start-up update question, as Codev's delivery gate sees it.
 *
 * With a newer Codex release out, the interactive program opens on a question with "Update now"
 * marked, and Enter runs a global install. A message must never be typed into it. The gate holds
 * it today, though not because it knows the screen: it takes the marked `›` row for Codex's composer
 * marker and finds nothing under it that closes a composer, so it holds as `no-region-end`. This pins
 * that, on every cursor state (the capture was text only), so a change to Codex's profile that would
 * let this screen through fails here.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { RingBuffer } from '../../terminal/ring-buffer.js';
import { classifyScreen } from '../servers/render-gate.js';
import { CODEX_PROFILE } from '../servers/gate-profiles.js';

const FIXTURE = fileURLToPath(new URL('./fixtures/gate/codex1774-update-120x40.busy.txt', import.meta.url));

/** The production data path, as `render-gate.test.ts` drives it, at the size the screen was seen at. */
async function verdictOf(raw: string) {
  const ring = new RingBuffer(1000);
  ring.pushData(raw);
  return classifyScreen({ replay: ring.getAll().join('\n'), cols: 120, rows: 40 }, CODEX_PROFILE);
}

describe("Codex's update question (Spec 2410, R12a)", () => {
  const raw = readFileSync(FIXTURE, 'utf8');

  it('holds a message: the marked choice is never read as an empty composer', async () => {
    expect(await verdictOf(raw)).toEqual({ clean: false, reason: 'busy', detail: 'no-region-end' });
  });

  it('holds it whether the cursor is hidden, shown on the marked choice, or shown at the end', async () => {
    for (const bytes of [
      raw,
      raw.replace('\x1b[?25l', '\x1b[4;1H\x1b[?25h'),
      raw.replace('\x1b[?25l', '\x1b[?25h'),
    ]) {
      expect(await verdictOf(bytes)).toMatchObject({ clean: false, detail: 'no-region-end' });
    }
  });
});
