/**
 * Spec 2388: the account's coordinator question on the Attention tab, as words and as the one request
 * that answers it. Pure: no React, no DOM.
 *
 * - **The words.** The question says what a yes allows (the yes bundle, which is fixed), not what the
 *   role may do now. The confirming words restate it, to whom, and that the permission follows the
 *   role; they say a yes turns remote messaging on only while it is off here.
 * - **The answer.** `{ answer, registration, humanApproved: true, via: 'page' }`, naming back the
 *   registration the question was shown under. It is built here and nowhere else on the page, and only
 *   the press of "Allow <name>" and of Deny send it: the marker is a person's, as the CLI's flag is.
 * - **The lines** under the question: Tower's refusal in its own words, or that Tower could not be
 *   reached and the answer may not have been taken.
 */

import type { MachineCoordinatorQuestion, MachineDecisionsReport, PeerCoordinatorRequest, PeerRegistrationView } from '@cluesmith/codev-types';

/** The answer the page sends: always a person's, always from the page. */
export type CoordinatorAnswerBody = PeerCoordinatorRequest & { humanApproved: true; via: 'page' };

/** "Codev Cloud names hub as your account's coordinator." */
export function coordinatorHeading(question: Pick<MachineCoordinatorQuestion, 'name'>): string {
  return `Codev Cloud names ${question.name} as your account's coordinator.`;
}

/** What a yes allows, as the question asks it. */
export const COORDINATOR_QUESTION =
  'Allow it to message every architect on this Tower and read this Tower and its Attention items?';

/**
 * The confirming words after the coordinator's name ("Allow **hub**" comes before them): what is
 * granted, what its messages may do, the switch while it is off, and that the permission follows the role.
 */
export function coordinatorConfirmRest(question: Pick<MachineCoordinatorQuestion, 'remoteMessaging'>): string {
  return [
    ", your account's coordinator, to message every architect on this Tower and read this Tower and its Attention items?",
    "Its messages reach the architects' prompts without waiting for your release, and an architect may act on them as on any instruction.",
    ...(question.remoteMessaging === 'off' ? ['This turns remote messaging on.'] : []),
    'The permission follows the role: whichever Tower your account names as its coordinator, now or later.',
  ].join(' ');
}

/** The buttons' words. */
export const COORDINATOR_BUTTONS = {
  allow: 'Allow…',
  deny: 'Deny',
  cancel: 'Cancel',
  allowing: 'Allowing…',
  denying: 'Saying no…',
} as const;

/** "Allow hub": the press that sends the yes. */
export function coordinatorConfirmButton(question: Pick<MachineCoordinatorQuestion, 'name'>): string {
  return `Allow ${question.name}`;
}

/** The Overview's line for the question: the coordinator's name is its ref. */
export const COORDINATOR_LINE_TITLE = "Allow your account's coordinator to message and read this Tower?";

/** The Overview's word for what the line is. */
export const COORDINATOR_KIND_NAME = 'Coordinator';

/** The request body for a person's answer, under the registration the question was shown under. */
export function coordinatorAnswerBody(answer: 'allow' | 'deny', question: Pick<MachineCoordinatorQuestion, 'registration'>): CoordinatorAnswerBody {
  const { serverUrl, towerId } = question.registration;
  return { answer, registration: { serverUrl, towerId }, humanApproved: true, via: 'page' };
}

/** A registration's key (its server and Tower id), for comparing one question's with another's. */
export function registrationKey(registration: PeerRegistrationView): string {
  return JSON.stringify([registration.serverUrl, registration.towerId]);
}

/**
 * The question as the panel shows it: none while it is asked under the registration just answered on
 * this page (`answeredUnder`, a {@link registrationKey}), so a read from before the answer does not
 * bring it back; a question under another registration is a new one.
 */
export function shownCoordinatorQuestion(
  question: MachineCoordinatorQuestion | null | undefined,
  answeredUnder: string | null,
): MachineCoordinatorQuestion | null {
  if (question === null || question === undefined) return null;
  return answeredUnder !== null && registrationKey(question.registration) === answeredUnder ? null : question;
}

/**
 * The report without its coordinator question while that is asked under the registration just answered on
 * this page; the report itself when nothing is taken out. The Machine view lays this over every read it
 * draws from, so the Overview, the Attention label and the panel agree from the answer on.
 */
export function withoutAnsweredQuestion(report: MachineDecisionsReport, answeredUnder: string | null): MachineDecisionsReport {
  if (report.coordinatorQuestion === undefined || report.coordinatorQuestion === null) return report;
  const shown = shownCoordinatorQuestion(report.coordinatorQuestion, answeredUnder);
  return shown === report.coordinatorQuestion ? report : { ...report, coordinatorQuestion: shown };
}

/** The line when the answer's fate is not known: Tower was not reached, or answered with something else. */
export function coordinatorNotTakenText(reason: string): string {
  return `${reason.replace(/[.\s]+$/, '')}. The answer may not have been taken; the next read shows whether it was.`;
}

/** The line when Tower took a no but did not record it as a person's, so the question stays. */
export const COORDINATOR_NOT_RECORDED_TEXT =
  "Tower took the answer but did not record it as a person's: the question stays.";
