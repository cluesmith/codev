/**
 * Spec 2104 (plan phase 2, "Never in the archive"): the workspace credential deny list,
 * `.env*` files, and the dependency and build folder names.
 *
 * Every pattern matches its spec example and the near misses do not: `key.pub` is kept,
 * `id_ed25519` is excluded, an `.npmrc` with only `registry=` is kept and one with
 * `_authToken=` is excluded.
 */

import { describe, it, expect } from 'vitest';
import {
  DEPENDENCY_FOLDER_NAMES, credentialFileRule, isEnvFile,
} from '../lib/workspace-archive/exclusions.js';

const noContent = () => {
  throw new Error('content read for a file whose name decides');
};

describe('Spec 2104 credential deny list', () => {
  it.each([
    ['certs/server.pem', '*.pem'],
    ['deploy/tls.key', '*.key'],
    ['signing/cert.p12', '*.p12'],
    ['signing/cert.pfx', '*.pfx'],
    ['android/app.jks', '*.jks'],
    ['android/release.keystore', '*.keystore'],
    ['id_rsa', 'id_rsa*'],
    ['keys/id_dsa', 'id_dsa*'],
    ['keys/id_ecdsa', 'id_ecdsa*'],
    ['id_ed25519', 'id_ed25519*'],
    ['ssh/id_rsa_work', 'id_rsa*'],
    ['ssh/id_ed25519.old', 'id_ed25519*'],
    ['.netrc', '.netrc'],
    ['home/_netrc', '_netrc'],
    ['.git-credentials', '.git-credentials'],
    ['py/.pypirc', '.pypirc'],
    ['tools/.credentials.json', '.credentials.json'],
    ['tools/.codex/auth.json', '.codex/auth.json'],
  ])('excludes %s (%s) by name alone', (relPath, rule) => {
    expect(credentialFileRule(relPath, noContent)).toBe(rule);
  });

  it.each([
    ['key.pub'],
    ['keys/id_ed25519.pub'],
    ['id_rsa.pub'],
    ['src/monkey.ts'],
    ['config/keys.json'],
    ['docs/pem.txt'],
    ['credentials.json'],
    ['auth.json'],
    ['config/auth.json'],
    ['README.md'],
  ])('keeps %s', (relPath) => {
    expect(credentialFileRule(relPath, noContent)).toBeNull();
  });

  it.each([
    ['_authToken', '//registry.npmjs.org/:_authToken=npm_abc\n'],
    ['_auth', '_auth=dXNlcjpwYXNz\n'],
    ['_password', '//registry.example.com/:_password=c2VjcmV0\n'],
  ])('excludes an .npmrc holding %s', (key, text) => {
    expect(credentialFileRule('.npmrc', () => text)).toBe(`.npmrc holding ${key}`);
  });

  it.each([
    ['npmAuthToken', 'npmAuthToken: abc\n'],
    ['npmAuthIdent', 'npmAuthIdent: user:pass\n'],
  ])('excludes a .yarnrc.yml holding %s', (key, text) => {
    expect(credentialFileRule('app/.yarnrc.yml', () => text)).toBe(`.yarnrc.yml holding ${key}`);
  });

  it('keeps an .npmrc or .yarnrc.yml with no token key', () => {
    expect(credentialFileRule('.npmrc', () => 'registry=https://registry.npmjs.org/\n')).toBeNull();
    expect(credentialFileRule('.yarnrc.yml', () => 'nodeLinker: node-modules\n')).toBeNull();
  });

  it('excludes an .npmrc it could not read, rather than letting it through unchecked', () => {
    expect(credentialFileRule('.npmrc', () => null)).toBe('.npmrc (could not be read to check for tokens)');
  });
});

describe('Spec 2104 .env files', () => {
  it.each(['.env', 'app/.env.local', '.env.production', 'deep/dir/.env.example', '.envrc', 'app/.envrc'])('%s is an env file', (relPath) => {
    expect(isEnvFile(relPath)).toBe(true);
  });

  it.each(['env', 'x.env', '.environment', '.envrc.bak', 'src/env.ts', 'envrc'])('%s is not', (relPath) => {
    expect(isEnvFile(relPath)).toBe(false);
  });
});

describe('Spec 2104 dependency and build folder names', () => {
  it('are exactly the spec list', () => {
    expect([...DEPENDENCY_FOLDER_NAMES].sort()).toEqual([
      'node_modules', '.pnpm-store', 'bower_components', '.venv', 'venv', '__pycache__', '.tox',
      '.mypy_cache', '.pytest_cache', '.ruff_cache', 'dist', 'build', 'out', '.next', '.nuxt',
      '.turbo', '.cache', 'coverage', 'target', '.gradle',
    ].sort());
  });
});
