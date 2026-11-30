/**
 * The paths under `/__tower/` (Spec 1967, Wire Contract sections 9 and 10): the one
 * implementation of both readings, for both halves of Tower-to-Tower messaging.
 *
 * Paths under `/__tower/` belong to the Tower's tunnel client: the peer relay delivers to
 * `POST /__tower/peer`, and only the relay may send there. Nothing a browser asks for
 * through Codev Cloud's `/t/` proxy may arrive at a Tower under that prefix.
 *
 * - `judgeTowerPath` is the cloud's side (section 9): what a `/t/` proxy does with the
 *   string it is about to send. Codev Cloud calls it from this package; it keeps no copy.
 * - `isUnderPeerEntryPath` is the Tower's side (section 10): whether a request that did
 *   arrive is answered by the peer entry point and kept from the local listener.
 *
 * The Tower's reading is deliberately wider than section 9's rule: it parses the
 * once-decoded path as a URL, so it also takes spellings the rule lets through
 * (`%252e%252e`, an encoded tab). Those reach the entry point, are answered `not-verified`,
 * and are never proxied to the local listener. What must never happen is the reverse: a
 * path the rule puts at or under `/__tower/peer` that the Tower would pass to its listener.
 * `fixtures/peer-path-cases.json` is the table both functions are tested against.
 *
 * Pure and environment-agnostic: no imports, and only `URL` and `decodeURIComponent` from
 * the platform.
 */

/** The one path the relay forwards peer traffic to, down a Tower's tunnel. Exactly this; no query. */
export const PEER_ENTRY_PATH = '/__tower/peer';
/** The tunnel client's own metadata route: the other path under `/__tower/`, answered by the tunnel client and never by the local listener. */
export const TOWER_METADATA_PATH = '/__tower/metadata';

// ---------------------------------------------------------------------------
// The cloud's side: the `/t/` barrier (contract section 9)
// ---------------------------------------------------------------------------

/** What a `/t/` proxy does with a path: send it on, answer 404, or answer 400. */
export type TowerPathVerdict = 'allow' | 'refuse' | 'bad-escape';

const TOWER_INTERNAL_PREFIX = /^\/__tower\//i;

const PERCENT_ESCAPE = /%([0-9a-fA-F]{2})?/g;

/**
 * Percent-decode once, byte by byte. The comparison that follows is over ASCII only, so a
 * decoded byte is kept as one character and no escape is refused for not being UTF-8.
 * Returns null when a `%` is not followed by two hex digits.
 */
function percentDecodeOnce(path: string): string | null {
  let invalid = false;
  const decoded = path.replace(PERCENT_ESCAPE, (_match, hex: string | undefined) => {
    if (hex === undefined) {
      invalid = true;
      return '';
    }
    return String.fromCharCode(parseInt(hex, 16));
  });
  return invalid ? null : decoded;
}

/**
 * Remove dot segments (RFC 3986 §5.2.4) and collapse doubled slashes. A path that ended in
 * a slash, or in a dot segment, still ends in a slash.
 *
 * A backslash is read as a slash, as the URL parser a receiver is likely to use reads it.
 * This runs on the decoded string, so it covers a backslash written as one and a backslash
 * that came out of the decoding (`%5c`) alike.
 */
function removeDotSegments(path: string): string {
  const kept: string[] = [];
  let endsInSlash = false;
  for (const segment of path.replaceAll('\\', '/').split('/')) {
    if (segment === '' || segment === '.') {
      endsInSlash = true;
    } else if (segment === '..') {
      kept.pop();
      endsInSlash = true;
    } else {
      kept.push(segment);
      endsInSlash = false;
    }
  }
  return '/' + kept.join('/') + (endsInSlash && kept.length > 0 ? '/' : '');
}

/**
 * Judge the string a `/t/` proxy is about to send as `:path`.
 *
 * CALL IT ON THE REWRITTEN PATH: the exact string about to be sent to the Tower as `:path`,
 * after the proxy's own prefix (`/t/<tower>`) has been stripped. Called on the URL the
 * browser used, it lets `/t/<tower>/__tower/peer` through, because that string does not
 * start with the prefix; the barrier is then not there at all. Two proxies build the sent
 * string differently, and judging that string itself is what gives one rule for both.
 *
 * The query is dropped, the rest is percent-decoded once, a backslash is read as a slash,
 * dot segments are removed and doubled slashes collapsed. If the result starts with
 * `/__tower/` in any letter case the answer is `refuse` (the proxy answers 404). A `%` that
 * is not an escape is `bad-escape` (400). Everything else is `allow`.
 *
 * Decoding happens once, on the string as it stands: whatever decoding happened on the way
 * to it is not counted. A path that would need two decodings to become the prefix is
 * therefore allowed, and the Tower receives a string that one decoding does not turn into
 * the prefix.
 */
export function judgeTowerPath(sentPath: string): TowerPathVerdict {
  const queryAt = sentPath.indexOf('?');
  const pathOnly = queryAt === -1 ? sentPath : sentPath.slice(0, queryAt);

  const decoded = percentDecodeOnce(pathOnly);
  if (decoded === null) return 'bad-escape';

  return TOWER_INTERNAL_PREFIX.test(removeDotSegments(decoded)) ? 'refuse' : 'allow';
}

// ---------------------------------------------------------------------------
// The Tower's side: the peer entry point (contract section 10)
// ---------------------------------------------------------------------------

/**
 * Is this `:path` at or under the peer entry point? Such a request is answered by the
 * entry point and never proxied to Tower's local listener (contract section 10). The test
 * is deliberately generous, so that no spelling of the path reaches the listener: the path
 * as sent and once percent-decoded, with backslashes read as slashes, runs of slashes
 * collapsed and dot segments removed, compared without regard to case; anything that
 * starts with the entry path counts (a query, a further segment, `/__tower/peers`).
 */
export function isUnderPeerEntryPath(path: string): boolean {
  const spellings = [path];
  try {
    spellings.push(decodeURIComponent(path));
  } catch {
    // An invalid escape: the path as sent is still checked.
  }
  return spellings.some((spelling) => {
    const collapsed = spelling.replace(/\\/g, '/').replace(/\/{2,}/g, '/');
    let pathname: string;
    try {
      pathname = new URL(collapsed, 'http://tower.invalid').pathname;
    } catch {
      pathname = collapsed;
    }
    return pathname.toLowerCase().startsWith(PEER_ENTRY_PATH);
  });
}
