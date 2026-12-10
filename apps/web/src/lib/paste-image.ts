import { pasteImageTooLargeMessage } from '@cluesmith/codev-types';

/** A pasted image over PASTE_IMAGE_MAX_BYTES, refused before any request was made (#2161). */
export class PasteImageTooLargeError extends Error {
  constructor(readonly bytes: number) {
    super(pasteImageTooLargeMessage(bytes));
    this.name = 'PasteImageTooLargeError';
  }
}

/** The terminal notice for a pasted image that was not uploaded; one over the limit says so. */
export function pasteImageFailureNotice(err: unknown): string {
  const what = err instanceof PasteImageTooLargeError ? err.message : 'Image upload failed';
  return `\r\x1b[2K\x1b[31m[${what}]\x1b[0m\r\n`;
}
