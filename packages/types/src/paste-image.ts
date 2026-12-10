/**
 * Pasting an image into a terminal (Issue #252): the page or the VS Code extension uploads the
 * image's bytes to Tower's `/workspace/<enc>/api/paste-image`, which writes them to a temp file.
 */

/**
 * The largest image a paste may upload. Tower's paste-image route refuses a larger body with 413,
 * and the page and the SDK refuse it before sending (#2161), so an over-limit upload never travels:
 * through the cloud tunnel an over-limit body still arriving fast is what can cost the tunnel
 * session on older Node lines. One constant for Tower, the SDK, the page, and any relay.
 */
export const PASTE_IMAGE_MAX_BYTES = 10_485_760; // 10 MiB. A literal, so the SDK's mirror of it is checked against this.

/** The limit in whole megabytes, as messages state it. */
export const PASTE_IMAGE_MAX_MB = PASTE_IMAGE_MAX_BYTES / (1024 * 1024);

/**
 * What a person is told when an image is over the limit, before anything is sent. The size is
 * rounded up, so an image just over the limit never reads as equal to it.
 */
export function pasteImageTooLargeMessage(bytes: number): string {
  const mb = Math.ceil((bytes / (1024 * 1024)) * 10) / 10;
  return `Image too large: ${mb.toFixed(1)} MB, and the limit is ${PASTE_IMAGE_MAX_MB} MB`;
}
