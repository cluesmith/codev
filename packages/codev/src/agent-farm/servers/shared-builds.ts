/**
 * Builds shared across callers (Issue #2036), for reads that several windows make within
 * milliseconds of each other (each one refetches on the same broadcast). A build is shared by every
 * call for the same key while it is in flight **and for `SHARED_BUILD_REUSE_MS` after it settles**:
 * a build whose work is synchronous settles before the next request is read off its socket, so the
 * in-flight half alone never engages.
 *
 * Freshness: a shared build is at most `SHARED_BUILD_REUSE_MS` old once settled; an in-flight one is
 * joined for at most `SHARED_BUILD_INFLIGHT_LIMIT_MS`, so a hung build cannot capture later requests
 * indefinitely; a rejected build is never shared; and `drop()` forgets them all, which Tower calls on
 * every broadcast (each one makes clients refetch), so the refetch a broadcast triggers always sees
 * state from after the change.
 *
 * Used by the workspace overview (`OverviewCache.getOverview`) and the machine's agents read (Spec 2045).
 */

/**
 * How long a settled build keeps serving requests for the same key (Issue #2036). Long enough to
 * cover every window's refetch after one broadcast, which arrive within a few milliseconds of each
 * other; short enough that anything Tower does not broadcast (an edit to a builder's status.yaml
 * outside porch) shows on the next request after it.
 */
export const SHARED_BUILD_REUSE_MS = 1_000;

/**
 * How long an in-flight build is shared before later requests stop joining it (Issue #2036). A
 * build that never settles (a hung forge call) would otherwise be joined by every request for its
 * key until the next broadcast; past this, a request starts its own build, as before sharing.
 */
export const SHARED_BUILD_INFLIGHT_LIMIT_MS = 10 * SHARED_BUILD_REUSE_MS;

/** A build shared across callers: in flight while `settledAt` is null. */
interface SharedBuild<T> {
  build: Promise<T>;
  startedAt: number;
  settledAt: number | null;
}

export class SharedBuilds<T> {
  private readonly builds = new Map<string, SharedBuild<T>>();

  /** `now` is the clock, injectable for tests. */
  constructor(private readonly now: () => number = () => Date.now()) {}

  /** The shared build for `key`, or a new one from `build` when none can be shared. */
  get(key: string, build: () => Promise<T>): Promise<T> {
    this.prune();
    const shared = this.builds.get(key);
    if (shared !== undefined) return shared.build;
    const promise = build();
    const entry: SharedBuild<T> = { build: promise, startedAt: this.now(), settledAt: null };
    this.builds.set(key, entry);
    promise.then(
      () => { if (this.builds.get(key) === entry) entry.settledAt = this.now(); },
      () => { if (this.builds.get(key) === entry) this.builds.delete(key); },
    );
    return promise;
  }

  /** How many builds are held now (each in flight or inside its reuse window). */
  get size(): number {
    return this.builds.size;
  }

  /** Forget every shared build, so the next request builds afresh. */
  drop(): void {
    this.builds.clear();
  }

  /**
   * Drop settled builds past the reuse window, and in-flight builds past
   * `SHARED_BUILD_INFLIGHT_LIMIT_MS`. Run on every request, so the map only ever holds builds
   * started or settled recently: it is bounded by the distinct keys requested lately, not by
   * Tower's lifetime.
   */
  private prune(): void {
    const now = this.now();
    for (const [key, entry] of this.builds) {
      const expiredSettled = entry.settledAt !== null && now - entry.settledAt >= SHARED_BUILD_REUSE_MS;
      const stuckInFlight = entry.settledAt === null && now - entry.startedAt >= SHARED_BUILD_INFLIGHT_LIMIT_MS;
      if (expiredSettled || stuckInFlight) this.builds.delete(key);
    }
  }
}
