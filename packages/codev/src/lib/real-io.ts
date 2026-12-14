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

/**
 * Whether `porch gate` opens the gate's artifact with a real `afx open` (#2271).
 *
 * Off under vitest, like the IO above: the spawned afx resolves the workspace from its working
 * directory and calls whatever Tower answers on the machine running the suite. A test whose mocked
 * config left `porch.autoOpenArtifacts` unset spawned it for real. A test of the auto-open itself
 * opts in with `CODEV_PORCH_TEST_AUTO_OPEN=1` and mocks the spawn.
 */
export function porchAutoOpenEnabled(): boolean {
  return !process.env.VITEST || process.env.CODEV_PORCH_TEST_AUTO_OPEN === '1';
}
