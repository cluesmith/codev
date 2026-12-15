/**
 * The Claude Code versions the release contract check (Spec 2136, R11.3) has passed for what the
 * conversation view relies on. A version not listed is still shown (R11.5: any version that passes
 * the runtime fit check works), and the view's menu says it has not been checked yet.
 *
 * `pnpm claude-contract-check` (packages/codev/scripts/claude-contract-check.mts) adds a version here when
 * every item passes; the release protocol runs it before each Codev release (R11.4).
 */
export const CLAUDE_CONTRACT_PASSED_VERSIONS: readonly string[] = ['2.1.341', '2.1.346', '2.1.347'];

/** Whether the release contract check has passed for `version` (`hello.verified`). */
export function isClaudeVersionVerified(
  version: string | undefined,
  passed: readonly string[] = CLAUDE_CONTRACT_PASSED_VERSIONS,
): boolean {
  return version !== undefined && passed.includes(version);
}
