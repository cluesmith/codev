/**
 * Spec 2104 (F2): recording the person's answer to a copy's trust offer in Tower's import record,
 * through the import route (`{workspacePath, answerTrust: {at}}`). Shared by the two places the
 * offer is made: `afx workspace import` and `afx workspace start`.
 */

import { IMPORT_RECORDS_ROUTE, type AnswerTrustRequest, type ImportRecordsResponse } from '@cluesmith/codev-types';
import { TowerClient } from '../tower-client.js';

/** Tower's import route, recording the answer to a copy's trust offer. Throws when Tower gives no answer. */
export type AnswerTrustCall = (request: AnswerTrustRequest) => Promise<ImportRecordsResponse>;

/** Tower's import route on `port`, as {@link AnswerTrustCall}. */
export function towerAnswerTrustCall(port?: number): AnswerTrustCall {
  return async (request) => {
    const result = await new TowerClient({ port }).request<ImportRecordsResponse>(IMPORT_RECORDS_ROUTE, {
      method: 'POST',
      body: JSON.stringify(request),
    });
    if (result.ok && result.data !== undefined) return result.data;
    const body = result.errorBody;
    if (body !== undefined && body.ok === false && Array.isArray(body.refusals)) return body as ImportRecordsResponse;
    throw new Error(`Tower did not answer (${result.status === 0 ? result.error : `${result.status}: ${result.error}`})`);
  };
}

/**
 * Records the answer to `workspacePath`'s trust offer through `call`, as `runTrustOffer`'s
 * `record`: throws, naming why, unless Tower says the answer is recorded. An answer recorded
 * already (another start answered first) counts as recorded: the offer is made once.
 */
export function trustAnswerRecorder(call: AnswerTrustCall, workspacePath: string): (at: string) => Promise<void> {
  return async (at) => {
    const answer = await call({ workspacePath, answerTrust: { at } });
    if (!answer.ok) throw new Error(`Tower refused it: ${answer.refusals.map((r) => r.message).join('; ')}`);
    if (!('trustAnswered' in answer)) throw new Error('Tower answered with something other than the recorded answer');
  };
}
