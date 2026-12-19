/**
 * Message formatting utilities for structured architect/builder messages.
 * Spec 0110: Messaging Infrastructure — Phase 2
 *
 * Shared between CLI (commands/send.ts) and Tower server (tower-routes.ts).
 *
 * #1574: every wrapper is **self-attesting** — the header names the RECIPIENT
 * (`→ <toAgent>`) as well as the sender, so an agent reading a frame on its own
 * pane can verify the message was addressed to it. Before this, a misdelivery was
 * invisible to its victim (the one party positioned to detect it), and an agent
 * could confidently assert that builder-addressed traffic had landed on its
 * terminal with nothing on screen able to refute it. `toAgent` is REQUIRED, not
 * optional: a frame that silently omits the recipient is exactly the defect.
 */

import type { AgentAddress, PeerWireSender, WorkspaceAgentAddress } from '@cluesmith/codev-types';
import { formatAddress, isAddressComponent, MACHINE_MANAGER_ADDRESS, tryFormatAddress } from '@cluesmith/codev-sdk/address';
import { normalizeRemoteBody, readWireSenderAddress, SLUG_PATTERN } from '../peer/contract.js';
import { ARCHITECT_NAME_PATTERN, MAX_ARCHITECT_NAME_LENGTH } from './architect-name.js';
import { WORKSPACE_NAME_COMMAND } from './workspace-address.js';
import { isEstimateValue } from '../../lib/builder-estimate.js';

/**
 * The header label for an architect-framed message (issue #1478).
 *
 * An architect sender travels as the address form `architect:<name>` (see
 * `commands/send.ts`), which we surface as `ARCHITECT:<name>` so the recipient can
 * tell WHICH architect is directing it — the same attribution builder → architect
 * messages have always carried. Any other sender (a builder → builder send, cron, or
 * an unattributed call) keeps the historical bare `ARCHITECT` label.
 *
 * The name is VALIDATED before interpolation, not merely trimmed: `from` arrives from
 * a `POST /api/send` body, so an unchecked name could forge `### [...] ###` framing in
 * the recipient's composer. `ARCHITECT_NAME_PATTERN` is anchored `[a-z][a-z0-9-]*`, so
 * anything carrying a bracket, newline or space degrades to the bare label rather than
 * reaching the header. (`validateArchitectName` is deliberately NOT used here — it
 * rejects the reserved default `main`, which is the most common real sender.)
 */
export function architectHeaderLabel(sender?: string): string {
  // Case-insensitive prefix, because `parseAddress` treats addresses that way — a
  // hand-rolled `from: 'Architect:main'` must not be labelled a BUILDER. The NAME itself
  // stays strictly validated (the pattern is lowercase-only), so a mixed-case name is
  // not a real architect name and degrades to the bare label.
  if (!sender || !sender.toLowerCase().startsWith('architect:')) return 'ARCHITECT';
  const name = sender.slice('architect:'.length).trim();
  if (name.length > MAX_ARCHITECT_NAME_LENGTH || !ARCHITECT_NAME_PATTERN.test(name)) {
    return 'ARCHITECT';
  }
  return `ARCHITECT:${name}`;
}

/**
 * An agent identity safe to interpolate into `### [...] ###` framing: no newline, no
 * `#`, no bracket, no whitespace. Covers every real id — canonical `builder-<proto>-<n>`,
 * bare worktree names, `architect:<name>`, and the `af-cron` pseudo-sender.
 *
 * The length bound is a real bound, not decoration: `from` reaches the mailbox from a
 * public local route, and `afx inbox` sizes its `FROM → TO` column to the widest stored
 * value — so an unbounded identity is a rendering cost as well as a framing risk.
 */
export const MAX_SENDER_ID_LENGTH = 128;
const SAFE_SENDER_ID = new RegExp(`^[A-Za-z0-9._:-]{1,${MAX_SENDER_ID_LENGTH}}$`);

/**
 * Is `sender` an identity this codebase is willing to store and render whole?
 *
 * Exported so the `POST /api/send` boundary can enforce the SAME contract the header
 * formatter does, instead of the two drifting apart (maintainer review, PR #1486). A
 * value that fails here is refused at the route rather than persisted, so nothing
 * downstream — the frame, `afx inbox`, the dashboard — has to defend against it alone.
 */
export function isSafeSenderId(sender: string): boolean {
  return SAFE_SENDER_ID.test(sender);
}

/**
 * The role-and-identity label for ANY sender: `ARCHITECT[:<name>]` for an architect,
 * `BUILDER <id>` for everything else (builders, and the `af-cron` pseudo-sender).
 *
 * Without this, the architect → architect path renders an architect under a hardcoded
 * `BUILDER ` prefix — `### [BUILDER architect:main MESSAGE …] ###`, a wrong role paired
 * with a real identity (CMAP round 1, claude). The label follows the sender's shape, so
 * one rule covers every direction.
 *
 * Every branch validates before interpolating, so this is a total chokepoint: the
 * architect branch via {@link architectHeaderLabel}, the builder branch via
 * `SAFE_SENDER_ID`. Without the second check an identity that merely LOOKS architect-
 * shaped (`architect:x] ###…`) fails name validation and lands in the builder branch,
 * where it would forge framing verbatim — the hole predates this change on the
 * builder → architect path, but the chokepoint is the place to close it (CMAP round 2,
 * codex). An unshowable identity degrades to `BUILDER <unknown>`: the recipient sees an
 * unattributed message rather than a forged header.
 *
 * The architect prefix is detected INDEPENDENTLY of whether the name validates
 * (maintainer review, PR #1486). Routing on `architectHeaderLabel`'s RESULT conflated
 * "not an architect" with "an architect whose name is unshowable", so every malformed
 * architect identity fell through to the builder branch and was relabelled: capital
 * `architect:Main`, the empty `architect:`, and — not hypothetical — the default
 * auto-numbered `architect-3` all rendered as `BUILDER architect-3`, a wrong role on a
 * real identity, which is the exact defect this function exists to prevent. The prefix
 * test mirrors `looksLikeBuilderId`, which excludes `architect*` for the same reason, so
 * the two agree on what is not a builder.
 */
export function senderHeaderLabel(sender: string): string {
  if (isArchitectSenderId(sender)) return architectHeaderLabel(sender);
  return SAFE_SENDER_ID.test(sender) ? `BUILDER ${sender}` : 'BUILDER <unknown>';
}

/**
 * Whether a sender id is an architect's, whether or not its name validates: `arch`, or any id
 * that starts with `architect` (see {@link senderHeaderLabel}). One test, shared by the header
 * label and Tower's choice of which senders carry a builder's estimate (Spec 2458), so the two
 * agree on who is not a builder.
 */
export function isArchitectSenderId(sender: string): boolean {
  const bare = sender.toLowerCase();
  return bare === 'arch' || bare.startsWith('architect');
}

/**
 * Hard ceiling on a single message BODY, in bytes (Issue #1573).
 *
 * Nothing between the CLI flag and the PTY bytes bounded message size before this: only
 * the generic 1 MiB HTTP body cap and the `--file` attachment cap. A body far past what a
 * composer can absorb is exactly the shape that arrived truncated in #1564 (a ~1,900-char
 * send landing as its final ~30 chars) — and it did so while the sender read
 * `[ok] Message delivered`. So the limit is enforced LOUDLY at both boundaries (the CLI,
 * so the failure is local and immediate, and `POST /api/send`, because the route is
 * public) and the message is NEVER silently truncated.
 *
 * The value matches the pre-existing `--file` attachment bound rather than inventing a
 * second number: `--file` content is appended to the body, so one shared ceiling is the
 * only way the two cannot disagree.
 */
export const MAX_MESSAGE_BYTES = 48 * 1024;

/** The over-limit error text, shared by the CLI precheck and the route (one wording). */
export function messageTooLargeError(bytes: number): string {
  return (
    `Message body is ${bytes} bytes, over the ${MAX_MESSAGE_BYTES}-byte (48KB) limit. ` +
    `A body this large cannot be typed into an agent's composer reliably — it is refused ` +
    `rather than silently truncated. Split it into smaller sends, or write it to a file ` +
    `and send the path for the agent to read.`
  );
}

/**
 * The over-limit error for `message`, or null when it is within the ceiling (Issue #1573).
 *
 * The one place the byte count and the ceiling meet, so every local boundary that sends a body
 * — `afx send`, `afx refresh`'s prompt + `--file` addendum — fails the same way with the same
 * wording, instead of some of them discovering the limit as a 400 from the route.
 */
export function messageLimitError(message: string): string | null {
  const bytes = Buffer.byteLength(message, 'utf8');
  return bytes > MAX_MESSAGE_BYTES ? messageTooLargeError(bytes) : null;
}

/**
 * Recipient segment of a header. Kept in one place so all variants agree.
 *
 * Empty is REFUSED, not rendered. The type system requires `toAgent`, but a
 * required-and-empty string yields `[BUILDER x MESSAGE →  | ts]` — a frame that
 * looks self-attesting and attests to nothing, which is the very defect class
 * #1574 exists to close. Same doctrine `reorient.ts` states for its frame:
 * presence of a label is not presence of a value. Throwing surfaces as a 500 to
 * the sender via `handleRequest`'s catch, BEFORE the row is enqueued — a loud
 * failure, never a bogus frame persisted or delivered.
 */
function recipient(toAgent: string): string {
  if (!toAgent) {
    throw new Error(
      'Cannot format a delivered message frame without a recipient. ' +
        'A frame that names no recipient cannot be verified by the agent reading it (#1574).',
    );
  }
  return ` → ${toAgent}`;
}

/**
 * The reply channel, stated at the point of need (#1574, closing the real #1530
 * defect). A builder instructed to "reply" has no reply affordance in its own
 * terminal — assistant text it types goes nowhere, silently. Porch phase prompts
 * teach `afx send architect`, but a task-lane builder never gets them, and any
 * builder loses them to a `/clear`. Carried on the frame, it survives both.
 */
export const REPLY_HINT = '(reply: afx send architect "…")';

/**
 * The closing delimiter. The builder-bound variant carries {@link REPLY_HINT} on
 * this SAME line rather than on a trailing one, and that is load-bearing: `message-write.ts`
 * types a frame as one short write only while it is under `BRACKET_MIN_LINES` (4) lines AND
 * at most `BRACKET_MIN_BYTES` (256) bytes; a fourth line would move EVERY architect→builder
 * message, however short, onto the bracketed-paste path (#1567). A formatter change must not
 * change how short frames are typed as a side effect, so the frame stays 3 lines.
 */
const FOOTER = '###############################';

function withBody(message: string, fileContent?: string): string {
  if (!fileContent) return message;
  return message + '\n\nAttached content:\n```\n' + fileContent + '\n```';
}

/**
 * Format an architect-instruction frame.
 *
 * Carries NO reply hint: this variant also frames the unknown-sender → architect
 * fallback, and telling an architect to reply via `afx send architect` would point
 * it at itself. Builder-bound sends use {@link formatArchitectToBuilderMessage}.
 *
 * Wraps in a structured header/footer unless raw mode is requested.
 *
 * `sender` names the originating agent (issue #1478). It attributes the header when
 * it is an `architect:<name>` identity; raw mode stays unattributed, as before.
 */
export function formatArchitectMessage(
  toAgent: string,
  message: string,
  fileContent?: string,
  raw: boolean = false,
  sender?: string,
): string {
  const content = withBody(message, fileContent);

  if (raw) {
    return content;
  }

  const timestamp = new Date().toISOString();
  return `### [${architectHeaderLabel(sender)} INSTRUCTION${recipient(toAgent)} | ${timestamp}] ###
${content}
${FOOTER}`;
}

/**
 * Format a message from the architect to a BUILDER — the architect-instruction
 * frame with the reply hint on its closing delimiter line (#1574). The hint is
 * keyed to the recipient being a builder, not to who sent it: a builder is the
 * party with no reply affordance of its own, and it is the party that loses its
 * porch prompts to a `/clear`. `--raw` sends are unchanged — no wrapper, so no
 * hint. Line count is unchanged from the plain frame; see {@link FOOTER}.
 *
 * `sender` is passed straight through to {@link formatArchitectMessage} (issue #1478):
 * this variant IS the production any → builder path, so a name that stopped here would
 * never reach the surface the issue is about.
 */
export function formatArchitectToBuilderMessage(
  toAgent: string,
  message: string,
  fileContent?: string,
  raw: boolean = false,
  sender?: string,
): string {
  const frame = formatArchitectMessage(toAgent, message, fileContent, raw, sender);
  if (raw) return frame;
  return frame.slice(0, -FOOTER.length) + `${FOOTER}  ${REPLY_HINT}`;
}

/**
 * Format a message the VS Code extension relays on a human's behalf (#1494) to
 * the architect, e.g. the Approve-gate button. The distinct `[USER via VS Code]`
 * header lets the architect tell a button relay apart from a peer-architect
 * instruction or the user typing directly in the pane. Wraps in a structured
 * header/footer unless raw mode is requested.
 */
export function formatUserViaVsCodeMessage(toAgent: string, message: string, fileContent?: string, raw: boolean = false): string {
  const content = withBody(message, fileContent);

  if (raw) {
    return content;
  }

  const timestamp = new Date().toISOString();
  return `### [USER via VS Code${recipient(toAgent)} | ${timestamp}] ###
${content}
${FOOTER}`;
}

/**
 * Format what the owner sends an architect from the Attention tab: the notice of a ruling to the
 * hub (#1828), and a question to an item's architect (Spec 2209). Like the VS Code relay, the
 * distinct `[USER via Attention tab]` header marks it as the owner's word relayed by a UI,
 * not a peer-architect instruction. Wraps in a structured header/footer unless raw mode
 * is requested.
 */
export function formatUserViaAttentionTabMessage(toAgent: string, message: string, raw: boolean = false): string {
  if (raw) {
    return message;
  }

  const timestamp = new Date().toISOString();
  return `### [USER via Attention tab${recipient(toAgent)} | ${timestamp}] ###
${message}
${FOOTER}`;
}

/**
 * Format a message from a builder to the architect.
 * Wraps in a structured header/footer unless raw mode is requested.
 *
 * `builderId` is the sender's identity; the header names its role from that shape
 * (see {@link senderHeaderLabel}), so an architect → architect send reads
 * `ARCHITECT:<name> MESSAGE` rather than being mislabelled `BUILDER architect:<name>`.
 *
 * `estimate` is the builder's own figure (Spec 2458), which Tower reads from the builder's
 * worktree. Only one of the eleven validated integers (0, 10, … 100) reaches the frame, and it is
 * formatted here (` · 40%` after `MESSAGE`), never copied from the file, so no file content can
 * forge `### [...] ###` framing. Any other value, `null` or `undefined` gives the header without a
 * figure, byte for byte. The frame stays three lines either way.
 */
export function formatBuilderMessage(
  builderId: string,
  toAgent: string,
  message: string,
  fileContent?: string,
  raw: boolean = false,
  estimate?: number | null,
): string {
  const content = withBody(message, fileContent);

  if (raw) {
    return content;
  }

  const timestamp = new Date().toISOString();
  const figure = isEstimateValue(estimate) ? ` · ${estimate}%` : '';
  return `### [${senderHeaderLabel(builderId)} MESSAGE${figure}${recipient(toAgent)} | ${timestamp}] ###
${content}
${FOOTER}`;
}

// ============================================================================
// Frames for a message from the Machine Manager (Spec 2041)
// ============================================================================

/**
 * The reply line on a message from the Machine Manager: `manager` reaches it from any agent on
 * this Tower, in any workspace or none (Spec 2041, R3).
 */
export const MACHINE_MANAGER_REPLY_HINT = `(reply: afx send ${MACHINE_MANAGER_ADDRESS} "…")`;

/**
 * Format a message from the Machine Manager (Spec 2041): a header that names it, and the reply
 * line that works from the recipient's terminal. Like every frame here it stays three lines,
 * the reply on the footer line (see {@link FOOTER}). Raw mode has no frame.
 */
export function formatMachineManagerMessage(toAgent: string, message: string, raw: boolean = false): string {
  if (raw) return message;
  const timestamp = new Date().toISOString();
  return `### [MACHINE MANAGER MESSAGE${recipient(toAgent)} | ${timestamp}] ###
${message}
${FOOTER}  ${MACHINE_MANAGER_REPLY_HINT}`;
}

/**
 * Format Tower's message to the Machine Manager about what changed on the Attention page (Spec 2296). The
 * header says it is Tower's own, so it is never read as an agent's or the person's, and the footer has no
 * reply line: no one is there to answer.
 */
export function formatAttentionChangesMessage(toAgent: string, message: string): string {
  const timestamp = new Date().toISOString();
  return `### [TOWER, changes on the Attention page${recipient(toAgent)} | ${timestamp}] ###
${message}
${FOOTER}`;
}

/** A Tower notice, never an agent's instruction; no destination or reply address in the text. */
export function formatQuotaWatchMessage(message: string): string {
  return `### [TOWER, quota watch] ###\n${message}\n${FOOTER}`;
}

// ============================================================================
// Frames for a message from another workspace (Spec 1940, Decision 7, case 2)
// ============================================================================

/**
 * How the recipient of a message from another workspace can reply (Spec 1940). The footer
 * never offers an address the recipient may not use, so the choice is made by Tower, which
 * knows the rules; this type only carries the answer to the formatter.
 */
export type ReplyRoute =
  /** A command that works when pasted unchanged: `(reply: afx send <address> "…")`. */
  | { how: 'address'; address: AgentAddress }
  /** A builder that may not address the sender: it replies through its own architect. */
  | { how: 'through-architect' }
  /** The sender's workspace has no address name, so nothing can be sent back to it yet. */
  | { how: 'no-address' }
  /** Nothing to say: the plain footer. */
  | { how: 'none' };

/**
 * Who sent a message from another workspace, and how to answer it.
 *
 * `sender` is the sender's address as the recipient writes it: its `workspace` is the
 * sending workspace's address name, and is ABSENT when that workspace has no usable one
 * (an ambiguous or shadowed directory name, or one that does not fit the component rule).
 */
export interface CrossWorkspaceOrigin {
  sender: WorkspaceAgentAddress;
  reply: ReplyRoute;
}

/**
 * An address as text, for a frame. Every part is checked against the component rule here,
 * whatever the caller checked, so nothing reaches `### [...] ###` framing that could forge
 * it: a workspace's directory name is the one part of a frame that no route validates. An
 * address that fails is a caller's mistake and throws, before anything is stored.
 */
function addressForFrame(address: AgentAddress): string {
  if (address.tower !== undefined || address.owner !== undefined) {
    throw new Error('Cannot format a cross-workspace frame for an address that names a Tower.');
  }
  // The Machine Manager (Spec 2041) has neither a workspace nor a name: it is written `manager`.
  const name = address.kind === 'machine-manager' ? undefined : address.name;
  for (const part of [address.workspace, name]) {
    if (part !== undefined && !isAddressComponent(part)) {
      throw new Error('Cannot format a cross-workspace frame: a part of the address does not fit the address component rule.');
    }
  }
  return formatAddress(address);
}

function replyFooter(reply: ReplyRoute): string {
  switch (reply.how) {
    case 'address':
      return `${FOOTER}  (reply: afx send ${addressForFrame(reply.address)} "…")`;
    case 'through-architect':
      return `${FOOTER}  (reply through your architect: afx send architect "…")`;
    case 'no-address':
      return `${FOOTER}  (no reply address; the sender's workspace needs: ${WORKSPACE_NAME_COMMAND})`;
    case 'none':
      return FOOTER;
  }
}

/**
 * Format a message whose sender is an agent in ANOTHER workspace on this Tower.
 *
 * The header is today's with the sender's workspace-qualified address in place of its bare
 * id: `### [ARCHITECT codev:architect:review MESSAGE → tunnel | <time>] ###`, or
 * `BUILDER codev:builder-spir-12` for a builder. The role word comes from the address's
 * structured kind, never from the shape of a string. The verb follows today's:
 * `INSTRUCTION` from an architect to a builder, `MESSAGE` otherwise.
 *
 * When the sender's workspace has no usable address name the header shows the sender's
 * local form marked `(another workspace)`, and no directory name is printed.
 *
 * The reply hint sits on the footer line, as {@link REPLY_HINT} does, so the frame stays
 * three lines (see {@link FOOTER}). Raw mode has no frame, so no header and no footer.
 *
 * A same-workspace send never comes here; that is what keeps its frame byte-identical.
 */
export function formatCrossWorkspaceMessage(
  origin: CrossWorkspaceOrigin,
  toAgent: string,
  recipientIsArchitect: boolean,
  message: string,
  raw: boolean = false,
): string {
  if (raw) return message;

  const { sender, reply } = origin;
  const role = sender.kind === 'architect' ? 'ARCHITECT' : 'BUILDER';
  const from = sender.workspace === undefined
    ? `${addressForFrame(sender)} (another workspace)`
    : addressForFrame(sender);
  const verb = sender.kind === 'architect' && !recipientIsArchitect ? 'INSTRUCTION' : 'MESSAGE';
  const timestamp = new Date().toISOString();
  return `### [${role} ${from} ${verb}${recipient(toAgent)} | ${timestamp}] ###
${message}
${replyFooter(reply)}`;
}

// ============================================================================
// Frames for a message from another of my Towers (Spec 1967; Spec 1940, Decision 7, case 3)
// ============================================================================

/**
 * The frame's marker: the header begins `### [` and the footer is a run of `#`. A remote
 * body line that begins with it, after any spaces and tabs, could pass for the end of the
 * frame or the start of another, so {@link normalizeRemoteFrameBody} alters it.
 */
export const FRAME_MARKER = '###';

/** A line whose first character other than a space or a tab begins the frame's marker. */
const MARKER_LINE = new RegExp(`^([ \\t]*)(?=${FRAME_MARKER})`, 'gm');

/**
 * Decision 7's rules for a REMOTE body, applied by the receiving Tower before the body is
 * stored, so the stored form is what is delivered:
 *
 * 1. line endings: CR LF, a lone CR, U+2028 and U+2029 each become one line feed;
 * 2. the listed code points are removed, and no others ({@link normalizeRemoteBody});
 * 3. a line whose first character other than a space or a tab begins the frame's marker
 *    gets a backslash in front of the marker, so it no longer does.
 *
 * Local bodies never come here: a body from this Tower is delivered exactly as it was sent.
 * The body must already be valid Unicode (the payload reader refuses one that is not).
 */
export function normalizeRemoteFrameBody(body: string): string {
  return normalizeRemoteBody(body).replace(MARKER_LINE, '$1\\');
}

/**
 * Who sent a message from another of my Towers. `towerSlug` is the sending Tower's name from
 * the verified statement, the one part of the frame Codev Cloud vouches for; `sender` is the
 * sending Tower's statement of the workspace and agent, or of its Machine Manager (Issue #2105),
 * `null` when the sender has no agent identity, with `workspace` absent when the sending
 * workspace has no address name.
 */
export interface RemoteOrigin {
  towerSlug: string;
  sender: PeerWireSender | null;
}

/** How the recipient of a remote message can reply. */
export type RemoteReplyRoute =
  /** `(reply: afx send afx://<tower>/<address> "…")`: a command that works pasted unchanged. */
  | { how: 'address'; address: AgentAddress }
  /** A builder that may not address the sender: it replies through its own architect. */
  | { how: 'through-architect' }
  /** Nothing can be sent back: the sender has no agent identity, or its workspace has no address name. */
  | { how: 'no-address'; why: 'no-agent' | 'no-workspace' | 'unwritable' };

/**
 * The sender's address on its own Tower, as the recipient writes it: with the Tower in front.
 * The Machine Manager's is `afx://<tower>/manager` (Issue #2105).
 */
function remoteAddressOf(origin: RemoteOrigin): AgentAddress | null {
  const { sender } = origin;
  if (sender === null) return null;
  if (sender.kind === 'machine-manager') return { tower: origin.towerSlug, kind: 'machine-manager' };
  if (sender.workspace === undefined) return null;
  const address: AgentAddress =
    sender.kind === 'architect'
      ? { tower: origin.towerSlug, workspace: sender.workspace, kind: 'architect', ...(sender.name === undefined ? {} : { name: sender.name }) }
      : { tower: origin.towerSlug, workspace: sender.workspace, kind: 'id', name: sender.name };
  return tryFormatAddress(address).ok ? address : null;
}

/**
 * The footer's reply route for a remote message (Decision 7's table): the shortest address
 * that reaches the sender and that the recipient may send to, or how to reply instead.
 *
 * - An architect recipient may send to any agent: the sender's `afx://` address. So may the
 *   Machine Manager (Issue #2105), which gets mail only from senders it may write to (an
 *   architect or a Machine Manager); `recipientIsArchitect` is true for it.
 * - A builder recipient may name only its own spawning architect (the builder rule, which
 *   its own Tower enforces when it sends), so: another builder by its address; the `main`
 *   architect, or an unnamed one, through that workspace's front door; any other named
 *   architect, or a Machine Manager, through the builder's own architect.
 */
export function remoteReplyRoute(origin: RemoteOrigin, recipientIsArchitect: boolean): RemoteReplyRoute {
  const { sender } = origin;
  if (sender === null) return { how: 'no-address', why: 'no-agent' };
  if (sender.kind !== 'machine-manager' && sender.workspace === undefined) return { how: 'no-address', why: 'no-workspace' };
  const address = remoteAddressOf(origin);
  if (address === null) return { how: 'no-address', why: 'unwritable' };
  if (recipientIsArchitect || address.kind === 'id') return { how: 'address', address };
  if (address.kind === 'machine-manager') return { how: 'through-architect' };
  if (address.name === undefined || address.name === DEFAULT_ARCHITECT) {
    return { how: 'address', address: { tower: address.tower, workspace: address.workspace, kind: 'architect' } };
  }
  return { how: 'through-architect' };
}

/** The name `afx send <workspace>:architect` reaches first (Decision 4, rule 3). */
const DEFAULT_ARCHITECT = 'main';

/**
 * Text for a remote frame, checked here whatever the caller checked: every part must fit the
 * rule it was validated by, or the formatter throws before anything is stored.
 */
function checkedOrigin(origin: RemoteOrigin): void {
  if (!SLUG_PATTERN.test(origin.towerSlug)) {
    throw new Error('Cannot format a remote frame: the sending Tower name does not fit the slug rule.');
  }
  if (origin.sender !== null && readWireSenderAddress(origin.sender) === null) {
    throw new Error('Cannot format a remote frame: the sender address does not fit the payload rules.');
  }
}

/**
 * Who the header says the message is from: the sender's `afx://` address, or, when it has
 * none, the sending Tower with what is known of the sender, marked so that it cannot be
 * mistaken for an address (stage 1 marks a sender with no workspace name the same way).
 * `afx inbox` names a remote message's sender with this too, so the two always agree.
 */
export function remoteSenderText(origin: RemoteOrigin): string {
  const tower = `afx://${origin.towerSlug}`;
  if (origin.sender === null) return `${tower} (no agent identity)`;
  const address = remoteAddressOf(origin);
  if (address !== null) return formatAddress(address);
  // Unreachable: the Machine Manager's address names no workspace, so it can always be written.
  if (origin.sender.kind === 'machine-manager') throw new Error('remoteSenderText: a Machine Manager sender has no address');
  const { workspace: _workspace, ...agent } = origin.sender;
  const local = formatAddress(agent as AgentAddress);
  return origin.sender.workspace === undefined
    ? `${tower} ${local} (a workspace with no address name)`
    : `${tower} ${local} (an address too long to write)`;
}

function remoteReplyFooter(origin: RemoteOrigin, reply: RemoteReplyRoute): string {
  switch (reply.how) {
    case 'address': {
      if (reply.address.tower !== origin.towerSlug || reply.address.owner !== undefined) {
        throw new Error('Cannot format a remote frame: the reply address names another Tower than the sender.');
      }
      return `${FOOTER}  (reply: afx send ${formatAddress(reply.address)} "…")`;
    }
    case 'through-architect':
      return `${FOOTER}  (reply through your architect: afx send architect "…")`;
    case 'no-address':
      switch (reply.why) {
        case 'no-agent':
          return `${FOOTER}  (no reply address; the sender on ${origin.towerSlug} has no agent identity)`;
        case 'no-workspace':
          return `${FOOTER}  (no reply address; the sender's workspace on ${origin.towerSlug} needs: ${WORKSPACE_NAME_COMMAND})`;
        case 'unwritable':
          return `${FOOTER}  (no reply address; the sender's address on ${origin.towerSlug} is too long to write)`;
      }
  }
}

/**
 * Format a message from an agent on another of my Towers (Decision 7, case 3):
 *
 * ```
 * ### [REMOTE, your Tower · afx://mbp/codev:architect:main → local | <time>] ###
 * <body>
 * ###############################  (reply: afx send afx://mbp/codev:architect:main "…")
 * ```
 *
 * The header is written here, by the receiving Tower, from the verified statement (the
 * Tower) and the payload's validated sender (the workspace and agent); nothing in the body
 * can alter it. `body` must already be {@link normalizeRemoteFrameBody}'s output, which is
 * what the mailbox stores. The frame stays three lines around the body, as every frame does.
 */
export function formatRemoteMessage(origin: RemoteOrigin, toAgent: string, reply: RemoteReplyRoute, body: string): string {
  checkedOrigin(origin);
  if (normalizeRemoteFrameBody(body) !== body) {
    throw new Error('Cannot format a remote frame around a body that has not been normalised.');
  }
  const timestamp = new Date().toISOString();
  return `### [REMOTE, your Tower · ${remoteSenderText(origin)}${recipient(toAgent)} | ${timestamp}] ###
${body}
${remoteReplyFooter(origin, reply)}`;
}
