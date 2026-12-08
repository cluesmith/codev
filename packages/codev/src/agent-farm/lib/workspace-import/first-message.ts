/**
 * Spec 2104 (C3): the first message each imported architect reads.
 *
 * Import queues it in the mailbox, held, in the transaction that writes the rows; it is delivered
 * through the render gate at the architect's first clear prompt.
 */

import { formatSourceTower, type SourceTower } from '@cluesmith/codev-types';

export interface FirstMessageInput {
  /** The architect's name (`main`, a sibling's name). */
  architect: string;
  source: SourceTower;
  /** The manifest's `exportedAt`. */
  exportedAt: string;
  /** Whether the architect's conversation came with the archive (it resumes it). */
  carried: boolean;
}

/** The pseudo-sender the first message comes from, as cron's messages come from `af-cron`. */
export const IMPORT_SENDER = 'af-import';

/** The pseudo-sender of the message each architect reads at cutover (C6). */
export const CUTOVER_SENDER = 'af-cutover';

export interface CutoverMessageInput {
  /** The original's Tower, as the import record names it. */
  source: SourceTower;
  /** When the cutover was declared (ISO 8601). */
  cutoverAt: string;
}

/**
 * The text each architect of a workspace reads at cutover (C6): this workspace is now the live
 * one, cut over at `<time>`, and the original on `<tower>` is for the person to stop. Codev does
 * not stop it, so until the person does, both sides' architects are live.
 */
export function cutoverMessageText(input: CutoverMessageInput): string {
  const tower = formatSourceTower(input.source);
  return [
    `This workspace was cut over at ${input.cutoverAt}: it is now the live one, on this machine, and no longer a copy. ` +
      'Its scheduled cron tasks fire here from now on.',
    `Codev does not stop the original on ${tower}; stopping it there is for the person to do (afx workspace stop, run in the workspace on that machine). ` +
      "Until then, both sides' architects are live: do not assume the original has stopped.",
  ].join('\n\n');
}

/**
 * The text of an imported architect's first message: it is a copy of architect `<name>`,
 * resumed (or started fresh) from an export of `<tower>` taken `<time>`, and the original may
 * still be live there. When its conversation was carried, also: that conversation may hold the
 * original session's scheduled tasks, which now fire on this machine too, so it should list and
 * cancel any that must not run here.
 */
export function firstMessageText(input: FirstMessageInput): string {
  const tower = formatSourceTower(input.source);
  const how = input.carried
    ? `resumed from an export of ${tower} taken ${input.exportedAt}`
    : `started fresh from an export of ${tower} taken ${input.exportedAt} (your conversation there did not come with the export)`;
  const paragraphs = [
    `This workspace was imported to this machine. You are a copy of architect ${input.architect} of this workspace, ${how}. ` +
      `The original may still be live on ${tower}: do not assume you are the only architect working on this repository.`,
  ];
  if (input.carried) {
    paragraphs.push(
      "Your conversation came with you, so it may carry the original session's scheduled tasks, and those now fire on this machine too. " +
        'List them (in Claude Code: CronList) and cancel any that must not run here. ' +
        'A task that was due before you read this may already have fired here once.',
    );
  }
  paragraphs.push(
    'This workspace stays a copy until the person declares the cutover by running afx workspace cutover on this machine.',
  );
  return paragraphs.join('\n\n');
}
