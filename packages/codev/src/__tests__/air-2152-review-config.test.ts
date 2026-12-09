/**
 * #2152 — the two config keys behind SPIR/ASPIR's review shape.
 *
 * `porch.maxIterations` gives a project more review rounds without forking protocol.json, and is
 * validated when config is loaded, like `porch.consultation`. `namesReviewType` is the rule that
 * turns on a review the protocol marks `opt_in`: only a `modelsByType` key naming its type does.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import { loadConfig } from '../lib/config.js';
import { namesReviewType } from '../lib/consult-lanes.js';
import { configuredMaxIterations, validateMaxIterationsConfig } from '../lib/review-rounds.js';

const REPO = path.resolve(import.meta.dirname, '../../../..');

let root: string;
let origHome: string | undefined;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'review-config-2152-'));
  origHome = process.env.HOME;
  process.env.HOME = path.join(root, 'home');
  fs.mkdirSync(process.env.HOME, { recursive: true });
  const dir = path.join(root, 'codev/protocols/spir');
  fs.mkdirSync(dir, { recursive: true });
  fs.copyFileSync(path.join(REPO, 'codev-skeleton/protocols/spir/protocol.json'), path.join(dir, 'protocol.json'));
});

afterEach(() => {
  process.env.HOME = origHome;
  fs.rmSync(root, { recursive: true, force: true });
});

function loadWith(porch: Record<string, unknown>) {
  fs.mkdirSync(path.join(root, '.codev'), { recursive: true });
  fs.writeFileSync(path.join(root, '.codev/config.json'), JSON.stringify({ porch }));
  return loadConfig(root);
}

describe('porch.maxIterations', () => {
  it('accepts rounds for any phase of the protocol that runs reviews, and resolves by canonical name', () => {
    const config = loadWith({ maxIterations: { spider: { specify: 3, plan: 2, implement: 2, review: 4 } } });
    expect(configuredMaxIterations(config.porch?.maxIterations, 'spir', 'specify', root)).toBe(3);
    expect(configuredMaxIterations(config.porch?.maxIterations, 'spir', 'review', root)).toBe(4);
    expect(configuredMaxIterations(config.porch?.maxIterations, 'aspir', 'specify', root)).toBeUndefined();
  });

  it.each([
    ['a non-object', [1], /expected an object mapping protocol name/],
    ['an unknown protocol', { nope: { specify: 2 } }, /Unknown protocol "nope" in porch.maxIterations/],
    ['a phase that runs no reviews', { spir: { verify: 2 } }, /Unknown phase "verify" in porch.maxIterations.spir.*"specify", "plan", "implement", "review"/],
    ['zero rounds', { spir: { specify: 0 } }, /porch.maxIterations.spir.specify: expected a whole number of rounds, 1 or more, got 0/],
    ['a fraction', { spir: { plan: 1.5 } }, /got 1.5/],
    ['an alias beside its canonical name', { spir: { specify: 2 }, spider: { plan: 2 } }, /both "spir" and "spider", which are the same protocol/],
  ])('rejects %s when config is loaded', (_name, value, error) => {
    expect(() => loadWith({ maxIterations: value })).toThrow(error);
  });

  it('says so when the protocol it names cannot be read, rather than listing no phases', () => {
    fs.writeFileSync(path.join(root, 'codev/protocols/spir/protocol.json'), '{ not json');
    expect(() => validateMaxIterationsConfig({ spir: { specify: 2 } }, root)).toThrow(
      /Cannot check porch.maxIterations.spir: the protocol.json of "spir" could not be found or read/,
    );
  });

  it('is validated only when present', () => {
    expect(() => validateMaxIterationsConfig(undefined, root)).not.toThrow();
  });
});

describe('namesReviewType — what turns an opt-in review on', () => {
  it('a modelsByType key for the type, scoped to the protocol (alias too) or workspace-wide', () => {
    expect(namesReviewType({ byProtocol: { spir: { modelsByType: { impl: ['codex'] } } } }, 'spir', 'impl', root)).toBe(true);
    expect(namesReviewType({ byProtocol: { spider: { modelsByType: { impl: 'none' } } } }, 'spir', 'impl', root)).toBe(true);
    expect(namesReviewType({ modelsByType: { impl: ['claude'] } }, 'spir', 'impl', root)).toBe(true);
  });

  it('not the models keys, another type, or another protocol', () => {
    expect(namesReviewType(undefined, 'spir', 'impl', root)).toBe(false);
    expect(namesReviewType({ models: ['codex'], byProtocol: { spir: { models: ['codex'] } } }, 'spir', 'impl', root)).toBe(false);
    expect(namesReviewType({ modelsByType: { pr: ['codex'] } }, 'spir', 'impl', root)).toBe(false);
    expect(namesReviewType({ byProtocol: { pir: { modelsByType: { impl: ['codex'] } } } }, 'spir', 'impl', root)).toBe(false);
  });
});
