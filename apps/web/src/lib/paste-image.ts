import { fileTooLargeMessage, pasteImageTooLargeMessage } from '@cluesmith/codev-types';

/** A pasted image over PASTE_IMAGE_MAX_BYTES, refused before any request was made (#2161). */
export class PasteImageTooLargeError extends Error {
  constructor(readonly bytes: number, document = false) {
    super(document ? fileTooLargeMessage(bytes) : pasteImageTooLargeMessage(bytes));
    this.name = 'PasteImageTooLargeError';
  }
}

/**
 * Tower answered an upload with an error status (Spec 2337 R1.2): with its reason when its answer
 * carried one (`{ "error": "..." }`), as the 415 for what is not an image does.
 */
export class PasteImageUploadError extends Error {
  constructor(readonly status: number, readonly reason: string | null) {
    super(reason === null ? `Image upload failed: ${status}` : `Image upload failed: ${reason}`);
    this.name = 'PasteImageUploadError';
  }
}

/**
 * The terminal notice for a pasted image that was not uploaded: one over the limit says so, and one
 * Tower refused says Tower's reason.
 */
export function pasteImageFailureNotice(err: unknown): string {
  const what = err instanceof PasteImageTooLargeError
    ? err.message
    : err instanceof PasteImageUploadError && err.reason !== null
      ? err.message
      : 'Image upload failed';
  return `\r\x1b[2K\x1b[31m[${what}]\x1b[0m\r\n`;
}
