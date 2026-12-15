/**
 * Spec 2337: the images pasted into a stand-in for Claude Code, as Claude Code 2.1.347 was measured to take
 * them (`codev/experiments/2337-image-measurements/`). One copy for both stand-ins: the input suite's
 * (`claude-stand-in.ts`) and the contract check's (`claude-stand-in-scripted.ts`).
 *
 * A bracketed paste of nothing but the path of an image there is (PNG, JPEG, GIF or WebP) is drawn as that
 * path at first; once the file is read, `[Image #N]` and a space stand in its place. The numbers go on for
 * the whole session and are never used twice. An image taken out of the box before it was read is not
 * attached. The file is read then, so removing it later changes nothing.
 */

import { existsSync, readFileSync } from 'node:fs';
import { IMAGE_PLACEHOLDER } from '@cluesmith/codev-types';

export interface AttachedImage {
  path: string;
  mediaType: string;
  data: Buffer;
}

/** A paste that is one path and nothing else, to a file named as an image. */
const IMAGE_PATH = /^\/\S+\.(?:png|jpe?g|gif|webp)$/iu;

/** The first bytes of each kind of image Claude Code takes. */
const IMAGE_HEADS: ReadonlyArray<[mediaType: string, head: RegExp]> = [
  ['image/png', /^\x89PNG\r\n\x1a\n/],
  ['image/jpeg', /^\xff\xd8\xff/],
  ['image/gif', /^GIF8[79]a/],
  ['image/webp', /^RIFF[^]{4}WEBP/],
];

/** The image a paste of `text` names, read; null when `text` is not the path of an image there is. */
export function pastedImage(text: string): AttachedImage | null {
  if (!IMAGE_PATH.test(text) || !existsSync(text)) return null;
  const data = readFileSync(text);
  const head = data.subarray(0, 12).toString('latin1');
  const kind = IMAGE_HEADS.find(([, start]) => start.test(head));
  return kind === undefined ? null : { path: text, mediaType: kind[0], data };
}

/** Every image attached this session, by its placeholder: a prompt handed back still holds its images. */
export class StandInImages {
  private readonly attached = new Map<string, AttachedImage>();

  /** `image` is read: the box with its placeholder in its path's place, or null when the box no longer holds it. */
  attach(image: AttachedImage, box: string): string | null {
    if (!box.includes(image.path)) return null;
    const placeholder = `[Image #${this.attached.size + 1}]`;
    this.attached.set(placeholder, image);
    return box.replace(image.path, `${placeholder} `);
  }

  /** The images a text's placeholders stand for, in their order. */
  in(text: string): AttachedImage[] {
    return (text.match(IMAGE_PLACEHOLDER) ?? []).flatMap(placeholder => this.attached.get(placeholder) ?? []);
  }
}
