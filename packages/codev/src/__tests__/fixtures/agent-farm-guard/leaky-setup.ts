/**
 * Probe fixture for `agent-farm-guard.test.ts`: reproduces the Spec 2041 incident. Listed before
 * `vitest-setup.ts` (only when `CODEV_GUARD_PROBE_LEAK=1`), it evaluates codev-core before the
 * harness pins `CODEV_AGENT_FARM_DIR`, so the constant holds the home's directory. The probe runs
 * with a temporary home. Never part of the main suite's setup.
 */
import '@cluesmith/codev-core/constants';
