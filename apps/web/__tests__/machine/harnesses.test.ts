/**
 * Spec 2093 (R7, R7a, R7e, R7f, R8): the Overview's Harnesses block, as words. Every quota state,
 * the bars and their reset times, other accounts, and the sign-in and plan shown whatever the quota
 * says. Accounts and figures are made up.
 */
import { describe, expect, it } from 'vitest';
import type { MachineHarness, MachineHarnessQuota, MachineQuotaAccount, MachineUsageReport } from '@cluesmith/codev-types';
import { HARNESSES_FOOTNOTE, harnessesView } from '../../src/machine/harnesses.js';
import type { HarnessesFormat, HarnessesInput, HarnessRowView } from '../../src/machine/harnesses.js';
import type { ReadSnapshot } from '../../src/machine/machineReads.js';

const NOW = Date.parse('2026-12-05T10:00:00.000Z'); // a Saturday
const MIN = 60_000;
const HOUR = 60 * MIN;
const iso = (ms: number) => new Date(ms).toISOString();

/** The viewer's clock, pinned to UTC. */
const FORMAT: HarnessesFormat = {
  time: (ms) => new Date(ms).toISOString().slice(11, 16),
  day: (ms) => ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][new Date(ms).getUTCDay()],
};

const OFF = 'Quota reading is turned off (tower.quotaCalls in ~/.codev/config.json)';
const GEMINI_UNKNOWN = 'sign-in not known: a Gemini consultation or `codev doctor` records it';

function harness(name: MachineHarness['name'], extra: Partial<MachineHarness> = {}): MachineHarness {
  return { name, installed: true, signedIn: true, plan: null, reason: null, checkedAt: iso(NOW - 5 * MIN), error: null, ...extra };
}

const HARNESSES: MachineHarness[] = [
  harness('claude', { plan: 'Ultra' }),
  harness('codex'),
  harness('opencode', { installed: false, signedIn: null, reason: 'not installed: npm install -g opencode-ai' }),
  harness('gemini', { reason: 'as the Gemini consult lane last recorded it, 3 h ago' }),
];

function account(extra: Partial<MachineQuotaAccount> = {}): MachineQuotaAccount {
  return { label: 'owner@example.com', current: true, plan: 'Ultra', asOf: iso(NOW - 20 * MIN), groups: [], ...extra };
}

function quota(harnessName: MachineHarnessQuota['harness'], extra: Partial<MachineHarnessQuota> = {}): MachineHarnessQuota {
  return { harness: harnessName, state: 'read', reason: null, nextTryAt: null, accounts: [], ...extra };
}

const CLAUDE = quota('claude', {
  accounts: [account({
    groups: [{
      name: null,
      windows: [
        { label: '5-hour', usedPercent: null, resetsAt: null },
        { label: 'weekly', usedPercent: 58, resetsAt: iso(Date.parse('2026-12-08T09:00:00.000Z')) },
        { label: 'weekly · Opus', usedPercent: 17, resetsAt: iso(Date.parse('2026-12-08T09:00:00.000Z')) },
      ],
    }],
  })],
});

const CODEX = quota('codex', {
  accounts: [
    account({
      label: null,
      plan: 'pro',
      asOf: iso(NOW - HOUR),
      groups: [{ name: null, windows: [{ label: '5-hour', usedPercent: 41.5, resetsAt: iso(NOW + 6 * HOUR + 10 * MIN) }, { label: 'weekly', usedPercent: 92, resetsAt: iso(NOW + 72 * HOUR) }] }],
    }),
    account({
      label: '…2222',
      current: false,
      plan: 'plus',
      asOf: iso(NOW - 3 * HOUR),
      groups: [{ name: null, windows: [{ label: '5-hour', usedPercent: 80, resetsAt: iso(NOW - 2 * HOUR) }, { label: 'weekly', usedPercent: 30, resetsAt: iso(NOW + 72 * HOUR) }] }],
    }),
  ],
});

const GEMINI = quota('gemini', {
  signedInAt: iso(NOW - 2 * MIN),
  accounts: [account({
    label: null,
    plan: null,
    asOf: iso(NOW - 2 * MIN),
    groups: [
      { name: 'Gemini Models', windows: [{ label: '5-hour', usedPercent: 10, resetsAt: iso(NOW + 3 * HOUR) }, { label: 'weekly', usedPercent: 35, resetsAt: iso(NOW + 80 * HOUR) }] },
      { name: 'Claude and GPT models', windows: [{ label: '5-hour', usedPercent: 0, resetsAt: iso(NOW + 3 * HOUR) }, { label: 'weekly', usedPercent: 12, resetsAt: iso(NOW + 80 * HOUR) }] },
    ],
  })],
});

const OPENCODE = quota('opencode', { state: 'unavailable', reason: 'OpenCode is multi-provider; it has no quota of its own' });

function report(entries: MachineHarnessQuota[] = [CLAUDE, CODEX, GEMINI, OPENCODE]): MachineUsageReport {
  return {
    generatedAt: iso(NOW),
    load: { since: null, bucketMinutes: 5, cpus: 8, memoryTotal: 16 * 1024 ** 3, loadReason: null, buckets: [], latest: null },
    usage: {
      windowStart: iso(NOW - 24 * HOUR),
      windowEnd: iso(NOW),
      rows: [],
      tokens: { state: 'unreadable', asOf: null, sources: [] },
      time: { state: 'unreadable', since: null, reason: 'not read by this build' },
      quota: entries,
    },
    usageReason: null,
  };
}

function snapshot(extra: Partial<ReadSnapshot<MachineUsageReport>> = {}): ReadSnapshot<MachineUsageReport> {
  return { data: report(), readAt: NOW, failure: null, ...extra };
}

function view(extra: Partial<HarnessesInput> = {}) {
  return harnessesView({ harnesses: HARNESSES, harnessesError: null, usage: snapshot(), ...extra }, FORMAT);
}

const row = (v: ReturnType<typeof view>, key: HarnessRowView['key']) => v.rows.find((r) => r.key === key)!;

/** One entry in place of the harness's own. */
function withQuota(entry: MachineHarnessQuota) {
  const entries = [CLAUDE, CODEX, GEMINI, OPENCODE].map((q) => (q.harness === entry.harness ? entry : q));
  return view({ usage: snapshot({ data: report(entries) }) });
}

describe('the rows', () => {
  it('one per harness Tower checks, in order; one not installed is left out; the note under them', () => {
    const v = view();
    expect(v.rows.map((r) => r.title)).toEqual(['Claude', 'Codex', 'Gemini']);
    expect(v.footnote).toBe(HARNESSES_FOOTNOTE);
    expect(HARNESSES_FOOTNOTE).toBe('Claude and Gemini quota come from endpoints their makers do not document.');
    expect(v.note).toBeNull();
  });

  it('Claude: sign-in, plan, account, the reading\'s time and each window\'s bar, share and reset', () => {
    const claude = row(view(), 'claude');
    expect(claude).toMatchObject({ signIn: 'signed in', signInTone: 'normal', plan: 'Ultra', account: 'owner@example.com', asOf: 'as of 09:40', quotaNote: null });
    expect(claude.groups).toHaveLength(1);
    expect(claude.groups[0].name).toBeNull();
    expect(claude.groups[0].windows.map(({ label, used, fraction, reset, tone }) => ({ label, used, fraction, reset, tone }))).toEqual([
      { label: 'weekly', used: '58%', fraction: 0.58, reset: 'resets Tue 09:00', tone: 'normal' },
      { label: 'weekly · Opus', used: '17%', fraction: 0.17, reset: 'resets Tue 09:00', tone: 'normal' },
    ]);
  });

  it('a window within a day resets at a time; one at 90% or more is a warning; the current Codex account is unlabelled', () => {
    const codex = row(view(), 'codex');
    expect(codex).toMatchObject({ plan: 'Pro', account: null, asOf: 'as of 09:00' });
    expect(codex.groups[0].windows.map((w) => [w.used, w.reset, w.tone])).toEqual([['92%', 'resets Tue 10:00', 'warning']]);
    const soon = quota('codex', {
      accounts: [account({ label: null, groups: [{ name: null, windows: [{ label: 'weekly', usedPercent: 41.5, resetsAt: iso(NOW + 6 * HOUR + 10 * MIN) }] }] })],
    });
    expect(row(withQuota(soon), 'codex').groups[0].windows.map((w) => [w.used, w.reset, w.tone])).toEqual([['42%', 'resets 16:10', 'normal']]);
  });

  it('Gemini: its model groups, named; signed in by the `agy usage` that read them, not the consult lane\'s older verdict', () => {
    const gemini = row(view(), 'gemini');
    expect(gemini).toMatchObject({ signIn: 'signed in', signInTone: 'normal', signInNote: null, signInDetail: null, plan: null, account: null });
    expect(gemini.groups.map((g) => [g.name, g.windows.map((w) => w.used)])).toEqual([
      ['Gemini Models', ['35%']],
      ['Claude and GPT models', ['12%']],
    ]);
  });

  it('Gemini: before its `agy usage` has answered, or when the last one failed, the sign-in is the consult lane\'s verdict with its age; any answer replaces it', () => {
    const cached = 'as the Gemini consult lane last recorded it, 3 h ago';
    const reading = row(withQuota(quota('gemini', { state: 'reading' })), 'gemini');
    expect(reading).toMatchObject({ signIn: 'signed in', signInNote: cached, quotaNote: 'reading…' });
    const failed = row(withQuota(quota('gemini', { state: 'unreadable', reason: 'agy usage timed out', accounts: GEMINI.accounts, signedInAt: null })), 'gemini');
    expect(failed).toMatchObject({ signIn: 'signed in', signInNote: cached, quotaNote: 'agy usage timed out' });
    // An API-key sign-in: agy answered (exit 2), so it is signed in by Tower's own run, with no quota.
    const apiKey = row(withQuota(quota('gemini', { state: 'unavailable', reason: 'No account quota with an API key', signedInAt: iso(NOW - MIN) })), 'gemini');
    expect(apiKey).toMatchObject({ signIn: 'signed in', signInNote: null, quotaNote: 'No account quota with an API key' });
    // Only Gemini's sign-in comes from its quota read: the others keep their checks'.
    const claude = row(view({ harnesses: HARNESSES.map((h) => (h.name === 'claude' ? { ...h, signedIn: false, reason: 'not signed in' } : h)) }), 'claude');
    expect(claude).toMatchObject({ signIn: 'signed out', signInTone: 'warning' });
  });

  it('a window whose reset has passed since the reading says so; one already past at the reading has no reset', () => {
    const entry = quota('claude', {
      accounts: [account({
        asOf: iso(NOW - 2 * HOUR),
        groups: [{ name: null, windows: [
          { label: 'weekly', usedPercent: 97, resetsAt: iso(NOW - HOUR) },
          { label: 'weekly · Opus', usedPercent: 20, resetsAt: iso(NOW - 3 * HOUR) },
        ] }],
      })],
    });
    expect(row(withQuota(entry), 'claude').groups[0].windows.map((w) => w.reset)).toEqual(['reset since; no newer reading', null]);
  });

  it('other accounts, muted, each with its age: Claude\'s seen today, Codex\'s by the last four of their id', () => {
    const claude = quota('claude', {
      accounts: [
        ...CLAUDE.accounts,
        account({
          label: 'second@example.com',
          current: false,
          plan: 'Pro',
          asOf: iso(NOW - 55 * MIN),
          groups: [{ name: null, windows: [{ label: '5-hour', usedPercent: null, resetsAt: null }, { label: 'weekly', usedPercent: 74, resetsAt: null }] }],
        }),
      ],
    });
    expect(row(withQuota(claude), 'claude').others.map((o) => [o.text, o.asOf])).toEqual([
      ['other account seen today: second@example.com · Pro · weekly 74%', 'as of 09:05'],
    ]);
    expect(row(view(), 'codex').others.map((o) => [o.text, o.asOf])).toEqual([
      ['another account · …2222 · Plus · weekly 30%', 'as of 07:00'],
    ]);
  });
});

describe('#2364, #2374: no harness\'s 5-hour window is shown; its weekly ones are', () => {
  const WEEKLY = [
    { label: 'weekly', usedPercent: 58, resetsAt: iso(NOW + 71 * HOUR) },
    { label: 'weekly · Opus', usedPercent: 17, resetsAt: iso(NOW + 71 * HOUR) },
  ];
  const claudeWith = (fiveHour: { usedPercent: number | null; resetsAt: string | null }, asOf = iso(NOW - 20 * MIN)) =>
    quota('claude', { accounts: [account({ asOf, groups: [{ name: null, windows: [{ label: '5-hour', ...fiveHour }, ...WEEKLY] }] })] });
  const shown = (r: HarnessRowView) => r.groups.flatMap((g) => g.windows.map((w) => [w.label, w.used, w.reset]));

  it('the current account\'s bars: open, not open, and past its reset since the reading alike', () => {
    const weekly = [['weekly', '58%', 'resets Tue 09:00'], ['weekly · Opus', '17%', 'resets Tue 09:00']];
    expect(shown(row(withQuota(claudeWith({ usedPercent: 31, resetsAt: iso(NOW + 3 * HOUR) })), 'claude'))).toEqual(weekly);
    expect(shown(row(withQuota(claudeWith({ usedPercent: 97, resetsAt: iso(NOW + 3 * HOUR) })), 'claude'))).toEqual(weekly);
    expect(shown(row(withQuota(claudeWith({ usedPercent: null, resetsAt: null })), 'claude'))).toEqual(weekly);
    expect(shown(row(withQuota(claudeWith({ usedPercent: 80, resetsAt: iso(NOW - HOUR) }, iso(NOW - 2 * HOUR))), 'claude'))).toEqual(weekly);
  });

  it('another Claude account\'s line: its weekly share only, whether its 5-hour window is open or not', () => {
    const other = (label: string, windows: MachineQuotaAccount['groups'][number]['windows']) =>
      account({ label, current: false, plan: 'Pro', asOf: iso(NOW - 55 * MIN), groups: [{ name: null, windows }] });
    const claude = quota('claude', {
      accounts: [
        ...CLAUDE.accounts,
        other('second@example.com', [{ label: '5-hour', usedPercent: 80, resetsAt: iso(NOW + HOUR) }, { label: 'weekly', usedPercent: 74, resetsAt: null }]),
        other('third@example.com', [{ label: '5-hour', usedPercent: null, resetsAt: null }, { label: 'weekly', usedPercent: 12, resetsAt: null }]),
        other('fourth@example.com', [{ label: '5-hour', usedPercent: 80, resetsAt: iso(NOW - HOUR) }]),
      ],
    });
    expect(row(withQuota(claude), 'claude').others.map((o) => o.text)).toEqual([
      'other account seen today: second@example.com · Pro · weekly 74%',
      'other account seen today: third@example.com · Pro · weekly 12%',
      'other account seen today: fourth@example.com · Pro',
    ]);
  });

  it('Codex\'s and Gemini\'s bars: each group\'s weekly window, as read; the 5-hour one left out, at 90% or more alike', () => {
    const v = view();
    expect(row(v, 'codex').groups.map((g) => g.windows.map((w) => [w.label, w.used, w.reset, w.tone]))).toEqual([
      [['weekly', '92%', 'resets Tue 10:00', 'warning']],
    ]);
    expect(row(v, 'gemini').groups.map((g) => [g.name, g.windows.map((w) => [w.label, w.used, w.reset])])).toEqual([
      ['Gemini Models', [['weekly', '35%', 'resets Tue 18:00']]],
      ['Claude and GPT models', [['weekly', '12%', 'resets Tue 18:00']]],
    ]);
    const hot = quota('codex', { accounts: [account({ label: null, groups: [{ name: null, windows: [
      { label: '5-hour', usedPercent: 99, resetsAt: iso(NOW + HOUR) },
      { label: 'weekly', usedPercent: 40, resetsAt: iso(NOW + 72 * HOUR) },
    ] }] })] });
    expect(row(withQuota(hot), 'codex').groups[0].windows.map((w) => [w.label, w.used, w.tone])).toEqual([['weekly', '40%', 'normal']]);
  });

  it('another Codex account\'s line: its weekly share only, or none when it read only a 5-hour window', () => {
    const codex = quota('codex', {
      accounts: [
        ...CODEX.accounts,
        account({ label: '…3333', current: false, plan: 'plus', asOf: iso(NOW - 3 * HOUR), groups: [{ name: null, windows: [{ label: '5-hour', usedPercent: 80, resetsAt: iso(NOW + HOUR) }] }] }),
      ],
    });
    expect(row(withQuota(codex), 'codex').others.map((o) => o.text)).toEqual([
      'another account · …2222 · Plus · weekly 30%',
      'another account · …3333 · Plus',
    ]);
  });

  it('a Gemini group of only a 5-hour window is left out; the row\'s other groups stay', () => {
    const gemini = quota('gemini', {
      signedInAt: iso(NOW - 2 * MIN),
      accounts: [account({ label: null, plan: null, asOf: iso(NOW - 2 * MIN), groups: [
        { name: 'Gemini Models', windows: [{ label: '5-hour', usedPercent: 10, resetsAt: iso(NOW + 3 * HOUR) }, { label: 'weekly', usedPercent: 35, resetsAt: iso(NOW + 80 * HOUR) }] },
        { name: 'Claude and GPT models', windows: [{ label: '5-hour', usedPercent: 0, resetsAt: iso(NOW + 3 * HOUR) }] },
      ] })],
    });
    expect(row(withQuota(gemini), 'gemini').groups.map((g) => [g.name, g.windows.map((w) => w.label)])).toEqual([['Gemini Models', ['weekly']]]);
  });

  it.each([
    ['claude', 'owner@example.com', 'Ultra'],
    ['codex', null, 'Pro'],
    ['gemini', null, null],
  ] as const)('%s: a reading of only 5-hour windows shows the sign-in, plan, account and time, no bar, and nothing said as a problem', (key, label, plan) => {
    const only = quota(key, {
      ...(key === 'gemini' ? { signedInAt: iso(NOW - 2 * MIN) } : {}),
      accounts: [account({
        label,
        plan: key === 'codex' ? 'pro' : plan,
        groups: key === 'gemini'
          ? [
            { name: 'Gemini Models', windows: [{ label: '5-hour', usedPercent: 10, resetsAt: iso(NOW + 3 * HOUR) }] },
            { name: 'Claude and GPT models', windows: [{ label: '5-hour', usedPercent: 0, resetsAt: iso(NOW + 3 * HOUR) }] },
          ]
          : [{ name: null, windows: [{ label: '5-hour', usedPercent: 31, resetsAt: iso(NOW + 3 * HOUR) }] }],
      })],
    });
    expect(row(withQuota(only), key)).toMatchObject({
      signIn: 'signed in', signInTone: 'normal', plan, account: label, asOf: 'as of 09:40',
      quotaNote: null, quotaTone: 'normal', groups: [], others: [],
    });
  });

  it('the usage read is left as it came: the page filters only what it shows', () => {
    const entry = claudeWith({ usedPercent: 31, resetsAt: iso(NOW + 3 * HOUR) });
    withQuota(entry);
    view();
    expect(entry.accounts[0].groups[0].windows.map((w) => w.label)).toEqual(['5-hour', 'weekly', 'weekly · Opus']);
    expect(CODEX.accounts.map((a) => a.groups[0].windows.map((w) => w.label))).toEqual([['5-hour', 'weekly'], ['5-hour', 'weekly']]);
    expect(GEMINI.accounts[0].groups.map((g) => g.windows.map((w) => w.label))).toEqual([['5-hour', 'weekly'], ['5-hour', 'weekly']]);
  });
});

describe('sign-in, whatever the quota says (R7e)', () => {
  it('signed out is a warning; not checked and not known are muted, with the check\'s reason', () => {
    const v = view({
      harnesses: [
        harness('claude', { signedIn: false, reason: 'not logged in' }),
        harness('codex', { installed: null, signedIn: null, reason: 'not checked: under a test' }),
        harness('opencode', { signedIn: null }),
      ],
    });
    expect(v.rows.map((r) => [r.key, r.signIn, r.signInTone, r.signInDetail])).toEqual([
      ['claude', 'signed out', 'warning', 'not logged in'],
      ['codex', 'not checked', 'unknown', 'not checked: under a test'],
      ['opencode', 'sign-in not checked: multi-provider', 'unknown', null],
    ]);
  });

  it('OpenCode has no quota of its own', () => {
    const v = view({ harnesses: [harness('opencode', { signedIn: null })] });
    expect(row(v, 'opencode')).toMatchObject({ quotaNote: 'OpenCode is multi-provider; it has no quota of its own', groups: [] });
  });

  it('Gemini with no verdict says R7d\'s sentence once, and runs nothing to find out', () => {
    const gemini = row(harnessesView({
      harnesses: [harness('gemini', { signedIn: null, reason: GEMINI_UNKNOWN })],
      harnessesError: null,
      usage: snapshot({ data: report([quota('gemini', { state: 'unavailable', reason: GEMINI_UNKNOWN })]) }),
    }, FORMAT), 'gemini');
    expect(gemini).toMatchObject({ signIn: GEMINI_UNKNOWN, signInTone: 'unknown', signInNote: null, quotaNote: null, groups: [] });
  });

  it('Gemini signed out, by the consult lane\'s verdict: a warning, said once', () => {
    const gemini = row(harnessesView({
      harnesses: [harness('gemini', { signedIn: false, reason: 'as the Gemini consult lane last recorded it, 2 d ago' })],
      harnessesError: null,
      usage: snapshot({ data: report([quota('gemini', { state: 'signed-out', reason: 'signed out' })]) }),
    }, FORMAT), 'gemini');
    expect(gemini).toMatchObject({ signIn: 'signed out', signInTone: 'warning', signInNote: 'as the Gemini consult lane last recorded it, 2 d ago', quotaNote: null });
  });

  it('the plan is the harness check\'s, else the current account\'s; a Tower answering without one falls back', () => {
    expect(row(view(), 'claude').plan).toBe('Ultra');
    const older = { ...harness('claude'), plan: undefined } as unknown as MachineHarness;
    expect(row(view({ harnesses: [older] }), 'claude').plan).toBe('Ultra');
    expect(row(view({ harnesses: [harness('claude', { plan: 'Pro' })] }), 'claude').plan).toBe('Pro');
  });

  it('#2270: Claude\'s plan is shown as Tower names it, a raw value unchanged; the others\' are capitalised', () => {
    const withPlan = (plan: string) => view({ harnesses: [harness('claude', { plan }), harness('codex', { plan: 'pro' })] });
    expect(row(withPlan('Ultra'), 'claude').plan).toBe('Ultra');
    // `max` with no known tier is Max or Ultra: capitalising it would name it Max.
    expect(row(withPlan('max'), 'claude').plan).toBe('max');
    expect(row(withPlan('max'), 'codex').plan).toBe('Pro');
    const claude = quota('claude', { accounts: [account(), account({ label: 'second@example.com', current: false, plan: 'max' })] });
    expect(row(withQuota(claude), 'claude').others.map((o) => o.text)).toEqual(['other account seen today: second@example.com · max']);
  });
});

describe('quota states (R7e)', () => {
  const at1542 = iso(Date.parse('2026-12-05T15:42:00.000Z'));
  const cases: Array<[string, MachineHarnessQuota, string | null, string]> = [
    ['read', CLAUDE, null, 'normal'],
    ['reading', quota('claude', { state: 'reading' }), 'reading…', 'unknown'],
    ['stale', quota('claude', { state: 'stale', reason: "stale: Claude Code's sign-in has lapsed; it renews when a Claude session next runs", accounts: CLAUDE.accounts }),
      "stale: Claude Code's sign-in has lapsed; it renews when a Claude session next runs", 'warning'],
    ['refused (429)', quota('claude', { state: 'refused', reason: 'Claude is limiting usage reads', nextTryAt: at1542 }),
      'Claude is limiting usage reads; next try at 15:42', 'warning'],
    ['refused (401)', quota('claude', { state: 'refused', reason: 'Claude refused the usage read (HTTP 401)' }),
      'Claude refused the usage read (HTTP 401)', 'warning'],
    ['changed', quota('claude', { state: 'changed', reason: "Claude's usage answer changed shape; Codev cannot read it", nextTryAt: at1542 }),
      "Claude's usage answer changed shape; Codev cannot read it; next try at 15:42", 'warning'],
    ['unavailable', quota('claude', { state: 'unavailable', reason: 'No Claude Code subscription sign-in was found: an API key has no account quota' }),
      'No Claude Code subscription sign-in was found: an API key has no account quota', 'unknown'],
    ['unreadable', quota('claude', { state: 'unreadable', reason: 'the usage read failed (HTTP 500)', accounts: CLAUDE.accounts }),
      'the usage read failed (HTTP 500)', 'unknown'],
    ['off', quota('claude', { state: 'off', reason: OFF }), OFF, 'unknown'],
  ];

  it.each(cases)('%s', (_name, entry, note, tone) => {
    const claude = row(withQuota(entry), 'claude');
    expect(claude.quotaNote).toBe(note);
    expect(claude.quotaTone).toBe(tone);
    // Sign-in and plan come from the harness check, and show regardless.
    expect(claude).toMatchObject({ signIn: 'signed in', plan: 'Ultra' });
  });

  it('the last reading stays beside the reason, with its time', () => {
    const claude = row(withQuota(quota('claude', { state: 'unreadable', reason: 'the usage read failed: it timed out', accounts: CLAUDE.accounts })), 'claude');
    expect(claude).toMatchObject({ asOf: 'as of 09:40', quotaNote: 'the usage read failed: it timed out' });
    expect(claude.groups[0].windows.map((w) => w.used)).toEqual(['58%', '17%']);
  });

  it('off: no windows, the setting named; sign-in and plan still shown; Codex unaffected', () => {
    const entries = [quota('claude', { state: 'off', reason: OFF }), CODEX, quota('gemini', { state: 'off', reason: OFF }), OPENCODE];
    const v = view({ usage: snapshot({ data: report(entries) }) });
    for (const key of ['claude', 'gemini'] as const) {
      expect(row(v, key)).toMatchObject({ quotaNote: OFF, groups: [], others: [], asOf: null, signIn: 'signed in' });
    }
    expect(row(v, 'claude').plan).toBe('Ultra');
    expect(row(v, 'codex').groups[0].windows.map((w) => w.label)).toEqual(['weekly']);
  });

  it('a malformed setting: unreadable, with the config\'s error', () => {
    const reason = 'tower.quotaCalls in ~/.codev/config.json must be true or false, got "no"';
    expect(row(withQuota(quota('claude', { state: 'unreadable', reason })), 'claude')).toMatchObject({ quotaNote: reason, quotaTone: 'unknown', groups: [] });
  });
});

describe('the reads behind it', () => {
  it('before GET /api/machine answers: reading the harnesses, no rows', () => {
    expect(view({ harnesses: null })).toEqual({ rows: [], note: { text: 'Reading the harnesses…', alert: false }, footnote: null });
    expect(view({ harnesses: null, harnessesError: 'HTTP 503' }).note).toEqual({ text: 'Could not read the harnesses: HTTP 503', alert: true });
  });

  it('before the usage read answers, each row says reading…', () => {
    const v = view({ usage: { data: null, readAt: null, failure: null } });
    expect(v.rows.map((r) => r.quotaNote)).toEqual(['reading…', 'reading…', 'reading…']);
    expect(v.rows[0]).toMatchObject({ signIn: 'signed in', plan: 'Ultra' });
  });

  it('an older Tower without the usage read: quota is not available on its version', () => {
    const v = view({ usage: { data: null, readAt: null, failure: { kind: 'absent', reason: 'HTTP 404', at: NOW } } });
    expect(v.rows.map((r) => r.quotaNote)).toEqual(Array(3).fill("quota is not available on this Tower's version"));
    expect(v.note).toBeNull();
  });

  it('a first read that failed: an alert, and each row not known', () => {
    const v = view({ usage: { data: null, readAt: null, failure: { kind: 'unreachable', reason: 'Tower did not answer', at: NOW } } });
    expect(v.note).toEqual({ text: 'Could not read the quota: Tower did not answer', alert: true });
    expect(v.rows.map((r) => r.quotaNote)).toEqual(['not known', 'not known', 'not known']);
  });

  it('a later read that failed keeps the last reading, and says when it was read', () => {
    const v = view({ usage: snapshot({ readAt: NOW - 3 * MIN, failure: { kind: 'unreachable', reason: 'Tower did not answer', at: NOW } }) });
    expect(v.note).toEqual({ text: 'As read at 09:57; the latest read failed: Tower did not answer', alert: false });
    expect(row(v, 'claude').groups[0].windows).toHaveLength(2);
  });

  it('a Tower that read no usage says why, in each row', () => {
    const data: MachineUsageReport = { ...report(), usage: null, usageReason: 'not read: under a test' };
    expect(view({ usage: snapshot({ data }) }).rows.map((r) => r.quotaNote)).toEqual(Array(3).fill('quota not read: under a test'));
  });
});
