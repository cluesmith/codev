/**
 * Rendering the mailbox hold verdict — `reason` plus its gate `detail` (Issue #1482).
 *
 * The render gate has always known the difference between a composer that is legitimately
 * OCCUPIED (`user-text` — a human is at the line; the hold is correct and clears when they
 * finish) and a composer it CANNOT VERIFY (`no-region-end` / `no-composer-marker` — a drifted
 * profile, a torn frame, or a mirror rendered at dims the real TUI never adopted; the hold is
 * a defect and never clears on its own). Issue #1473 added a fourth, `recent-input` — the
 * rendered composer classified EMPTY, but the terminal took input within the settle window, so
 * the real composer may already have changed under the gate; like `user-text` it clears on its
 * own. Issue #1664 added a fifth on the same self-clearing side, `composer-redraw` — the
 * composer classified EMPTY but its rendered region moved within the settle window, so it is
 * still being painted; the recipient producing output ELSEWHERE on its screen is no longer a
 * hold at all. Until #1482 that distinction
 * died in memory, and
 * every operator surface printed a bare `busy` for both — which is exactly why the dimension
 * divergence this issue is named for stayed latent.
 *
 * One formatter, shared by the CLI (`afx inbox`, `afx send`) and the server logs, so those
 * surfaces can never drift into describing the same row two different ways. Deliberately
 * typed on `string | null` rather than the DB unions: the CLI reads these values back out of
 * JSON, where they are plain strings, and a formatter is not the right place to re-assert a
 * constraint the database and `MailboxGateDetail` already carry.
 */

/**
 * The reason a row held for a human's release reports (Spec 1967): remote mail that a
 * hold-for-release grant admitted, or whose grant or switch no longer allowed delivery. Not a
 * gate verdict, and never paired with a detail.
 */
export const HELD_FOR_RELEASE = 'held-for-release';

/**
 * The harness first-run screens the render gate names (Spec 2104 F1, #2047), Claude Code's only:
 * its folder-trust question, its onboarding (theme) screen, its bypass-permissions warning and its
 * sign-in screen. Recognized in `servers/first-run-screens.ts`; worded here, once, for every
 * surface: the CLI, the server's state and notices, and the page.
 */
export const FIRST_RUN_SCREENS = ['folder-trust', 'onboarding', 'bypass-permissions-warning', 'sign-in'] as const;
export type FirstRunScreen = (typeof FIRST_RUN_SCREENS)[number];

/** The gate detail a hold on each screen records (`mailbox.detail`): the screen behind `first-run:`, and `sign-in` as itself. */
const FIRST_RUN_GATE_DETAILS = {
  'folder-trust': 'first-run:folder-trust',
  onboarding: 'first-run:onboarding',
  'bypass-permissions-warning': 'first-run:bypass-permissions-warning',
  'sign-in': 'sign-in',
} as const satisfies Record<FirstRunScreen, string>;
export type FirstRunGateDetail = (typeof FIRST_RUN_GATE_DETAILS)[FirstRunScreen];

/** What the harness asks on each screen the person answers, as the words after `waiting for your answer in its terminal:`. */
const FIRST_RUN_QUESTIONS: Record<Exclude<FirstRunScreen, 'sign-in'>, string> = {
  'folder-trust': 'Claude Code asks whether to trust this folder',
  onboarding: "Claude Code's first-run setup asks you to choose its theme",
  'bypass-permissions-warning': 'Claude Code asks you to accept its bypass-permissions warning',
};

/** Whether `value` names one of {@link FIRST_RUN_SCREENS} (a value read back from JSON is a plain string). */
export function isFirstRunScreen(value: unknown): value is FirstRunScreen {
  return typeof value === 'string' && (FIRST_RUN_SCREENS as readonly string[]).includes(value);
}

/** The gate detail a hold on `screen` records. */
export function firstRunGateDetail(screen: FirstRunScreen): FirstRunGateDetail {
  return FIRST_RUN_GATE_DETAILS[screen];
}

/** The screen a gate detail names, or null for every other detail (and none). */
export function firstRunScreenOfDetail(detail: string | null | undefined): FirstRunScreen | null {
  for (const screen of FIRST_RUN_SCREENS) {
    if (FIRST_RUN_GATE_DETAILS[screen] === detail) return screen;
  }
  return null;
}

/**
 * The words for an agent at `screen`: `waiting for your answer in its terminal: <what the harness
 * asks>`, and `waiting for you to sign in` for the sign-in screen (Spec 2104 F1).
 */
export function firstRunScreenWords(screen: FirstRunScreen): string {
  if (screen === 'sign-in') return 'waiting for you to sign in';
  return `waiting for your answer in its terminal: ${FIRST_RUN_QUESTIONS[screen]}`;
}

/** The words for a gate detail that names a first-run screen, else null. */
export function firstRunWords(detail: string | null | undefined): string | null {
  const screen = firstRunScreenOfDetail(detail);
  return screen === null ? null : firstRunScreenWords(screen);
}

/**
 * `reason:detail` when a gate detail is present, else the bare reason.
 *
 * `busy:user-text`, `busy:recent-input`, `busy:composer-redraw`, `busy:no-region-end`,
 * `busy:no-composer-marker`,
 * `no-live-pty`, and {@link HELD_FOR_RELEASE} by its own name (Spec 1967). `fallback` (default
 * `'held'`) covers a row with no reason recorded yet; a row held for release always reports
 * its reason, so it never falls back to a bare `held`.
 *
 * A detail that names a harness first-run screen (Spec 2104 F1) renders as its words instead:
 * `waiting for your answer in its terminal: …` or `waiting for you to sign in`.
 */
export function formatVerdict(
  reason: string | null | undefined,
  detail: string | null | undefined,
  fallback = 'held',
): string {
  const words = firstRunWords(detail);
  if (words !== null) return words;
  const base = reason ?? fallback;
  return detail ? `${base}:${detail}` : base;
}

/**
 * Is this verdict one the classifier could not resolve (Issue #1482)?
 *
 * True for the defect class — `no-profile` (the app is unrecognized) and the two
 * can't-verify details — and false for `user-text` (a human at the line), `recent-input`
 * (Issue #1473 — the terminal took input a moment ago; it settles by itself), `composer-redraw`
 * (Issue #1664 — the composer is mid-repaint; it settles by itself too) and
 * `no-live-pty` (no session at all). This is the "will it clear on its own?" question, and
 * the answer decides which remedy an operator should reach for.
 *
 * The delivery module's `isClassifierStuck` DELEGATES to this — it is a thin wrapper typed on
 * the DB/gate unions, kept because it reads naturally beside the escalation policy it serves.
 * This is the single definition of "will this hold clear on its own?", and it must stay that
 * way: an escalation policy and an operator-facing remedy that disagree about the same row is
 * the failure mode the sharing exists to prevent.
 */
export function isUnverifiableVerdict(
  reason: string | null | undefined,
  detail: string | null | undefined,
): boolean {
  // `held-for-release` (Spec 1967) is false here: it is a human's hold, not a verdict the
  // classifier failed to reach. It does not clear by itself either; its remedy is
  // `afx inbox release`, not a profile fix. A first-run screen (Spec 2104 F1) is false too: the
  // gate positively identified it, and it clears once the person answers it.
  return reason === 'no-profile' || isUnverifiedScreen(detail);
}

/**
 * Is this gate detail one where the app was recognized but its screen showed no bounded
 * composer (`no-region-end` / `no-composer-marker`)? The part of {@link isUnverifiableVerdict}
 * that a redraw of the screen can change, as opposed to `no-profile`, which no redraw changes.
 *
 * Issue #2164: after a Tower restart the screen copy the gate reads is rebuilt from the session
 * process's replay, and an idle full-screen app whose current frame is older than that replay
 * leaves the copy with no composer. Tower asks such an app to redraw once (a resize wiggle);
 * when that does not bring the composer back, {@link REDRAW_REMEDY} is what a person does.
 */
export function isUnverifiedScreen(detail: string | null | undefined): boolean {
  return detail === 'no-region-end' || detail === 'no-composer-marker';
}

/**
 * The remedy for a hold on a screen the gate could not verify (Issue #2164), worded once for
 * `afx send` and `afx inbox`. Opening the terminal attaches a viewer, which resizes the
 * terminal, which makes the app redraw its whole screen; the gate then reads the redrawn
 * screen, and the message delivers if a clean prompt is showing.
 */
export const REDRAW_REMEDY = "open the agent's terminal once (in the Tower dashboard or VS Code) so it redraws its screen";

/**
 * What a `no-live-pty` hold waits for (Issue #2182), worded once for `afx send` and `afx inbox`.
 * The recipient has no running session: the message is kept, not stuck, nothing at a terminal
 * delivers it, and it goes once the agent runs again.
 */
export const NO_LIVE_PTY_WAIT = 'until that agent is running again; a stopped builder resumes with afx spawn <issue> --resume';
