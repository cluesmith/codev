/**
 * Spec 2458: a builder's estimate record. The figure is one of eleven, written by porch to
 * `local/estimate.json` beside `status.yaml`, and read back whole or not at all.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  ESTIMATE_VALUES,
  MAX_ESTIMATE_FILE_BYTES,
  estimatePath,
  isEstimateValue,
  parseEstimateArg,
  readEstimate,
  writeEstimate,
} from '../lib/builder-estimate.js';
import { isUtcInstant, namesARealTime } from '../lib/utc-instant.js';

let projectDir: string;

beforeEach(() => {
  projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'spec-2458-estimate-'));
});

afterEach(() => {
  fs.rmSync(projectDir, { recursive: true, force: true });
});

function writeRaw(content: string): void {
  fs.mkdirSync(path.dirname(estimatePath(projectDir)), { recursive: true });
  fs.writeFileSync(estimatePath(projectDir), content);
}

describe('the eleven figures', () => {
  it('are 0 to 100 in tens', () => {
    expect(ESTIMATE_VALUES).toEqual([0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100]);
    expect(isEstimateValue(40)).toBe(true);
    for (const bad of [45, -10, 110, '40', NaN, null, undefined, 40.0001]) expect(isEstimateValue(bad)).toBe(false);
  });

  it('parseEstimateArg accepts each as plain digits', () => {
    for (const value of ESTIMATE_VALUES) expect(parseEstimateArg(String(value))).toBe(value);
  });

  it('parseEstimateArg refuses everything else', () => {
    for (const bad of ['45', '40%', '-10', '110', '040', '00', '4e1', '', ' 40', '40 ', '40.0', '+40', 'forty', '1000']) {
      expect(parseEstimateArg(bad), bad).toBeNull();
    }
  });
});

describe('readEstimate', () => {
  it('reads a valid record whole', () => {
    writeRaw('{"estimate":40,"setAt":"2026-12-18T16:20:00.000Z","estimateChangedAt":"2026-12-18T16:00:00.000Z"}\n');
    expect(readEstimate(projectDir)).toEqual({
      estimate: 40,
      setAt: '2026-12-18T16:20:00.000Z',
      estimateChangedAt: '2026-12-18T16:00:00.000Z',
    });
  });

  it('reads a record written before Spec 2492 with its change time equal to its setAt', () => {
    writeRaw('{"estimate":40,"setAt":"2026-12-18T16:20:00.000Z"}\n');
    expect(readEstimate(projectDir)).toEqual({
      estimate: 40,
      setAt: '2026-12-18T16:20:00.000Z',
      estimateChangedAt: '2026-12-18T16:20:00.000Z',
    });
  });

  it.each([
    ['null', 'null'],
    ['a number', '1766075000000'],
    ['a zoned time', '"2026-12-18T17:20:00+01:00"'],
    ['an impossible time', '"2026-02-30T16:20:00.000Z"'],
    ['text', '"yesterday"'],
  ])('is null when estimateChangedAt is %s', (_name, value) => {
    writeRaw(`{"estimate":40,"setAt":"2026-12-18T16:20:00.000Z","estimateChangedAt":${value}}\n`);
    expect(readEstimate(projectDir)).toBeNull();
  });

  it('is null with no file, or no local folder', () => {
    expect(readEstimate(projectDir)).toBeNull();
    expect(readEstimate(path.join(projectDir, 'absent'))).toBeNull();
  });

  it('is null for a file over the size cap', () => {
    const padded = `{"estimate":40,"setAt":"2026-12-18T16:20:00.000Z","pad":"${'x'.repeat(MAX_ESTIMATE_FILE_BYTES)}"}`;
    writeRaw(padded);
    expect(readEstimate(projectDir)).toBeNull();
  });

  it('is null for a directory where the file should be', () => {
    fs.mkdirSync(estimatePath(projectDir), { recursive: true });
    expect(readEstimate(projectDir)).toBeNull();
  });

  it.each([
    ['invalid JSON', '{"estimate":40,'],
    ['an array', '[40,"2026-12-18T16:20:00.000Z"]'],
    ['a bare number', '40'],
    ['null', 'null'],
    ['a figure off the step', '{"estimate":45,"setAt":"2026-12-18T16:20:00.000Z"}'],
    ['a figure as a string', '{"estimate":"40","setAt":"2026-12-18T16:20:00.000Z"}'],
    ['a negative figure', '{"estimate":-10,"setAt":"2026-12-18T16:20:00.000Z"}'],
    ['a figure over 100', '{"estimate":110,"setAt":"2026-12-18T16:20:00.000Z"}'],
    ['no figure', '{"setAt":"2026-12-18T16:20:00.000Z"}'],
    ['a forged frame as the figure', '{"estimate":"40] ###","setAt":"2026-12-18T16:20:00.000Z"}'],
    ['no time', '{"estimate":40}'],
    ['a time as a number', '{"estimate":40,"setAt":1734500000}'],
    ['a zoned time', '{"estimate":40,"setAt":"2026-12-18T16:20:00+02:00"}'],
    ['an impossible time', '{"estimate":40,"setAt":"2026-02-30T10:00:00Z"}'],
    ['words for a time', '{"estimate":40,"setAt":"yesterday"}'],
  ])('is null for %s, never half a record', (_name, content) => {
    writeRaw(content);
    expect(readEstimate(projectDir)).toBeNull();
  });
});

describe('writeEstimate', () => {
  const now = new Date('2026-12-18T16:20:00.000Z');

  it('writes the record and the folder that ignores itself', () => {
    const record = writeEstimate(projectDir, 40, now);
    expect(record).toEqual({ estimate: 40, setAt: '2026-12-18T16:20:00.000Z', estimateChangedAt: '2026-12-18T16:20:00.000Z' });
    expect(fs.readFileSync(estimatePath(projectDir), 'utf-8')).toBe(
      '{"estimate":40,"setAt":"2026-12-18T16:20:00.000Z","estimateChangedAt":"2026-12-18T16:20:00.000Z"}\n',
    );
    expect(fs.readFileSync(path.join(projectDir, 'local', '.gitignore'), 'utf-8')).toBe('*\n');
    expect(readEstimate(projectDir)).toEqual(record);
  });

  it('writes the .gitignore once and never rewrites it', () => {
    writeEstimate(projectDir, 40, now);
    const gitignore = path.join(projectDir, 'local', '.gitignore');
    fs.writeFileSync(gitignore, '*\n# kept\n');
    writeEstimate(projectDir, 50, now);
    expect(fs.readFileSync(gitignore, 'utf-8')).toBe('*\n# kept\n');
  });

  it('replaces the record whole, down as well as up, and leaves no temporary file', () => {
    writeEstimate(projectDir, 60, now);
    writeEstimate(projectDir, 30, new Date('2026-12-18T17:00:00.000Z'));
    expect(readEstimate(projectDir)).toEqual({
      estimate: 30,
      setAt: '2026-12-18T17:00:00.000Z',
      estimateChangedAt: '2026-12-18T17:00:00.000Z',
    });
    expect(fs.readdirSync(path.join(projectDir, 'local')).sort()).toEqual(['.gitignore', 'estimate.json']);
  });

  it('moves the change time only when the figure changes (Spec 2492)', () => {
    const t1 = new Date('2026-12-18T16:00:00.000Z');
    const t2 = new Date('2026-12-18T16:30:00.000Z');
    const t3 = new Date('2026-12-18T17:00:00.000Z');
    expect(writeEstimate(projectDir, 40, t1)).toEqual({ estimate: 40, setAt: t1.toISOString(), estimateChangedAt: t1.toISOString() });
    expect(writeEstimate(projectDir, 40, t2)).toEqual({ estimate: 40, setAt: t2.toISOString(), estimateChangedAt: t1.toISOString() });
    expect(readEstimate(projectDir)).toEqual({ estimate: 40, setAt: t2.toISOString(), estimateChangedAt: t1.toISOString() });
    expect(writeEstimate(projectDir, 50, t3)).toEqual({ estimate: 50, setAt: t3.toISOString(), estimateChangedAt: t3.toISOString() });
  });

  it('keeps an old record\'s setAt as the change time when the same figure is set again', () => {
    writeRaw('{"estimate":40,"setAt":"2026-12-18T16:00:00.000Z"}\n');
    const record = writeEstimate(projectDir, 40, new Date('2026-12-18T16:30:00.000Z'));
    expect(record.estimateChangedAt).toBe('2026-12-18T16:00:00.000Z');
  });

  it('moves the change time when the previous record cannot be read', () => {
    writeRaw('{"estimate":40,"setAt":"2026-12-18T16:00:00.000Z","estimateChangedAt":7}\n');
    const record = writeEstimate(projectDir, 40, new Date('2026-12-18T16:30:00.000Z'));
    expect(record.estimateChangedAt).toBe('2026-12-18T16:30:00.000Z');
  });

  it('refuses a figure outside the eleven and writes nothing', () => {
    expect(() => writeEstimate(projectDir, 45, now)).toThrow(/0, 10, 20/);
    expect(fs.existsSync(path.join(projectDir, 'local'))).toBe(false);
  });
});

describe('a real UTC instant (moved from the peer reads unchanged)', () => {
  it('names real times and refuses impossible ones', () => {
    expect(isUtcInstant('2026-12-18T16:20:00.000Z')).toBe(true);
    expect(isUtcInstant('2026-12-18T16:20:00Z')).toBe(true);
    expect(isUtcInstant('2028-02-29T00:00:00Z')).toBe(true);
    expect(isUtcInstant('2026-02-29T00:00:00Z')).toBe(false);
    expect(isUtcInstant('2026-12-18T24:00:00Z')).toBe(false);
    expect(isUtcInstant('2026-12-18T16:20:00+02:00')).toBe(false);
    expect(namesARealTime('2026-12-18T16:20:00+02:00')).toBe(true);
  });
});
