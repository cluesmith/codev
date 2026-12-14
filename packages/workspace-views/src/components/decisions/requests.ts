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

/** Spec 2269: whether a request waits on the owner: its latest question has an answer, so the last word is the architect's. */
export function waitsOnOwner(request: Pick<DecisionRequest, 'waitingOn'>): boolean {
  return request.waitingOn === 'owner';
}
