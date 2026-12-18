/**
 * Spec 2296, Part 3: the Machine Manager decides what is worth a notification, from rules the person gives it
 * in plain words. Whether a real Machine Manager weighs a rule well cannot be tested here; what can be is that
 * every Machine Manager is given what it needs to: the role Tower writes for each launch, and the commands'
 * documents, say each point, and name the same file, command and words as the code that acts on them.
 *
 * As in `air-2282-machine-manager-role.test.ts`, these assert on meaning: each looks for a phrase the guidance
 * cannot lose without losing its point, so the section can be reworded.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { NOTIFICATION_LIMITS } from '@cluesmith/codev-types';
import { NOTIFICATION_RULES_FILE } from '../servers/attention/rules.js';
import { attentionMessage, type UntoldChange } from '../servers/attention/message.js';
import { writeMachineManagerRole, writeMachineManagerSkills } from '../servers/machine-manager.js';
import { MACHINE_MANAGER_WAKING, RIDING_WORD, WAKING_WORDS } from '../servers/attention/wake.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../..');
const SKELETON = path.join(REPO_ROOT, 'codev-skeleton');
const HEADING = '## Notifying the person';
/** The page's button (`apps/web/src/pane/notifications/NotifyLine.tsx`), which `afx notify` names. */
const TURN_ON_LABEL = 'Turn on notifications in this browser';

/** A file of the repository, with LF line endings, which a Windows checkout's file does not have. */
const read = (relative: string): string => fs.readFileSync(path.join(REPO_ROOT, relative), 'utf-8').replace(/\r\n/g, '\n');
const flat = (text: string): string => text.replace(/\s+/g, ' ');
const role = (): string => read('codev-skeleton/roles/machine-manager.md');

/** One `## ` section, heading included, with its lines joined so phrases can wrap. */
function section(text: string, heading: string): string {
  const start = text.indexOf(`${heading}\n`);
  if (start < 0) throw new Error(`no section "${heading}"`);
  const next = text.indexOf('\n## ', start + heading.length);
  return flat(text.slice(start, next < 0 ? undefined : next));
}

/** The line a message of changes tells the Machine Manager to run, as `message.ts` writes it. */
function commandInMessage(): string {
  return messageOf({ what: 'answered', detail: 'main' }).split('\n').find((candidate) => candidate.startsWith('If a change above matches a rule, run: '))
    ?? 'the message names no command';
}

/** The message of changes for one change to a request, as `message.ts` writes it. */
function messageOf(over: Partial<UntoldChange>): string {
  const change: UntoldChange = {
    id: 1, at: 1, workspace_path: '/w/shop', kind: 'request', item_id: 'request.0a1b2c3d', item_kind: null, what: 'answered',
    detail: 'main', title: 'Look into the nightly failure', message_id: null, told_at: null, waits: true, tracked: false, wakes: null, ...over,
  };
  const { body } = attentionMessage({
    changes: [change], waiting: { count: 1, unreadable: [] }, rules: { state: 'text', text: 'Notify me of every request.', cut: false },
    nameOf: () => 'shop',
  });
  return body;
}

describe("Spec 2296: the Machine Manager's role says what to do with changes and with the person's rules", () => {
  // Judgment only: how a message reads and how `afx notify` behaves are in the afx skill, which Tower also writes
  // into the Machine Manager's directory at every launch. The role is passed on the command line, which on Windows
  // carries it inside the shellper's own (see the guard below), so it holds what only judgment needs.
  const text = () => section(role(), HEADING);

  it('names the file the rules live in, the same one Tower quotes, and sends the how to the afx skill', () => {
    expect(text()).toContain(`\`${NOTIFICATION_RULES_FILE}\` in your directory**, in their own words`);
    expect(text()).toMatch(/the one copy/);
    expect(text()).toMatch(/are in the `afx` skill/);
  });

  it('writes what the person says in their words and reads the list back; asked, it reads the file', () => {
    expect(text()).toMatch(/write it in the file in their words, then read the whole list back/);
    expect(text()).toMatch(/when they ask what the rules are\*\*, read the file\. do not answer from memory/i);
  });

  it('weighs each change against the rules: one notification for a match, several in one, none and nothing said otherwise', () => {
    expect(text()).toMatch(/weigh each change against the rules/);
    expect(text()).toMatch(/several matches at once fit in one/i);
    expect(text()).toMatch(/with no match, send none, and say nothing/i);
  });

  it('the command comes with every message, as the skill gives it', () => {
    expect(commandInMessage()).toContain('afx notify --item <its code in brackets>');
    expect(flat(read('codev-skeleton/.claude/skills/afx/SKILL.md'))).toContain('afx notify --item <code> "<text>"');
  });

  it('writes for someone glancing up, and never anything private', () => {
    expect(text()).toMatch(/write for someone glancing up\*\*: what it is, which workspace, what is wanted/i);
    expect(text()).toMatch(/never a password, a key or anything private/i);
  });

  it('acts only on a message, and says so of a rule it cannot keep rather than write it down', () => {
    expect(text()).toMatch(/you act only when a message arrives/i);
    expect(text()).toMatch(/every morning at 8/);
    expect(text()).toMatch(/say so rather than write it down/);
  });

  it('tells the person where a notification reaches, not a phone, and where to turn them on in the button\'s own words', () => {
    expect(text()).toMatch(/a tower page open in a browser on a computer, not a phone/i);
    expect(text()).toMatch(/when `afx notify` says no browser has notifications on, tell them where it says to turn them on/i);
    const page = read('apps/web/src/pane/notifications/NotifyLine.tsx');
    expect(page).toContain(`export const TURN_ON_LABEL = '${TURN_ON_LABEL}';`);
    expect(read('packages/codev/src/agent-farm/commands/notify.ts')).toContain(`the Attention tab of the Tower page, "${TURN_ON_LABEL}"`);
  });

  it('tells the person when the rules cannot be read', () => {
    expect(text()).toMatch(/if a message says the rules cannot be read\*\*, tell the person\. do not take it for no rules/i);
  });

  it('keeps the rate to judgment, and names the hard limit as a floor without a number of its own', () => {
    expect(text()).toMatch(/each one interrupts the person/i);
    expect(text()).toMatch(/a floor against a loop, not a budget/);
    // The numbers are Tower's, and `afx notify` gives them; a role that carried them could drift from them.
    for (const n of Object.values(NOTIFICATION_LIMITS)) expect(text()).not.toMatch(new RegExp(`\\b${n} notifications\\b`));
  });

  it('a tracked request needs no rule: what matters on it, not each small change nor what they did, until it ends (Spec 2299)', () => {
    expect(text()).toMatch(/a tracked request is one the person asked to be told about, so it needs no rule\.\*\*/i);
    expect(text()).toMatch(/not of each small change or of what they did themselves, such as tracking it/);
    expect(text()).toMatch(/stop once it is no longer tracked/i);
  });

  it('a Stuck item is a terminal that cannot go on without a person (Spec 2294)', () => {
    expect(text()).toMatch(/a stuck item is a terminal that cannot go on without a person/i);
  });

  it('Issue #2448: only what needs judgement wakes it, the rest rides along, each line by its word; its picture can be behind', () => {
    expect(text()).toMatch(/only a change that needs your judgement wakes you/i);
    expect(text()).toMatch(/an item newly waiting on the person, a ruling in the person's own words, an answer to a request the person tracks, or a terminal still stuck after a short time/);
    expect(section(role(), 'Requests the owner tracks')).toMatch(/A new answer to a request the owner tracks comes in a message of changes, on a line that begins `ANSWERED`/);
    expect(text()).toMatch(/rides along in the next message/);
    for (const kind of MACHINE_MANAGER_WAKING) expect(text()).toContain(`\`${WAKING_WORDS[kind]}\``);
    expect(text()).toContain(`\`${RIDING_WORD}\` for what rides along`);
    expect(text()).toMatch(/your picture of what is open can be behind until your next message/i);
    expect(text()).toMatch(/before you act on how long something has been open, check it is still open with `afx machine attention`/i);
    expect(text()).toMatch(/weigh each change against the rules, those riding along too/);
  });

  it('lists the commands, and the landing page by its tabs as they are', () => {
    const commands = section(role(), '## Commands');
    expect(commands).toContain('`afx machine attention`');
    expect(commands).toMatch(/each with its code in brackets, the code `afx notify --item` takes/);
    expect(commands).toContain('`afx notify --item <code> "<text>"`');
    expect(commands).toMatch(/refused in an architect's or a builder's terminal/i);
    expect(flat(role())).toMatch(/tabs: Overview \(what needs the person, at a glance\), Attention \(/);
    expect(role()).not.toMatch(/Decisions \(the open decisions/);
  });

  describe('reaches the Machine Manager', () => {
    let root: string;
    beforeAll(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'spec-2296-role-')); });
    afterAll(() => { fs.rmSync(root, { recursive: true, force: true }); });

    it('the role Tower writes for a launch, with no override, carries the section', () => {
      const home = path.join(root, 'manager-home');
      fs.mkdirSync(home);
      const written = writeMachineManagerRole(home, { homeDir: path.join(root, 'home'), skeletonDir: SKELETON });
      expect(flat(fs.readFileSync(written.file, 'utf-8'))).toContain(text());
    });

    it('the afx skill Tower writes beside it carries the how: the message, the command, Tower\'s own notification', () => {
      const home = path.join(root, 'skills-home');
      fs.mkdirSync(home);
      writeMachineManagerSkills(home, { skeletonDir: SKELETON });
      for (const provider of ['.claude', '.codex']) {
        const skill = flat(fs.readFileSync(path.join(home, provider, 'skills', 'afx', 'SKILL.md'), 'utf-8'));
        expect(skill).toContain('## afx notify');
        expect(skill).toMatch(/A line with no code is about a whole workspace, such as a Decisions file that cannot be read: notify about it without `--item`/);
        expect(skill).toMatch(/Tower sends one notification of its own, saying that the Machine Manager is not listening/);
      }
    });
  });
});

describe('Spec 2296: the documents name afx notify', () => {
  const SKILLS = [
    '.claude/skills/afx/SKILL.md',
    '.codex/skills/afx/SKILL.md',
    'codev-skeleton/.claude/skills/afx/SKILL.md',
    'codev-skeleton/.codex/skills/afx/SKILL.md',
  ];
  const REFERENCES = ['codev/resources/commands/agent-farm.md', 'codev-skeleton/resources/commands/agent-farm.md'];
  const OVERVIEWS = ['codev/resources/commands/overview.md', 'codev-skeleton/resources/commands/overview.md'];

  it.each(SKILLS)('the afx skill at %s has afx notify, and the codes afx machine attention prints', (file) => {
    const skill = flat(read(file));
    expect(skill).toContain('## afx notify');
    expect(skill).toContain('afx notify --item <code> "<text>"');
    expect(skill).toContain('afx notify --status');
    expect(skill).toMatch(/`afx machine attention` also prints the owner's requests, tracked ones marked so, the stuck terminals with why, and the code of each/);
    expect(skill).toContain('machineManager.attentionChanges: false');
    expect(skill).toContain(`the Attention tab of the Tower page, "${TURN_ON_LABEL}"`);
    // What the Machine Manager's role leaves to the skill: how a message reads, in the words message.ts writes.
    expect(skill).toMatch(/whose first line begins `ATTENTION:`/);
    expect(skill).toMatch(/The Machine Manager writes that file: the owner's own words, one rule to a line, each with the date they gave it, such as `- Notify me/);
    expect(skill).toMatch(/Stuck items come first, each as `stuck since <time>`, the terminal and why; `cleared` means it went on/);
    // Issue #2448: which changes wake it, by the words message.ts writes, and that the rest ride along.
    for (const kind of MACHINE_MANAGER_WAKING) expect(skill).toContain(`(\`${WAKING_WORDS[kind]}\`)`);
    expect(skill).toMatch(/Every other change rides along: it waits, untold, for the next such message/);
    expect(skill).toContain(`or \`${RIDING_WORD}\` for one riding along, the waking lines first`);
    expect(skill).toMatch(/The Machine Manager's own terminal is never one/);
    expect(skill).toMatch(/Every line about a request the owner tracks says `tracked`, and `ended, no longer tracked` once they press Done/);
    expect(skill).toMatch(/a waiting one is recorded, so do not send it again/);
    expect(skill).toMatch(/when a change that wakes it has waited 15 minutes untold, and a rule exists, or the rules cannot be read, or a change to a tracked request has waited that long with it, Tower sends one notification of its own/);
    expect(skill).toMatch(/A change that rides along waits untold by design, so it alone never counts/);
  });

  it('the words the skill quotes are the ones a message of changes uses', () => {
    expect(messageOf({ tracked: true })).toContain(' · request · tracked · ');
    expect(messageOf({ what: 'ended', detail: 'tracked', waits: false })).toContain(' · request · ended, no longer tracked: ');
    const stuck = messageOf({ kind: 'stuck', item_id: 'stuck.builder.spir-44', what: 'cleared', detail: JSON.stringify({ since: 1 }), title: 'builder spir-44', waits: false });
    expect(stuck).toContain(' · stuck since ');
    expect(stuck).toContain(' · builder spir-44 · cleared');
    expect(messageOf({}).split('\n')[0]).toMatch(/^ATTENTION: /);
    expect(messageOf({}).split('\n')[2]).toMatch(new RegExp(`^1\\. ${RIDING_WORD} \\[`));
    for (const kind of MACHINE_MANAGER_WAKING) expect(messageOf({ wakes: kind }).split('\n')[2]).toMatch(new RegExp(`^1\\. ${WAKING_WORDS[kind]} \\[`));
    expect(messageOf({ kind: 'item', item_id: 'main-1', item_kind: 'decision', what: 'worded', detail: 'Not yet', wakes: 'words' }))
      .toContain("ruled in the person's own words, beginning `Not yet`");
  });

  it('the four copies of the skill are one text', () => {
    const [first, ...rest] = SKILLS.map(read);
    for (const copy of rest) expect(copy).toBe(first);
  });

  it.each(REFERENCES)('the command reference at %s has afx notify, the setting and the page\'s line', (file) => {
    const reference = flat(read(file));
    expect(reference).toContain('### afx notify');
    expect(reference).toContain('`machineManager.attentionChanges: false`');
    expect(reference).toContain(`**Turn on notifications in this browser**`);
    expect(reference).toMatch(/at most a minute apart|at least a minute apart/);
    expect(reference).toContain(`\`${NOTIFICATION_RULES_FILE}\``);
  });

  it.each(OVERVIEWS)('the overview at %s lists afx notify', (file) => {
    expect(read(file)).toMatch(/^\| `afx notify` \| /m);
  });
});
