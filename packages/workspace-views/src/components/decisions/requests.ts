import type { DecisionRequest } from '@cluesmith/codev-types';

/**
 * Spec 2269: what names a request: the first line of the owner's first words, or its id when it
 * carries none.
 */
export function requestTitle(request: Pick<DecisionRequest, 'id' | 'qa'>): string {
  const first = request.qa.find(entry => entry.kind === 'asked');
  const line = first?.markdown.split('\n').map(text => text.trim()).find(text => text !== '');
  return line ?? request.id;
}

/**
 * Spec 2299: how many answers the document gives a request: every answer entry of its thread, those a
 * later one replaced and those folded out of sight included, since the owner was given each and can
 * open it. A press of Track covers these, so an answer that comes meanwhile is not put out of sight.
 */
export function answersHeld(request: Pick<DecisionRequest, 'qa'>): number {
  return request.qa.filter(entry => entry.kind === 'answer').length;
}

/** Spec 2269: whether a request waits on the owner: its latest question has an answer, so the last word is the architect's. */
export function waitsOnOwner(request: Pick<DecisionRequest, 'waitingOn'>): boolean {
  return request.waitingOn === 'owner';
}
