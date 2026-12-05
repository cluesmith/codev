/**
 * A time limit on a read (Spec 1448): the read's own answer, or a rejection naming the limit.
 * A leaf module, so both process providers and their callers can use it without a cycle.
 */

/** `15s`, or `1500ms` for a limit that is not whole seconds. */
export function formatLimit(ms: number): string {
  return ms % 1000 === 0 ? `${ms / 1000}s` : `${ms}ms`;
}

/** The message a read that ran out of time rejects with. */
export function timedOutMessage(ms: number): string {
  return `timed out after ${formatLimit(ms)}`;
}

/**
 * `read`, or a rejection with `timed out after <limit>` once `ms` passes first. The read is not
 * cancelled (a child process it started is killed by its own limit); a late answer is dropped.
 */
export function withTimeLimit<T>(read: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(timedOutMessage(ms))), ms);
    timer.unref?.();
  });
  return Promise.race([read, deadline]).finally(() => clearTimeout(timer));
}
