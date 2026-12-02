import { resolveWorkspaceIdentity } from '@cluesmith/codev-sdk/node/workspace-path';
import { parseSseEnvelope } from './sse-envelope.js';

/** The workspace path an SSE event's envelope names, or null when it names none or does not parse. */
export function eventWorkspace(data: string | undefined): string | null {
  if (typeof data !== 'string') { return null; }
  const workspace = parseSseEnvelope(data)?.workspace;
  if (typeof workspace !== 'string' || workspace === '') { return null; }
  return workspace;
}

/** Envelope spellings remembered before the memo is cleared; Tower spells a workspace one way. */
const MAX_REMEMBERED_SPELLINGS = 64;

/**
 * Decides whether a Tower SSE event belongs to another workspace than this window's (Issue
 * #2036). Tower broadcasts every event to every window, and an `overview-changed` for another
 * workspace makes this window refetch for nothing.
 *
 * Fails open by construction: an event is "for another workspace" only when its envelope names
 * a workspace, this window knows its own, both resolve without error, and the two identities
 * differ. Anything else (an unparseable or unscoped envelope, a window with no workspace, a path
 * that does not exist where the extension host runs) counts as this window's own, so a wrong or
 * unresolvable path can cost a refetch but can never hide the window's own events.
 *
 * No filesystem call per event: the window's identity is resolved once and again only when its
 * path string changes, and envelope identities are remembered by their raw string.
 */
export class WorkspaceScope {
  private ownPath: string | null = null;
  private ownIdentity: string | null = null;
  private readonly identities = new Map<string, string | null>();

  constructor(
    private readonly getOwnPath: () => string | null,
    private readonly resolve: (path: string) => string | null = resolveWorkspaceIdentity,
  ) {}

  /** True only when the event provably belongs to a different workspace. */
  isForOtherWorkspace(data: string | undefined): boolean {
    const named = eventWorkspace(data);
    if (named === null) { return false; }
    const own = this.currentOwnIdentity();
    if (own === null) { return false; }
    const theirs = this.identityOf(named);
    if (theirs === null) { return false; }
    return theirs !== own;
  }

  private currentOwnIdentity(): string | null {
    const path = this.getOwnPath();
    if (path === null || path === '') { return null; }
    if (path !== this.ownPath) {
      this.ownPath = path;
      this.ownIdentity = this.resolve(path);
    }
    return this.ownIdentity;
  }

  private identityOf(path: string): string | null {
    if (this.identities.has(path)) { return this.identities.get(path) ?? null; }
    if (this.identities.size >= MAX_REMEMBERED_SPELLINGS) { this.identities.clear(); }
    const identity = this.resolve(path);
    this.identities.set(path, identity);
    return identity;
  }
}
