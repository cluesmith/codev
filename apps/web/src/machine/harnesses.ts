/**
 * Spec 2093 (R7, R7e, R7f): the Overview's Harnesses block. Pure: no React, no DOM.
 *
 * One row per harness Tower checks (Claude, Codex, Gemini, OpenCode); a harness not installed is
 * left out. Each row: its sign-in and plan (from `GET /api/machine`'s harness checks, shown whatever the
 * quota says), the account its quota belongs to, and its quota windows from the usage read, each a
 * bar with the share used and when it resets, and the reading's time ("as of 14:20"). No harness's
 * 5-hour window is shown (#2364, #2374): the weekly ones are. A window whose reset has passed since
 * the reading says "reset since; no newer reading". Other accounts are muted, each with its age. Under
 * the rows, one note: Claude and Gemini quota come from endpoints their makers do not document.
 *
 * The reading's "now" is the usage read's own time (Tower's clock), as the Machine charts' axis is.
 */

import type { MachineHarness, MachineHarnessName, MachineHarnessQuota, MachineQuotaAccount, MachineQuotaWindow, MachineUsageReport } from '@cluesmith/codev-types';
import type { OverviewNote } from './overview.js';
import { ABSENT_READ_REASON, readProblem, readProblemText } from './machineReads.js';
import type { ReadSnapshot } from './machineReads.js';

/** A window at or above this share used is shown in the warning colour. */
export const QUOTA_WARNING_PERCENT = 90;

export const HARNESSES_FOOTNOTE = 'Claude and Gemini quota come from endpoints their makers do not document.';

const HARNESS_ORDER: readonly MachineHarnessName[] = ['claude', 'codex', 'gemini', 'opencode'];

const HARNESS_TITLES: Record<MachineHarnessName, string> = {
  claude: 'Claude',
  codex: 'Codex',
  gemini: 'Gemini',
  opencode: 'OpenCode',
};

export type HarnessTone = 'normal' | 'warning' | 'unknown';

export interface QuotaWindowView {
  key: string;
  label: string;
  /** "31%", or "no window open". */
  used: string;
  /** The bar's fill, 0 to 1; null when no window is open. */
  fraction: number | null;
  /** "resets 16:10", "resets Tue 09:00", "reset since; no newer reading"; null when no time is known. */
  reset: string | null;
  tone: 'normal' | 'warning';
}

export interface QuotaGroupView {
  key: string;
  /** Gemini's model group ("Gemini Models"); null for Claude and Codex. */
  name: string | null;
  windows: QuotaWindowView[];
}

export interface OtherAccountView {
  key: string;
  /** Claude: "other account seen today: second@example.com · Pro · weekly 74%"; Codex: "another account · …2222 · Plus · weekly 80%". */
  text: string;
  /** "as of 09:05". */
  asOf: string;
}

export interface HarnessRowView {
  key: MachineHarnessName;
  title: string;
  /** "signed in", "signed out", "sign-in not known", "not checked". */
  signIn: string;
  signInTone: HarnessTone;
  /** Shown beside the sign-in, muted (Gemini's verdict and its age); null for none. */
  signInNote: string | null;
  /** The sign-in check's reason, for a tooltip; null when there is none. */
  signInDetail: string | null;
  /** "Ultra", "Pro"; null when not known. */
  plan: string | null;
  /** The quota's account (an email); null when there is none to show. */
  account: string | null;
  /** "as of 14:20": the current account's reading; null before one. */
  asOf: string | null;
  /** What the quota says instead of, or beside, its windows ("reading…", why it is off); null when nothing. */
  quotaNote: string | null;
  quotaTone: HarnessTone;
  groups: QuotaGroupView[];
  others: OtherAccountView[];
}

export interface HarnessesView {
  rows: HarnessRowView[];
  /** What the block says about its reads, if anything. */
  note: OverviewNote | null;
  /** The note under the rows; null when there are no rows. */
  footnote: string | null;
}

export interface HarnessesInput {
  /** `GET /api/machine`'s harnesses; null before its first reading. */
  harnesses: readonly MachineHarness[] | null;
  /** Why `GET /api/machine` could not be read; null when it was (or has not answered). */
  harnessesError: string | null;
  usage: ReadSnapshot<MachineUsageReport>;
}

export interface HarnessesFormat {
  /** "14:20", on the viewer's clock. */
  time(epochMs: number): string;
  /** "Tue", on the viewer's clock. */
  day(epochMs: number): string;
}

const DAY_MS = 24 * 60 * 60 * 1000;

function capitalised(word: string): string {
  return word === '' ? word : word[0].toUpperCase() + word.slice(1);
}

/**
 * A plan as shown. Claude's arrives named by Tower (`Ultra`, `Max`), or as the login reported it when
 * Tower does not know it, so it is shown unchanged (#2270): capitalising a raw `max` would name it
 * Max when it may be Ultra. The others' are the harness's own words, capitalised.
 */
function planText(harness: MachineHarnessName, plan: string): string {
  return harness === 'claude' ? plan : capitalised(plan);
}

function percentText(value: number): string {
  return `${Math.round(value)}%`;
}

/** When a window resets, as the page words it: the time today or tomorrow, else the day and time. */
function resetText(resetsAt: string | null, asOf: number, now: number, format: HarnessesFormat): string | null {
  if (resetsAt === null) return null;
  const at = Date.parse(resetsAt);
  if (Number.isNaN(at)) return null;
  if (at <= now && at > asOf) return 'reset since; no newer reading';
  if (at <= now) return null;
  return at - now < DAY_MS ? `resets ${format.time(at)}` : `resets ${format.day(at)} ${format.time(at)}`;
}

function windowView(window: MachineQuotaWindow, index: number, asOf: number, now: number, format: HarnessesFormat): QuotaWindowView {
  if (window.usedPercent === null) {
    return { key: `${index}-${window.label}`, label: window.label, used: 'no window open', fraction: null, reset: null, tone: 'normal' };
  }
  const used = window.usedPercent;
  return {
    key: `${index}-${window.label}`,
    label: window.label,
    used: percentText(used),
    fraction: Math.min(1, Math.max(0, used / 100)),
    reset: resetText(window.resetsAt, asOf, now, format),
    tone: used >= QUOTA_WARNING_PERCENT ? 'warning' : 'normal',
  };
}

/**
 * A 5-hour window, as the usage read labels it for every harness: Claude's `five_hour`
 * (`claude-usage.ts`), Codex's 300-minute window (`codexWindowLabel`) and agy's `5h` bucket
 * (`agy-quota.ts`). OpenCode has no quota of its own.
 */
const FIVE_HOUR = '5-hour';

/**
 * An account's windows as the block shows them, the bars and another account's line alike: without
 * a 5-hour window, whichever harness it is (#2364, #2374), and without a group that leaves empty, so
 * a reading of only that window shows the row's sign-in, plan and time with no bar. The usage read
 * still reports the window; only the page leaves it out.
 */
function shownGroups(account: MachineQuotaAccount): MachineQuotaAccount['groups'] {
  return account.groups
    .map((group) => ({ ...group, windows: group.windows.filter((w) => w.label !== FIVE_HOUR) }))
    .filter((group) => group.windows.length > 0);
}

function groupViews(account: MachineQuotaAccount, now: number, format: HarnessesFormat): QuotaGroupView[] {
  const asOf = Date.parse(account.asOf);
  return shownGroups(account).map((group, g) => ({
    key: `${g}-${group.name ?? ''}`,
    name: group.name,
    windows: group.windows.map((w, i) => windowView(w, i, asOf, now, format)),
  }));
}

/**
 * An account other than the current sign-in, as R7a words it: Claude's are the accounts Tower saw
 * signed in since it started ("other account seen today: second@example.com · …"), Codex's the ones
 * that made a call in the window, named by the last four of their id ("another account · …2222 · …").
 */
function otherAccountText(harness: MachineHarnessName, account: MachineQuotaAccount): string {
  const lead = harness === 'codex'
    ? `another account${account.label === null ? '' : ` · ${account.label}`}`
    : `other account seen today: ${account.label ?? 'another account'}`;
  const windows = shownGroups(account).flatMap((g) => g.windows)
    .filter((w) => w.usedPercent !== null)
    .map((w) => `${w.label} ${percentText(w.usedPercent!)}`);
  const plan = account.plan === null ? '' : ` · ${planText(harness, account.plan)}`;
  return `${lead}${plan}${windows.length > 0 ? ` · ${windows.join(' · ')}` : ''}`;
}

function signInView(h: MachineHarness): Pick<HarnessRowView, 'signIn' | 'signInTone' | 'signInNote' | 'signInDetail'> {
  if (h.installed === null) return { signIn: 'not checked', signInTone: 'unknown', signInNote: null, signInDetail: h.reason };
  if (h.signedIn === true) {
    return { signIn: 'signed in', signInTone: 'normal', signInNote: h.name === 'gemini' ? h.reason : null, signInDetail: h.reason };
  }
  if (h.signedIn === false) {
    return { signIn: 'signed out', signInTone: 'warning', signInNote: h.name === 'gemini' ? h.reason : null, signInDetail: h.reason };
  }
  if (h.name === 'opencode') return { signIn: 'sign-in not checked: multi-provider', signInTone: 'unknown', signInNote: null, signInDetail: h.reason };
  // Gemini's reason is R7d's whole sentence ("sign-in not known: a Gemini consultation or `codev
  // doctor` records it"), so it is the sign-in's words, not a note beside them.
  if (h.name === 'gemini' && h.reason !== null) return { signIn: h.reason, signInTone: 'unknown', signInNote: null, signInDetail: null };
  return { signIn: 'sign-in not known', signInTone: 'unknown', signInNote: null, signInDetail: h.reason };
}

/** What a quota entry says beside (or instead of) its windows, by R7e's states. */
function quotaWords(quota: MachineHarnessQuota, format: HarnessesFormat): { note: string | null; tone: HarnessTone } {
  const nextTry = quota.nextTryAt === null ? '' : `; next try at ${format.time(Date.parse(quota.nextTryAt))}`;
  switch (quota.state) {
    case 'read':
      return { note: null, tone: 'normal' };
    case 'reading':
      return { note: 'reading…', tone: 'unknown' };
    case 'refused':
    case 'changed':
      return { note: `${quota.reason ?? quota.state}${nextTry}`, tone: 'warning' };
    case 'stale':
    case 'signed-out':
      return { note: quota.reason ?? quota.state, tone: 'warning' };
    case 'unreadable':
      return { note: quota.reason ?? 'could not be read', tone: 'unknown' };
    case 'unavailable':
    case 'off':
      return { note: quota.reason ?? quota.state, tone: 'unknown' };
  }
}

/** The quota half of a row, from the usage read. */
function quotaView(
  harness: MachineHarnessName,
  quota: MachineHarnessQuota | undefined,
  usageNote: string | null,
  now: number,
  format: HarnessesFormat,
): Pick<HarnessRowView, 'account' | 'asOf' | 'quotaNote' | 'quotaTone' | 'groups' | 'others'> & { plan: string | null } {
  const none = { account: null, asOf: null, groups: [], others: [], plan: null };
  if (usageNote !== null) return { ...none, quotaNote: usageNote, quotaTone: 'unknown' };
  if (quota === undefined) return { ...none, quotaNote: 'quota not reported', quotaTone: 'unknown' };
  const words = quotaWords(quota, format);
  const current = quota.accounts.find((a) => a.current) ?? null;
  const others = quota.accounts.filter((a) => !a.current).map((a, i) => ({
    key: `${i}-${a.label ?? ''}`,
    text: otherAccountText(harness, a),
    asOf: `as of ${format.time(Date.parse(a.asOf))}`,
  }));
  return {
    account: current?.label ?? null,
    plan: current?.plan ?? null,
    asOf: current === null ? null : `as of ${format.time(Date.parse(current.asOf))}`,
    quotaNote: words.note,
    quotaTone: words.tone,
    groups: current === null ? [] : groupViews(current, now, format),
    others,
  };
}

/**
 * The block's model. Before `GET /api/machine` has answered, the block says it is reading the
 * harnesses (or why it cannot); its rows need the harness checks to know which are installed.
 */
export function harnessesView(input: HarnessesInput, format: HarnessesFormat): HarnessesView {
  const { harnesses, usage } = input;
  if (harnesses === null) {
    const note = input.harnessesError === null
      ? { text: 'Reading the harnesses…', alert: false }
      : { text: `Could not read the harnesses: ${input.harnessesError}`, alert: true };
    return { rows: [], note, footnote: null };
  }

  let usageNote: string | null = null;
  let note: OverviewNote | null = null;
  if (usage.failure?.kind === 'absent') {
    usageNote = `quota is ${ABSENT_READ_REASON}`;
  } else {
    const problem = readProblem(usage);
    if (problem !== null) note = { text: readProblemText('the quota', problem, format.time), alert: problem.kind === 'first-failed' };
    if (usage.data === null) usageNote = problem === null ? 'reading…' : 'not known';
    else if (usage.data.usage === null) usageNote = `quota ${usage.data.usageReason ?? 'not read'}`;
  }
  const now = usage.data === null ? Date.now() : Date.parse(usage.data.generatedAt);
  const quotaOf = (name: MachineHarnessName) => usage.data?.usage?.quota.find((q) => q.harness === name);

  const rows: HarnessRowView[] = [];
  for (const name of HARNESS_ORDER) {
    const checked = harnesses.find((x) => x.name === name);
    if (checked === undefined || checked.installed === false) continue;
    // R8: Gemini's sign-in is Tower's latest `agy usage` once one has answered (a reading, an
    // API-key sign-in, an answer of another shape), as the quota entry's `signedInAt` says. It is
    // newer than the harness check, which the refresher takes every 10 minutes and which until then
    // can still carry the consult lane's cached verdict.
    const ownSignIn = name === 'gemini' ? quotaOf(name)?.signedInAt ?? null : null;
    const h = ownSignIn !== null ? { ...checked, signedIn: true, reason: null } : checked;
    const quota = quotaView(name, quotaOf(name), usageNote, now, format);
    const { plan: quotaPlan, ...rest } = quota;
    const plan = h.plan ?? quotaPlan;
    const signIn = signInView(h);
    // Gemini's quota is not read while its sign-in is unknown or signed out, and says so in the
    // sign-in's own words; the row says it once.
    const repeated = rest.quotaNote !== null && (rest.quotaNote === signIn.signIn || rest.quotaNote === h.reason);
    rows.push({
      key: name,
      title: HARNESS_TITLES[name],
      ...signIn,
      plan: plan === null ? null : planText(name, plan),
      ...rest,
      quotaNote: repeated ? null : rest.quotaNote,
    });
  }
  return { rows, note, footnote: rows.length > 0 ? HARNESSES_FOOTNOTE : null };
}
