/**
 * The reads one of a person's Towers may make of another (Spec 2125 section 6): `machine`,
 * `agents`, `decisions` and `quota` (Issue #2452). The receiving Tower answers each from an allowlist, a fixed and typed
 * set of fields filled one by one from its own records, and answers its own local command from the
 * same projection, so the local and remote shapes cannot drift.
 *
 * This file holds what both Towers agree on: the shapes, the capability each read needs, the
 * bounds, and {@link PEER_READ_RULES}, which is at once the allowlist the receiving Tower fills and
 * the rule book the asking Tower checks every page against. The names and meanings are those of the
 * local machine reads (`MachineStatus`, `MachineAgentsReport`, `MachineDecisionsReport`); a read
 * carries only what is listed here.
 *
 * Never read, by any read: terminal contents, transcripts, message bodies (mailbox or outbox),
 * file contents other than a decision's question, ruling, recommended word and Impact line, issue
 * and plan titles, and any reason or error text Tower composed. The owner's own words on the
 * Attention page (Issue #2449) are read from Tower's record of rulings, never from a terminal.
 */

import type { AgentState, NeedsInputDetail } from './agent-state.js';
import { FOLLOWUP_OWES_MAX, FOLLOWUP_TITLE_MAX, type DecisionKind, type FollowupSummary } from './api.js';
import type { MachineManagerStateName } from './machine-manager.js';
import type { MachineHarnessQuota } from './machine-reads.js';
import type { MachineHarnessName } from './machine-status.js';
import type { PeerReadName } from './peer-wire.js';
import type { StuckCause } from './stuck.js';

// ---------------------------------------------------------------------------
// Capabilities
// ---------------------------------------------------------------------------

/** The grant capabilities that are reads (Spec 2125 section 3): the one list a Tower's grants build on. */
export const PEER_READ_CAPABILITIES = ['read', 'read-decisions'] as const;
export type PeerReadCapabilityName = (typeof PEER_READ_CAPABILITIES)[number];

/** The capability each read needs: `machine`, `agents` and `quota` need `read`, `decisions` needs `read-decisions`. */
export const PEER_READ_CAPABILITY: Readonly<Record<PeerReadName, PeerReadCapabilityName>> = {
  machine: 'read',
  agents: 'read',
  decisions: 'read-decisions',
  quota: 'read',
};

// ---------------------------------------------------------------------------
// The `machine` read: the machine report
// ---------------------------------------------------------------------------

export interface PeerMachineRead {
  /** The installed Codev version (Tower's own). */
  codevVersion: string;
  /** Load averages over 1, 5 and 15 minutes; null where the OS keeps none. `loadReason` is not read. */
  load: PeerMachineLoad | null;
  /** Logical CPUs. */
  cpus: number;
  memory: PeerMachineMemory;
  /** Each volume that holds a listed workspace or the agent-farm directory. */
  volumes: PeerMachineVolume[];
  /** The workspaces Tower knows, by path in byte order. */
  workspaces: PeerMachineWorkspace[];
  harnesses: PeerMachineHarness[];
  machineManager: PeerMachineManager;
}

export interface PeerMachineLoad {
  one: number;
  five: number;
  fifteen: number;
}

/** Bytes. `free`, `availableBasis`, `availableReason` and `reason` are not read. */
export interface PeerMachineMemory {
  total: number;
  available: number | null;
  fleetRss: number | null;
  byWorkspace: PeerMachineWorkspaceMemory[] | null;
}

export interface PeerMachineWorkspaceMemory {
  /** The workspace's path. */
  workspace: string;
  rss: number;
}

/** `device` and `reason` are not read. */
export interface PeerMachineVolume {
  path: string;
  free: number | null;
  total: number | null;
  agentFarm: boolean;
  /** The paths of the listed workspaces on it. */
  workspaces: string[];
}

/** `repositoryReason` and `decisionsReason` are not read. */
export interface PeerMachineWorkspace {
  path: string;
  name: string;
  running: boolean;
  repository: string | null;
  decisionsFile: boolean | null;
  openDecisions: number | null;
  /** Its architects (`main` first, then by name), then its builders by id. Shells are left out. */
  agents: PeerMachineAgent[];
  /** Set on a workspace a page continues from the page before (Spec 2125 section 6, "Pages"). */
  continued?: boolean;
}

export interface PeerMachineAgent {
  kind: 'architect' | 'builder';
  id: string;
  name: string;
  spawnedByArchitect: string | null;
}

/** `plan`, `reason` and `error` are not read: a harness's own words can carry the account it is signed in as. */
export interface PeerMachineHarness {
  name: MachineHarnessName;
  installed: boolean | null;
  signedIn: boolean | null;
  checkedAt: string | null;
}

/** `harness`, `reason`, `readinessKnown`, `address` and `terminalId` are not read. */
export interface PeerMachineManager {
  state: MachineManagerStateName;
  since: string;
}

// ---------------------------------------------------------------------------
// The `agents` read: each workspace's agents, and the gates they wait at
// ---------------------------------------------------------------------------

/** `ide` is not read. */
export interface PeerAgentsRead {
  generatedAt: string;
  /** By path in byte order. */
  workspaces: PeerAgentsWorkspace[];
}

/** `error` (as text) and `lastUsed` are not read. */
export interface PeerAgentsWorkspace {
  path: string;
  name: string;
  running: boolean;
  /** `true` where the local read gives an `error`. */
  unreadable: boolean;
  /** `main` first, then by name. */
  architects: PeerAgentsArchitect[];
  /** By id. */
  builders: PeerAgentsBuilder[];
  /** Set on a workspace a page continues from the page before (Spec 2125 section 6, "Pages"). */
  continued?: boolean;
}

/**
 * An agent's served state: `state` and `since`, and while it needs input, what it waits on by
 * identifiers only (Issue #2191). No text of the served state is carried: no `needsInput` summary
 * or tool, which quote a command or a path, and no screen's words. The reader words it.
 */
export interface PeerAgentState {
  state: AgentState;
  since: string;
  /** Present while `state` is `needs-input` and Tower knows what it waits on; absent from a Tower older than #2191. */
  needsInput?: PeerNeedsInput;
}

/** What a `needs-input` agent waits on, as identifiers (Issue #2191). */
export interface PeerNeedsInput {
  kind: NeedsInputDetail['kind'];
  /**
   * For a `dialog`: the id of the screen Tower recognised, from the fixed set it knows
   * (`dialog:account`, `first-run:folder-trust`, …) or `no-input-box` (Issue #2214); null for any
   * other kind, or a screen with no known id. The sdk's `describePeerNeedsInput` words it; an id the reader does not know reads
   * as "needs a person".
   */
  screen: string | null;
}

/**
 * Issue #2449: why and since when Tower lists an agent as stuck, as its Stuck items say it: the cause
 * by its identifier and the instant it began. Never the item's `why` or `action`, which are Tower's
 * words and can quote a command, and never a screen's text or a message's.
 */
export interface PeerStuck {
  cause: PeerStuckCause;
  since: string;
}

/** The causes a read carries (Issue #2449): Tower's own, each an identifier. A cause outside them is not read. */
export type PeerStuckCause = Extract<StuckCause, 'screen' | 'asks' | 'no-input-box' | 'messages-held'>;

/** `tabId` and `lastDataAt` are not read. */
export interface PeerAgentsArchitect {
  name: string;
  agentState: PeerAgentState | null;
  /** Issue #2449: present while Tower lists it as stuck; absent otherwise, and from a Tower older than #2449. */
  stuck?: PeerStuck;
}

/**
 * `issueTitle`, `planPhases`, `worktreePath`, `tabId`, `lastDataAt` and `pr.draft` are not read.
 * `protocol`, `phase` and `protocolPhase` are null for a builder porch does not drive: one in soft
 * mode, or one whose porch state is not written yet (locally, the empty string).
 */
export interface PeerAgentsBuilder {
  id: string;
  issueId: string | null;
  protocol: string | null;
  phase: string | null;
  protocolPhase: string | null;
  /** The figure computed from the phase. No surface shows it (Spec 2458). */
  progress: number;
  /**
   * Spec 2458: the builder's own estimate (0, 10, … 100); null when it has said nothing. Absent from
   * a Tower older than Spec 2458, which a reader treats as null.
   */
  estimate?: number | null;
  /**
   * Spec 2492: when the builder last set its estimate, when the figure last changed, and when its
   * current phase began (ISO 8601 UTC instants); each null when unknown, and absent from a Tower
   * older than Spec 2492, which a reader treats as null. Timestamps of the builder's own progress,
   * as `blockedSince` is.
   */
  estimateAt?: string | null;
  estimateChangedAt?: string | null;
  phaseSince?: string | null;
  blockedGate: string | null;
  blockedSince: string | null;
  spawnedByArchitect: string | null;
  pr: PeerAgentsBuilderPr | null;
  agentState: PeerAgentState | null;
  /** Issue #2449: present while Tower lists it as stuck; absent otherwise, and from a Tower older than #2449. */
  stuck?: PeerStuck;
}

export interface PeerAgentsBuilderPr {
  number: number;
  merged: boolean;
}

// ---------------------------------------------------------------------------
// The `decisions` read: what waits on the owner
// ---------------------------------------------------------------------------

export interface PeerDecisionsRead {
  generatedAt: string;
  /** The workspaces the local read covers, by path in byte order. */
  workspaces: PeerDecisionsWorkspace[];
}

export interface PeerDecisionsWorkspace {
  path: string;
  name: string;
  hasFile: boolean | null;
  /** Every item of the file's `## Open` section, in file order; null where the file is absent or unreadable. */
  items: PeerDecisionItem[] | null;
  /**
   * Issue #2449: the owner's recent answers on the Attention page that carry their own words, newest
   * first, from Tower's record of rulings: at most {@link PEER_READ_MAX_OWN_WORDS}, none older than
   * {@link PEER_READ_OWN_WORDS_MAX_AGE_MS}. A Tower that cannot read that record fails the read rather
   * than send an empty list. Absent from a Tower older than #2449.
   */
  ownWords?: PeerOwnWords[];
  /** Spec 2462: active architect commitments, without posts. Absent from an older Tower. */
  followups?: PeerDecisionFollowup[];
  /** Set on a workspace a page continues from the page before. */
  continued?: boolean;
  /** Set when the file changed between pages and its items start again from the first. */
  restarted?: boolean;
}

/** The wire has only fixed metadata; the local dashboard has a distinct thread-bearing type. */
export type PeerDecisionFollowup = FollowupSummary;

/**
 * Issue #2449: one answer the owner gave on the Attention page with words of their own: a listed word
 * with a note, or an answer that names no listed word. A listed word alone is not one. Never a question
 * the owner asked an agent, an agent's answer, or anything from a terminal.
 */
export interface PeerOwnWords {
  /** The item's id. */
  id: string;
  /** Its heading as Tower last recorded it, cut as a question is; null when the heading is the id alone. */
  question: string | null;
  /** The listed word the answer named, cut as a ruling is; null when it named none. */
  word: string | null;
  /** The owner's words as the page wrote them, the word's own line left out, cut as a ruling is. */
  words: string;
  /** When Tower recorded the answer. */
  answeredAt: string;
}

/**
 * One item. Of `bodyMarkdown`, its `- **Impact:**` bullet alone is read (Issue #2435): not Context,
 * links, or any other bullet. Of `options`, the recommended word alone. `qa`, `fingerprint`,
 * `problems`, `writable`, the raw stamp, the file's path and version and its `## Ruled` section are
 * not read.
 */
export interface PeerDecisionItem {
  id: string;
  /** Its heading, cut to 1 000 code points. */
  question: string;
  /** The text after **Your word:**; `""` means waiting. Cut to 1 000 code points. */
  currentRuling: string;
  /** The stamp's instant (ISO 8601), or null. */
  askedAt: string | null;
  /** Issue #2435: its kind, from its `**Kind:**` line (`decision` without one). Absent from a Tower older than #2435. */
  kind?: DecisionKind | 'unknown';
  /**
   * Issue #2435: the word of its recommended option, the first on its word line, on a kind whose words are a
   * choice (`decision`, `operational`), as the Decisions tab badges it; null on any other kind or with no option.
   * Cut as a ruling is. Absent from a Tower older than #2435.
   */
  recommended?: string | null;
  /**
   * Issue #2435: the text of its `- **Impact:**` bullet as plain text, markdown marks removed and a link's
   * address dropped; null when it has none. Cut to 500 code points. Absent from a Tower older than #2435.
   */
  impact?: string | null;
  /**
   * Issue #2449: the instant Tower first saw the item waiting, from its own record (the Attention log);
   * null when it has none. Unlike `askedAt`, never a stamp the item's author wrote. Absent from a Tower
   * older than #2449.
   */
  firstSeenAt?: string | null;
}

// ---------------------------------------------------------------------------
// The `quota` read: each harness's quota shares (Issue #2452)
// ---------------------------------------------------------------------------

/**
 * What Tower's quota readers last found, per harness, as the usage read behind the Overview holds it
 * (`MachineHarnessQuota`). It is a read of its own, not a field of `machine`, because asking for it
 * is what lets the readers run: it answers at once with their last result and starts a reading that
 * is due, never waiting on a provider. It has no workspaces and is always one page.
 *
 * Never read: an account's `label` (an address, or a fragment of one) and `plan`, and a harness's
 * `reason` and `signedInAt`. A provider's own words can name the account.
 */
export interface PeerQuotaRead {
  generatedAt: string;
  /** In the readers' order: Claude, Codex, Gemini, OpenCode. */
  harnesses: PeerQuotaHarness[];
}

export interface PeerQuotaHarness {
  harness: MachineHarnessName;
  state: MachineHarnessQuota['state'];
  /** `refused`, `changed`: when Tower will try again. */
  nextTryAt: string | null;
  /** Each account Tower holds a reading for, the current one first. */
  accounts: PeerQuotaAccount[];
}

export interface PeerQuotaAccount {
  /**
   * A short one-way digest of the provider's own identifier for the account (`MachineQuotaAccount.accountKey`):
   * the same on every machine signed in to that account, and naming none. Null where the provider gives no identifier.
   */
  accountKey: string | null;
  current: boolean;
  asOf: string;
  groups: PeerQuotaGroup[];
}

export interface PeerQuotaGroup {
  /** Gemini's model group; null for Claude and Codex. */
  name: string | null;
  windows: PeerQuotaWindow[];
}

/** One window, as `MachineQuotaWindow` has it. */
export interface PeerQuotaWindow {
  label: string;
  usedPercent: number | null;
  resetsAt: string | null;
}

// ---------------------------------------------------------------------------
// One read's answer, and a page of it on the wire
// ---------------------------------------------------------------------------

/** Each read's object, by its name. */
export interface PeerReadObjects {
  machine: PeerMachineRead;
  agents: PeerAgentsRead;
  decisions: PeerDecisionsRead;
  quota: PeerQuotaRead;
}

/**
 * One read as this Tower projects it: the read's object under the read's name, and how many
 * workspaces and volumes were left out because a value of theirs did not fit its bound.
 */
export type PeerReadResult = {
  [Read in PeerReadName]: { read: Read; unlisted: number } & { [Key in Read]: PeerReadObjects[Read] };
}[PeerReadName];

/**
 * A read's answer between Towers (status 200, outcome `answered`): one page. `next` is the cursor
 * of the page after it, or null on the last. Not a `PeerAnswer` variant, so no discovery reader has
 * to allow for read fields.
 */
export type PeerReadPage = { v: number; outcome: 'answered'; next: string | null } & PeerReadResult;

// ---------------------------------------------------------------------------
// Bounds (Spec 2125 section 6, "Bounds")
// ---------------------------------------------------------------------------

/**
 * The kinds of string a read carries, each with its bound in {@link PEER_READ_STRING_BOUNDS}:
 * a path; a name or id; a repository URL; the Codev version; a decision's question and ruling
 * (its recommended word is bound as a ruling is); a time; the id of a screen Tower recognised
 * (Issue #2191); a decision's Impact line (Issue #2435); and a quota window's label or group name,
 * and an account key (Issue #2452).
 */
export type PeerReadStringKind =
  | 'path'
  | 'name'
  | 'repository'
  | 'version'
  | 'question'
  | 'ruling'
  | 'instant'
  | 'screen'
  | 'impact'
  | 'followup-id'
  | 'followup-title'
  | 'followup-owes'
  | 'quota-label'
  | 'account-key';

/** How a string's length is counted against its bound. */
export type PeerReadLengthUnit = 'bytes' | 'code-points' | 'characters';

export const PEER_READ_STRING_BOUNDS: Readonly<Record<PeerReadStringKind, { unit: PeerReadLengthUnit; min: number; max: number }>> = {
  path: { unit: 'bytes', min: 1, max: 1024 },
  name: { unit: 'bytes', min: 1, max: 256 },
  repository: { unit: 'bytes', min: 1, max: 2048 },
  version: { unit: 'bytes', min: 1, max: 64 },
  question: { unit: 'code-points', min: 1, max: 1000 },
  ruling: { unit: 'code-points', min: 0, max: 1000 },
  instant: { unit: 'characters', min: 1, max: 32 },
  screen: { unit: 'bytes', min: 1, max: 64 },
  impact: { unit: 'code-points', min: 1, max: 500 },
  'followup-id': { unit: 'characters', min: 17, max: 17 },
  'followup-title': { unit: 'code-points', min: 1, max: FOLLOWUP_TITLE_MAX },
  'followup-owes': { unit: 'code-points', min: 1, max: FOLLOWUP_OWES_MAX },
  'quota-label': { unit: 'bytes', min: 1, max: 48 },
  'account-key': { unit: 'bytes', min: 16, max: 16 },
};

/** A question, ruling or Impact line longer than its bound is cut to one code point less and ends in this. */
export const PEER_READ_CUT_MARK = '…';
/** A time a read carries: an ISO 8601 UTC instant. */
export const PEER_READ_INSTANT_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/;
/**
 * A screen id a read carries (Issue #2191): lowercase words joined by `:` or `-`, as in
 * `dialog:account`. It has no spaces and no capitals, so it cannot hold a sentence of screen text.
 */
export const PEER_READ_SCREEN_PATTERN = /^[a-z0-9]+(?:[:-][a-z0-9]+)*$/;
/** The largest size, count or number a read carries: 2^53 − 1. */
export const PEER_READ_MAX_INTEGER = Number.MAX_SAFE_INTEGER;
/** A builder's progress is a percentage. */
export const PEER_READ_MAX_PROGRESS = 100;
/** Spec 2458: a builder's estimate is said in steps of ten percent. */
export const PEER_READ_ESTIMATE_STEP = 10;
/** At most this many volumes in one answer. */
export const PEER_READ_MAX_VOLUMES = 16;
/** At most this many harnesses in one answer. */
export const PEER_READ_MAX_HARNESSES = 8;
/** A page cursor (`next`, and `page` in the query): base64url, at most this many characters. */
export const PEER_READ_MAX_CURSOR_CHARS = 512;
/**
 * Issue #2449: at most this many own-words answers per workspace. They ride on the workspace, which every
 * page of it repeats, so they must leave room for its other fields and one item at their bounds on a page
 * of 65 536 bytes. An answer at its bounds (an id of 256 bytes, a question, a word and words of 1 000 code
 * points of 4 bytes each) is about 12.6 KB, an item about 14.7 KB, a workspace's path and name about 2.7 KB:
 * three answers fit with room to spare, four do not.
 */
export const PEER_READ_MAX_OWN_WORDS = 3;
/** Issue #2449: an own-words answer older than this (seven days) is not read. */
export const PEER_READ_OWN_WORDS_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Issue #2452: an account key is 16 lowercase hex digits, 64 bits of a SHA-256. It has no other
 * character, so it cannot hold an address or any other text.
 */
export const PEER_READ_ACCOUNT_KEY_PATTERN = /^[0-9a-f]{16}$/;
/**
 * Issue #2452: the quota read's lists at most. The read is one page, so at every bound it must fit one
 * answer of 65 536 bytes. At its bounds, a window (a 48-byte label of quote marks, which JSON writes in
 * 96, the longest number and a time) is about 185 bytes, a group of six about 1.2 KB, an account of four
 * groups about 5 KB, a harness of three accounts about 15 KB, and four harnesses about 61 KB. An entry
 * past a bound is left out and counted in `unlisted`; the current account comes first, so it is the
 * last to go. Real labels ("weekly · Claude Opus 4.5") are about 25 bytes.
 */
export const PEER_READ_MAX_QUOTA_HARNESSES = 4;
export const PEER_READ_MAX_QUOTA_ACCOUNTS = 3;
export const PEER_READ_MAX_QUOTA_GROUPS = 4;
export const PEER_READ_MAX_QUOTA_WINDOWS = 6;

// The enumerated values, each listed whole: a value added to its type fails the build here.
const AGENT_STATES: Record<AgentState, null> = { working: null, 'needs-input': null, idle: null, blocked: null, dead: null };
const HARNESS_NAMES: Record<MachineHarnessName, null> = { claude: null, codex: null, gemini: null, opencode: null };
const MACHINE_MANAGER_STATES: Record<MachineManagerStateName, null> = {
  starting: null,
  running: null,
  'not-ready': null,
  'not-signed-in': null,
  stopped: null,
  off: null,
  failed: null,
};
const AGENT_KINDS: Record<PeerMachineAgent['kind'], null> = { architect: null, builder: null };
const NEEDS_INPUT_KINDS: Record<NeedsInputDetail['kind'], null> = { permission: null, question: null, other: null, dialog: null };
const DECISION_KINDS: Record<DecisionKind | 'unknown', null> = { decision: null, task: null, information: null, operational: null, unknown: null };
const QUOTA_STATES: Record<MachineHarnessQuota['state'], null> = {
  read: null,
  reading: null,
  stale: null,
  refused: null,
  changed: null,
  'signed-out': null,
  unavailable: null,
  unreadable: null,
  off: null,
};
const STUCK_CAUSES: Record<PeerStuckCause, null> = { screen: null, asks: null, 'no-input-box': null, 'messages-held': null };

export const PEER_READ_AGENT_STATES = Object.keys(AGENT_STATES) as AgentState[];
export const PEER_READ_HARNESS_NAMES = Object.keys(HARNESS_NAMES) as MachineHarnessName[];
export const PEER_READ_MACHINE_MANAGER_STATES = Object.keys(MACHINE_MANAGER_STATES) as MachineManagerStateName[];
export const PEER_READ_AGENT_KINDS = Object.keys(AGENT_KINDS) as Array<PeerMachineAgent['kind']>;
export const PEER_READ_NEEDS_INPUT_KINDS = Object.keys(NEEDS_INPUT_KINDS) as Array<NeedsInputDetail['kind']>;
export const PEER_READ_DECISION_KINDS = Object.keys(DECISION_KINDS) as Array<DecisionKind | 'unknown'>;
export const PEER_READ_QUOTA_STATES = Object.keys(QUOTA_STATES) as Array<MachineHarnessQuota['state']>;
export const PEER_READ_STUCK_CAUSES = Object.keys(STUCK_CAUSES) as PeerStuckCause[];

// ---------------------------------------------------------------------------
// The rules: every field of every read, its type and its bound
// ---------------------------------------------------------------------------

/**
 * One field's rule. `nullable`: null is a value it may have. `optional`: it may be absent (the
 * paging marks, written only where they apply). A list's `unlisted`: an entry left out of it is
 * counted in the answer's `unlisted`.
 */
export type PeerReadRule = { nullable?: true; optional?: true } & (
  | { kind: 'string'; string: PeerReadStringKind }
  | { kind: 'enum'; values: readonly string[] }
  /** A safe integer from 0 to `max`; with `step` (Spec 2458), a multiple of it as well. */
  | { kind: 'integer'; max: number; step?: number }
  /** A finite JSON number, 0 or more (the load averages). */
  | { kind: 'number' }
  | { kind: 'boolean' }
  | { kind: 'object'; fields: { readonly [field: string]: PeerReadRule } }
  | { kind: 'list'; of: PeerReadRule; max?: number; unlisted?: true }
);

const path = { kind: 'string', string: 'path' } as const;
const name = { kind: 'string', string: 'name' } as const;
const nameOrNull = { kind: 'string', string: 'name', nullable: true } as const;
const instant = { kind: 'string', string: 'instant' } as const;
const instantOrNull = { kind: 'string', string: 'instant', nullable: true } as const;
// Spec 2492: optional, so a read of a Tower older than Spec 2492 still checks.
const laterInstant = { kind: 'string', string: 'instant', nullable: true, optional: true } as const;
const count = { kind: 'integer', max: PEER_READ_MAX_INTEGER } as const;
const countOrNull = { kind: 'integer', max: PEER_READ_MAX_INTEGER, nullable: true } as const;
const average = { kind: 'number' } as const;
const flag = { kind: 'boolean' } as const;
const flagOrNull = { kind: 'boolean', nullable: true } as const;
const pagingMark = { kind: 'boolean', optional: true } as const;
const agentState = {
  kind: 'object',
  nullable: true,
  fields: {
    state: { kind: 'enum', values: PEER_READ_AGENT_STATES },
    since: instant,
    // Issue #2191: optional, so a read of a Tower older than #2191 still checks. Identifiers only.
    needsInput: {
      kind: 'object',
      optional: true,
      fields: {
        kind: { kind: 'enum', values: PEER_READ_NEEDS_INPUT_KINDS },
        screen: { kind: 'string', string: 'screen', nullable: true },
      },
    },
  },
} as const;
// Issue #2449: optional, so a read of a Tower older than #2449 still checks. An identifier and a time only.
const stuck = {
  kind: 'object',
  optional: true,
  fields: { cause: { kind: 'enum', values: PEER_READ_STUCK_CAUSES }, since: instant },
} as const;

/**
 * Every read's fields, recursively: the allowlist the receiving Tower fills and the rules the
 * asking Tower checks. A field not named here is never sent, and is dropped where it arrives.
 */
export const PEER_READ_RULES = {
  machine: {
    kind: 'object',
    fields: {
      codevVersion: { kind: 'string', string: 'version' },
      load: { kind: 'object', nullable: true, fields: { one: average, five: average, fifteen: average } },
      cpus: count,
      memory: {
        kind: 'object',
        fields: {
          total: count,
          available: countOrNull,
          fleetRss: countOrNull,
          byWorkspace: { kind: 'list', nullable: true, of: { kind: 'object', fields: { workspace: path, rss: count } } },
        },
      },
      volumes: {
        kind: 'list',
        max: PEER_READ_MAX_VOLUMES,
        unlisted: true,
        of: {
          kind: 'object',
          fields: { path, free: countOrNull, total: countOrNull, agentFarm: flag, workspaces: { kind: 'list', of: path } },
        },
      },
      workspaces: {
        kind: 'list',
        unlisted: true,
        of: {
          kind: 'object',
          fields: {
            path,
            name,
            running: flag,
            repository: { kind: 'string', string: 'repository', nullable: true },
            decisionsFile: flagOrNull,
            openDecisions: countOrNull,
            agents: {
              kind: 'list',
              of: {
                kind: 'object',
                fields: { kind: { kind: 'enum', values: PEER_READ_AGENT_KINDS }, id: name, name, spawnedByArchitect: nameOrNull },
              },
            },
            continued: pagingMark,
          },
        },
      },
      harnesses: {
        kind: 'list',
        max: PEER_READ_MAX_HARNESSES,
        of: {
          kind: 'object',
          fields: {
            name: { kind: 'enum', values: PEER_READ_HARNESS_NAMES },
            installed: flagOrNull,
            signedIn: flagOrNull,
            checkedAt: instantOrNull,
          },
        },
      },
      machineManager: {
        kind: 'object',
        fields: { state: { kind: 'enum', values: PEER_READ_MACHINE_MANAGER_STATES }, since: instant },
      },
    },
  },
  agents: {
    kind: 'object',
    fields: {
      generatedAt: instant,
      workspaces: {
        kind: 'list',
        unlisted: true,
        of: {
          kind: 'object',
          fields: {
            path,
            name,
            running: flag,
            unreadable: flag,
            architects: { kind: 'list', of: { kind: 'object', fields: { name, agentState, stuck } } },
            builders: {
              kind: 'list',
              of: {
                kind: 'object',
                fields: {
                  id: name,
                  issueId: nameOrNull,
                  protocol: nameOrNull,
                  phase: nameOrNull,
                  protocolPhase: nameOrNull,
                  progress: { kind: 'integer', max: PEER_READ_MAX_PROGRESS },
                  // Spec 2458: optional, so a read of a Tower older than Spec 2458 still checks.
                  estimate: { kind: 'integer', max: PEER_READ_MAX_PROGRESS, step: PEER_READ_ESTIMATE_STEP, nullable: true, optional: true },
                  estimateAt: laterInstant,
                  estimateChangedAt: laterInstant,
                  phaseSince: laterInstant,
                  blockedGate: nameOrNull,
                  blockedSince: instantOrNull,
                  spawnedByArchitect: nameOrNull,
                  pr: { kind: 'object', nullable: true, fields: { number: count, merged: flag } },
                  agentState,
                  stuck,
                },
              },
            },
            continued: pagingMark,
          },
        },
      },
    },
  },
  decisions: {
    kind: 'object',
    fields: {
      generatedAt: instant,
      workspaces: {
        kind: 'list',
        unlisted: true,
        of: {
          kind: 'object',
          fields: {
            path,
            name,
            hasFile: flagOrNull,
            items: {
              kind: 'list',
              nullable: true,
              of: {
                kind: 'object',
                fields: {
                  id: name,
                  question: { kind: 'string', string: 'question' },
                  currentRuling: { kind: 'string', string: 'ruling' },
                  askedAt: instantOrNull,
                  // Issue #2435: optional, so a read of a Tower older than #2435 still checks.
                  kind: { kind: 'enum', values: PEER_READ_DECISION_KINDS, optional: true },
                  recommended: { kind: 'string', string: 'ruling', nullable: true, optional: true },
                  impact: { kind: 'string', string: 'impact', nullable: true, optional: true },
                  // Issue #2449: optional, so a read of a Tower older than #2449 still checks.
                  firstSeenAt: { kind: 'string', string: 'instant', nullable: true, optional: true },
                },
              },
            },
            // Issue #2449: optional, so a read of a Tower older than #2449 still checks.
            ownWords: {
              kind: 'list',
              optional: true,
              max: PEER_READ_MAX_OWN_WORDS,
              of: {
                kind: 'object',
                fields: {
                  id: name,
                  question: { kind: 'string', string: 'question', nullable: true },
                  word: { kind: 'string', string: 'ruling', nullable: true },
                  words: { kind: 'string', string: 'ruling' },
                  answeredAt: instant,
                },
              },
            },
            followups: {
              kind: 'list',
              optional: true,
              of: {
                kind: 'object',
                fields: {
                  id: { kind: 'string', string: 'followup-id' },
                  architect: name,
                  title: { kind: 'string', string: 'followup-title' },
                  owes: { kind: 'string', string: 'followup-owes' },
                  dueAt: instantOrNull,
                  openedAt: instant,
                  latestNewsAt: instantOrNull,
                },
              },
            },
            continued: pagingMark,
            restarted: pagingMark,
          },
        },
      },
    },
  },
  // Issue #2452: never an account's label or plan, never a harness's reason.
  quota: {
    kind: 'object',
    fields: {
      generatedAt: instant,
      harnesses: {
        kind: 'list',
        max: PEER_READ_MAX_QUOTA_HARNESSES,
        unlisted: true,
        of: {
          kind: 'object',
          fields: {
            harness: { kind: 'enum', values: PEER_READ_HARNESS_NAMES },
            state: { kind: 'enum', values: PEER_READ_QUOTA_STATES },
            nextTryAt: instantOrNull,
            accounts: {
              kind: 'list',
              max: PEER_READ_MAX_QUOTA_ACCOUNTS,
              unlisted: true,
              of: {
                kind: 'object',
                fields: {
                  accountKey: { kind: 'string', string: 'account-key', nullable: true },
                  current: flag,
                  asOf: instant,
                  groups: {
                    kind: 'list',
                    max: PEER_READ_MAX_QUOTA_GROUPS,
                    unlisted: true,
                    of: {
                      kind: 'object',
                      fields: {
                        name: { kind: 'string', string: 'quota-label', nullable: true },
                        windows: {
                          kind: 'list',
                          max: PEER_READ_MAX_QUOTA_WINDOWS,
                          unlisted: true,
                          of: {
                            kind: 'object',
                            fields: {
                              label: { kind: 'string', string: 'quota-label' },
                              usedPercent: { kind: 'number', nullable: true },
                              resetsAt: instantOrNull,
                            },
                          },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
    },
  },
} as const satisfies Readonly<Record<PeerReadName, PeerReadRule & { kind: 'object' }>>;
