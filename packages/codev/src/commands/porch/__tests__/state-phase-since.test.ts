/**
 * Spec 2492: porch records when the current phase began (`phase_since`), in the one state writer.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { tmpdir } from 'node:os';
import * as yaml from 'js-yaml';
import { readState, writeState, createInitialState } from '../state.js';
import type { ProjectState, Protocol } from '../types.js';

const protocol: Protocol = {
  name: 'aspir',
  version: '1.0.0',
  phases: [
    { id: 'specify', name: 'Specify', next: 'plan' },
    { id: 'plan', name: 'Plan', next: 'implement' },
    { id: 'implement', name: 'Implement', next: 'review' },
    { id: 'review', name: 'Review', gate: 'pr', next: null },
  ],
};

const T1 = '2026-12-19T10:00:00.000Z';
const T2 = '2026-12-19T11:00:00.000Z';
const T3 = '2026-12-19T12:00:00.000Z';

let dir: string;
let statusPath: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(tmpdir(), 'porch-phase-since-'));
  statusPath = path.join(dir, 'codev', 'projects', '7-thing', 'status.yaml');
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  fs.rmSync(dir, { recursive: true, force: true });
});

function writeAt(iso: string, state: ProjectState): void {
  vi.setSystemTime(new Date(iso));
  writeState(statusPath, state);
}

function stored(): Record<string, unknown> {
  return yaml.load(fs.readFileSync(statusPath, 'utf-8')) as Record<string, unknown>;
}

describe('phase_since (Spec 2492)', () => {
  it('is set by the first write (init: there is no file to replace)', () => {
    writeAt(T1, createInitialState(protocol, '7', 'thing'));
    expect(readState(statusPath).phase_since).toBe(T1);
  });

  it('is kept by a write that leaves the phase and plan phase alone', () => {
    writeAt(T1, createInitialState(protocol, '7', 'thing'));
    const state = readState(statusPath);
    state.iteration = 2;
    writeAt(T2, state);
    expect(readState(statusPath).phase_since).toBe(T1);
    expect(readState(statusPath).updated_at).toBe(T2);
  });

  it('moves when the protocol phase changes', () => {
    writeAt(T1, createInitialState(protocol, '7', 'thing'));
    const state = readState(statusPath);
    state.phase = 'plan';
    writeAt(T2, state);
    expect(readState(statusPath).phase_since).toBe(T2);
  });

  it('moves when the plan phase advances, and when it rolls back', () => {
    writeAt(T1, { ...createInitialState(protocol, '7', 'thing'), phase: 'implement', current_plan_phase: 'one' });
    const advanced = readState(statusPath);
    advanced.current_plan_phase = 'two';
    writeAt(T2, advanced);
    expect(readState(statusPath).phase_since).toBe(T2);

    const rolledBack = readState(statusPath);
    rolledBack.current_plan_phase = 'one';
    writeAt(T3, rolledBack);
    expect(readState(statusPath).phase_since).toBe(T3);
  });

  it('moves when the plan phase goes from one to none', () => {
    writeAt(T1, { ...createInitialState(protocol, '7', 'thing'), phase: 'implement', current_plan_phase: 'two' });
    const state = readState(statusPath);
    state.current_plan_phase = null;
    writeAt(T2, state);
    expect(readState(statusPath).phase_since).toBe(T2);
  });

  it('stays absent in a file written before it, while the phase is unchanged; a change then sets it', () => {
    writeAt(T1, createInitialState(protocol, '7', 'thing'));
    const old = stored();
    delete old.phase_since;
    fs.writeFileSync(statusPath, yaml.dump(old));

    const state = readState(statusPath);
    expect(state.phase_since).toBeUndefined();
    writeAt(T2, state);
    expect(stored()).not.toHaveProperty('phase_since');

    const next = readState(statusPath);
    next.phase = 'plan';
    writeAt(T3, next);
    expect(readState(statusPath).phase_since).toBe(T3);
  });

  it('counts a file that cannot be read as a state as a change', () => {
    fs.mkdirSync(path.dirname(statusPath), { recursive: true });
    fs.writeFileSync(statusPath, ': not yaml: [');
    const state = { ...createInitialState(protocol, '7', 'thing'), phase_since: T1 };
    writeAt(T2, state);
    expect(readState(statusPath).phase_since).toBe(T2);
  });

  it('does not count the stored "complete" read as "verified" as a change', () => {
    writeAt(T1, { ...createInitialState(protocol, '7', 'thing'), phase: 'verified' });
    const old = stored();
    old.phase = 'complete';
    fs.writeFileSync(statusPath, yaml.dump(old));

    const state = readState(statusPath);
    expect(state.phase).toBe('verified');
    writeAt(T2, state);
    expect(readState(statusPath).phase_since).toBe(T1);
  });
});
