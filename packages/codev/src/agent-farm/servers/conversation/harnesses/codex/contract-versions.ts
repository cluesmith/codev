/**
 * The Codex versions Codex's format check (Spec 2410, R9.3) has passed for what the conversation view
 * relies on (R9.1), kept apart from Claude Code's. It starts empty: a version is added when the real-session
 * check (R13) passes it. A version not listed is still read (any version that passes the runtime fit check
 * works, R9.4), and the view's menu says it has not been checked against it yet.
 */
export const CODEX_CONTRACT_PASSED_VERSIONS: readonly string[] = [
  // R13, 2026-12-17: a real session on 0.177.4 (paginated records), every item of R9.1 checked from files passed.
  '0.177.4',
];

/** Whether Codex's format check has passed `version` (`hello.verified`). */
export function isCodexVersionVerified(
  version: string | undefined,
  passed: readonly string[] = CODEX_CONTRACT_PASSED_VERSIONS,
): boolean {
  return version !== undefined && passed.includes(version);
}
