/**
 * The time a test gets when its work is starting real processes: git, bash, the stub CLIs (#2076).
 *
 * Measured alone on an unloaded Mac, such a test takes 0.3 to 2.3 s, nearly all of it in the
 * processes it starts (the slowest, a workspace with a submodule, starts 55 git processes). On a
 * loaded machine (several builders running suites at once, load average 16 to 24 on 18 cores)
 * each start is many times slower, and these tests ran past vitest's 5 s default without
 * hanging; each one passes when run alone. 30 s is what the default config already gives every
 * test on native Windows for the same reason (process creation is slow there). It is not a
 * retry: a test that hangs still fails, at 30 s.
 */
export const SPAWNING_TEST_TIMEOUT_MS = 30_000;
