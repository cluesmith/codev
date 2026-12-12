/**
 * A reply in progress (Spec 2136, plan phase 8): SC1.12's page half (the fallback stands alone),
 * SC1.13 (the swap does not jump), SC1.22's live half (the card comes back whole after a drop), SC1.25
 * (the teamwork word) and R6.9 (a reply never recorded), as scenarios any driver runs.
 *
 * Every text here is invented. The card's text is what Claude Code draws of the reply in its terminal
 * (paragraphs of plain text, Tower having unwrapped them); the recorded reply is the same paragraphs as
 * markdown.
 */

import { expect, type Locator, type Page } from '@playwright/test';
import type { ConversationEntry } from '@cluesmith/codev-types';
import { TEAMWORK_WORDS } from '../../src/conversation/model/teamwork.js';
import { assistant, prompt, resetFixtures, text } from '../../__tests__/conversation/fixtures.js';
import { rowsOf } from './checks.js';
import { DESKTOP, PHONE, type ConversationDriver, type LiveCapture, type Scenario } from './driver.js';

/** The live card, while one is open. */
function liveCard(page: Page): Locator {
  return page.locator('.cv-list > article[data-kind="live"]');
}

/** The state line, by its role and accessible name's start. */
function stateLine(page: Page): Locator {
  return page.locator('.cv-state-line');
}

/** Paragraph `n` of the reply: words that wrap across several lines at either width. */
function paragraph(n: number): string {
  return `Paragraph ${n} begins here, and it carries on with enough invented words to wrap across several lines of the column at either width, so that a reader can be part way through it when the reply is recorded, ending ${n}.`;
}

/** Long enough that a reader in its middle is far from the bottom, even at desktop width. */
const PARAGRAPHS = Array.from({ length: 30 }, (_, index) => paragraph(index + 1));
const REPLY = PARAGRAPHS.join('\n\n');

function earlier(count: number): ConversationEntry[] {
  resetFixtures();
  return Array.from({ length: count }, (_, index) => prompt(`Earlier prompt ${index + 1}`));
}

function textCard(id: string, value: string, elapsedMs = 4_000): LiveCapture {
  return { name: `text-${id}`, events: [{ id, mode: 'text', activity: 'writing', elapsedMs, text: value }] };
}

function fallbackCard(id: string, extra: Partial<LiveCapture['events'][number]> = {}): LiveCapture {
  return { name: `fallback-${id}`, events: [{ id, mode: 'fallback', activity: 'writing', elapsedMs: 3_000, ...extra }] };
}

/** The conversation's scroller: its metrics, and setting where it is. */
async function metrics(page: Page): Promise<{ scrollTop: number; scrollHeight: number; clientHeight: number; top: number }> {
  return page.locator('.cv-scroll').evaluate(element => ({
    scrollTop: element.scrollTop,
    scrollHeight: element.scrollHeight,
    clientHeight: element.clientHeight,
    top: element.getBoundingClientRect().top,
  }));
}

/** Scroll the conversation to `scrollTop` and let the view see it. */
async function scrollTo(page: Page, scrollTop: number): Promise<void> {
  await page.locator('.cv-scroll').evaluate((element, top) => {
    element.scrollTop = top;
    element.dispatchEvent(new Event('scroll'));
  }, scrollTop);
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}

/** A row's or block's top on the screen. */
async function screenTop(target: Locator): Promise<number> {
  return target.evaluate(element => element.getBoundingClientRect().top);
}

/** The first row on screen: its id, kind and top. */
async function firstInView(page: Page): Promise<{ id: string; kind: string; top: number }> {
  return page.locator('.cv-scroll').evaluate(scroller => {
    const box = scroller.getBoundingClientRect();
    for (const row of scroller.querySelectorAll('.cv-list > article')) {
      const place = row.getBoundingClientRect();
      if (place.bottom > box.top) return { id: row.getAttribute('data-item-id') ?? '', kind: row.getAttribute('data-kind') ?? '', top: place.top };
    }
    return { id: '', kind: '', top: 0 };
  });
}

async function lineHeight(page: Page): Promise<number> {
  return page.locator('.cv-live-line').first().evaluate(element => parseFloat(getComputedStyle(element).lineHeight));
}

/** Open a conversation that scrolls, with the reply in progress drawn on its card. */
async function openWithCard(driver: ConversationDriver): Promise<void> {
  await driver.open(earlier(30));
  await driver.setState({ activity: 'working', since: Date.now() - 4_000, turnStart: Date.now() - 4_000, needsInput: null });
  await driver.startLive(textCard('reply-1', REPLY));
  await expect(liveCard(driver.page).locator('.cv-live-line')).toHaveCount(PARAGRAPHS.length);
}

async function recordTheReply(driver: ConversationDriver): Promise<void> {
  await driver.recordReply([assistant('reply-1', [text(REPLY)])]);
  await expect(liveCard(driver.page)).toHaveCount(0);
  await expect(rowsOf(driver.page, 'text')).toHaveCount(1);
}

// --- SC1.12: the fallback stands alone ---

const fallbackAlone: Scenario = {
  name: 'SC1.12 the fallback alone: writing, the time ticking every second, tokens when sent, Open terminal',
  viewports: [DESKTOP, PHONE],
  async run(driver) {
    const { page } = driver;
    await driver.open(earlier(3));
    await driver.startLive(fallbackCard('f1', { tokens: 2410 }));
    const card = liveCard(page);
    await expect(card).toHaveAttribute('data-live-mode', 'fallback');
    const status = card.locator('.cv-live-status');
    await expect(status).toHaveText(/^Claude Code is writing · \d+ s · 2,410 tokens$/);

    // The elapsed time changes at least every second.
    const readings: string[] = [];
    for (let index = 0; index < 4; index += 1) {
      readings.push((await status.textContent()) ?? '');
      await page.waitForTimeout(1_050);
    }
    for (let index = 1; index < readings.length; index += 1) expect(readings[index]).not.toBe(readings[index - 1]);

    // No tokens when Claude Code's status line did not give them; "Thinking" when it said so.
    await driver.startLive(fallbackCard('f1', { activity: 'thinking' }));
    await expect(status).toHaveText(/^Thinking · \d+ s$/);

    // Open terminal switches the tab to its terminal.
    const before = await driver.openTerminalCount();
    await card.getByRole('button', { name: 'Open terminal' }).click();
    await expect.poll(() => driver.openTerminalCount()).toBe(before + 1);
  },
};

// A card that only ever showed the fallback held no reply: its turn's last work was tools, or it was
// interrupted before any text, and the record holds all of it. Ended unrecorded, it goes (R6.9).
const fallbackNeverRecorded: Scenario = {
  name: 'R6.9 a card that only ever showed the fallback goes when its turn ends with nothing recorded, unannounced',
  async run(driver) {
    const { page } = driver;
    await driver.open(earlier(3));
    await driver.startLive(fallbackCard('f1'));
    await expect(liveCard(page)).toHaveAttribute('data-live-mode', 'fallback');
    await driver.replyNotRecorded();
    // Tower ends a card 5 s after its turn.
    await expect(liveCard(page)).toHaveCount(0, { timeout: 10_000 });
    await expect(page.getByText('From the terminal: Claude Code did not record this reply')).toHaveCount(0);
    await expect(page.locator('.cv-view [role="status"][aria-live="polite"].cv-sr-only')).not.toHaveText('Reply complete');
  },
};

// --- The card's text, its closing line, and a reply never recorded ---

const cardText: Scenario = {
  name: 'R6.4–R6.9 the card shows the reply from its first word, its closing line, and freezes when never recorded',
  async run(driver) {
    const { page } = driver;
    await driver.open(earlier(3));
    await driver.startLive(textCard('t1', 'The reply starts here.\n\nA second paragraph.'));
    const card = liveCard(page);
    await expect(card.locator('.cv-live-mark')).toHaveText('Live from the terminal, formatting follows · 7 words');
    await expect(card.locator('.cv-live-line')).toHaveText(['The reply starts here.', 'A second paragraph.']);
    await expect(card.locator('.cv-live-more')).toHaveCount(0);

    // Continuity lost: the text kept, the closing line, and the fallback's facts with it.
    await driver.startLive({ name: 'more', events: [{ id: 't1', mode: 'text', activity: 'writing', elapsedMs: 9_000, text: 'The reply starts here.\n\nA second paragraph.', more: true }] });
    await expect(card.locator('.cv-live-more')).toHaveText('More is being written; the whole reply appears here when it is complete');
    await expect(card.locator('.cv-live-status')).toHaveText(/^Claude Code is writing · \d+ s$/);

    // Never recorded: kept, frozen and marked, where it was, as the conversation goes on below it.
    await driver.replyNotRecorded();
    await expect(card.locator('.cv-live-mark')).toHaveText('From the terminal: Claude Code did not record this reply');
    await expect(card.locator('.cv-live-status')).toHaveCount(0);
    await driver.append([prompt('The next prompt')]);
    const kinds = await page.locator('.cv-list > article').evaluateAll(elements => elements.map(element => element.getAttribute('data-kind')));
    expect(kinds.slice(-2)).toEqual(['live', 'prompt']);
  },
};

// --- SC1.13: the swap does not jump ---

const swapAtBottom: Scenario = {
  name: 'SC1.13 the swap keeps a reader following the bottom at the bottom',
  viewports: [DESKTOP, PHONE],
  async run(driver) {
    const { page } = driver;
    await openWithCard(driver);
    const before = await metrics(page);
    expect(before.scrollHeight - before.scrollTop - before.clientHeight).toBeLessThanOrEqual(8);
    await recordTheReply(driver);
    const after = await metrics(page);
    expect(after.scrollHeight - after.scrollTop - after.clientHeight).toBeLessThanOrEqual(8);
    // The formatted reply is what is at the bottom now.
    await expect(rowsOf(page, 'text').locator('.cv-md p').last()).toBeInViewport();
  },
};

const swapAbove: Scenario = {
  name: 'SC1.13 the swap does not move a reader above the card',
  viewports: [DESKTOP, PHONE],
  async run(driver) {
    const { page } = driver;
    await openWithCard(driver);
    const card = liveCard(page);
    const view = await metrics(page);
    // The reader is among the earlier prompts, the card wholly below the screen.
    const cardTop = await card.evaluate(element => (element as HTMLElement).offsetTop);
    await scrollTo(page, Math.max(0, cardTop - view.clientHeight - 200));
    await expect(card).not.toBeInViewport();
    const first = await firstInView(page);
    expect(first.kind).toBe('prompt');

    await recordTheReply(driver);
    const after = await screenTop(page.locator(`.cv-list > article[data-item-id="${first.id}"]`));
    expect(Math.abs(after - first.top)).toBeLessThanOrEqual(1);
  },
};

const swapInside: Scenario = {
  name: 'SC1.13 the swap keeps the paragraph at the top of a reader inside the card within one line',
  viewports: [DESKTOP, PHONE],
  async run(driver) {
    const { page } = driver;
    await openWithCard(driver);
    const line = await lineHeight(page);
    // The reader is part way through paragraph 6: its top a little above the screen's top.
    const sixth = liveCard(page).locator('.cv-live-line').nth(5);
    const view = await metrics(page);
    const sixthTop = await sixth.evaluate(element => element.getBoundingClientRect().top);
    await scrollTo(page, view.scrollTop + (sixthTop - view.top) + line);
    const before = await screenTop(sixth);
    expect(before).toBeLessThan(view.top);
    // Inside the card, not following the bottom.
    expect((await firstInView(page)).kind).toBe('live');
    const placed = await metrics(page);
    expect(placed.scrollHeight - placed.scrollTop - placed.clientHeight).toBeGreaterThan(100);

    await recordTheReply(driver);
    const formatted = rowsOf(page, 'text').locator('.cv-md p', { hasText: 'Paragraph 6 begins here' });
    const after = await screenTop(formatted);
    expect(Math.abs(after - before)).toBeLessThanOrEqual(line);
  },
};

/** A block's top, measured from the conversation scroller's top (the header above it may change height). */
async function topInScroller(target: Locator): Promise<number> {
  return target.evaluate(element => element.getBoundingClientRect().top - element.closest('.cv-scroll')!.getBoundingClientRect().top);
}

const swapAcrossDrop: Scenario = {
  name: 'SC1.13 a reader inside a card whose reply was recorded while the stream was away keeps the paragraph, and hears "Reply complete"',
  viewports: [DESKTOP, PHONE],
  async run(driver) {
    const { page } = driver;
    await openWithCard(driver);
    const line = await lineHeight(page);
    const sixth = liveCard(page).locator('.cv-live-line').nth(5);
    const view = await metrics(page);
    const sixthTop = await sixth.evaluate(element => element.getBoundingClientRect().top);
    await scrollTo(page, view.scrollTop + (sixthTop - view.top) + line);
    expect((await firstInView(page)).kind).toBe('live');

    await driver.dropStream(1_500);
    await expect(page.locator('.cv-stream-status')).toHaveText(/Reconnecting/);
    const before = await topInScroller(sixth);
    expect(before).toBeLessThan(0);
    // Recorded while away: the reconnect brings the reply, and the card is not sent again.
    await driver.recordReply([assistant('reply-1', [text(REPLY)])]);
    await expect(liveCard(page)).toHaveCount(0);
    await expect(page.locator('.cv-view [role="status"][aria-live="polite"].cv-sr-only')).toHaveText('Reply complete');
    const formatted = rowsOf(page, 'text').locator('.cv-md p', { hasText: 'Paragraph 6 begins here' });
    expect(Math.abs((await topInScroller(formatted)) - before)).toBeLessThanOrEqual(line);
  },
};

// --- R6.9 across a drop: a card never recorded stays ---

const frozenAcrossDrop: Scenario = {
  name: 'R6.9 a card that froze while the stream was away is still there after the reconnect, and on a page opened later, in its place',
  async run(driver) {
    const { page } = driver;
    await driver.open(earlier(3));
    await driver.startLive(textCard('t1', 'A reply the record never gets.'));
    const card = liveCard(page);
    await expect(card.locator('.cv-live-line')).toHaveText(['A reply the record never gets.']);

    await driver.dropStream(1_500);
    await expect(page.locator('.cv-stream-status')).toHaveText(/Reconnecting/);
    // The turn ends while the page is away, and the reply never reaches the record; the conversation
    // goes on.
    await driver.replyNotRecorded();
    await driver.append([prompt('The next prompt')]);
    await expect(page.locator('.cv-stream-status')).toHaveText('');
    const NOT_RECORDED = 'From the terminal: Claude Code did not record this reply';
    const kinds = (view: Page) => view.locator('.cv-list > article').evaluateAll(elements => elements.map(element => element.getAttribute('data-kind')));
    for (const view of [page, await driver.anotherPage()]) {
      await expect(liveCard(view).locator('.cv-live-mark')).toHaveText(NOT_RECORDED);
      await expect(liveCard(view).locator('.cv-live-line')).toHaveText(['A reply the record never gets.']);
      expect((await kinds(view)).slice(-2)).toEqual(['live', 'prompt']);
      // Not a swap: nothing is announced.
      await expect(view.locator('.cv-view [role="status"][aria-live="polite"].cv-sr-only')).not.toHaveText('Reply complete');
      if (view !== page) await view.close();
    }
  },
};

// --- R6.9 with no page open: Tower decides nothing it has not read ---

/** Tower gives up on a card 5 s after its turn ends: waited past, it does so with no page open. */
const PAST_GIVE_UP_MS = 6_500;

// Only a page's stream reads the record for the swap. A page closed mid-reply (a phone put away), the
// reply recorded and the turn ended while none is open: the page that comes back gets the reply, never a
// card saying Claude Code did not record it.
const leftWhileRecorded: Scenario = {
  name: 'R6.9 a page closed mid-reply and opened after the turn ended shows the recorded reply, and no "did not record"',
  viewports: [DESKTOP, PHONE],
  async run(driver) {
    const { page } = driver;
    await driver.open(earlier(3));
    await driver.startLive(textCard('t1', 'The reply starts here.\n\nA second paragraph.'));
    await expect(liveCard(page).locator('.cv-live-line')).toHaveText(['The reply starts here.', 'A second paragraph.']);

    await driver.leave();
    await driver.recordReply([assistant('reply-1', [text('The reply starts here.\n\nA second paragraph.\n\nA third, written after the page left.')])]);
    await page.waitForTimeout(PAST_GIVE_UP_MS);
    await driver.comeBack();
    await expect(rowsOf(page, 'text').last()).toContainText('A third, written after the page left.');
    await expect(liveCard(page)).toHaveCount(0);
    await expect(page.getByText('From the terminal: Claude Code did not record this reply')).toHaveCount(0);
  },
};

// The same, the reply never recorded: the page that comes back reads the record, finds no reply, and
// the card is kept, frozen and marked, which is then true.
const leftNeverRecorded: Scenario = {
  name: 'R6.9 a page closed mid-reply and opened after a turn whose reply was never recorded shows the card, frozen and marked',
  viewports: [DESKTOP, PHONE],
  async run(driver) {
    const { page } = driver;
    await driver.open(earlier(3));
    await driver.startLive(textCard('t1', 'A reply the record never gets.'));
    await expect(liveCard(page).locator('.cv-live-line')).toHaveText(['A reply the record never gets.']);

    await driver.leave();
    await driver.replyNotRecorded();
    await page.waitForTimeout(PAST_GIVE_UP_MS);
    await driver.comeBack();
    await expect(liveCard(page).locator('.cv-live-mark')).toHaveText('From the terminal: Claude Code did not record this reply');
    await expect(liveCard(page).locator('.cv-live-line')).toHaveText(['A reply the record never gets.']);
    await expect(liveCard(page).locator('.cv-live-status')).toHaveCount(0);
  },
};

// --- SC1.22, live half: the card comes back whole ---

const liveReconnect: Scenario = {
  name: 'SC1.22 after a drop the live card comes back whole, and a card that ended meanwhile goes',
  async run(driver) {
    const { page } = driver;
    await driver.open(earlier(3));
    await driver.startLive(textCard('t1', 'First paragraph of the reply.\n\nSecond paragraph of the reply.'));
    const card = liveCard(page);
    await expect(card.locator('.cv-live-line')).toHaveCount(2);

    await driver.dropStream(1_500);
    await expect(page.locator('.cv-stream-status')).toHaveText(/Reconnecting/);
    // The card stays while the stream is away, then comes back whole, once.
    await expect(card).toHaveCount(1);
    await expect(page.locator('.cv-stream-status')).toHaveText('', { timeout: 10_000 });
    await expect(card).toHaveCount(1);
    await expect(card.locator('.cv-live-line')).toHaveText(['First paragraph of the reply.', 'Second paragraph of the reply.']);

    // The reply is recorded while the stream is away: the card goes, the reply is drawn once.
    await driver.dropStream(1_500);
    await expect(page.locator('.cv-stream-status')).toHaveText(/Reconnecting/);
    await driver.recordReply([assistant('reply-1', [text('First paragraph of the reply.\n\nSecond paragraph of the reply.')])]);
    await expect(page.locator('.cv-stream-status')).toHaveText('', { timeout: 10_000 });
    await expect(rowsOf(page, 'text')).toHaveCount(1);
    await expect(card).toHaveCount(0);
  },
};

// --- SC1.25: the teamwork word ---

const WORD = new RegExp(`^(${TEAMWORK_WORDS.join('|')}) · \\d+ s$`);

const teamwork: Scenario = {
  name: 'SC1.25 the teamwork word: one per turn on every page, the accessible name plain, and plain words otherwise',
  async run(driver) {
    const { page } = driver;
    await driver.open(earlier(3));
    await expect(stateLine(page)).toHaveText('State not known yet');

    const turnStart = Date.now() - 12_000;
    await driver.setState({ activity: 'working', since: turnStart, turnStart, needsInput: null });
    await expect(stateLine(page)).toHaveText(WORD);
    await expect(page.getByRole('group', { name: /^Working, \d+ seconds?$/ })).toBeVisible();
    const word = ((await stateLine(page).textContent()) ?? '').split(' · ')[0];

    // Re-rendered by new items: the same word.
    await driver.append([prompt('Another prompt')]);
    await expect(stateLine(page)).toHaveText(new RegExp(`^${word} · `));

    // A permission in the turn, then working again from a new time: still the turn's word.
    await driver.setState({ activity: 'needs-input', since: Date.now(), turnStart, needsInput: { kind: 'permission', tool: 'Bash', summary: 'ls' } });
    await expect(stateLine(page)).toHaveText('Needs you: permission for Bash');
    await driver.setState({ activity: 'working', since: Date.now(), turnStart, needsInput: null });
    await expect(stateLine(page)).toHaveText(new RegExp(`^${word} · `));

    // A reconnect, and a second page: the same word.
    await driver.dropStream(1_500);
    await expect(page.locator('.cv-stream-status')).toHaveText('', { timeout: 10_000 });
    await expect(stateLine(page)).toHaveText(new RegExp(`^${word} · `));
    const second = await driver.anotherPage();
    await expect(second.locator('.cv-state-line')).toHaveText(new RegExp(`^${word} · `));
    await second.close();

    await driver.setState({ activity: 'idle', since: Date.now(), turnStart: null, needsInput: null });
    await expect(stateLine(page)).toHaveText('Idle');
    await expect(page.getByRole('group', { name: 'Idle' })).toBeVisible();
  },
};

export const liveScenarios: readonly Scenario[] = [fallbackAlone, fallbackNeverRecorded, cardText, swapAtBottom, swapAbove, swapInside, swapAcrossDrop, frozenAcrossDrop, leftWhileRecorded, leftNeverRecorded, liveReconnect, teamwork];
