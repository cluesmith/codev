/**
 * Node limits the tunnel tests must respect (#2161).
 *
 * Over an HTTP/2 session carried by a WebSocket, a large request body that keeps arriving after
 * the far end has answered early is refused with ENHANCE_YOUR_CALM on Node lines before 26.15,
 * and the session then refuses every new stream until the tunnel reconnects. Sent fast, it trips
 * at once: CI measured 22.23.5, 22.24.0, 24.21.0, 24.22.0 and 26.3.1 refusing it, with the fix in
 * place. Sent slowly but still arriving for seconds after the answer, it trips on Windows too (CI:
 * 22.23.5). 26.15.0 carries both. It is a Node limit, stated in the PR and not worked around: the
 * page's and the SDK's paste pre-check and a relay's request limit keep such bodies off the tunnel.
 *
 * Tests that send one run only where Node carries it (CI's current-Node job). A slow body whose
 * stream the tunnel client closes within a second of the answer runs everywhere.
 */
const [major, minor] = process.versions.node.split('.').map(Number);

export const NODE_CARRIES_EARLY_ANSWERS = major > 26 || (major === 26 && minor >= 15);
