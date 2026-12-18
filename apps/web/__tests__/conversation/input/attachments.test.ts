/**
 * Spec 2337 plan phase 3: the box's images as a model (R3.4–R3.8, R5.3, R5.4).
 */

import { describe, expect, it } from 'vitest';
import { LINE_IMAGES_MAX, PASTE_IMAGE_MAX_BYTES } from '@cluesmith/codev-types';
import {
  IMAGE_ACCEPT,
  IMAGE_GONE_REASON,
  addFiles,
  checkImageFile,
  droppedImages,
  imagesBlock,
  imagesUnavailable,
  imagesUnavailableNotice,
  lineImages,
  markFailed,
  markUploaded,
  markUploading,
  nameOf,
  pastedImages,
  returnImages,
  tooManyText,
  uploadFailure,
  type Attachment,
} from '../../../src/conversation/input/attachments.js';
import type { LineImage } from '../../../src/conversation/input/lineChannel.js';
import { PasteImageTooLargeError, PasteImageUploadError } from '../../../src/lib/paste-image.js';

const MiB = 1024 * 1024;
const png = (name: string, size = 1_000) => ({ name, type: 'image/png', size });

function attachment(id: number, state: Attachment['state'], extra: Partial<Attachment> = {}): Attachment {
  return { id, file: new Blob(['x'], { type: 'image/png' }), name: `photo-${id}.png`, preview: `blob:box/${id}`, state, ...extra };
}

describe('checked on the device, before any upload (R3.4)', () => {
  it('a type Claude Code does not take: named, with the four it does', () => {
    expect(checkImageFile({ name: 'photo.heic', type: 'image/heic', size: 1_000 }, 'Claude Code')).toBe('photo.heic: not an image Claude Code takes (PNG, JPEG, GIF or WebP)');
    expect(checkImageFile({ name: 'notes.pdf', type: 'application/pdf', size: 1_000 }, 'Claude Code')).toBe('notes.pdf: not an image Claude Code takes (PNG, JPEG, GIF or WebP)');
  });

  it('larger than the limit: the existing message, with the file\'s name; at the limit it passes', () => {
    expect(checkImageFile(png('big.png', 11 * MiB), 'Claude Code')).toBe('big.png: Image too large: 11.0 MB, and the limit is 10 MB');
    expect(checkImageFile(png('edge.png', PASTE_IMAGE_MAX_BYTES), 'Claude Code')).toBeNull();
    expect(checkImageFile(png('over.png', PASTE_IMAGE_MAX_BYTES + 1), 'Claude Code')).toMatch(/^over\.png: Image too large/u);
  });

  it('PNG, JPEG, GIF and WebP pass; the picker offers exactly those', () => {
    for (const type of ['image/png', 'image/jpeg', 'image/gif', 'image/webp']) expect(checkImageFile({ name: 'a', type, size: 1 }, 'Claude Code')).toBeNull();
    expect(IMAGE_ACCEPT).toBe('image/png,image/jpeg,image/gif,image/webp');
  });

  it('a pasted image with no name is called "image"', () => {
    expect(nameOf({ name: '' })).toBe('image');
    expect(checkImageFile({ name: '', type: 'image/bmp', size: 1 }, 'Claude Code')).toMatch(/^image: not an image/u);
  });
});

describe('addFiles (R3.4, R3.5)', () => {
  it('a HEIC and an 11 MiB PNG refused with their messages, the others attached in order', () => {
    const files = [png('a.png'), { name: 'photo.heic', type: 'image/heic', size: 10 }, png('big.png', 11 * MiB), png('b.png')];
    const plan = addFiles(0, files, 'Claude Code');
    expect(plan.attach.map(file => file.name)).toEqual(['a.png', 'b.png']);
    expect(plan.notice).toBe('photo.heic: not an image Claude Code takes (PNG, JPEG, GIF or WebP). big.png: Image too large: 11.0 MB, and the limit is 10 MB.');
  });

  it('a fifth image is named in the limit notice, never dropped silently', () => {
    const files = Array.from({ length: 5 }, (_, i) => png(`photo-${i + 1}.jpg`));
    const plan = addFiles(0, files, 'Claude Code');
    expect(plan.attach).toHaveLength(LINE_IMAGES_MAX);
    expect(plan.notice).toBe(`photo-5.jpg not attached: at most ${LINE_IMAGES_MAX} images in one line.`);
  });

  it('counts what the box holds: three held, three picked, one attached and two named', () => {
    const plan = addFiles(3, [png('x.png'), png('y.png'), png('z.png')], 'Claude Code');
    expect(plan.attach.map(file => file.name)).toEqual(['x.png']);
    expect(plan.notice).toBe('y.png, z.png not attached: at most 4 images in one line.');
  });

  it('a box already past the limit (a line came back) attaches nothing more, and says so', () => {
    const plan = addFiles(5, [png('x.png')], 'Claude Code');
    expect(plan.attach).toEqual([]);
    expect(plan.notice).toBe('x.png not attached: at most 4 images in one line.');
  });

  it('every file attached: nothing to say', () => {
    expect(addFiles(0, [png('a.png')], 'Claude Code')).toEqual({ attach: [png('a.png')], notice: null });
  });
});

describe('uploads (R3.6)', () => {
  it('a failure says Tower\'s reason when it gave one, else its status, else that it did not reach Tower', () => {
    expect(uploadFailure(new PasteImageUploadError(415, 'not an image Claude Code takes (PNG, JPEG, GIF or WebP)'))).toBe('not an image Claude Code takes (PNG, JPEG, GIF or WebP)');
    expect(uploadFailure(new PasteImageUploadError(500, null))).toBe('Tower answered 500');
    expect(uploadFailure(new PasteImageTooLargeError(11 * MiB))).toBe('Image too large: 11.0 MB, and the limit is 10 MB');
    expect(uploadFailure(new TypeError('Failed to fetch'))).toBe('it did not reach Tower');
  });

  it('marks: uploading, then ready with its path, or failed with why; nothing of the state before stays', () => {
    const list = [attachment(1, 'uploading'), attachment(2, 'failed', { reason: 'it did not reach Tower' })];
    const ready = markUploaded(list, 1, '/state/paste-images/a.png');
    expect(ready[0]).toEqual({ ...attachment(1, 'ready'), path: '/state/paste-images/a.png', file: list[0]!.file });
    expect(ready[1]).toBe(list[1]);
    const again = markUploading(list, 2);
    expect(again[1]).toEqual({ ...attachment(2, 'uploading'), file: list[1]!.file });
    expect(again[1]).not.toHaveProperty('reason');
    expect(markFailed(ready, 1, 'Tower answered 500')[0]).toEqual({ ...attachment(1, 'failed'), reason: 'Tower answered 500', file: list[0]!.file });
  });
});

describe('when Send may go (R3.5, R3.6, R5.3)', () => {
  it('waits while one uploads, then while one failed, then while there are more than the limit', () => {
    const ready = (n: number) => Array.from({ length: n }, (_, i) => attachment(i + 1, 'ready', { path: `/p/${i}` }));
    expect(imagesBlock([])).toBeNull();
    expect(imagesBlock(ready(LINE_IMAGES_MAX))).toBeNull();
    expect(imagesBlock(ready(LINE_IMAGES_MAX + 1))).toBe('too-many');
    expect(imagesBlock([...ready(5), attachment(9, 'failed')])).toBe('failed');
    expect(imagesBlock([attachment(8, 'failed'), attachment(9, 'uploading')])).toBe('uploading');
  });

  it('the line takes each image\'s path and the page\'s copy; one not uploaded is never sent', () => {
    const item = attachment(1, 'ready', { path: '/p/1' });
    expect(lineImages([item])).toEqual([{ path: '/p/1', file: item.file, name: item.name, preview: item.preview }]);
    expect(() => lineImages([attachment(2, 'uploading')])).toThrow(/not uploaded/u);
  });

  it('too many: how many there are, and how many to remove', () => {
    expect(tooManyText(6)).toBe('6 images attached: at most 4 go in one line. Remove 2 to send.');
  });
});

describe('coming back (R5.3, R5.4, R5.6)', () => {
  const image = (n: number): LineImage => ({ path: `/p/${n}`, file: new Blob([String(n)], { type: 'image/png' }), name: `line-${n}.png`, preview: `blob:line/${n}` });
  let next = 100;
  const make = (line: LineImage) => ({ id: next++, preview: `${line.preview}/again` });

  it('a line of two back in a box holding three: five, the box\'s first and the line\'s in its order, each with its own object URL', () => {
    const box = [attachment(1, 'ready', { path: '/b/1' }), attachment(2, 'uploading'), attachment(3, 'failed', { reason: 'r' })];
    const after = returnImages(box, [image(1), image(2)], [], make);
    expect(after).toHaveLength(5);
    expect(after.slice(0, 3)).toEqual(box);
    expect(after.slice(3).map(item => [item.name, item.state, item.path, item.preview])).toEqual([
      ['line-1.png', 'ready', '/p/1', 'blob:line/1/again'],
      ['line-2.png', 'ready', '/p/2', 'blob:line/2/again'],
    ]);
    expect(imagesBlock(after.filter(item => item.state === 'ready'))).toBeNull();
  });

  it('image-missing: the images Tower named are not uploaded, with Try again; the others ready', () => {
    const after = returnImages([], [image(1), image(2), image(3)], [1], make);
    expect(after.map(item => item.state)).toEqual(['ready', 'failed', 'ready']);
    expect(after[1]).toMatchObject({ reason: IMAGE_GONE_REASON, file: expect.any(Blob) });
    expect(after[1]).not.toHaveProperty('path');
  });
});

describe('where images cannot go (R3.8)', () => {
  it('before any answer, connecting; an older Tower, update it; an agent that cannot, said so; taken, nothing', () => {
    expect(imagesUnavailable(null)).toBe('Connecting');
    expect(imagesUnavailable('old-tower')).toBe('This Tower cannot take images yet: update Tower');
    expect(imagesUnavailable('not-this-agent')).toBe('This agent cannot take images');
    expect(imagesUnavailable('taken')).toBeNull();
  });

  it('a paste or drop then is not attached, and the notice says the same', () => {
    expect(imagesUnavailableNotice('Connecting')).toBe('Not attached: connecting. Try again in a moment.');
    expect(imagesUnavailableNotice('This Tower cannot take images yet: update Tower')).toBe('Not attached. This Tower cannot take images yet: update Tower.');
  });
});

describe('what a paste or drop holds (R3.1, R3.3)', () => {
  const file = (name: string, type: string) => new File(['x'], name, { type });
  it('a paste: every file whose type is an image, in order; text and other files are not', () => {
    const heic = file('p.heic', 'image/heic');
    const shot = file('image.png', 'image/png');
    const items = [
      { kind: 'string', type: 'text/plain', getAsFile: () => null },
      { kind: 'file', type: 'image/png', getAsFile: () => shot },
      { kind: 'file', type: 'application/pdf', getAsFile: () => file('a.pdf', 'application/pdf') },
      { kind: 'file', type: 'image/heic', getAsFile: () => heic },
      { kind: 'file', type: 'image/gif', getAsFile: () => null },
    ];
    expect(pastedImages(items)).toEqual([shot, heic]);
  });

  it('a drop: every dropped file whose type is an image', () => {
    const a = file('a.webp', 'image/webp');
    expect(droppedImages([file('n.txt', 'text/plain'), a])).toEqual([a]);
  });
});
