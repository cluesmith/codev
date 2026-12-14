/**
 * Explaining a shell command from the conversation view (Spec 2289).
 *
 * `POST api/conversation-view/explain`, under every workspace's base and at Tower's root. The page sends
 * a command's text ({@link ConversationExplainRequest}); Tower asks the model the owner configured
 * (`tower.explainCommands` in `~/.codev/config.json`) and answers 200 with
 * {@link ConversationExplainReply}, or a refusal's status with {@link ConversationExplainError}.
 *
 * A refusal never carries a value from the configuration, the key, or the provider's own words. Whether
 * to offer the control at all is the stream's `hello` (`ConversationHelloEvent.explainCommands`).
 */

/** The longest command Tower sends, in UTF-8 bytes (R4.1): a longer one is refused, never cut. */
export const EXPLAIN_COMMAND_MAX_BYTES = 16 * 1024;

/** How long the model has for its whole answer (R4.2). */
export const EXPLAIN_TIMEOUT_MS = 30_000;

/** The request's body: exactly this key. */
export interface ConversationExplainRequest {
  command: string;
}

/** The answer: plain text, the model's reading of the command. It can be wrong; draw it as text only. */
export interface ConversationExplainReply {
  explanation: string;
}

/**
 * Which setting is not usable (`CONFIG_INVALID`): a key of the block, or `explainCommands` for the block
 * itself or a configuration file that cannot be read.
 */
export type ConversationExplainSetting =
  | 'endpoint'
  | 'model'
  | 'apiKeyFile'
  | 'apiKeyName'
  | 'reasoningEffort'
  | 'explainCommands';

/**
 * Why there is no explanation (R2.2):
 * - `METHOD_NOT_ALLOWED` (405): not a `POST`;
 * - `SETTING_OFF` (403): the conversation view is off;
 * - `NOT_CONFIGURED` (403): no `tower.explainCommands` block;
 * - `CONFIG_INVALID` (500): the block or the key file is not usable; `setting` names which;
 * - `INVALID_BODY` (400): not the request, or a command of white space only;
 * - `COMMAND_TOO_LONG` (413): over {@link EXPLAIN_COMMAND_MAX_BYTES}; nothing was sent;
 * - `LOOKS_SECRET` (422): the command looks like it holds a credential; nothing was sent;
 * - `BUSY` (503): as many other commands as Tower allows are being explained;
 * - `PROVIDER_REFUSED` (502): the endpoint answered with a status other than 2xx, `providerStatus`;
 * - `PROVIDER_UNREACHABLE` (502): no answer (network, DNS, TLS);
 * - `PROVIDER_TIMEOUT` (504): no whole answer within {@link EXPLAIN_TIMEOUT_MS};
 * - `ANSWER_UNUSABLE` (502): an answer Tower will not show (empty, cut off, too large, not the API's).
 */
export type ConversationExplainErrorCode = ConversationExplainError['error'];

/** A refusal's body. */
export type ConversationExplainError =
  | {
      error:
        | 'METHOD_NOT_ALLOWED'
        | 'SETTING_OFF'
        | 'NOT_CONFIGURED'
        | 'INVALID_BODY'
        | 'COMMAND_TOO_LONG'
        | 'LOOKS_SECRET'
        | 'BUSY'
        | 'PROVIDER_UNREACHABLE'
        | 'PROVIDER_TIMEOUT'
        | 'ANSWER_UNUSABLE';
    }
  | { error: 'CONFIG_INVALID'; setting: ConversationExplainSetting }
  | { error: 'PROVIDER_REFUSED'; providerStatus: number };
