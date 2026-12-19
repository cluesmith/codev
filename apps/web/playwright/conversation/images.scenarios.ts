/**
 * Spec 2337, plan phase 6: images in the conversation view's box, at phone width with touch first and then
 * on a desktop, as scenarios over an `InputDriver`. Run against the stub Tower's pane fixture by
 * `conversation-input.spec.ts`, and against a real scratch Tower, with Claude Code's stand-in and through
 * the prefix stand-in, by `packages/codev/…/e2e/spec-2141-input.test.ts` (SC10).
 *
 * SC1 (paste), SC2 (the button, drop, remove), SC3 (sent, taken and drawn), SC4 (refusals, in place), SC8
 * (queued, lines that come back, the hand-back, Press Enter), SC9 (an older Tower), SC11 (a reload, the
 * history), SC14 (Stop cancels a line while its images are attached), and SC2.18 with images in the box.
 * Issue #2460: a PDF and a text file beside an image, and a Word file refused, through the same button.
 */

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, type Locator } from '@playwright/test';
import { NOT_ATTACHABLE, type ConversationEntry } from '@cluesmith/codev-types';
import { image, queue, text, user } from '../../__tests__/conversation/fixtures.js';
import { DESKTOP, PHONE, type InputDriver, type InputFile, type InputScenario } from './driver.js';
import { CIRCLE, FIFTH, HEIC, LETTER, LYING, NOTES, PAPER, SQUARE, STRIPES, TOO_LARGE, TRIANGLE } from './imageFiles.js';
import {
  IDLE,
  expectNoSeriousAxeViolations,
  pressIt,
  rowOf,
  rowShapes,
  sendIt,
  session,
  settledLines,
  working,
} from './input.scenarios.js';

/** What the box says of files not on the list (Issue #2460), after their names. */
const NOT_ON_LIST = `${NOT_ATTACHABLE.charAt(0).toLowerCase()}${NOT_ATTACHABLE.slice(1)}`;

/** The phone first: there the conversation view is the usable one, and the button is the only way in. */
const BOTH = [PHONE, DESKTOP] as const;

/** A measured length's rounding, in px: Firefox gives a 64 px side as 64.00001525878906. */
const ROUNDING = 0.01;

/** A page with the box on it: a scenario's driver, or a real session's (`claude-image-session.mts`). */
type WithView = Pick<InputDriver, 'view'>;

/** The images in the box, above its text: each in its own list item. */
export function attached(driver: WithView): Locator {
  return driver.view.getByRole('list', { name: 'Attached images' }).getByRole('listitem');
}

/** An attached image's remove control, by its place from 1. */
function removeButton(driver: InputDriver, place: number, count: number): Locator {
  return attached(driver).getByRole('button', { name: `Remove image ${place} of ${count}`, exact: true });
}

export function notice(driver: WithView): Locator {
  return driver.view.locator('.cv-input-notice');
}

/** The thumbnails in a row of the conversation. */
export function sentImages(row: Locator): Locator {
  return row.getByRole('list', { name: 'Images sent' }).getByRole('img');
}

/** The thumbnails are these files' pictures, in this order: each named by its place, decoded, within `side` px. */
export async function expectPictures(thumbnails: Locator, files: readonly InputFile[], side: number): Promise<void> {
  await expect(thumbnails).toHaveCount(files.length);
  for (const [index, file] of files.entries()) {
    const thumbnail = thumbnails.nth(index);
    await expect(thumbnail).toHaveAccessibleName(`Image ${index + 1} of ${files.length}`);
    await expect(thumbnail).toHaveAttribute('title', file.name);
    // Its width in pixels, read from the file itself (a PNG's header): this picture, not another one.
    await expect.poll(() => thumbnail.evaluate(element => (element as HTMLImageElement).naturalWidth), file.name).toBe(file.buffer.readUInt32BE(16));
    const box = await thumbnail.boundingBox();
    expect(Math.max(box?.width ?? 0, box?.height ?? 0), `${file.name}, drawn`).toBeGreaterThan(0);
    expect(Math.max(box?.width ?? Infinity, box?.height ?? Infinity), `${file.name}, long side`).toBeLessThanOrEqual(side + ROUNDING);
  }
}

/** The box holds these images, in this order, each uploaded. */
export async function expectReady(driver: WithView, files: readonly InputFile[]): Promise<void> {
  await expectPictures(attached(driver).getByRole('img'), files, 64);
  await expect(driver.view.locator('.cv-attachment:not([data-state="ready"])')).toHaveCount(0);
}

/** Where Tower kept each of these files: the newest upload of as many bytes. */
async function pathsOf(driver: InputDriver, files: readonly InputFile[]): Promise<string[]> {
  const kept = (await driver.uploads()).reverse();
  return files.map(file => {
    const found = kept.find(upload => upload.bytes === file.buffer.length)?.path;
    if (found === undefined || found === null) throw new Error(`Tower kept no upload of ${file.name}`);
    return found;
  });
}

/**
 * The prompt Claude Code records for a line with `count` images: its placeholders, numbered from `first`,
 * before the text, and the images after it (the spec's measurement).
 */
function recorded(line: string, count: number, first = 1): ConversationEntry {
  return user([text(`${placeholders(count, first)} ${line}`.trim()), ...Array(count).fill(image)], { origin: { kind: 'human' } });
}

function placeholders(count: number, first = 1): string {
  return Array.from({ length: count }, (_, index) => `[Image #${first + index}]`).join(' ');
}

const pasteWithText: InputScenario = {
  name: 'SC1: an image pasted with text: the text goes in at the caret, the image shows Uploading and then ready, and Send waits for it, saying why',
  viewports: BOTH,
  async run(driver) {
    await driver.open(session());
    await driver.setState(IDLE);
    await driver.box.fill('look at , please');
    await driver.box.evaluate(element => (element as HTMLTextAreaElement).setSelectionRange(8, 8));
    const release = await driver.holdUploads();
    await driver.pasteImages([SQUARE], 'the red one');
    await expect(driver.box).toHaveValue('look at the red one, please');
    await expect(attached(driver)).toHaveCount(1);
    await expect(attached(driver).getByRole('status')).toHaveText('Uploading');
    await expect(driver.sendButton).toBeDisabled();
    await expect(driver.sendButton).toHaveAccessibleDescription('An image is still uploading');
    // Enter sends nothing either, and the line stays.
    await driver.box.press('Enter');
    await expect(notice(driver)).toContainText('Not sent: an image is still uploading.');
    await expect(driver.box).toHaveValue('look at the red one, please');

    await release();
    await expectReady(driver, [SQUARE]);
    await expect(attached(driver).getByRole('status')).toHaveCount(0);
    await expect(driver.sendButton).toBeEnabled();
    const uploads = await driver.uploads();
    expect(uploads.map(({ type, status, bytes }) => ({ type, status, bytes }))).toEqual([{ type: 'image/png', status: 200, bytes: SQUARE.buffer.length }]);
    expect(await settledLines(driver)).toEqual([]);
  },
};

const fromTheDevice: InputScenario = {
  name: 'SC1, SC2: the device\'s own clipboard, pasted with the keyboard, and files dragged in from outside the page, are attached; text copied alone is pasted as ever',
  viewports: [DESKTOP],
  // The clipboard a test can fill, and a drag begun outside the page (CDP), are Chromium's.
  browsers: ['chromium'],
  async run(driver) {
    const { page } = driver;
    await driver.open(session());
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
    const copy = async (words: string, picture?: InputFile) => {
      await page.evaluate(async ({ plain, base64 }) => {
        const held: Record<string, Blob> = { 'text/plain': new Blob([plain], { type: 'text/plain' }) };
        if (base64 !== null) held['image/png'] = new Blob([Uint8Array.from(atob(base64), char => char.charCodeAt(0))], { type: 'image/png' });
        await navigator.clipboard.write([new ClipboardItem(held)]);
      }, { plain: words, base64: picture?.buffer.toString('base64') ?? null });
    };

    await driver.box.focus();
    await copy('only words');
    await page.keyboard.press('ControlOrMeta+v');
    await expect(driver.box).toHaveValue('only words');
    await expect(attached(driver)).toHaveCount(0);

    await copy(' and a picture', SQUARE);
    await page.keyboard.press('ControlOrMeta+v');
    await expect(driver.box).toHaveValue('only words and a picture');
    // The browser encodes a copied picture again, and names it itself: the same picture, not the same bytes.
    await expect(attached(driver)).toHaveCount(1);
    await expect(attached(driver).first()).toHaveAttribute('data-state', 'ready');
    const pasted = attached(driver).first().getByRole('img');
    await expect.poll(() => pasted.evaluate(element => (element as HTMLImageElement).naturalWidth)).toBe(SQUARE.buffer.readUInt32BE(16));

    const folder = mkdtempSync(path.join(tmpdir(), 'codev-drag-'));
    try {
      const files = [TRIANGLE, CIRCLE].map(file => {
        const at = path.join(folder, file.name);
        writeFileSync(at, file.buffer);
        return at;
      });
      const box = (await driver.box.boundingBox())!;
      const at = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
      const cdp = await page.context().newCDPSession(page);
      const data = { items: [], files, dragOperationsMask: 1 };
      for (const type of ['dragEnter', 'dragOver', 'drop'] as const) await cdp.send('Input.dispatchDragEvent', { type, ...at, data });
      await expect(attached(driver)).toHaveCount(3);
      await expect(driver.view.locator('.cv-attachment[data-state="ready"]')).toHaveCount(3);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
    // Dropped on the box, not opened by the browser in the page's place; and nothing typed was touched.
    await expect(driver.box).toHaveValue('only words and a picture');
    await expect(attached(driver).getByRole('img').nth(1)).toHaveAttribute('title', TRIANGLE.name);
    await expect(attached(driver).getByRole('img').nth(2)).toHaveAttribute('title', CIRCLE.name);
  },
};

const buttonDropRemove: InputScenario = {
  name: 'SC2, SC2.18: the button attaches two images at once, in order; two dropped are attached after them; each can be removed, one still uploading too; the row never moves, and every control is at least 44 px high on a phone',
  viewports: BOTH,
  async run(driver) {
    await driver.open(session());
    await expect(driver.attachButton).toBeEnabled();
    const row = await rowShapes(driver);

    await driver.attach([SQUARE, TRIANGLE]);
    await expectReady(driver, [SQUARE, TRIANGLE]);
    expect(await rowShapes(driver)).toEqual(row);
    await driver.dropImages([CIRCLE, STRIPES]);
    await expectReady(driver, [SQUARE, TRIANGLE, CIRCLE, STRIPES]);
    expect(await rowShapes(driver)).toEqual(row);
    await expectNoSeriousAxeViolations(driver.page);
    if (driver.viewport.touch) {
      for (const button of await driver.view.locator('.cv-input button:visible').all()) {
        expect((await button.boundingBox())?.height ?? 0, await button.getAttribute('aria-label') ?? '').toBeGreaterThanOrEqual(44 - ROUNDING);
      }
    }

    // The second of four, then the last of three: those left keep their order, and are numbered again.
    await pressIt(driver, removeButton(driver, 2, 4));
    await expectReady(driver, [SQUARE, CIRCLE, STRIPES]);
    await pressIt(driver, removeButton(driver, 3, 3));
    await expectReady(driver, [SQUARE, CIRCLE]);

    // One still uploading: its request is abandoned, and Send no longer waits for it.
    const release = await driver.holdUploads();
    await driver.attach([TRIANGLE]);
    await expect(driver.sendButton).toBeDisabled();
    await pressIt(driver, removeButton(driver, 3, 3));
    await expectReady(driver, [SQUARE, CIRCLE]);
    await expect(driver.sendButton).toBeEnabled();
    await expect.poll(async () => (await driver.uploads()).at(-1)?.status).toBe(0);
    await release();
    // The same file may be picked again.
    await driver.attach([TRIANGLE]);
    await expectReady(driver, [SQUARE, CIRCLE, TRIANGLE]);
    expect(await rowShapes(driver)).toEqual(row);
    expect(await settledLines(driver)).toEqual([]);
  },
};

const headline: InputScenario = {
  name: 'SC3: two images attached with the button, one removed, one pasted with text, and sent: one line naming both uploads in order, its prompt drawn with both pictures from Sending to Sent and on as the recorded prompt, the placeholders never shown',
  viewports: BOTH,
  async run(driver) {
    await driver.open(session(), { attachMs: 400 });
    await driver.setState(IDLE);
    await driver.attach([TRIANGLE, SQUARE]);
    await expectReady(driver, [TRIANGLE, SQUARE]);
    await pressIt(driver, removeButton(driver, 1, 2));
    await driver.pasteImages([CIRCLE], 'what is in these?');
    await expectReady(driver, [SQUARE, CIRCLE]);
    await sendIt(driver);

    // The box is empty, text and images; the line is the person's prompt, with its pictures, at once.
    await expect(driver.box).toHaveValue('');
    await expect(attached(driver)).toHaveCount(0);
    const row = rowOf(driver, 'what is in these?');
    const word = row.locator('.cv-sent-word');
    await expect(word).toHaveText('Sending…');
    await expectPictures(sentImages(row), [SQUARE, CIRCLE], 96);
    await expect(word).toHaveText('Sent', { timeout: 10_000 });
    await expectPictures(sentImages(row), [SQUARE, CIRCLE], 96);
    expect(await driver.sentLines()).toEqual(['what is in these?']);
    expect(await driver.sentAttachments()).toEqual([await pathsOf(driver, [SQUARE, CIRCLE])]);

    // The record shows it: the same item, its pictures kept, no placeholder and no note in their place.
    await driver.append([recorded('what is in these?', 2)]);
    await expect(row).not.toHaveAttribute('data-item-id', /^sent:/);
    await expect(row).toHaveCount(1);
    await expect(word).toHaveText('Sent');
    await expectPictures(sentImages(row), [SQUARE, CIRCLE], 96);
    await expect(row).not.toContainText('Image #');
    await expect(row).not.toContainText('shown only in the terminal');
    await expectNoSeriousAxeViolations(driver.page);
    expect(await settledLines(driver)).toEqual(['what is in these?']);
  },
};

const imagesAlone: InputScenario = {
  name: 'SC3, R5.2: a line of images alone is sent, and its recorded prompt is the pictures and nothing else',
  viewports: BOTH,
  async run(driver) {
    await driver.open(session());
    await driver.setState(IDLE);
    await expect(driver.sendButton).toBeDisabled();
    await driver.attach([STRIPES]);
    await expectReady(driver, [STRIPES]);
    await expect(driver.sendButton).toBeEnabled();
    await sendIt(driver);
    const row = driver.view.locator('.cv-list > article').filter({ has: driver.page.getByRole('list', { name: 'Images sent' }) });
    await expect(row.locator('.cv-sent-word')).toHaveText('Sent', { timeout: 10_000 });
    expect(await driver.sentLines()).toEqual(['']);
    expect(await driver.sentAttachments()).toEqual([await pathsOf(driver, [STRIPES])]);
    await driver.append([recorded('', 1)]);
    await expect(row).toHaveCount(1);
    await expect(row).not.toHaveAttribute('data-item-id', /^sent:/);
    await expectPictures(sentImages(row), [STRIPES], 96);
    await expect(row.locator('.cv-prompt-text')).toHaveCount(0);
  },
};

const refusedHere: InputScenario = {
  name: 'SC4, R3.7: refused in place, the text kept: an image over the limit, files not on the list (Issue #2460), a fifth image, and images with a command; the good files of the same pick are attached',
  viewports: BOTH,
  async run(driver) {
    await driver.open(session());
    await driver.setState(IDLE);
    await driver.box.fill('my words');
    await driver.attach([TOO_LARGE]);
    await expect(notice(driver)).toContainText('huge.png: Image too large: 10.1 MB, and the limit is 10 MB.');
    await expect(attached(driver)).toHaveCount(0);
    await driver.attach([LETTER, SQUARE, HEIC]);
    await expect(notice(driver)).toContainText(`letter.docx, photo.heic: ${NOT_ON_LIST}.`);
    await expectReady(driver, [SQUARE]);

    await driver.attach([TRIANGLE, CIRCLE, STRIPES, FIFTH]);
    await expect(notice(driver)).toContainText('fifth.png not attached: at most 4 images in one line.');
    await expectReady(driver, [SQUARE, TRIANGLE, CIRCLE, STRIPES]);
    // Only what was attached was uploaded.
    expect((await driver.uploads()).map(upload => upload.status)).toEqual([200, 200, 200, 200]);
    await expect(driver.box).toHaveValue('my words');

    await driver.box.fill('/compact');
    await sendIt(driver);
    await expect(notice(driver)).toContainText('A command cannot carry images: nothing was sent.');
    await expect(driver.box).toHaveValue('/compact');
    await expectReady(driver, [SQUARE, TRIANGLE, CIRCLE, STRIPES]);
    expect(await settledLines(driver)).toEqual([]);
  },
};

const notUploaded: InputScenario = {
  name: 'SC4, R3.6: an upload that fails leaves the image in the box, Not uploaded, with why and Try again; Send waits; the text is kept; and once uploaded the line goes',
  viewports: BOTH,
  uploadRefused: true,
  async run(driver) {
    await driver.open(session());
    await driver.setState(IDLE);
    await driver.box.fill('my words');
    const failed = attached(driver).filter({ hasText: 'Not uploaded' });

    // A file whose type lies: Tower reads its bytes, and its reason is the one shown.
    await driver.attach([LYING]);
    await expect(failed).toContainText(`Not uploaded: ${NOT_ATTACHABLE}`);
    await pressIt(driver, removeButton(driver, 1, 1));
    await expect(attached(driver)).toHaveCount(0);

    await driver.failUploads({ status: 500, reason: 'An invented reason' }, { status: 500 }, 'dropped');
    await driver.attach([SQUARE]);
    const tryAgain = attached(driver).getByRole('button', { name: 'Try again: image 1 of 1', exact: true });
    await expect(failed).toContainText('Not uploaded: An invented reason');
    await expect(driver.sendButton).toBeDisabled();
    await expect(driver.sendButton).toHaveAccessibleDescription('An image was not uploaded: try again or remove it');
    await driver.box.press('Enter');
    await expect(notice(driver)).toContainText('Not sent: an image was not uploaded: try again or remove it.');
    await expectNoSeriousAxeViolations(driver.page);
    if (driver.viewport.touch) expect((await tryAgain.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
    await pressIt(driver, tryAgain);
    await expect(failed).toContainText('Not uploaded: Tower answered 500');
    await pressIt(driver, tryAgain);
    await expect(failed).toContainText('Not uploaded: it did not reach Tower');
    await expect(driver.box).toHaveValue('my words');
    expect(await settledLines(driver)).toEqual([]);

    await pressIt(driver, tryAgain);
    await expectReady(driver, [SQUARE]);
    expect((await driver.uploads()).map(upload => upload.status)).toEqual([415, 500, 500, 0, 200]);
    await sendIt(driver);
    await expect(rowOf(driver, 'my words').locator('.cv-sent-word')).toHaveText('Sent', { timeout: 10_000 });
    expect(await driver.sentAttachments()).toEqual([await pathsOf(driver, [SQUARE])]);
  },
};

const queued: InputScenario = {
  name: 'SC8: a line with an image sent while the agent works is drawn Queued, with its picture, and then as its prompt',
  viewports: BOTH,
  async run(driver) {
    await driver.open(session());
    await driver.setState(working());
    await driver.attach([CIRCLE]);
    await expectReady(driver, [CIRCLE]);
    await driver.box.fill('and this one');
    await sendIt(driver);
    const row = rowOf(driver, 'and this one');
    await expect(row.locator('.cv-sent-word')).toHaveText('Sent', { timeout: 10_000 });
    // Its enqueue holds the text with its placeholder, and no image (the spec's measurement).
    await driver.append([queue('enqueue', '[Image #1] and this one')]);
    await expect(row.locator('.cv-sent-word')).toHaveText('Queued');
    await expect(row).toHaveCount(1);
    await expectPictures(sentImages(row), [CIRCLE], 96);
    await driver.append([queue('dequeue'), recorded('and this one', 1)]);
    await expect(row).not.toHaveAttribute('data-item-id', /^sent:/);
    await expect(row).toHaveCount(1);
    await expectPictures(sentImages(row), [CIRCLE], 96);
    await expect(row).not.toContainText('Image #');
  },
};

const comesBack: InputScenario = {
  name: 'SC8, R5.3 to R5.5: a line Tower did not write comes back whole, its text and its images in order, whatever refused it, and goes when sent again; an image gone from Tower is marked, and Try again uploads it',
  viewports: BOTH,
  async run(driver) {
    await driver.open(session());
    await driver.setState(IDLE);
    const refusals = [
      { status: 'composer-busy', says: "Not sent: Claude Code's input box holds text.", clearIt: 1, openTerminal: 1 },
      { status: 'image-not-attached', says: 'Not sent: Claude Code did not take an image. Its input box holds what was written.', clearIt: 1, openTerminal: 1 },
      { status: 'dropped', says: "Not sent whole: part of it may be in Claude Code's input box.", clearIt: 1, openTerminal: 1 },
      { status: 'busy', says: 'Not sent: the terminal was busy', clearIt: 0, openTerminal: 0 },
    ];
    await driver.script({ lineResults: [...refusals.map(refusal => refusal.status), { status: 'image-missing', missing: [1] }] });
    await driver.attach([SQUARE, TRIANGLE]);
    await expectReady(driver, [SQUARE, TRIANGLE]);
    await driver.box.fill('both of these');
    for (const { says, clearIt, openTerminal } of refusals) {
      await sendIt(driver);
      await expect(notice(driver)).toContainText(says);
      await expect(notice(driver)).toContainText('Your line and its images are back in the box.');
      await expect(notice(driver).getByRole('button', { name: 'Clear it' })).toHaveCount(clearIt);
      await expect(notice(driver).getByRole('button', { name: 'Open terminal' })).toHaveCount(openTerminal);
      await expect(driver.box).toHaveValue('both of these');
      await expectReady(driver, [SQUARE, TRIANGLE]);
      await expect(rowOf(driver, 'both of these')).toHaveCount(0);
    }

    await sendIt(driver);
    await expect(notice(driver)).toContainText('Not sent: an image was no longer on Tower. Try again on it, then Send.');
    await expect(driver.box).toHaveValue('both of these');
    await expect(attached(driver).nth(0)).toHaveAttribute('data-state', 'ready');
    await expect(attached(driver).nth(1)).toContainText('Not uploaded: it was no longer on Tower');
    await expect(driver.sendButton).toBeDisabled();
    await pressIt(driver, attached(driver).getByRole('button', { name: 'Try again: image 2 of 2', exact: true }));
    await expectReady(driver, [SQUARE, TRIANGLE]);
    const uploads = await driver.uploads();
    expect(uploads).toHaveLength(3);
    await sendIt(driver);
    await expect(rowOf(driver, 'both of these').locator('.cv-sent-word')).toHaveText('Sent');
    const lines = await driver.sentAttachments();
    const before = lines[0]!;
    expect(lines.slice(0, -1)).toEqual(Array(5).fill(before));
    // The first image's upload is used again; the second is the new one.
    expect(lines.at(-1)).toEqual([before[0], uploads[2]!.path]);
    expect(before[1]).not.toBe(uploads[2]!.path);
    expect(await settledLines(driver)).toEqual(Array(6).fill('both of these'));

    // Come back while another line is being written: its images join the box's, and its text is kept.
    await driver.script({ lineResults: [...Array(6).fill('written'), 'busy'], resultDelayMs: 400 });
    await driver.attach([CIRCLE]);
    await expectReady(driver, [CIRCLE]);
    await driver.box.fill('the refused one');
    await sendIt(driver);
    await driver.box.fill('a new draft');
    await expect(notice(driver)).toContainText('Its images are back in the box: press ↑ to get its text back.');
    await expect(driver.box).toHaveValue('a new draft');
    await expectReady(driver, [CIRCLE]);
    await driver.box.press('ArrowUp');
    await expect(driver.box).toHaveValue('the refused one');
  },
};

const droppedMidLine: InputScenario = {
  name: 'R5.3, SC2.23: the connection dropped between a line with an image and its result: both come back, the notice says it may not have been sent, nothing is sent again, and the notice goes when the record shows the line',
  viewports: BOTH,
  async run(driver) {
    await driver.open(session());
    await driver.setState(IDLE);
    await driver.attach([SQUARE]);
    await expectReady(driver, [SQUARE]);
    await driver.script({ lineResults: [null] });
    await driver.box.fill('did this arrive');
    await sendIt(driver);
    await expect(rowOf(driver, 'did this arrive').locator('.cv-sent-word')).toHaveText('Sending…');
    await driver.dropConnection(300);
    await expect(notice(driver)).toContainText('The connection dropped: this may not have been sent. Your line and its images are back in the box.');
    await expect(driver.box).toHaveValue('did this arrive');
    await expectReady(driver, [SQUARE]);
    await expect(driver.view).toHaveAttribute('data-lines', 'ready', { timeout: 10_000 });
    // The new connection takes images too.
    await expect(driver.attachButton).toBeEnabled();
    expect(await settledLines(driver)).toEqual(['did this arrive']);
    await driver.append([recorded('did this arrive', 1)]);
    await expect(notice(driver)).toHaveCount(0);
    // It was sent: its prompt draws its picture, and the box's copy still draws its own.
    await expectPictures(sentImages(rowOf(driver, 'did this arrive')), [SQUARE], 96);
    await expectReady(driver, [SQUARE]);
  },
};

const handBack: InputScenario = {
  name: 'SC8, R5.6: a line with an image stopped before any output comes back to the box with its image; Clear it empties Claude Code\'s box and leaves the view\'s as it is, and the line goes again',
  viewports: BOTH,
  async run(driver) {
    await driver.open(session(), { keyResults: [{ status: 'written', handBack: { handedBack: true, afterMs: 300 } }, 'written'] });
    await driver.setState(IDLE);
    await driver.attach([TRIANGLE]);
    await expectReady(driver, [TRIANGLE]);
    await driver.box.fill('a line to stop');
    await sendIt(driver);
    await expect(rowOf(driver, 'a line to stop').locator('.cv-sent-word')).toHaveText('Sent', { timeout: 10_000 });
    await driver.setState(working());
    await pressIt(driver, driver.stopButton);
    await expect(notice(driver)).toContainText("Claude Code's input box holds your stopped line.");
    await expect(driver.box).toHaveValue('a line to stop');
    await expectReady(driver, [TRIANGLE]);
    await expect(rowOf(driver, 'a line to stop')).toHaveCount(0);
    await driver.setState(IDLE);

    await pressIt(driver, notice(driver).getByRole('button', { name: 'Clear it' }));
    await expect(notice(driver)).toHaveCount(0);
    expect(await driver.sentKeys()).toEqual(['escape', 'clear-composer']);
    await expect(driver.box).toHaveValue('a line to stop');
    await expectReady(driver, [TRIANGLE]);
    await sendIt(driver);
    await expect(rowOf(driver, 'a line to stop').locator('.cv-sent-word')).toHaveText('Sent', { timeout: 10_000 });
    const path = await pathsOf(driver, [TRIANGLE]);
    expect(await driver.sentAttachments()).toEqual([path, path]);
  },
};

const pressEnter: InputScenario = {
  name: 'SC8, R5.7: a line with an image Claude Code has not taken offers Press Enter in the terminal, its picture still drawn, and once pressed and recorded it is Sent',
  viewports: BOTH,
  async run(driver) {
    await driver.open(session());
    await driver.setState(IDLE);
    await driver.attach([SQUARE]);
    await expectReady(driver, [SQUARE]);
    await driver.box.fill('press it for me');
    await sendIt(driver);
    const row = rowOf(driver, 'press it for me');
    await expect(row.locator('.cv-sent-word')).toHaveText('Claude Code has not taken this line yet', { timeout: 6_000 });
    await expectPictures(sentImages(row), [SQUARE], 96);
    await pressIt(driver, row.getByRole('button', { name: 'Press Enter in the terminal' }));
    await expect.poll(() => driver.sentKeys()).toEqual(['enter']);
    await driver.append([recorded('press it for me', 1)]);
    await expect(row.locator('.cv-sent-word')).toHaveText('Sent');
    await expectPictures(sentImages(row), [SQUARE], 96);
  },
};

const olderTower: InputScenario = {
  name: 'SC9: a Tower that does not say it takes images: the button is off and says why, an image pasted or dropped is not attached and the notice says the same, and its text still goes in; a Tower that does, after a reconnect, turns it on, and one that does not turns it off',
  viewports: BOTH,
  async run(driver) {
    await driver.open(session(), { takesImages: false });
    const reason = 'This Tower cannot take images yet: update Tower';
    await expect(driver.attachButton).toBeDisabled();
    await expect(driver.attachButton).toHaveAccessibleDescription(reason);
    await driver.pasteImages([SQUARE], 'words beside it');
    await expect(notice(driver)).toContainText(`Not attached. ${reason}.`);
    await expect(driver.box).toHaveValue('words beside it');
    await pressIt(driver, notice(driver).getByRole('button', { name: 'Dismiss' }));
    await driver.dropImages([TRIANGLE]);
    await expect(notice(driver)).toContainText(`Not attached. ${reason}.`);
    await expect(attached(driver)).toHaveCount(0);
    expect(await driver.uploads()).toEqual([]);
    // Typing is as it was.
    await sendIt(driver);
    await expect(rowOf(driver, 'words beside it').locator('.cv-sent-word')).toHaveText('Sent');
    expect(await driver.sentAttachments()).toEqual([[]]);

    // Tower updated, then replaced by the older one: each connection's own answer decides.
    await driver.script({});
    await driver.dropConnection(0);
    await expect(driver.attachButton).toBeEnabled({ timeout: 10_000 });
    await driver.attach([SQUARE]);
    await expectReady(driver, [SQUARE]);
    await driver.script({ takesImages: false });
    await driver.dropConnection(0);
    await expect(driver.attachButton).toBeDisabled({ timeout: 10_000 });
    await expect(driver.attachButton).toHaveAccessibleDescription(reason);
    // The image attached before stays the person's, and Send says why it cannot go.
    await expect(driver.view).toHaveAttribute('data-lines', 'ready');
    await driver.box.fill('with the older one');
    await sendIt(driver);
    await expect(notice(driver)).toContainText('Images cannot be sent on this connection: nothing was sent.');
    await expect(driver.box).toHaveValue('with the older one');
    await expectReady(driver, [SQUARE]);
    expect(await settledLines(driver)).toEqual(['words beside it']);
  },
};

const acrossReload: InputScenario = {
  name: 'SC11: a reload keeps the draft\'s text and no image; the history holds the text of a line sent with images and no image; its recorded prompt then says, for each image, that one was sent; nothing of an image is in the device\'s storage',
  viewports: BOTH,
  async run(driver) {
    await driver.open(session());
    await driver.setState(IDLE);
    await driver.attach([SQUARE, TRIANGLE]);
    await expectReady(driver, [SQUARE, TRIANGLE]);
    await driver.box.fill('sent with two');
    await sendIt(driver);
    const row = rowOf(driver, 'sent with two');
    await expect(row.locator('.cv-sent-word')).toHaveText('Sent', { timeout: 10_000 });
    await driver.append([recorded('sent with two', 2)]);
    await expect(row).not.toHaveAttribute('data-item-id', /^sent:/);

    await driver.attach([CIRCLE]);
    await expectReady(driver, [CIRCLE]);
    await driver.box.fill('half a thought');
    // Past the draft's debounce, so that what would be kept of the image has been.
    await driver.page.waitForTimeout(800);
    const stored = JSON.stringify(await driver.deviceStorage());
    expect(stored).toContain('half a thought');
    for (const trace of ['paste-images', 'blob:', 'data:image', SQUARE.name, TRIANGLE.name, CIRCLE.name]) expect(stored, trace).not.toContain(trace);

    await driver.reload();
    await expect(driver.box).toHaveValue('half a thought');
    await expect(attached(driver)).toHaveCount(0);
    await expect(row).toHaveCount(1);
    await expect(sentImages(row)).toHaveCount(0);
    await expect(row.locator('.cv-terminal-note > span')).toHaveText(['Image 1: shown only in the terminal.', 'Image 2: shown only in the terminal.']);
    await expect(row.locator('.cv-prompt-text')).toHaveText('sent with two');
    await driver.box.press('ArrowUp');
    await expect(driver.box).toHaveValue('sent with two');
    await expect(attached(driver)).toHaveCount(0);
  },
};

const stopCancels: InputScenario = {
  name: 'SC14: Stop while Claude Code is still attaching a line\'s images cancels that line, the agent idle or not: it comes back whole, the notice says so, Stop is done at once, and the line goes when sent again',
  viewports: BOTH,
  async run(driver) {
    await driver.open(session(), { attachMs: 1_200 });
    await driver.setState(IDLE);
    await expect(driver.stopButton).toBeDisabled();
    await driver.attach([SQUARE, TRIANGLE]);
    await expectReady(driver, [SQUARE, TRIANGLE]);
    await driver.box.fill('wait, not yet');
    await sendIt(driver);
    const row = rowOf(driver, 'wait, not yet');
    await expect(row.locator('.cv-sent-word')).toHaveText('Sending…');
    await expect(driver.stopButton).toBeEnabled();
    // Into the second image.
    await driver.page.waitForTimeout(1_600);
    await pressIt(driver, driver.stopButton);
    await expect(notice(driver)).toContainText('Not sent: you stopped it. Your line and its images are back in the box.', { timeout: 10_000 });
    await expect(driver.box).toHaveValue('wait, not yet');
    await expectReady(driver, [SQUARE, TRIANGLE]);
    await expect(row).toHaveCount(0);
    // Not stopping any more, and nothing is left to stop.
    await expect(driver.stopButton).toHaveAttribute('aria-busy', 'false');
    await expect(driver.stopButton).toBeDisabled();
    expect(await driver.sentKeys()).toEqual(['escape']);

    await sendIt(driver);
    await expect(row.locator('.cv-sent-word')).toHaveText('Sent', { timeout: 10_000 });
    const paths = await pathsOf(driver, [SQUARE, TRIANGLE]);
    expect(await driver.sentAttachments()).toEqual([paths, paths]);
  },
};

const keyboardUp: InputScenario = {
  name: 'SC2.18: on a phone with the keyboard up and four images attached, every control of the box is in view and nothing scrolls sideways',
  viewports: [PHONE],
  async run(driver) {
    await driver.open(session());
    await driver.attach([SQUARE, TRIANGLE, CIRCLE, STRIPES]);
    await expectReady(driver, [SQUARE, TRIANGLE, CIRCLE, STRIPES]);
    const covered = 300;
    await driver.coverBottom(covered);
    const bottom = PHONE.height - covered;
    for (const target of [driver.attachButton, driver.box, driver.sendButton, driver.stopButton, ...await attached(driver).getByRole('button').all()]) {
      await expect.poll(async () => {
        const box = await target.boundingBox();
        return box === null ? Infinity : box.y + box.height;
      }).toBeLessThanOrEqual(bottom + 0.5);
      const box = (await target.boundingBox())!;
      expect(box.y).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(PHONE.width + 0.5);
    }
    expect(await driver.view.evaluate(view => view.scrollWidth - view.clientWidth)).toBeLessThanOrEqual(0);
    await driver.coverBottom(0);
  },
};

/** A document's place in the strip or a sent line: its name, then its size (Issue #2460). */
const named = (file: InputFile): string => `${file.name}${file.buffer.length} B`;

const documents: InputScenario = {
  name: 'Issue #2460: a PDF and a text file attached with the same button as an image, a Word file refused in place; each document its name and size, never drawn; sent with the image, the documents drawn by name and size from Sending to the recorded prompt, Tower\'s paths never shown',
  viewports: BOTH,
  async run(driver) {
    await driver.open(session());
    await driver.setState(IDLE);
    await driver.box.fill('read these');
    await driver.attach([PAPER, NOTES, SQUARE, LETTER]);
    await expect(notice(driver)).toContainText(`letter.docx: ${NOT_ON_LIST}.`);
    const strip = driver.view.getByRole('list', { name: 'Attached files' });
    await expect(strip.getByRole('listitem')).toHaveCount(3);
    await expect(driver.view.locator('.cv-attachment[data-state="ready"]')).toHaveCount(3);
    // Only the image is drawn; each document is its name and size.
    await expectPictures(strip.getByRole('img'), [SQUARE], 64);
    await expect(strip.locator('.cv-attachment-file')).toHaveText([named(PAPER), named(NOTES)]);
    const remove = strip.getByRole('button', { name: 'Remove paper.pdf', exact: true });
    await expect(remove).toBeVisible();
    if (driver.viewport.touch) expect((await remove.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
    const [paper, notes, square] = await pathsOf(driver, [PAPER, NOTES, SQUARE]);
    // Kept under its own name, made safe.
    expect(path.basename(paper!)).toMatch(/^paste-[0-9a-f-]{36}-paper\.pdf$/u);
    expect(path.basename(notes!)).toMatch(/^paste-[0-9a-f-]{36}-notes\.txt$/u);
    await expectNoSeriousAxeViolations(driver.page);

    await sendIt(driver);
    await expect(strip).toHaveCount(0);
    const row = rowOf(driver, 'read these');
    const files = row.getByRole('list', { name: 'Files sent' }).getByRole('listitem');
    await expect(row.locator('.cv-sent-word')).toHaveText('Sent', { timeout: 10_000 });
    await expect(files).toHaveText([named(PAPER), named(NOTES)]);
    await expectPictures(sentImages(row), [SQUARE], 96);
    expect(await driver.sentAttachments()).toEqual([[paper, notes, square]]);

    // The record shows what Tower wrote: the image's placeholder, the text, then a line per document.
    await driver.append([user([text(`[Image #1] read these\nAttached: ${paper}\nAttached: ${notes}`), image], { origin: { kind: 'human' } })]);
    await expect(row).not.toHaveAttribute('data-item-id', /^sent:/);
    await expect(row).toHaveCount(1);
    await expect(files).toHaveText([named(PAPER), named(NOTES)]);
    await expectPictures(sentImages(row), [SQUARE], 96);
    await expect(row).not.toContainText('Attached:');
    await expect(row).not.toContainText('paste-');
    await expectNoSeriousAxeViolations(driver.page);
    expect(await settledLines(driver)).toEqual(['read these']);
  },
};

export const imageScenarios: readonly InputScenario[] = [
  pasteWithText,
  fromTheDevice,
  buttonDropRemove,
  headline,
  imagesAlone,
  documents,
  refusedHere,
  notUploaded,
  queued,
  comesBack,
  droppedMidLine,
  handBack,
  pressEnter,
  olderTower,
  acrossReload,
  stopCancels,
  keyboardUp,
];
