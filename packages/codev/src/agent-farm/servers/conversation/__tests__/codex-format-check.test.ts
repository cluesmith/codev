/**
 * Spec 2410, R9.3 (SC-LIM-2): Codex's format check, on the phase 2 fixtures placed in a temporary Codex home,
 * with a capture of the reporter's posts as Tower logs them under `CODEV_DEBUG` (its own line function, so the
 * writer and the reader are proved to agree). Every R9.1 item is reported pass, fail or not checked; a failure
 * names the record and line, never the record's text.
 */

import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentLifecycleEvent } from '@cluesmith/codev-types';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { receivedReportLine } from '../../agent-state/route.js';
import { LINE_NOT_SHAPED } from '../harnesses/codex/allowlist.js';
import {
  checkCodexFormat,
  parseReportCapture,
  type CodexFormatCheckInput,
  type CodexFormatItemId,
  type CodexFormatReport,
} from '../harnesses/codex/format-check.js';
import { HEAD_NOT_SESSION_META, HEAD_OTHER_SESSION, HEAD_UNKNOWN_MODE } from '../harnesses/codex/head.js';

const PAG = '019b2410-0000-7000-8000-00000000c0de';
const LEG = '019b2410-0000-7000-8000-0000000001e9';
const FIXTURES = join(__dirname, 'fixtures', 'codex');
const fixture = (name: string) => readFileSync(join(FIXTURES, name), 'utf8');

const BUILDER = { kind: 'builder' as const, worktreePath: '/work/.builders/aspir-1' };
const ARCHITECT = { kind: 'architect' as const, workspacePath: '/work', name: 'main' };
const AT = 1_765_000_000_000;

const FEATURES = ['apply_patch_freeform     stable        true', 'daemon_auto_start        experimental  false', 'hooks                    stable        true'].join('\n');
const HELP = ['Usage: codex [OPTIONS] [PROMPT]', '', 'Options:', '      --no-daemon', '          Run without the shared app server'].join('\n');

let root: string;
let home: string;
let day: string;

beforeEach(() => {
  root = realpathSync.native(mkdtempSync(join(tmpdir(), 'spec-2410-format-check-')));
  home = join(root, 'codex-home');
  day = join(home, 'sessions', '2026', '12', '16');
  mkdirSync(day, { recursive: true });
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

/** A record placed in the Codex home under the name Codex gives it, with its text. */
function place(text: string, session: string, dir = day): { path: string; text: string } {
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `rollout-2026-12-16T10-00-00-${session}.jsonl`);
  writeFileSync(path, text);
  return { path, text };
}

/** A session's reports in a turn with an approval, as Tower logs them, among Tower's other lines. */
function turn(session: string, agent: AgentLifecycleEvent['agent'], record: string, start = AT): string[] {
  const events: Array<Pick<AgentLifecycleEvent, 'event' | 'needsInput'>> = [
    { event: 'session-started' },
    { event: 'turn-started' },
    { event: 'tool-activity' },
    { event: 'needs-input', needsInput: { kind: 'permission', tool: 'shell', summary: 'SECRET-SUMMARY' } },
    { event: 'tool-activity' },
    { event: 'turn-ended' },
  ];
  return events.map((event, index) => `[info] ${receivedReportLine({ agent, sessionId: session, at: start + index, record, ...event })}`);
}

function mark(at: number, homeKey = home): string {
  return JSON.stringify({ homes: { [homeKey]: { declarations: '0123456789abcdef0123456789abcdef', at } } });
}

/** The fixtures in the home, reported by a builder and an architect, with every other input. */
function everything(overrides: Partial<CodexFormatCheckInput> = {}): CodexFormatCheckInput {
  const paginated = place(fixture('paginated.jsonl'), PAG);
  const legacy = place(fixture('legacy.jsonl'), LEG);
  const posts = ['[info] Tower started', ...turn(PAG, BUILDER, paginated.path), ...turn(LEG, ARCHITECT, legacy.path, AT + 100), '[warn] something else'].join('\n');
  return { records: [paginated, legacy], codexHome: home, posts, features: FEATURES, help: HELP, mark: mark(AT + 1_000), ...overrides };
}

function item(report: CodexFormatReport, id: CodexFormatItemId) {
  const found = report.items.find(entry => entry.id === id);
  if (found === undefined) throw new Error(`no item ${id}`);
  return found;
}

describe("Codex's format check (R9.3)", () => {
  it("on the fixtures, every item of R9.1 is reported: all pass but trust, which is seen on Codex's screen", () => {
    const report = checkCodexFormat(everything());
    expect(report.items.map(entry => entry.id)).toEqual([
      'location', 'envelope', 'head', 'lines', 'legacy-tools', 'hooks', 'own-environment', 'trust', 'session-end', 'features', 'no-daemon',
    ]);
    for (const entry of report.items) expect(entry.outcome, `${entry.id}: ${entry.detail}`).toBe(entry.id === 'trust' ? 'not-checked' : 'pass');
    expect(report.passed).toBe(true);
    expect(report.versions).toEqual(['0.178.0', '0.162.1']);
    expect(item(report, 'head').detail).toContain('paginated, Codex 0.178.0');
    expect(item(report, 'head').detail).toContain('legacy, Codex 0.162.1');
    expect(item(report, 'legacy-tools').detail).toMatch(/shell→command ×1.*apply_patch→patch ×1.*update_plan→plan ×1.*view_image→tool ×1.*exec_command→command ×1/);
    expect(item(report, 'lines').detail).toContain('turn_context');
    expect(item(report, 'hooks').detail).toContain('needs-input in 2');
    expect(item(report, 'own-environment').detail).toContain('2 session(s) from 2 agent(s)');
    expect(item(report, 'features').detail).toBe('3 row(s): hooks true, daemon_auto_start false');
  });

  it("never reports a record's text or an ask's summary", () => {
    const text = JSON.stringify(checkCodexFormat(everything()));
    expect(text).not.toMatch(/SECRET|secret-project|secret-branch/);
  });

  it('with only records given, what needs another input is not checked, and nothing fails', () => {
    const report = checkCodexFormat({ records: [place(fixture('paginated.jsonl'), PAG)] });
    for (const id of ['location', 'hooks', 'own-environment', 'session-end', 'features', 'no-daemon'] as const) {
      expect(item(report, id).outcome, id).toBe('not-checked');
    }
    expect(item(report, 'legacy-tools')).toMatchObject({ outcome: 'not-checked', detail: expect.stringContaining('no legacy record') });
    expect(report.passed).toBe(true);
  });

  describe('a record that does not fit', () => {
    it.each([
      ['misfit-not-session-meta.jsonl', LEG, HEAD_NOT_SESSION_META],
      ['misfit-unknown-mode.jsonl', PAG, HEAD_UNKNOWN_MODE],
    ])('%s: the head fails with the reader\'s reason, and its lines are not read', (name, session, reason) => {
      const report = checkCodexFormat({ records: [place(fixture(name), session)] });
      expect(item(report, 'head')).toMatchObject({ outcome: 'fail', detail: expect.stringContaining(reason) });
      expect(item(report, 'lines').outcome).toBe('not-checked');
      expect(report.passed).toBe(false);
    });

    it("a head naming another session than the one reported for the file fails (misfit-other-session.jsonl)", () => {
      const record = place(fixture('misfit-other-session.jsonl'), LEG);
      const posts = turn(LEG, BUILDER, record.path).join('\n');
      expect(item(checkCodexFormat({ records: [record], posts }), 'head')).toMatchObject({ outcome: 'fail', detail: expect.stringContaining(HEAD_OTHER_SESSION) });
    });

    it.each([
      ['misfit-usermessage-no-content.jsonl', PAG, 'a UserMessage item lacks content'],
      ['misfit-function-call-no-call-id.jsonl', LEG, 'a function_call lacks call_id'],
    ])('%s: the lines fail, naming the file, the line and the reason', (name, session, reason) => {
      const report = checkCodexFormat({ records: [place(fixture(name), session)] });
      expect(item(report, 'head').outcome).toBe('pass');
      expect(item(report, 'lines')).toMatchObject({ outcome: 'fail', detail: expect.stringMatching(new RegExp(`${session}\\.jsonl:\\d+: ${reason}`)) });
    });

    it('a line that is not JSON, or lacks the envelope, fails the envelope by its number, without its text', () => {
      const text = `${fixture('paginated.jsonl')}not json SECRET-LINE\n{"type":"event_msg"}\n`;
      const record = place(text, PAG);
      const report = checkCodexFormat({ records: [record] });
      const lines = text.split('\n').length - 1;
      expect(item(report, 'envelope')).toMatchObject({ outcome: 'fail' });
      expect(item(report, 'envelope').detail).toContain(`.jsonl:${lines - 1} is not a JSON object`);
      expect(item(report, 'envelope').detail).toContain(`.jsonl:${lines} lacks type or payload`);
      expect(item(report, 'lines').detail).toContain(LINE_NOT_SHAPED);
      expect(JSON.stringify(report)).not.toContain('SECRET');
    });

    it('a head without cli_version fails: the version is relied on', () => {
      const text = fixture('legacy.jsonl').replace('"cli_version":"0.162.1",', '');
      const report = checkCodexFormat({ records: [place(text, LEG)] });
      expect(item(report, 'head')).toMatchObject({ outcome: 'fail', detail: expect.stringContaining('names no cli_version') });
      expect(report.versions).toEqual([]);
    });

    it("a legacy shell tool under another name is drawn as a tool by name, and fails the tools' names", () => {
      const text = fixture('legacy.jsonl').replace('"name":"shell"', '"name":"shell_v2"');
      expect(item(checkCodexFormat({ records: [place(text, LEG)] }), 'legacy-tools')).toMatchObject({
        outcome: 'fail',
        detail: expect.stringContaining('shell_v2 drawn as a tool by name'),
      });
    });
  });

  describe("the record's location", () => {
    it('a record outside sessions/YYYY/MM/DD is refused by its reason', () => {
      const record = place(fixture('paginated.jsonl'), PAG, join(home, 'elsewhere'));
      expect(item(checkCodexFormat({ records: [record], codexHome: home }), 'location')).toMatchObject({
        outcome: 'fail',
        detail: expect.stringContaining('outside-sessions'),
      });
    });

    it('a record no report names, and a reported path that is not the session\'s, fail', () => {
      const input = everything();
      const stray = place(fixture('paginated.jsonl').replaceAll(PAG, '019b2410-0000-7000-8000-00000000beef'), '019b2410-0000-7000-8000-00000000beef');
      const wrong = turn(PAG, BUILDER, join(day, `rollout-2026-12-16T10-00-00-${LEG}.jsonl`)).join('\n');
      const report = checkCodexFormat({ ...input, records: [...input.records, stray], posts: `${input.posts}\n${wrong}` });
      expect(item(report, 'location').detail).toContain('00beef.jsonl: no report names it');
      expect(item(report, 'location').detail).toContain('wrong-name');
    });
  });

  describe("the reporter's posts", () => {
    it('a session that never reported an ended turn, or a record whose session reported nothing, fails the hooks', () => {
      const input = everything();
      const posts = (input.posts as string).split('\n').filter(line => !(line.includes('turn-ended') && line.includes(PAG))).join('\n');
      expect(item(checkCodexFormat({ ...input, posts }), 'hooks')).toMatchObject({ outcome: 'fail', detail: `${PAG} lacks turn-ended` });
      const onlyLegacy = (input.posts as string).split('\n').filter(line => !line.includes(PAG)).join('\n');
      expect(item(checkCodexFormat({ ...input, posts: onlyLegacy }), 'hooks').detail).toContain("its record's session reported nothing");
    });

    it('tool-activity is asked only of a session whose record holds a tool call (R13: a plain question calls none)', () => {
      const input = everything();
      const withoutTools = (input.posts as string).split('\n').filter(line => !line.includes('tool-activity')).join('\n');
      expect(item(checkCodexFormat({ ...input, posts: withoutTools }), 'hooks')).toMatchObject({ outcome: 'fail', detail: `${PAG} lacks tool-activity, ${LEG} lacks tool-activity` });
      // The paginated fixture's head, messages and reasoning, and its task_complete: a turn that called no tool.
      const lines = fixture('paginated.jsonl').split('\n');
      const plain = place([...lines.slice(0, 8), lines[24], ''].join('\n'), PAG);
      const legacy = input.records[1];
      const posts = [...turn(PAG, BUILDER, plain.path).filter(line => !line.includes('tool-activity') && !line.includes('needs-input')), ...turn(LEG, ARCHITECT, legacy.path, AT + 100)].join('\n');
      const hooks = item(checkCodexFormat({ ...input, records: [plain, legacy], posts }), 'hooks');
      expect(hooks.outcome).toBe('pass');
      expect(hooks.detail).toContain('tool-activity not asked of 1: no tool call in its record');
      // The same turn with one command run: a paginated tool item, read as its call and result together.
      const command = place([...lines.slice(0, 9), lines[24], ''].join('\n'), PAG);
      expect(item(checkCodexFormat({ ...input, records: [command, legacy], posts }), 'hooks')).toMatchObject({ outcome: 'fail', detail: `${PAG} lacks tool-activity` });
    });

    it('a capture with no report fails the hooks and the environment', () => {
      const report = checkCodexFormat(everything({ posts: '[info] Tower started\n' }));
      expect(item(report, 'hooks')).toMatchObject({ outcome: 'fail', detail: 'the capture holds no report' });
      expect(item(report, 'own-environment')).toMatchObject({ outcome: 'fail', detail: 'the capture holds no report' });
    });

    it("one session's reports naming two agents fail the environment: a hook ran in another agent's environment", () => {
      const input = everything();
      const [paginated] = input.records;
      const posts = `${input.posts}\n${turn(PAG, ARCHITECT, paginated.path, AT + 50)[2]}`;
      expect(item(checkCodexFormat({ ...input, posts }), 'own-environment')).toMatchObject({ outcome: 'fail', detail: `${PAG}: reports name 2 agents` });
    });

    it("another harness's agent on the same Tower is not counted against the records' sessions", () => {
      const input = everything();
      const machineManager = `[info] ${receivedReportLine({ agent: { kind: 'machine-manager' }, sessionId: 'claude-session', event: 'turn-started', at: AT + 5_000 })}`;
      const report = checkCodexFormat({ ...input, posts: `${input.posts}\n${machineManager}` });
      expect(item(report, 'hooks').outcome).toBe('pass');
      expect(item(report, 'session-end').outcome).toBe('pass');
    });
  });

  describe('SessionEnd, by the trust mark', () => {
    it('a mark last written before the last report fails', () => {
      expect(item(checkCodexFormat(everything({ mark: mark(AT) })), 'session-end')).toMatchObject({
        outcome: 'fail',
        detail: expect.stringContaining('SessionEnd did not run'),
      });
    });

    it('a mark with no entry for this Codex home, or not JSON, fails', () => {
      expect(item(checkCodexFormat(everything({ mark: mark(AT + 1_000, '/another/home') })), 'session-end').detail).toBe('the trust mark has no entry for this Codex home');
      expect(item(checkCodexFormat(everything({ mark: '{' })), 'session-end').detail).toBe('the trust mark is not JSON');
    });
  });

  describe("Codex's own answers", () => {
    it('features without a hooks row, or with no row recognised, fail', () => {
      expect(item(checkCodexFormat(everything({ features: 'apply_patch_freeform  stable  true' })), 'features')).toMatchObject({ outcome: 'fail', detail: '1 row(s), none named hooks' });
      expect(item(checkCodexFormat(everything({ features: 'error: unknown command' })), 'features')).toMatchObject({ outcome: 'fail', detail: 'no row recognised' });
    });

    it('--help without --no-daemon fails', () => {
      expect(item(checkCodexFormat(everything({ help: 'Usage: codex [OPTIONS]\n  --daemon-off\n' })), 'no-daemon')).toMatchObject({ outcome: 'fail', detail: 'not listed' });
    });
  });
});

describe('parseReportCapture', () => {
  it("reads Tower's received-report lines and JSON lines, and skips every other line", () => {
    const tower = `[info] ${receivedReportLine({ agent: BUILDER, sessionId: PAG, event: 'turn-started', at: AT })}`;
    const json = JSON.stringify({ agent: ARCHITECT, sessionId: LEG, event: 'turn-ended', at: AT + 1, record: '/r.jsonl' });
    const reports = parseReportCapture([tower, '[warn] Lifecycle report not applied (UNKNOWN_AGENT)', json, '{"broken', '{"event":"turn-ended"}'].join('\r\n'));
    expect(reports).toEqual([
      { agent: `builder at ${BUILDER.worktreePath}`, sessionId: PAG, event: 'turn-started', at: AT, record: undefined },
      { agent: `architect 'main' of /work`, sessionId: LEG, event: 'turn-ended', at: AT + 1, record: '/r.jsonl' },
    ]);
  });
});
