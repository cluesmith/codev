/**
 * Whether porch's real git and forge IO runs (Spec 1229).
 *
 * Off under vitest, so suites that exercise state transitions never spawn `git push` or a forge
 * command, unless a test opts in with `CODEV_PORCH_TEST_REAL_IO=1`. Tests that make claims about
 * git or forge effects opt in, against temporary bare remotes and local forge scripts.
 */
export function porchRealIoEnabled(): boolean {
  return !process.env.VITEST || process.env.CODEV_PORCH_TEST_REAL_IO === '1';
}
