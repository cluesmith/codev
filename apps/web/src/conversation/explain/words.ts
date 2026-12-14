/**
 * What the page says when a command is not explained (Spec 2289, R6.3): one sentence for each of the
 * contract's refusals. The words are the page's own; nothing from Tower's answer but a status is shown.
 */

import {
  EXPLAIN_COMMAND_MAX_BYTES,
  EXPLAIN_TIMEOUT_MS,
  type ConversationExplainErrorCode,
  type ConversationExplainSetting,
} from '@cluesmith/codev-types';

/** The request did not reach Tower, or what came back is not the contract's. */
export const NO_ANSWER = 'Tower did not answer.';

/** The refusals that are only a code. */
type PlainCode = Exclude<ConversationExplainErrorCode, 'CONFIG_INVALID' | 'PROVIDER_REFUSED'>;

const PLAIN: Readonly<Record<PlainCode, string>> = {
  METHOD_NOT_ALLOWED: 'Tower did not accept the request.',
  SETTING_OFF: 'Not sent: the conversation view is turned off.',
  NOT_CONFIGURED: 'Not sent: explanations are not set up on this Tower.',
  INVALID_BODY: 'Not sent: there is no command here to explain.',
  COMMAND_TOO_LONG: `Not sent: the command is too long to explain (over ${EXPLAIN_COMMAND_MAX_BYTES / 1024} KB).`,
  LOOKS_SECRET: 'Not sent: this command looks like it holds a password or key.',
  BUSY: 'Not sent: Tower is explaining other commands. Try again in a moment.',
  PROVIDER_UNREACHABLE: "Tower could not reach the model's provider.",
  PROVIDER_TIMEOUT: `The model did not answer in ${EXPLAIN_TIMEOUT_MS / 1000} seconds.`,
  ANSWER_UNUSABLE: 'The model gave no usable answer.',
};

/** Where each setting a refusal can name is, in the owner's file. */
const SETTING: Readonly<Record<ConversationExplainSetting, string>> = {
  explainCommands: 'tower.explainCommands',
  endpoint: 'tower.explainCommands.endpoint',
  model: 'tower.explainCommands.model',
  apiKeyFile: 'tower.explainCommands.apiKeyFile',
  apiKeyName: 'tower.explainCommands.apiKeyName',
  reasoningEffort: 'tower.explainCommands.reasoningEffort',
};

function has<K extends string>(words: Readonly<Record<K, string>>, key: unknown): key is K {
  return typeof key === 'string' && Object.hasOwn(words, key);
}

/** The line for a refusal's body, or {@link NO_ANSWER} for anything that is not one. */
export function refusalLine(body: unknown): string {
  if (typeof body !== 'object' || body === null) return NO_ANSWER;
  const { error, setting, providerStatus } = body as { error?: unknown; setting?: unknown; providerStatus?: unknown };
  if (error === 'CONFIG_INVALID' && has(SETTING, setting)) {
    return `Explanations are not set up correctly: check ${SETTING[setting]} in ~/.codev/config.json on Tower's machine.`;
  }
  if (error === 'PROVIDER_REFUSED' && Number.isInteger(providerStatus)) {
    return `The model's provider refused the request (HTTP ${String(providerStatus)}).`;
  }
  return has(PLAIN, error) ? PLAIN[error] : NO_ANSWER;
}
