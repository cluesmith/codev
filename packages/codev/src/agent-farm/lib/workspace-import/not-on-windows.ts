/**
 * Spec 2104 E2: moving a workspace does not run on Windows yet. One wording for every refusal:
 * `afx workspace export`, `import` and `cutover`, and Tower's import and cutover routes.
 */

const WINDOWS_REASON = 'a workspace moves by absolute path, and Windows paths, links and conversation folders are not handled yet.';

/** `<what> is not supported on Windows: <why>`. */
export function notSupportedOnWindows(what: string): string {
  return `${what} is not supported on Windows: ${WINDOWS_REASON}`;
}
