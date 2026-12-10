/**
 * Node limits the tunnel tests must respect (#2161).
 *
 * Over an HTTP/2 session carried by a WebSocket, a large request body arriving fast that the far
 * end answers early is refused with ENHANCE_YOUR_CALM on Node lines before 26.15, and the session
 * then refuses every new stream until the tunnel reconnects. Measured in CI, with the fix in
 * place: 22.23.5, 22.24.0, 24.21.0, 24.22.0 and 26.3.1 refuse it; 26.15.0 carries it. It is a Node
 * limit, stated in the PR and not worked around: the page's and the SDK's paste pre-check and a
 * relay's request limit keep such bodies off the tunnel. Tests that send one run only where Node
 * carries it (CI's current-Node job); the same cases sent slowly run everywhere.
 */
const [major, minor] = process.versions.node.split('.').map(Number);

export const NODE_CARRIES_FAST_EARLY_ANSWERS = major > 26 || (major === 26 && minor >= 15);
