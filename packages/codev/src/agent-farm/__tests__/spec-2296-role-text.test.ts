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
import { writeMachineManagerRole } from '../servers/machine-manager.js';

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
    detail: 'main', title: 'Look into the nightly failure', message_id: null, told_at: null, waits: true, tracked: false, ...over,
  };
  const { body } = attentionMessage({
    changes: [change], waiting: { count: 1, unreadable: [] }, rules: { state: 'text', text: 'Notify me of every request.', cut: false },
    nameOf: () => 'shop',
  });
  return body;
}

describe("Spec 2296: the Machine Manager's role says what to do with changes and with the person's rules", () => {
  const text = () => section(role(), HEADING);

  it('names the file the rules live in, the same one Tower quotes', () => {
    expect(text()).toContain(`\`${NOTIFICATION_RULES_FILE}\` in your directory`);
    expect(text()).toMatch(/their own words, one rule to a line, each with the date/);
    expect(text()).toMatch(/the one copy/);
  });

  it('writes what the person says in their words and reads the list back; asked, it reads the file', () => {
    expect(text()).toMatch(/write it in the file in their words, then read the whole list back/);
    expect(text()).toMatch(/when they ask what the rules are\*\*, read the file\. do not answer from memory/i);
  });

  it('weighs each change against the rules: one notification for a match, several in one, none and nothing said otherwise', () => {
    expect(text()).toMatch(/weigh each change against the rules/);
    expect(text()).toMatch(/several matches at once fit in one notification/i);
    expect(text()).toMatch(/with no match, send none, and say nothing/i);
    expect(text()).toMatch(/a line with no code is about a whole workspace: leave out `--item`/i);
  });

  it('gives the command as the message gives it: afx notify --item with the code', () => {
    expect(commandInMessage()).toContain('afx notify --item <its code in brackets>');
    expect(text()).toContain('`afx notify --item <its code> "<one line>"`');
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

  it('says where a notification reaches, not a phone, and where to turn them on, in the button\'s own words', () => {
    expect(text()).toMatch(/a tower page open in a browser on a computer/i);
    expect(text()).toMatch(/not a phone/);
    expect(text()).toContain(`the Attention tab of the Tower page, "${TURN_ON_LABEL}"`);
    const page = read('apps/web/src/pane/notifications/NotifyLine.tsx');
    expect(page).toContain(`export const TURN_ON_LABEL = '${TURN_ON_LABEL}';`);
    expect(read('packages/codev/src/agent-farm/commands/notify.ts')).toContain(`the Attention tab of the Tower page, "${TURN_ON_LABEL}"`);
  });

  it('does not send again one that waits, and tells the person when the rules cannot be read', () => {
    expect(text()).toMatch(/a notification that is "waiting" is recorded\.\*\* it shows when a page opens\. do not send it again/i);
    expect(text()).toMatch(/if a message says the rules cannot be read\*\*, tell the person\. do not take it for no rules/i);
  });

  it('keeps the rate to judgment, and names the hard limit as a floor without a number of its own', () => {
    expect(text()).toMatch(/each one interrupts the person/i);
    expect(text()).toMatch(/a floor against a loop and not a budget/);
    expect(text()).toContain('`afx notify --status`');
    // The numbers are Tower's, and `afx notify` gives them; a role that carried them could drift from them.
    for (const n of Object.values(NOTIFICATION_LIMITS)) expect(text()).not.toMatch(new RegExp(`\\b${n} notifications\\b`));
  });

  it('a tracked request needs no rule: what matters on it, not each small change nor what they did, until it ends (Spec 2299)', () => {
    expect(text()).toMatch(/a tracked request is one the person asked to be told about, so it needs no rule\.\*\* every line about one says `tracked`/i);
    expect(text()).toMatch(/not of each small change or of what they did themselves, such as tracking it/);
    // In the words the message uses.
    expect(messageOf({ tracked: true })).toContain(' · request · tracked · ');
    expect(text()).toContain('`ended, no longer tracked`');
    expect(messageOf({ what: 'ended', detail: 'tracked', waits: false })).toContain(' · request · ended, no longer tracked: ');
    expect(text()).toMatch(/a request sent, answered, tracked or ended/);
  });

  it('a Stuck item: its lines first, in the words the message uses; its own terminal never one (Spec 2294)', () => {
    expect(text()).toMatch(/a terminal that became stuck or cleared/);
    expect(text()).toMatch(/its lines come first and say `stuck since`, which terminal, and why, in tower's words; `cleared` means it went on/i);
    expect(text()).toMatch(/your own terminal is never one/i);
    const line = messageOf({ kind: 'stuck', item_id: 'stuck.builder.spir-44', what: 'cleared', detail: JSON.stringify({ since: 1 }), title: 'builder spir-44', waits: false });
    expect(line).toContain(' · stuck since ');
    expect(line).toContain(' · builder spir-44 · cleared');
  });

  it("says what Tower does when the Machine Manager is not listening", () => {
    expect(text()).toMatch(/while you are stopped, or at a dialog, no rule is applied/i);
    expect(text()).toMatch(/one notification of its own, saying that you are not listening/);
    expect(text()).toMatch(/and a rule exists, or the rules cannot be read, or the change is to a tracked request, Tower sends/);
  });

  it('lists the commands, and the landing page by its tabs as they are', () => {
    const commands = section(role(), '## Commands');
    expect(commands).toContain('`afx machine attention`');
    expect(commands).toMatch(/each with its code in brackets, the code `afx notify --item` takes/);
    expect(commands).toContain('`afx notify --item <code> "<text>"`');
    expect(commands).toMatch(/refused in an architect's or a builder's terminal/);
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
    expect(skill).toContain(`"${TURN_ON_LABEL}"`);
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
