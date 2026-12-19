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
  return tooLargeMessage('Image', bytes);
}

function tooLargeMessage(what: string, bytes: number): string {
  const mb = Math.ceil((bytes / (1024 * 1024)) * 10) / 10;
  return `${what} too large: ${mb.toFixed(1)} MB, and the limit is ${PASTE_IMAGE_MAX_MB} MB`;
}

/** What a person is told when a file that is not an image is over the limit (Issue #2460). */
export function fileTooLargeMessage(bytes: number): string {
  return tooLargeMessage('File', bytes);
}

/**
 * What may be attached (Issue #2460): the images Claude Code takes, PDFs, and plain documents an agent
 * reads. One list, read by the conversation view's picker, drop and paste, by the terminal view's paste,
 * and by Tower's upload route, which goes by the bytes ({@link uploadExtension}), never by the type a
 * browser states. Word, Excel and other office formats are not on it.
 */
export interface AttachmentType {
  /** The extension Tower gives the file it keeps. */
  extension: string;
  /** Other extensions a file's name may carry for it. */
  aliases?: readonly string[];
  /** The type a browser states for it. */
  mime: string;
  kind: 'image' | 'pdf' | 'text';
}

export const ATTACHMENT_TYPES: readonly AttachmentType[] = [
  { extension: 'png', mime: 'image/png', kind: 'image' },
  { extension: 'jpg', aliases: ['jpeg'], mime: 'image/jpeg', kind: 'image' },
  { extension: 'gif', mime: 'image/gif', kind: 'image' },
  { extension: 'webp', mime: 'image/webp', kind: 'image' },
  { extension: 'pdf', mime: 'application/pdf', kind: 'pdf' },
  { extension: 'txt', mime: 'text/plain', kind: 'text' },
  { extension: 'md', aliases: ['markdown'], mime: 'text/markdown', kind: 'text' },
  { extension: 'csv', mime: 'text/csv', kind: 'text' },
  { extension: 'json', mime: 'application/json', kind: 'text' },
  { extension: 'log', mime: 'text/plain', kind: 'text' },
];

/** A file picker's `accept` for the list: each type a browser states, and each extension. */
export const ATTACHMENT_ACCEPT = [
  ...new Set(ATTACHMENT_TYPES.map(type => type.mime)),
  ...ATTACHMENT_TYPES.flatMap(type => [type.extension, ...(type.aliases ?? [])]).map(extension => `.${extension}`),
].join(',');

/** Why a file is not taken, by the page and by Tower alike. */
export const NOT_ATTACHABLE =
  'Only images (PNG, JPEG, GIF, WebP), PDFs and text files (TXT, Markdown, CSV, JSON, log) can be attached; not Word, Excel or other office files';

/** A name's extension, lower case, without its dot; '' when it has none. */
function extensionOf(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? '';
  const dot = base.lastIndexOf('.');
  return dot > 0 ? base.slice(dot + 1).toLowerCase() : '';
}

function typeOfExtension(extension: string): AttachmentType | null {
  if (extension === '') return null;
  return ATTACHMENT_TYPES.find(type => type.extension === extension || type.aliases?.includes(extension) === true) ?? null;
}

/**
 * What a file is on the list, as the page tells before any upload, or null when it is not on it. An image
 * is what its stated type says, as before; anything else is what its name says, since browsers state no
 * type, or another one, for Markdown, CSV and log files.
 */
export function attachmentType(file: { name?: string; type: string }): AttachmentType | null {
  const stated = ATTACHMENT_TYPES.find(type => type.mime === file.type) ?? null;
  if (stated?.kind === 'image') return stated;
  // Tower takes text only by its name (`uploadExtension`): a text type stated for a name off the list is not enough.
  return typeOfExtension(extensionOf(file.name ?? '')) ?? (stated?.kind === 'pdf' ? stated : null);
}

function startsWith(bytes: Uint8Array, expected: string, at = 0): boolean {
  if (bytes.length < at + expected.length) return false;
  for (let i = 0; i < expected.length; i += 1) if (bytes[at + i] !== expected.charCodeAt(i)) return false;
  return true;
}

/** What image the bytes begin as, as the extension Tower gives it, or null for anything else. */
export function imageExtension(bytes: Uint8Array): 'png' | 'jpg' | 'gif' | 'webp' | null {
  if (startsWith(bytes, '\x89PNG\r\n\x1a\n')) return 'png';
  if (startsWith(bytes, '\xff\xd8\xff')) return 'jpg';
  if (startsWith(bytes, 'GIF87a') || startsWith(bytes, 'GIF89a')) return 'gif';
  if (startsWith(bytes, 'RIFF') && startsWith(bytes, 'WEBP', 8)) return 'webp';
  return null;
}

/** Whether the bytes begin as a PDF. */
export function isPdf(bytes: Uint8Array): boolean {
  return startsWith(bytes, '%PDF-');
}

/** Whether the bytes are text: UTF-8 throughout, with no NUL. */
export function isText(bytes: Uint8Array): boolean {
  if (bytes.includes(0)) return false;
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    return true;
  } catch {
    return false;
  }
}

/**
 * Tower's own check of an upload (Issue #2460): the extension it keeps the file under, or null when it is
 * not taken. An image or a PDF is what its bytes begin as, whatever it is called. Text is taken only under
 * a name with a text extension on the list, and kept under that extension: its bytes cannot tell a CSV
 * from a log. Nothing empty is taken.
 */
export function uploadExtension(bytes: Uint8Array, name: string | null): string | null {
  const image = imageExtension(bytes);
  if (image !== null) return image;
  if (isPdf(bytes)) return 'pdf';
  const named = name === null ? null : typeOfExtension(extensionOf(name));
  if (named?.kind !== 'text' || bytes.length === 0 || !isText(bytes)) return null;
  return named.extension;
}

/** The longest part of a stored name taken from the file's own. */
export const UPLOAD_STEM_MAX = 60;

/**
 * A file's name, made safe to keep a document under (Issue #2460): its last path part, without its
 * extension, accents dropped, every run of anything but ASCII letters, digits, `.`, `_` and `-` as one `-`,
 * no dot or dash at either end, at most {@link UPLOAD_STEM_MAX} characters; `file` when nothing is left.
 */
export function uploadStem(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? '';
  const dot = base.lastIndexOf('.');
  const stem = (dot > 0 ? base.slice(0, dot) : base)
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .slice(0, UPLOAD_STEM_MAX)
    .replace(/^[.-]+|[.-]+$/g, '');
  return stem === '' ? 'file' : stem;
}

const UPLOAD_EXTENSIONS = ATTACHMENT_TYPES.map(type => type.extension).join('|');

/** The name of the folder Tower keeps its uploads in: `<AGENT_FARM_DIR>/paste-images`. */
export const UPLOAD_FOLDER = 'paste-images';

/** Whether `file` is in a folder named as Tower's uploads folder is: what the page can tell of a path's origin. */
export function inUploadFolder(file: string): boolean {
  const parts = file.split(/[\\/]/);
  return parts.length > 1 && parts[parts.length - 2] === UPLOAD_FOLDER;
}

/**
 * The names Tower's upload route gives its files: `paste-<uuid>.<extension>` for an image, as before, and
 * `paste-<uuid>-<stem>.<extension>` for a document ({@link uploadStem}).
 */
export const UPLOAD_NAME = new RegExp(
  `^paste-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?:-([A-Za-z0-9._-]{1,${UPLOAD_STEM_MAX}}))?\\.(${UPLOAD_EXTENSIONS})$`,
);

/**
 * What a path Tower's upload route answered is, by its name: an `image` Claude Code attaches, a `document`
 * an agent is handed the path of, or null for a name the route does not give. Tower and the page both read
 * a line's attachments by it.
 */
export function uploadKind(file: string): 'image' | 'document' | null {
  const named = UPLOAD_NAME.exec(file.split(/[\\/]/).pop() ?? '');
  if (named === null) return null;
  return typeOfExtension(named[2])?.kind === 'image' ? 'image' : 'document';
}

/** A document's name as the page shows it when it has no copy of its own: the stored name, without `paste-<uuid>-`. */
export function uploadShownName(file: string): string {
  const named = UPLOAD_NAME.exec(file.split(/[\\/]/).pop() ?? '');
  if (named === null) return file.split(/[\\/]/).pop() ?? file;
  return `${named[1] ?? 'file'}.${named[2]}`;
}
