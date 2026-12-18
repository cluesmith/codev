/**
 * The images attached in the conversation view's box (Spec 2337 R3, R5.3, R5.4, R5.6): a pure model. The
 * box (`InputBox.tsx`) makes the object URLs and runs the uploads; this decides what is attached, what the
 * box says, and when Send may go.
 *
 * - **Checked on the device, before any upload** (R3.4): PNG, JPEG, GIF or WebP by type, within
 *   `PASTE_IMAGE_MAX_BYTES`. Other files of the same paste or pick are attached.
 * - **At most `LINE_IMAGES_MAX` on one line** (R3.5): attaching more attaches up to the limit and names
 *   what was left out. A line that comes back may take the box past it (R5.3): nothing is dropped, and
 *   Send waits until some are removed.
 * - **Each uploaded at once** (R3.6): `uploading`, then `ready` with Tower's path, or `failed` with the
 *   reason and Try again. Send waits while any is uploading or failed.
 * - **Never kept on the device** (R3.10): they live in the page's memory only.
 * - **Object URLs.** Each belongs to whoever draws the image: the box's images to the box, a sent line's
 *   to the view, which draws it and then its recorded prompt (`ConversationView.tsx`). An image that comes
 *   back with its line gets one of its own in the box, since the view may still be drawing the line's: a
 *   prompt stopped after it was recorded is both handed back and drawn.
 */

import { LINE_IMAGES_MAX, PASTE_IMAGE_MAX_BYTES, pasteImageTooLargeMessage } from '@cluesmith/codev-types';
import { PasteImageTooLargeError, PasteImageUploadError } from '../../lib/paste-image.js';
import type { ImagesTaken, LineImage } from './lineChannel.js';

/** The image types Claude Code and Codex take (Spec 2414, M1), and Tower's upload route (R1.2). */
export const IMAGE_TYPES: readonly string[] = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];

/** The file picker's `accept` (R3.2). */
export const IMAGE_ACCEPT = IMAGE_TYPES.join(',');

/** Where an attached image's upload is. */
export type AttachmentState = 'uploading' | 'ready' | 'failed';

/** An image in the box. */
export interface Attachment {
  /** The page's own number for it, unique on the page. */
  id: number;
  /** The page's copy: uploaded from, drawn from, uploaded again from on Try again. */
  file: Blob;
  name: string;
  /** An object URL of `file`, made by the box, and revoked by it unless the image is sent. */
  preview: string;
  state: AttachmentState;
  /** With `ready`: Tower's path for the upload. */
  path?: string;
  /** With `failed`: why it was not uploaded. */
  reason?: string;
}

/** What the checks read of a file. */
export interface ImageFile {
  name: string;
  type: string;
  size: number;
}

/** A file's name as the box says it: a pasted image may come without one. */
export function nameOf(file: { name?: string }): string {
  return file.name !== undefined && file.name !== '' ? file.name : 'image';
}

/** An image's accessible name, in the box and in the line sent (R6.2): its place among them, `index` from 0. */
export function imagePosition(index: number, count: number): string {
  return `Image ${index + 1} of ${count}`;
}

/** R3.4: why a file is not attached, naming the tab's `program`, or null when it may be. */
export function checkImageFile(file: ImageFile, program: string): string | null {
  if (!IMAGE_TYPES.includes(file.type)) return `${nameOf(file)}: not an image ${program} takes (PNG, JPEG, GIF or WebP)`;
  if (file.size > PASTE_IMAGE_MAX_BYTES) return `${nameOf(file)}: ${pasteImageTooLargeMessage(file.size)}`;
  return null;
}

/** What attaching some files to a box holding `held` images does. */
export interface AddPlan<F> {
  /** The files to attach, in order. */
  attach: F[];
  /** What the box says of the files not attached (R3.4, R3.5); null when every one is. */
  notice: string | null;
}

/**
 * Attach `files` to a box holding `held` images (R3.4, R3.5): each that passes the checks, up to
 * `LINE_IMAGES_MAX` in the box; the notice says why each other one was not, never dropping one silently.
 * `program` is the tab's program, as the type refusal names it.
 */
export function addFiles<F extends ImageFile>(held: number, files: readonly F[], program: string): AddPlan<F> {
  const attach: F[] = [];
  const said: string[] = [];
  const leftOut: string[] = [];
  for (const file of files) {
    const refusal = checkImageFile(file, program);
    if (refusal !== null) said.push(refusal);
    else if (held + attach.length >= LINE_IMAGES_MAX) leftOut.push(nameOf(file));
    else attach.push(file);
  }
  if (leftOut.length > 0) said.push(`${leftOut.join(', ')} not attached: at most ${LINE_IMAGES_MAX} images in one line`);
  return { attach, notice: said.length === 0 ? null : said.map(sentence => `${sentence}.`).join(' ') };
}

/** Why an upload failed (R3.6): Tower's reason when it gave one. */
export function uploadFailure(err: unknown): string {
  if (err instanceof PasteImageUploadError) return err.reason ?? `Tower answered ${err.status}`;
  if (err instanceof PasteImageTooLargeError) return err.message;
  return 'it did not reach Tower';
}

/** Tower answered an upload without naming the file it kept. */
export const NO_PATH_REASON = "Tower's answer named no file";

/** The attachment `id` with its upload under way again (Try again). */
export function markUploading(list: readonly Attachment[], id: number): Attachment[] {
  return list.map(item => (item.id === id ? { id, file: item.file, name: item.name, preview: item.preview, state: 'uploading' } : item));
}

/** The attachment `id` uploaded, at `path`. */
export function markUploaded(list: readonly Attachment[], id: number, path: string): Attachment[] {
  return list.map(item => (item.id === id ? { id, file: item.file, name: item.name, preview: item.preview, state: 'ready', path } : item));
}

/** The attachment `id` not uploaded, and why. */
export function markFailed(list: readonly Attachment[], id: number, reason: string): Attachment[] {
  return list.map(item => (item.id === id ? { id, file: item.file, name: item.name, preview: item.preview, state: 'failed', reason } : item));
}

/** R5.4: an image of the line Tower found gone. Try again uploads the page's copy again. */
export const IMAGE_GONE_REASON = 'it was no longer on Tower';

/**
 * A line's images back in the box (R5.3, R5.4, R5.6): after those it holds, in the line's order, each
 * `ready` with its path, or `failed` when its position is in `missing`. Nothing is dropped, however many
 * that makes. `make` gives each its id and its own object URL.
 */
export function returnImages(
  box: readonly Attachment[],
  images: readonly LineImage[],
  missing: readonly number[],
  make: (image: LineImage) => { id: number; preview: string },
): Attachment[] {
  const back = images.map((image, index): Attachment => {
    const { id, preview } = make(image);
    return missing.includes(index)
      ? { id, file: image.file, name: image.name, preview, state: 'failed', reason: IMAGE_GONE_REASON }
      : { id, file: image.file, name: image.name, preview, state: 'ready', path: image.path };
  });
  return [...box, ...back];
}

/** What the line takes of the box's images: each one's path and the page's copy. Every one must be ready. */
export function lineImages(list: readonly Attachment[]): LineImage[] {
  return list.map(item => {
    if (item.state !== 'ready' || item.path === undefined) throw new Error(`image ${item.id} is not uploaded`);
    return { path: item.path, file: item.file, name: item.name, preview: item.preview };
  });
}

/** Why Send cannot go with these images (R3.5, R3.6, R5.3), or null when it can. */
export type ImagesBlock = 'uploading' | 'failed' | 'too-many';

export function imagesBlock(list: readonly Attachment[]): ImagesBlock | null {
  if (list.some(item => item.state === 'uploading')) return 'uploading';
  if (list.some(item => item.state === 'failed')) return 'failed';
  if (list.length > LINE_IMAGES_MAX) return 'too-many';
  return null;
}

/** Send's accessible description while images keep it from going (R3.6). */
export const IMAGES_BLOCK_TEXT: Record<ImagesBlock, string> = {
  uploading: 'An image is still uploading',
  failed: 'An image was not uploaded: try again or remove it',
  'too-many': `At most ${LINE_IMAGES_MAX} images go in one line: remove some`,
};

/** What the box says while it holds more images than a line carries (R3.5, R5.3). */
export function tooManyText(count: number): string {
  const over = count - LINE_IMAGES_MAX;
  return `${count} images attached: at most ${LINE_IMAGES_MAX} go in one line. Remove ${over} to send.`;
}

/** R3.7: a command carries no images. */
export const COMMAND_IMAGES_TEXT = 'A command cannot carry images';

/**
 * R3.8: why images cannot be attached now, as the attach button's description; null when they can.
 * Before any answer, connecting; after one without `images: true`, a Tower too old for them, or an agent
 * that cannot take them.
 */
export function imagesUnavailable(images: ImagesTaken | null): string | null {
  switch (images) {
    case 'taken':
      return null;
    case null:
      return 'Connecting';
    case 'old-tower':
      return 'This Tower cannot take images yet: update Tower';
    case 'not-this-agent':
      return 'This agent cannot take images';
  }
}

/** R3.8: what the box says of an image pasted or dropped while images cannot be attached. */
export function imagesUnavailableNotice(reason: string): string {
  return reason === 'Connecting'
    ? 'Not attached: connecting. Try again in a moment.'
    : `Not attached. ${reason}.`;
}

/** The image files of a paste (R3.1): every file the clipboard holds whose type is an image, in order. */
export function pastedImages(items: ArrayLike<{ kind: string; type: string; getAsFile(): File | null }>): File[] {
  const files: File[] = [];
  for (const item of Array.from(items)) {
    if (item.kind !== 'file' || !item.type.startsWith('image/')) continue;
    const file = item.getAsFile();
    if (file !== null) files.push(file);
  }
  return files;
}

/** The image files of a drop (R3.3): every dropped file whose type is an image, in order. */
export function droppedImages(files: ArrayLike<File>): File[] {
  return Array.from(files).filter(file => file.type.startsWith('image/'));
}
