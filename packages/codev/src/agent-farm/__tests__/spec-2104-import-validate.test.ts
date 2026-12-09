/**
 * Spec 2104 (plan phase 5): what import decides about an archive's rows and trust list
 * without touching the filesystem. The CLI and Tower's import route both run these functions.
 *
 * - I2a: one test per Row validation rule, each refusal naming the table, the row and the rule;
 *   every refusal is reported at once.
 * - C8: an architect session with no carried transcript is cleared for `main` and for a harness
 *   without session capability; a session-capable sibling is left out.
 * - F2: the trust list names Claude Code, a known path of the archive, once, with a boolean.
 * - I3: a Windows workspace path is refused, as is any path not in its plain absolute form.
 */

import { describe, it, expect } from 'vitest';
import type { RowRefusal, WorkspaceRows } from '@cluesmith/codev-types';
import { GLOBAL_SCHEMA } from '../db/schema.js';
import { EXPORT_COLUMNS } from '../lib/workspace-export/rows.js';
import {
  BUILDER_STATUSES,
  BUILDER_TYPES,
  COLUMN_TYPES,
  MAX_TASK_TEXT_BYTES,
  MAX_TEXT_BYTES,
  carriedWorkspaceSessions,
  knownPathsInArchive,
  sourceRefusal,
  transcriptSessionId,
  validateRows,
  validateTrustList,
  workspacePathRefusal,
  type CarriedConversations,
} from '../lib/workspace-import/validate.js';
import { firstMessageText } from '../lib/workspace-import/first-message.js';
import { encodeClaudeProjectDir } from '../utils/claude-session-discovery.js';

const WS = '/work/repo';
const MAIN_SESSION = '11111111-1111-4111-8111-111111111111';
const OPS_SESSION = '22222222-2222-4222-8222-222222222222';
const CX_SESSION = '33333333-3333-4333-8333-333333333333';

/** A valid `rows.json`: main and a Claude sibling with sessions, a Codex sibling, two builders, two tasks. */
function validRows(): WorkspaceRows {
  return {
    known_workspaces: { workspace_path: WS, name: 'repo', address_name: 'myrepo' },
    architect: [
      { id: 'main', session_id: MAIN_SESSION, cmd: 'claude --dangerously-skip-permissions', started_at: '2026-12-01T00:00:00.000Z' },
      { id: 'ops', session_id: OPS_SESSION, cmd: 'claude', started_at: '2026-12-01T00:01:00.000Z' },
      { id: 'cx', session_id: null, cmd: '/opt/homebrew/bin/codex --full-auto', started_at: '2026-12-01T00:02:00.000Z' },
    ],
    builders: [
      {
        workspace_path: WS, id: 'spir-7', name: 'Spec 7', status: 'implementing', phase: 'implement',
        worktree: `${WS}/.builders/spir-7`, branch: 'builder/spir-7', type: 'spec', task_text: 'Build it',
        protocol_name: 'spir', issue_number: '7', spawned_by_architect: 'ops',
        started_at: '2026-12-01T01:00:00.000Z', updated_at: '2026-12-01T02:00:00.000Z',
      },
      {
        workspace_path: WS, id: 'task-Ab_3', name: 'Task', status: 'spawning', phase: '',
        worktree: `${WS}/.builders/task-Ab_3`, branch: 'builder/task-Ab_3', type: 'task', task_text: null,
        protocol_name: null, issue_number: null, spawned_by_architect: null,
        started_at: '2026-12-01T01:00:00.000Z', updated_at: '2026-12-01T01:00:00.000Z',
      },
    ],
    cron_tasks: [
      { task_name: 'nightly', enabled: 1 },
      { task_name: 'backup', enabled: 0 },
    ],
  };
}

const ALL_CARRIED: CarriedConversations = { workspaceSessions: new Set([MAIN_SESSION, OPS_SESSION]) };

/** Rows as JSON would carry anything: a mutable, untyped copy. */
function raw(rows: WorkspaceRows = validRows()): Record<string, any> {
  return JSON.parse(JSON.stringify(rows));
}

function refusalsOf(rows: unknown, carried: CarriedConversations | null = ALL_CARRIED): RowRefusal[] {
  const result = validateRows(rows, WS, carried);
  if (result.ok) throw new Error('expected a refusal; the rows were accepted');
  return result.refusals;
}

/** The single refusal the rows earn, checked to name its table, row and rule. */
function onlyRefusal(rows: unknown, table: RowRefusal['table'], row: string | null, rule: RowRefusal['rule']): RowRefusal {
  const refusals = refusalsOf(rows);
  expect(refusals.map((r) => [r.table, r.row, r.rule])).toEqual([[table, row, rule]]);
  expect(refusals[0].message).toContain(row === null ? table : `${table} row ${row}`);
  return refusals[0];
}

// ============================================================================
// Accepted rows
// ============================================================================

describe('Spec 2104 row validation: accepted rows', () => {
  it('accepts valid rows unchanged when every session is carried', () => {
    const result = validateRows(raw(), WS, ALL_CARRIED);
    expect(result).toEqual({ ok: true, rows: validRows(), adjustments: [], startsFresh: ['cx'] });
  });

  it('accepts a builder task_text up to 1 MiB, and other text up to 64 KiB', () => {
    const rows = raw();
    rows.builders[0].task_text = 'x'.repeat(MAX_TASK_TEXT_BYTES);
    rows.builders[0].phase = 'é'.repeat(MAX_TEXT_BYTES / 2);
    expect(validateRows(rows, WS, ALL_CARRIED).ok).toBe(true);
  });

  it('accepts no explicit address name, and no rows at all beside the workspace', () => {
    const rows = raw();
    rows.known_workspaces.address_name = null;
    rows.architect = [];
    rows.builders = [];
    rows.cron_tasks = [];
    expect(validateRows(rows, WS, ALL_CARRIED)).toMatchObject({ ok: true, adjustments: [], startsFresh: [] });
  });

  it('checks only the rows when the files are not in place yet (carried is null)', () => {
    const result = validateRows(raw(), WS, null);
    expect(result).toMatchObject({ ok: true, adjustments: [] });
    if (result.ok) expect(result.rows.architect.map((a) => a.session_id)).toEqual([MAIN_SESSION, OPS_SESSION, null]);
  });
});

// ============================================================================
// I2a: one test per rule
// ============================================================================

describe('Spec 2104 row validation: shape (I2a)', () => {
  it('refuses rows.json that is not an object', () => {
    onlyRefusal([], 'rows.json', null, 'shape');
  });

  it('refuses an unknown part and a missing part', () => {
    const rows = raw();
    delete rows.cron_tasks;
    rows.terminal_sessions = [];
    const refusal = onlyRefusal(rows, 'rows.json', null, 'shape');
    expect(refusal.message).toContain('an unknown part "terminal_sessions"');
    expect(refusal.message).toContain('no "cron_tasks" part');
  });

  it('refuses a part that is not a list', () => {
    const rows = raw();
    rows.builders = {};
    onlyRefusal(rows, 'builders', null, 'shape');
  });

  it('refuses a row that is not an object', () => {
    const rows = raw();
    rows.cron_tasks.push('nightly');
    onlyRefusal(rows, 'cron_tasks', '#3', 'shape');
  });

  it('refuses an unknown column, naming it', () => {
    const rows = raw();
    rows.architect[0].pid = 4242;
    const refusal = onlyRefusal(rows, 'architect', 'main', 'unknown-column');
    expect(refusal.message).toContain('"pid"');
  });

  it('refuses a missing column, naming it', () => {
    const rows = raw();
    delete rows.builders[1].branch;
    const refusal = onlyRefusal(rows, 'builders', 'task-Ab_3', 'missing-column');
    expect(refusal.message).toContain('"branch"');
  });

  it('refuses a missing column in known_workspaces', () => {
    const rows = raw();
    delete rows.known_workspaces.address_name;
    onlyRefusal(rows, 'known_workspaces', WS, 'missing-column');
  });

  it('refuses a value of the wrong type: a number for text, null where the schema needs text, a non-flag enabled', () => {
    const number = raw();
    number.architect[1].cmd = 7;
    expect(onlyRefusal(number, 'architect', 'ops', 'type').message).toContain('"cmd" must be text');

    const nulled = raw();
    nulled.builders[0].branch = null;
    onlyRefusal(nulled, 'builders', 'spir-7', 'type');

    const flag = raw();
    flag.cron_tasks[0].enabled = 2;
    expect(onlyRefusal(flag, 'cron_tasks', 'nightly', 'type').message).toContain('1 or 0');

    const boolean = raw();
    boolean.cron_tasks[1].enabled = false;
    onlyRefusal(boolean, 'cron_tasks', 'backup', 'type');
  });

  it('refuses an oversized value: text over 64 KiB, and task_text over 1 MiB', () => {
    const text = raw();
    text.architect[0].cmd = 'c'.repeat(MAX_TEXT_BYTES + 1);
    expect(onlyRefusal(text, 'architect', 'main', 'size').message).toContain(`${MAX_TEXT_BYTES + 1} bytes`);

    const multibyte = raw();
    multibyte.builders[1].name = 'é'.repeat(MAX_TEXT_BYTES / 2 + 1);
    onlyRefusal(multibyte, 'builders', 'task-Ab_3', 'size');

    const task = raw();
    task.builders[0].task_text = 't'.repeat(MAX_TASK_TEXT_BYTES + 1);
    onlyRefusal(task, 'builders', 'spir-7', 'size');
  });
});

describe('Spec 2104 row validation: one workspace (I2a)', () => {
  it('refuses a builder row with a second workspace_path', () => {
    const rows = raw();
    rows.builders[1].workspace_path = '/work/elsewhere';
    rows.builders[1].worktree = `${WS}/.builders/task-Ab_3`;
    const refusal = onlyRefusal(rows, 'builders', 'task-Ab_3', 'workspace-path');
    expect(refusal.message).toContain('/work/elsewhere');
  });

  it('refuses a known_workspaces row for another path, even one spelled with a trailing slash', () => {
    const rows = raw();
    rows.known_workspaces.workspace_path = `${WS}/`;
    onlyRefusal(rows, 'known_workspaces', `${WS}/`, 'workspace-path');
  });
});

describe('Spec 2104 row validation: enums and names (I2a)', () => {
  it('refuses an out-of-enum status and type', () => {
    const status = raw();
    status.builders[0].status = 'running';
    expect(onlyRefusal(status, 'builders', 'spir-7', 'enum').message).toContain('"status"');

    const type = raw();
    type.builders[0].type = 'ghost';
    expect(onlyRefusal(type, 'builders', 'spir-7', 'enum').message).toContain('"type"');
  });

  it('refuses a bad architect name', () => {
    for (const bad of ['Ops', 'ops sib', 'manager', '-x', 'a'.repeat(65)]) {
      const rows = raw();
      rows.architect[1].id = bad;
      rows.builders[0].spawned_by_architect = null;
      expect(refusalsOf(rows).map((r) => [r.table, r.rule])).toEqual([['architect', 'agent-name']]);
    }
  });

  it('refuses a bad builder id: the manager word, a kind word, a colon, spaces or a control character', () => {
    for (const bad of ['manager', 'architect', 'arch', 'ws:spir-7', ' spir-7', 'spir\u001b-7']) {
      const rows = raw();
      rows.builders[1].id = bad;
      const refusals = refusalsOf(rows);
      expect(refusals.map((r) => [r.table, r.rule])).toEqual([['builders', 'agent-name']]);
      expect(refusals[0].message).not.toContain('\u001b');
    }
  });

  it('refuses a bad address name: invalid, reserved, or not stored lower-cased', () => {
    for (const bad of ['my repo', 'architect', 'MyRepo']) {
      const rows = raw();
      rows.known_workspaces.address_name = bad;
      onlyRefusal(rows, 'known_workspaces', WS, 'address-name');
    }
  });

  it('refuses a session_id that is not a UUID', () => {
    for (const bad of ['not-a-session', 'ABCDEF12-1111-4111-8111-111111111111', `${MAIN_SESSION}/../x`]) {
      const rows = raw();
      rows.architect[0].session_id = bad;
      onlyRefusal(rows, 'architect', 'main', 'session-id');
    }
  });
});

describe('Spec 2104 row validation: containment and references (I2a)', () => {
  it('refuses a worktree outside the workspace, including a sibling that shares its prefix', () => {
    for (const outside of ['/work/other/.builders/spir-7', '/work/repo-other/.builders/spir-7', WS, `${WS}/../escape`, `${WS}/.builders/spir-7/`, 'relative/path']) {
      const rows = raw();
      rows.builders[0].worktree = outside;
      expect(refusalsOf(rows).map((r) => [r.table, r.row, r.rule])).toEqual([['builders', 'spir-7', 'containment']]);
    }
  });

  it('refuses a dangling spawned_by_architect', () => {
    const rows = raw();
    rows.builders[1].spawned_by_architect = 'gone';
    expect(onlyRefusal(rows, 'builders', 'task-Ab_3', 'reference').message).toContain('gone');
  });
});

describe('Spec 2104 row validation: uniqueness (I2a)', () => {
  it('refuses a duplicate architect id, builder id and cron task name', () => {
    const architect = raw();
    architect.architect.push({ ...architect.architect[1] });
    onlyRefusal(architect, 'architect', 'ops', 'duplicate');

    const builder = raw();
    builder.builders.push({ ...builder.builders[0] });
    onlyRefusal(builder, 'builders', 'spir-7', 'duplicate');

    const task = raw();
    task.cron_tasks.push({ task_name: 'nightly', enabled: 0 });
    onlyRefusal(task, 'cron_tasks', 'nightly', 'duplicate');
  });
});

describe('Spec 2104 row validation: every refusal at once', () => {
  it('lists every broken rule across tables in one answer', () => {
    const rows = raw();
    rows.architect[0].session_id = 'nope';
    rows.builders[0].status = 'running';
    rows.builders[1].worktree = '/elsewhere';
    rows.cron_tasks[1].task_name = 'nightly';
    expect(refusalsOf(rows).map((r) => [r.table, r.rule])).toEqual([
      ['architect', 'session-id'],
      ['builders', 'enum'],
      ['builders', 'containment'],
      ['cron_tasks', 'duplicate'],
    ]);
  });
});

// ============================================================================
// C8
// ============================================================================

describe('Spec 2104 row validation: consistency with the carried conversations (C8)', () => {
  it('clears main\'s session when its transcript was not carried; main still imports and starts fresh', () => {
    const result = validateRows(raw(), WS, { workspaceSessions: new Set([OPS_SESSION]) });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.rows.architect.find((a) => a.id === 'main')?.session_id).toBeNull();
    expect(result.adjustments).toEqual([
      expect.objectContaining({ table: 'architect', row: 'main', change: 'session-cleared' }),
    ]);
    expect(result.startsFresh).toEqual(['main', 'cx']);
  });

  it('leaves out a session-capable sibling whose conversation was not carried, says how to add it, and hands its builders to main', () => {
    const result = validateRows(raw(), WS, { workspaceSessions: new Set([MAIN_SESSION]) });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.rows.architect.map((a) => a.id)).toEqual(['main', 'cx']);
    expect(result.rows.builders.find((b) => b.id === 'spir-7')?.spawned_by_architect).toBeNull();
    expect(result.adjustments.map((a) => [a.table, a.row, a.change])).toEqual([
      ['architect', 'ops', 'left-out'],
      ['builders', 'spir-7', 'spawner-cleared'],
    ]);
    expect(result.adjustments[0].reason).toContain('afx workspace add-architect --name ops');
  });

  it('leaves out a session-capable sibling that has no stored session at all', () => {
    const rows = raw();
    rows.architect[1].session_id = null;
    const result = validateRows(rows, WS, ALL_CARRIED);
    expect(result.ok && result.adjustments.map((a) => [a.row, a.change])).toEqual([['ops', 'left-out'], ['spir-7', 'spawner-cleared']]);
  });

  it('keeps a sibling on a harness without session capability, clearing a session it cannot resume', () => {
    const rows = raw();
    rows.architect[2].session_id = CX_SESSION;
    const result = validateRows(rows, WS, ALL_CARRIED);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.rows.architect.find((a) => a.id === 'cx')).toMatchObject({ session_id: null });
    expect(result.adjustments.map((a) => [a.row, a.change])).toEqual([['cx', 'session-cleared']]);
  });
});

// ============================================================================
// Carried transcripts
// ============================================================================

describe('Spec 2104 carried transcripts', () => {
  it('reads session ids from transcript names only', () => {
    expect(transcriptSessionId(`${MAIN_SESSION}.jsonl`)).toBe(MAIN_SESSION);
    expect(transcriptSessionId('notes.txt')).toBeNull();
    expect(transcriptSessionId('.jsonl')).toBeNull();
    expect(transcriptSessionId(`sub/${MAIN_SESSION}.jsonl`)).toBeNull();
  });

  it('counts only transcript files directly in the workspace path\'s own folder', () => {
    const own = encodeClaudeProjectDir(WS);
    const sessions = carriedWorkspaceSessions(WS, [
      { part: 'conversations', type: 'file', relPath: `${own}/${MAIN_SESSION}.jsonl` },
      { part: 'conversations', type: 'directory', relPath: `${own}/${MAIN_SESSION}` },
      { part: 'conversations', type: 'file', relPath: `${own}/${MAIN_SESSION}/subagent.jsonl` },
      { part: 'conversations', type: 'file', relPath: `${encodeClaudeProjectDir(`${WS}/.builders/spir-7`)}/${OPS_SESSION}.jsonl` },
      { part: 'workspace', type: 'file', relPath: `${own}/${CX_SESSION}.jsonl` },
    ]);
    expect([...sessions]).toEqual([MAIN_SESSION]);
  });
});

// ============================================================================
// F2
// ============================================================================

describe('Spec 2104 trust list (F2)', () => {
  const KNOWN = [WS, `${WS}/.builders/spir-7`];

  it('accepts a valid list and offers only the paths the source had trusted', () => {
    expect(validateTrustList([
      { harness: 'claude', path: WS, trusted: true },
      { harness: 'claude', path: `${WS}/.builders/spir-7`, trusted: false },
    ], KNOWN)).toEqual({ ok: true, offer: [WS] });
    expect(validateTrustList([], KNOWN)).toEqual({ ok: true, offer: [] });
  });

  it('refuses a path outside the archive\'s known paths', () => {
    const result = validateTrustList([{ harness: 'claude', path: '/home/someone', trusted: true }], KNOWN);
    expect(result.ok).toBe(false);
    expect(!result.ok && result.refusals[0]).toContain('/home/someone is not a known path');
  });

  it('refuses a duplicate path', () => {
    const result = validateTrustList([
      { harness: 'claude', path: WS, trusted: true },
      { harness: 'claude', path: WS, trusted: false },
    ], KNOWN);
    expect(!result.ok && result.refusals).toEqual([expect.stringContaining('appears more than once')]);
  });

  it('refuses a non-boolean, another harness, a missing key and a list that is not one', () => {
    const nonBoolean = validateTrustList([{ harness: 'claude', path: WS, trusted: 'yes' }], KNOWN);
    expect(!nonBoolean.ok && nonBoolean.refusals).toEqual([expect.stringContaining('"trusted" must be true or false')]);
    const codex = validateTrustList([{ harness: 'codex', path: WS, trusted: true }], KNOWN);
    expect(!codex.ok && codex.refusals).toEqual([expect.stringContaining('only Claude Code trust travels')]);
    expect(validateTrustList([{ harness: 'claude', path: WS }], KNOWN).ok).toBe(false);
    expect(validateTrustList({}, KNOWN).ok).toBe(false);
  });

  it('takes as known paths the workspace, each builder row\'s worktree, and each .builders folder holding .git', () => {
    const known = knownPathsInArchive(WS, [`${WS}/.builders/spir-7`], [
      { part: 'workspace', relPath: '.builders' },
      { part: 'workspace', relPath: '.builders/zz-9/.git' },
      { part: 'workspace', relPath: '.builders/plain/README.md' },
      { part: 'workspace', relPath: '.builders/aa-1/.git' },
      { part: 'workspace', relPath: '.builders/aa-1/.git/HEAD' },
      { part: 'workspace', relPath: 'sub/.builders/deep/.git' },
      { part: 'conversations', relPath: '.builders/conv/.git' },
    ]);
    expect(known).toEqual([WS, `${WS}/.builders/spir-7`, `${WS}/.builders/aa-1`, `${WS}/.builders/zz-9`]);
  });
});

// ============================================================================
// I3, and the source
// ============================================================================

describe('Spec 2104 workspace path (I3)', () => {
  it('refuses a Windows path, saying it cannot exist here', () => {
    for (const windows of ['C:\\Users\\x\\repo', 'C:/Users/x/repo', 'd:', '\\\\server\\share\\repo']) {
      expect(workspacePathRefusal(windows)).toContain('is a Windows path, which cannot exist on this machine');
    }
  });

  it('refuses a relative path, the root, a path not in its plain form, a builder worktree and a non-string', () => {
    expect(workspacePathRefusal('work/repo')).toContain('not an absolute path');
    expect(workspacePathRefusal('/')).toContain('root directory');
    for (const unplain of ['/work//repo', '/work/./repo', '/work/x/../repo', '/work/repo/']) {
      expect(workspacePathRefusal(unplain)).toContain('plain form');
    }
    expect(workspacePathRefusal('/work/repo/.builders/spir-7')).toContain('builder worktree');
    expect(workspacePathRefusal(42)).toContain('missing');
  });

  it('accepts a plain absolute POSIX path, a backslash in a file name included', () => {
    expect(workspacePathRefusal(WS)).toBeNull();
    expect(workspacePathRefusal('/work/odd\\name')).toBeNull();
    expect(workspacePathRefusal('/work/caf\u00e9 repo')).toBeNull();
  });

  it('refuses rows whose workspace path is a Windows path', () => {
    const result = validateRows(raw(), 'C:\\work\\repo', ALL_CARRIED);
    expect(!result.ok && result.refusals.map((r) => [r.table, r.rule])).toEqual([['rows.json', 'workspace-path']]);
  });
});

describe('Spec 2104 source and export time', () => {
  const SOURCE = { towerId: 'tw-1', towerSlug: 'far', hostname: 'far.example.invalid' };
  const AT = '2026-12-08T01:15:00.000Z';

  it('accepts a printable source and an export time as export writes it', () => {
    expect(sourceRefusal(SOURCE, AT)).toBeNull();
    expect(sourceRefusal({ towerId: null, towerSlug: null, hostname: 'h' }, AT)).toBeNull();
  });

  it('refuses a control character or an empty or overlong field, since it is written into a terminal', () => {
    expect(sourceRefusal({ ...SOURCE, hostname: 'far\u001b[201~' }, AT)).toContain('source.hostname');
    expect(sourceRefusal({ ...SOURCE, towerSlug: '' }, AT)).toContain('source.towerSlug');
    expect(sourceRefusal({ ...SOURCE, towerId: 'x'.repeat(256) }, AT)).toContain('source.towerId');
  });

  it('refuses an export time that is not ISO 8601 as export writes it', () => {
    expect(sourceRefusal(SOURCE, 'yesterday')).toContain('exportedAt');
    expect(sourceRefusal(SOURCE, '2026-12-08')).toContain('exportedAt');
  });
});

// ============================================================================
// One definition, held together
// ============================================================================

describe('Spec 2104 validation agrees with export and the schema', () => {
  it('types exactly the columns export carries', () => {
    for (const table of Object.keys(EXPORT_COLUMNS) as Array<keyof typeof EXPORT_COLUMNS>) {
      expect(Object.keys(COLUMN_TYPES[table]).sort()).toEqual([...EXPORT_COLUMNS[table]].sort());
    }
  });

  it('allows exactly the status and type values the schema\'s CHECKs allow', () => {
    const builders = /CREATE TABLE IF NOT EXISTS builders \(([\s\S]*?)\n\);/.exec(GLOBAL_SCHEMA)?.[1] ?? '';
    const check = (column: string): string[] => {
      const match = new RegExp(`CHECK\\(${column} IN \\(([^)]*)\\)\\)`).exec(builders);
      if (match === null) throw new Error(`no CHECK for ${column} in GLOBAL_SCHEMA`);
      return match[1].split(',').map((v) => v.trim().replace(/^'|'$/g, ''));
    };
    expect([...BUILDER_STATUSES]).toEqual(check('status'));
    expect([...BUILDER_TYPES]).toEqual(check('type'));
  });
});

// ============================================================================
// C3 text
// ============================================================================

describe('Spec 2104 first message (C3)', () => {
  const SOURCE = { towerId: null, towerSlug: null, hostname: 'far.example.invalid' };

  it('names the copy, the architect and the source, with the scheduled-task paragraph when carried', () => {
    const text = firstMessageText({ architect: 'main', source: SOURCE, exportedAt: '2026-12-08T01:15:00.000Z', carried: true });
    expect(text).toContain('You are a copy of architect main of this workspace, resumed from an export of far.example.invalid (not connected to Codev Cloud) taken 2026-12-08T01:15:00.000Z');
    expect(text).toContain('The original may still be live');
    expect(text).toContain('CronList');
    expect(text).toContain('afx workspace cutover');
  });

  it('leaves the scheduled-task paragraph out when the conversation was not carried', () => {
    const text = firstMessageText({ architect: 'cx', source: { ...SOURCE, towerSlug: 'far' }, exportedAt: '2026-12-08T01:15:00.000Z', carried: false });
    expect(text).toContain('You are a copy of architect cx of this workspace, started fresh from an export of far taken');
    expect(text).not.toContain('CronList');
    expect(text).not.toContain('scheduled tasks');
  });
});
