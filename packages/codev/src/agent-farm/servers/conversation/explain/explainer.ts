/**
 * Explaining shell commands (Spec 2289): what must not leave, what is already known, and one question
 * to the configured model at a time for each command.
 *
 * `explain` answers with what the wire carries and nothing more, so neither a route nor a log can pass
 * on a key, an endpoint or a provider's words. Answers are kept in memory only (R7): on disk, a command
 * and its explanation would sit in a second place to save a call that costs next to nothing. The keys
 * of that memory are hashes, so it holds explanations and not commands. A failure is never kept.
 *
 * One log line per call to the model (R5.3): the outcome, the command's length and the time taken.
 */

import { createHash } from 'node:crypto';
import { EXPLAIN_TIMEOUT_MS, type ConversationExplainError, type ConversationExplainReply } from '@cluesmith/codev-types';
import type { ConversationLog } from '../stream.js';
import { explainSettingProblem, readExplainKey, type ExplainConfig } from './config.js';
import { askProvider, type ProviderAnswer } from './provider.js';
import { looksSecret } from './secrets.js';

/** How many answers Tower keeps: the latest used. */
export const EXPLAIN_MEMORY_MAX = 500;

/** How many commands may be being explained at once: a ceiling on cost, not a queue (R4.3). */
export const EXPLAIN_CALLS_MAX = 4;

export type ExplainOutcome = ConversationExplainReply | ConversationExplainError;

export interface ExplainerPorts {
  log: ConversationLog;
  /** Node's own by default. */
  fetch?: typeof fetch;
  now?: () => number;
  /** `EXPLAIN_TIMEOUT_MS` by default. */
  timeoutMs?: number;
}

/** What an answer is kept under: the exact text, and whom it was asked of. */
function askedAs(config: ExplainConfig, command: string): string {
  const asked = JSON.stringify([config.endpoint, config.model, config.reasoningEffort ?? null, command]);
  return createHash('sha256').update(asked).digest('hex');
}

function outcomeWords(answer: ProviderAnswer): string {
  if (answer.ok) return 'answered';
  return answer.error === 'PROVIDER_REFUSED'
    ? `${answer.error} (HTTP ${answer.providerStatus})`
    : `${answer.error} (${answer.detail})`;
}

function outcomeOf(answer: ProviderAnswer): ExplainOutcome {
  if (answer.ok) return { explanation: answer.explanation };
  return answer.error === 'PROVIDER_REFUSED'
    ? { error: answer.error, providerStatus: answer.providerStatus }
    : { error: answer.error };
}

/** Tower's one explainer. */
export class Explainer {
  /** Least lately used first. */
  private readonly memory = new Map<string, string>();
  private readonly inFlight = new Map<string, Promise<ExplainOutcome>>();
  private readonly stopping = new AbortController();

  constructor(private readonly ports: ExplainerPorts) {}

  /**
   * Explain `command` by the model `config` names. The caller has read the configuration and checked the
   * command's length. Nothing is awaited before a call is entered in `inFlight`, so two requests for one
   * command share it however close they come.
   */
  async explain(config: ExplainConfig, command: string): Promise<ExplainOutcome> {
    const shape = looksSecret(command);
    if (shape !== null) {
      this.ports.log('INFO', `conversation: explain: not sent, the command looks like it holds a credential (${shape})`);
      return { error: 'LOOKS_SECRET' };
    }
    const asked = askedAs(config, command);
    const known = this.memory.get(asked);
    if (known !== undefined) {
      this.keep(asked, known);
      return { explanation: known };
    }
    const running = this.inFlight.get(asked);
    if (running !== undefined) return running;
    if (this.inFlight.size >= EXPLAIN_CALLS_MAX) return { error: 'BUSY' };
    const call = this.ask(config, command, asked).finally(() => this.inFlight.delete(asked));
    this.inFlight.set(asked, call);
    return call;
  }

  /** Abort every call (Tower shutting down). */
  stop(): void {
    this.stopping.abort();
  }

  private async ask(config: ExplainConfig, command: string, asked: string): Promise<ExplainOutcome> {
    const { log, now = Date.now, timeoutMs = EXPLAIN_TIMEOUT_MS } = this.ports;
    // At each call, so a key changed in its file is the one the next call sends.
    const read = await readExplainKey(config.apiKeyFile, config.apiKeyName);
    if (!read.ok) {
      log('WARN', `conversation: explain: ${explainSettingProblem(read.setting, read.problem)}`);
      return { error: 'CONFIG_INVALID', setting: read.setting };
    }
    const from = now();
    const answer = await askProvider(config, read.key, command, {
      fetch: this.ports.fetch ?? fetch,
      timeoutMs,
      stopped: this.stopping.signal,
    });
    const took = Math.round(now() - from);
    log(answer.ok ? 'INFO' : 'WARN', `conversation: explain: ${outcomeWords(answer)}, a command of ${Buffer.byteLength(command)} bytes, ${took} ms`);
    if (answer.ok) this.keep(asked, answer.explanation);
    return outcomeOf(answer);
  }

  /** Keep an answer as the latest used, and drop the least lately used past the most kept. */
  private keep(asked: string, explanation: string): void {
    this.memory.delete(asked);
    this.memory.set(asked, explanation);
    if (this.memory.size <= EXPLAIN_MEMORY_MAX) return;
    const oldest = this.memory.keys().next();
    if (!oldest.done) this.memory.delete(oldest.value);
  }
}
