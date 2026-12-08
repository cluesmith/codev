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
