/** Fake hosts for the views' tests: every member a spy, answering what each test sets. */
import { vi } from 'vitest';
import type {
  DecisionHistoryResult,
  DecisionHistoryTopicResult,
  DecisionImageResult,
  DecisionRequestResult,
  DecisionRulingResult,
  DecisionsFetchResult,
  DecisionsViewHost,
  WorkViewHost,
} from '../host.js';

export function fakeDecisionsHost() {
  return {
    read: vi.fn<() => Promise<DecisionsFetchResult>>(async () => ({ kind: 'error', message: 'read is not set up in this test' })),
    rule: vi.fn<DecisionsViewHost['rule']>(async (): Promise<DecisionRulingResult> => ({ kind: 'error', message: 'rule is not set up in this test' })),
    image: vi.fn<(path: string, signal: AbortSignal) => Promise<DecisionImageResult>>(async () => ({ kind: 'not-loaded', message: 'image is not set up in this test' })),
    openExternal: vi.fn<(url: string) => void>(),
    showImage: vi.fn<(image: { src: string; alt: string }) => void>(),
  } satisfies DecisionsViewHost;
}

/** Specs 2269, 2299: a Decisions host that also sends, ends and tracks requests. */
export function fakeRequestsHost() {
  return {
    ...fakeDecisionsHost(),
    sendRequest: vi.fn<NonNullable<DecisionsViewHost['sendRequest']>>(async (): Promise<DecisionRequestResult> => ({ kind: 'error', message: 'sendRequest is not set up in this test' })),
    endRequest: vi.fn<NonNullable<DecisionsViewHost['endRequest']>>(async (): Promise<DecisionRequestResult> => ({ kind: 'error', message: 'endRequest is not set up in this test' })),
    trackRequest: vi.fn<NonNullable<DecisionsViewHost['trackRequest']>>(async (): Promise<DecisionRequestResult> => ({ kind: 'error', message: 'trackRequest is not set up in this test' })),
  } satisfies DecisionsViewHost;
}

/** Spec 2496: a Decisions host that also takes questions and puts items on ice and brings them back. */
export function fakeIceHost() {
  return {
    ...fakeDecisionsHost(),
    ask: vi.fn<NonNullable<DecisionsViewHost['ask']>>(async (): Promise<DecisionRulingResult> => ({ kind: 'error', message: 'ask is not set up in this test' })),
    iceItems: vi.fn<NonNullable<DecisionsViewHost['iceItems']>>(async (): Promise<DecisionRulingResult> => ({ kind: 'error', message: 'iceItems is not set up in this test' })),
    uniceItems: vi.fn<NonNullable<DecisionsViewHost['uniceItems']>>(async (): Promise<DecisionRulingResult> => ({ kind: 'error', message: 'uniceItems is not set up in this test' })),
  } satisfies DecisionsViewHost;
}

/** Spec 2338: a Decisions host that also reads History, both of its members. */
export function fakeHistoryHost() {
  return {
    ...fakeDecisionsHost(),
    history: vi.fn<NonNullable<DecisionsViewHost['history']>>(async (): Promise<DecisionHistoryResult> => ({ kind: 'error', message: 'history is not set up in this test' })),
    historyTopic: vi.fn<NonNullable<DecisionsViewHost['historyTopic']>>(async (): Promise<DecisionHistoryTopicResult> => ({ kind: 'error', message: 'historyTopic is not set up in this test' })),
  } satisfies DecisionsViewHost;
}

export function fakeWorkHost(overrides: Partial<WorkViewHost> = {}): WorkViewHost {
  return {
    overview: { data: null, error: null },
    openBuilder: vi.fn(),
    newShell: vi.fn(),
    refresh: vi.fn(),
    openArtifact: vi.fn(),
    ...overrides,
  };
}
