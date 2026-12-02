/**
 * Spec 2041 (plan phase 6, test 16a's repository half): a workspace's origin URL, read from git's
 * config with no network call and with any userinfo removed, in the URL form and the scp form.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { originUrlFromConfig, readOriginUrl, stripUserinfo } from '../utils/git-origin.js';

const TOKEN = 'placeholder-token-not-a-credential';

describe('Spec 2041 — stripUserinfo', () => {
  it.each([
    [`https://user:${TOKEN}@github.com/org/repo.git`, 'https://github.com/org/repo.git'],
    [`http://${TOKEN}@git.example.com:8080/org/repo`, 'http://git.example.com:8080/org/repo'],
    ['https://user@github.com/org/repo.git', 'https://github.com/org/repo.git'],
    ['ssh://git@github.com/org/repo.git', 'ssh://github.com/org/repo.git'],
    ['ssh://user:secret@host:2222/~/repo.git', 'ssh://host:2222/~/repo.git'],
    ['git@github.com:org/repo.git', 'github.com:org/repo.git'],
    [`user:${TOKEN}@host.example.com:org/repo.git`, 'host.example.com:org/repo.git'],
    // A credential holding `@`: everything up to the authority's last `@` goes.
    ['https://user:p@ss@host.example.com/repo', 'https://host.example.com/repo'],
    // A remote helper's address is a URL too.
    [`https::https://user:${TOKEN}@host.example.com/repo`, 'https::https://host.example.com/repo'],
  ])('%s → %s', (input, expected) => {
    expect(stripUserinfo(input)).toBe(expected);
  });

  it.each([
    'https://github.com/org/repo.git',
    'http://host.example.com/a@b/repo.git',
    'ssh://github.com/org/repo.git',
    'github.com:org/repo.git',
    'file:///srv/git/repo.git',
    '/srv/git/repo.git',
    '/home/a@b/repo',
    '../relative/repo',
  ])('leaves %s unchanged', (input) => {
    expect(stripUserinfo(input)).toBe(input);
  });
});

describe('Spec 2041 — originUrlFromConfig', () => {
  it('reads the first url of [remote "origin"], not another remote\'s', () => {
    const text = [
      '[core]',
      '\trepositoryformatversion = 0',
      '[remote "upstream"]',
      '\turl = https://example.com/upstream.git',
      '[remote "origin"]',
      '\tfetch = +refs/heads/*:refs/remotes/origin/*',
      '\turl = git@github.com:org/repo.git',
      '\turl = https://mirror.example.com/repo.git',
      '[branch "main"]',
      '\tremote = origin',
    ].join('\n');
    expect(originUrlFromConfig(text)).toBe('git@github.com:org/repo.git');
  });

  it('reads quoted values, comments and case-insensitive names; the subsection is case-sensitive', () => {
    expect(originUrlFromConfig('[Remote "origin"]\n  URL = "https://h/r.git" # mirror\n')).toBe('https://h/r.git');
    expect(originUrlFromConfig('[remote "Origin"]\n  url = https://h/r.git\n')).toBeNull();
    expect(originUrlFromConfig('[remote.origin]\n  url = https://h/old.git\n')).toBe('https://h/old.git');
    expect(originUrlFromConfig('[remote "origin"] url = https://h/inline.git\n')).toBe('https://h/inline.git');
  });

  it('is null with no origin', () => {
    expect(originUrlFromConfig('[core]\n\tbare = false\n')).toBeNull();
  });
});

describe('Spec 2041 — readOriginUrl', () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'codev-2041-origin-')));
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  function repo(name: string, config: string): string {
    const root = path.join(dir, name);
    fs.mkdirSync(path.join(root, '.git'), { recursive: true });
    fs.writeFileSync(path.join(root, '.git', 'config'), config);
    return root;
  }

  it('strips a token from the origin, which never appears in the answer', async () => {
    const root = repo('a', `[remote "origin"]\n\turl = https://user:${TOKEN}@github.com/org/repo.git\n`);
    const read = await readOriginUrl(root);
    expect(read).toEqual({ url: 'https://github.com/org/repo.git', reason: null });
    expect(JSON.stringify(read)).not.toContain(TOKEN);
  });

  it('a worktree reads its main repository\'s config through commondir', async () => {
    const main = repo('main', '[remote "origin"]\n\turl = git@github.com:org/repo.git\n');
    const gitDir = path.join(main, '.git', 'worktrees', 'wt');
    fs.mkdirSync(gitDir, { recursive: true });
    fs.writeFileSync(path.join(gitDir, 'commondir'), '../..\n');
    const worktree = path.join(dir, 'wt');
    fs.mkdirSync(worktree);
    fs.writeFileSync(path.join(worktree, '.git'), `gitdir: ${gitDir}\n`);
    expect(await readOriginUrl(worktree)).toEqual({ url: 'github.com:org/repo.git', reason: null });
  });

  it('null with a reason: no origin, not a repository', async () => {
    expect(await readOriginUrl(repo('b', '[core]\n\tbare = false\n'))).toEqual({ url: null, reason: 'no origin remote' });
    const plain = path.join(dir, 'plain');
    fs.mkdirSync(plain);
    expect(await readOriginUrl(plain)).toEqual({ url: null, reason: 'not a git repository' });
  });

  it('null with a reason when the config cannot be read', async () => {
    const root = path.join(dir, 'broken');
    fs.mkdirSync(path.join(root, '.git'), { recursive: true });
    const read = await readOriginUrl(root);
    expect(read.url).toBeNull();
    expect(read.reason).toMatch(/^could not read .*config/);
  });
});
