/**
 * The receiving Tower's deadline (contract section 5: R answers within 5 seconds of receiving the
 * body). Shared by the receiver's delivery attempt and the reads (Spec 2125), so it sits in a module
 * both can import: the receiver already imports query answering, which imports nothing back.
 */

/** What became of work given a deadline: its value, or the deadline came first and the work runs on. */
export type Settled<T> = { settled: true; value: T } | { settled: false };

/**
 * Whether `work` settles within `ms`, and its value if it does. At the deadline the answer is
 * `settled: false`, and `work` is left running.
 *
 * `work` must not reject: one that rejected after the deadline would be nobody's rejection. A
 * caller turns a failure into a value first, and decides what a late one means.
 */
export async function settlesWithin<T>(work: Promise<T>, ms: number): Promise<Settled<T>> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<{ settled: false }>((resolve) => {
    timer = setTimeout(() => resolve({ settled: false }), ms);
  });
  try {
    return await Promise.race([work.then((value) => ({ settled: true as const, value })), deadline]);
  } finally {
    clearTimeout(timer);
  }
}
