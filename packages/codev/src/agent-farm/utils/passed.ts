/** Whether `ms` have passed since `since`, all in epoch ms. A clock set back never makes a wait longer. */
export function passed(since: number, ms: number, now: number): boolean {
  return now < since || now - since >= ms;
}
