import { describe, it, expect, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { render, screen, cleanup } from '@testing-library/react';
import { BuilderCard } from '../components/BuilderCard.js';
import type { OverviewBuilder } from '@cluesmith/codev-types';
import type { ServedAgentState } from '@cluesmith/codev-types';

afterEach(() => {
  cleanup();
});

function makeBuilder(overrides: Partial<OverviewBuilder> = {}): OverviewBuilder {
  return {
    id: '0823',
    issueId: '823',
    issueTitle: 'Multi-architect coordination',
    phase: 'implement',
    protocolPhase: 'implement',
    mode: 'strict',
    gates: {},
    worktreePath: '/tmp/.builders/spir-823',
    roleId: 'builder-spir-823',
    protocol: 'spir',
    planPhases: [],
    progress: 50,
    blocked: null,
    blockedGate: null,
    blockedSince: null,
    startedAt: '2026-05-22T12:00:00Z',
    idleMs: 0,
    lastDataAt: null,
    spawnedByArchitect: null,
    prReady: false,
    area: '',
    ...overrides,
  };
}

function renderBuilder(props: Parameters<typeof BuilderCard>[0]) {
  // BuilderCard renders a <tr>, so wrap it in a <table><tbody> for valid DOM.
  return render(
    <table>
      <tbody>
        <BuilderCard {...props} />
      </tbody>
    </table>,
  );
}

describe('BuilderCard — Spec 823 attribution rendering', () => {
  it('does NOT render attribution span when architectCount === 1 (N=1 baseline)', () => {
    renderBuilder({
      builder: makeBuilder({ spawnedByArchitect: 'main' }),
      architectCount: 1,
    });
    // Even with a non-null spawnedByArchitect, N=1 must render no attribution
    // span — the dashboard with one architect looks identical to pre-823.
    expect(document.querySelector('.builder-attribution')).toBeNull();
    expect(screen.getByText('#823')).toBeInTheDocument();

    // Strong N=1 baseline: the ID cell's text content is exactly '#823' — no
    // extra whitespace, no separator, no trailing architect-name (per iter-1
    // Codex finding: the absence-of-attribution check alone is weaker than the
    // baseline parity the plan calls for).
    const idCell = document.querySelector('.builder-col-id');
    expect(idCell).not.toBeNull();
    expect(idCell!.textContent).toBe('#823');
    // ID cell has no child element beyond the text — no <span> introduced.
    expect(idCell!.children.length).toBe(0);
  });

  it('does NOT render attribution span when architectCount is omitted (default 0)', () => {
    renderBuilder({
      builder: makeBuilder({ spawnedByArchitect: 'main' }),
      // architectCount intentionally omitted — default `0` is the loading-state
      // safety net per WorkView's null-safe `state.architects?.length ?? 0`.
    });
    expect(document.querySelector('.builder-attribution')).toBeNull();
  });

  it('renders attribution span at architectCount === 2 with spawnedByArchitect populated', () => {
    renderBuilder({
      builder: makeBuilder({ spawnedByArchitect: 'ob-refine' }),
      architectCount: 2,
    });
    const span = document.querySelector('.builder-attribution');
    expect(span).not.toBeNull();
    expect(span!.textContent).toBe(' · ob-refine');
    // Hover-tooltip (COULD criterion lifted into MUST since the `title`
    // attribute is free at this point).
    expect(span!.getAttribute('title')).toBe('spawned by ob-refine');
  });

  it('does NOT render attribution span at architectCount === 2 when spawnedByArchitect is null', () => {
    // Legacy builders (pre-#755) carry `spawned_by_architect = null` in the
    // DB. They render no attribution even when other builders in the same
    // workspace do.
    renderBuilder({
      builder: makeBuilder({ spawnedByArchitect: null }),
      architectCount: 2,
    });
    expect(document.querySelector('.builder-attribution')).toBeNull();
  });

  it('renders attribution for soft-mode builder when spawnedByArchitect is populated', () => {
    // Per iter-1 Gemini's SQL `WHERE` finding: soft-mode builders (issue_number
    // = null) must still enrich and render their attribution. This test asserts
    // the BuilderCard side; the SQL side is covered by overview.test.ts.
    renderBuilder({
      builder: makeBuilder({
        id: 'task-foo',
        issueId: null,
        issueTitle: null,
        mode: 'soft',
        spawnedByArchitect: 'ob-refine',
      }),
      architectCount: 2,
    });
    const span = document.querySelector('.builder-attribution');
    expect(span).not.toBeNull();
    expect(span!.textContent).toBe(' · ob-refine');
  });

  it('renders attribution at architectCount === 3 (multi-sibling)', () => {
    renderBuilder({
      builder: makeBuilder({ spawnedByArchitect: 'team-a' }),
      architectCount: 3,
    });
    expect(document.querySelector('.builder-attribution')!.textContent).toBe(' · team-a');
  });
});

/** Spec 1595: a served state begun two minutes ago, with fresh output (not a stale `working`). */
function served(state: ServedAgentState['state'], extra: Partial<ServedAgentState> = {}): Partial<OverviewBuilder> {
  const since = new Date(Date.now() - 2 * 60_000).toISOString();
  return {
    lastDataAt: new Date().toISOString(),
    agentState: { state, since, source: 'harness', alive: state !== 'dead', activity: null, activityAt: since, backgroundWork: false, ...extra },
  };
}

function stateCell(): HTMLElement {
  return document.querySelector('.builder-col-state span') as HTMLElement;
}

describe('BuilderCard — Spec 1595 agent state', () => {
  it('shows a permission prompt as "Needs input: …"', () => {
    renderBuilder({ builder: makeBuilder(served('needs-input', { needsInput: { kind: 'permission', tool: 'Bash', summary: 'git push' } })) });
    expect(stateCell().textContent).toBe('Needs input: at a permission prompt: Bash git push');
    expect(document.querySelector('.builder-row--waiting')).not.toBeNull();
  });

  it('shows a question, and a needs-input without detail', () => {
    renderBuilder({ builder: makeBuilder(served('needs-input', { needsInput: { kind: 'question' } })) });
    expect(stateCell().textContent).toBe('Needs input: asking a question');
    cleanup();
    renderBuilder({ builder: makeBuilder(served('needs-input')) });
    expect(stateCell().textContent).toBe('Needs input');
  });

  // Issue #2336: the state is the state of an idle builder; the background task is words under it.
  it('shows a builder that only has a background task running as Idle, with the task as a quiet detail', () => {
    renderBuilder({ builder: makeBuilder(served('idle', { backgroundWork: true })) });
    expect(stateCell().textContent).toBe('Idle');
    expect(document.querySelector('.builder-state-detail')!.textContent).toBe('background task running');
    const withTask = { row: document.querySelector('.builder-row')!.className, state: stateCell().className };
    cleanup();
    renderBuilder({ builder: makeBuilder(served('idle')) });
    expect(document.querySelector('.builder-state-detail')).toBeNull();
    expect({ row: document.querySelector('.builder-row')!.className, state: stateCell().className }).toEqual(withTask);
  });

  it('shows the background task beside no other state', () => {
    for (const row of [served('needs-input', { backgroundWork: true }), { ...served('blocked', { backgroundWork: true }), blocked: 'plan review' }]) {
      renderBuilder({ builder: makeBuilder(row) });
      expect(document.querySelector('.builder-state-detail')).toBeNull();
      cleanup();
    }
  });

  // Issue #2146: Tower's needs-input for a builder at a dialog only a person answers.
  it('shows a builder at a dialog as needing a person, in words, even at a porch gate', () => {
    const words = 'waiting at a Claude Code dialog: it asks which account this session continues under; a person must choose in its terminal';
    const dialog = served('needs-input', { source: 'tower', needsInput: { kind: 'dialog', summary: words } });
    renderBuilder({ builder: makeBuilder(dialog) });
    expect(stateCell().textContent).toBe(`Needs input: ${words}`);
    cleanup();
    renderBuilder({ builder: makeBuilder({ ...dialog, blocked: 'plan review', blockedGate: 'plan-approval' }) });
    expect(stateCell().textContent).toBe(`Needs input: ${words}`);
  });

  // Issue #2214: the same state and place, but it may be no dialog, so it claims none.
  it('shows a builder in whose terminal no input box is found in one short line, even at a porch gate', () => {
    const none = served('needs-input', { source: 'tower', needsInput: { kind: 'dialog', screen: 'no-input-box' } });
    for (const gate of [{}, { blocked: 'plan review', blockedGate: 'plan-approval' }]) {
      renderBuilder({ builder: makeBuilder({ ...none, ...gate }) });
      expect(stateCell().textContent).toBe('Needs input: no input box found in its terminal for a while; look there before pressing any key');
      cleanup();
    }
  });

  it('shows Idle for a turn end and the phase for a working agent', () => {
    renderBuilder({ builder: makeBuilder(served('idle')) });
    expect(stateCell().textContent).toBe('Idle');
    cleanup();
    renderBuilder({ builder: makeBuilder(served('working')) });
    expect(stateCell().textContent).toBe('implement');
  });

  it('leaves a skipped plan phase out of the (n/m) label (#1900)', () => {
    renderBuilder({ builder: makeBuilder({
      ...served('working'),
      phase: 'phase_3',
      planPhases: [
        { id: 'phase_1', title: 'A', status: 'complete' },
        { id: 'phase_2', title: 'B', status: 'skipped' },
        { id: 'phase_3', title: 'C', status: 'in_progress' },
      ],
    }) });
    expect(stateCell().textContent).toBe('phase_3 (2/2)');
  });

  it('renders a dead agent distinctly from idle and needs-input (SC7)', () => {
    renderBuilder({ builder: makeBuilder(served('dead')) });
    expect(stateCell().textContent).toBe('Agent exited');
    expect(stateCell().className).toBe('builder-state-dead');
    expect(document.querySelector('.builder-row--dead')).not.toBeNull();
    expect(document.querySelector('.builder-row--waiting')).toBeNull();
  });

  it('keeps the PTY-silence wording when Tower serves no state', () => {
    renderBuilder({ builder: makeBuilder({ lastDataAt: new Date(Date.now() - 10 * 60_000).toISOString() }) });
    expect(stateCell().textContent).toBe('Waiting on input');
  });

  it('renders a Markdown and HTML summary literally, as a text node (SC19)', () => {
    const summary = '<img src=x onerror=alert(1)> [run](command:x) **b**';
    renderBuilder({ builder: makeBuilder(served('needs-input', { needsInput: { kind: 'permission', tool: 'Bash', summary } })) });
    expect(stateCell().textContent).toBe(`Needs input: at a permission prompt: Bash ${summary}`);
    expect(stateCell().children.length).toBe(0);
    expect(document.querySelector('.builder-col-state img')).toBeNull();
    expect(document.querySelector('.builder-col-state a')).toBeNull();
  });
});

describe('BuilderCard — Spec 1229 PR state beside the gate (S1 display, S2)', () => {
  it('shows "PR #N merged" in place of the phase when the merge ended the gate (S1)', () => {
    renderBuilder({ builder: makeBuilder({ ...served('working'), gatePrNote: 'PR #1 merged', prGatePr: 1 }) });
    expect(stateCell().textContent).toBe('PR #1 merged');
    expect(stateCell().getAttribute('title')).toBe('PR #1 merged');
    expect(stateCell().className).toBe('builder-state-active');
    expect(document.querySelector('.builder-row--blocked')).toBeNull();
  });

  it('shows "PR #N closed" for a gate a close ended', () => {
    renderBuilder({ builder: makeBuilder({ gatePrNote: 'PR #7 closed', prGatePr: 7 }) });
    expect(stateCell().textContent).toBe('PR #7 closed');
  });

  it('shows the merged note in place of Idle: an agent left at its gate sits idle (S1)', () => {
    renderBuilder({ builder: makeBuilder({ ...served('idle'), gatePrNote: 'PR #1 merged', prGatePr: 1 }) });
    expect(stateCell().textContent).toBe('PR #1 merged');
    expect(document.querySelector('.builder-row--waiting')).toBeNull();
  });

  it('shows the merged note in place of the PTY-silence wait when Tower serves no state', () => {
    renderBuilder({ builder: makeBuilder({ lastDataAt: new Date(Date.now() - 10 * 60_000).toISOString(), gatePrNote: 'PR #1 merged' }) });
    expect(stateCell().textContent).toBe('PR #1 merged');
  });

  it('keeps an agent asking for input, or exited, ahead of the merged note', () => {
    renderBuilder({ builder: makeBuilder({ ...served('needs-input', { needsInput: { kind: 'question' } }), gatePrNote: 'PR #1 merged' }) });
    expect(stateCell().textContent).toBe('Needs input: asking a question');
    cleanup();
    renderBuilder({ builder: makeBuilder({ ...served('dead'), gatePrNote: 'PR #1 merged' }) });
    expect(stateCell().textContent).toBe('Agent exited');
  });

  it('shows a blocked card with the reason its PR was not checked, both parts (S2)', () => {
    renderBuilder({ builder: makeBuilder({
      blocked: 'PR review',
      blockedGate: 'pr',
      blockedSince: '2026-12-01T00:00:00Z',
      prReady: true,
      prGatePr: 1,
      gatePrNote: 'PR state not checked: forge unavailable',
    }) });
    expect(stateCell().textContent).toBe('Blocked: PR review — PR state not checked: forge unavailable');
    expect(stateCell().getAttribute('title')).toBe('Blocked: PR review — PR state not checked: forge unavailable');
    // Long, so clipped like a needs-input summary: the State column keeps main's width.
    expect(stateCell().className).toBe('builder-state-blocked builder-state-clipped');
    expect(document.querySelector('.builder-row--blocked')).not.toBeNull();
  });

  it('keeps a plain blocked label when the gate carries no note, or from an older Tower', () => {
    renderBuilder({ builder: makeBuilder({ blocked: 'plan review', blockedGate: 'plan-approval', blockedSince: '2026-12-01T00:00:00Z', gatePrNote: null }) });
    expect(stateCell().textContent).toBe('Blocked: plan review');
    expect(stateCell().className).toBe('builder-state-blocked');
    cleanup();
    renderBuilder({ builder: makeBuilder({ blocked: 'plan review', blockedGate: 'plan-approval', blockedSince: '2026-12-01T00:00:00Z' }) });
    expect(stateCell().textContent).toBe('Blocked: plan review');
  });

  it('shows the phase when there is no note (null, or absent from an older Tower)', () => {
    renderBuilder({ builder: makeBuilder({ ...served('working'), gatePrNote: null }) });
    expect(stateCell().textContent).toBe('implement');
    cleanup();
    renderBuilder({ builder: makeBuilder(served('working')) });
    expect(stateCell().textContent).toBe('implement');
  });
});

describe('BuilderCard — the profile it was started on (Spec 2178 R7)', () => {
  it('shows its program\'s icon after the id, never the profile\'s name; the profile and harness are in its title (#2229)', () => {
    renderBuilder({ builder: makeBuilder({ profile: 'codex-high', harness: 'codex', launchUnreadable: null }) });
    const tag = screen.getByRole('img', { name: 'Codex (profile codex-high · codex)' });
    expect(tag.closest('.builder-col-id')).not.toBeNull();
    expect(tag.textContent).toBe('');
    expect(tag.getAttribute('title')).toBe('Codex (profile codex-high · codex)');
    expect(tag.className).toBe('builder-profile launch-icon launch-icon--codex');
    expect(tag.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
    expect(document.querySelector('.builder-col-id')?.getAttribute('title')).toBe('Profile: codex-high · codex');
    expect(document.querySelector('.builder-col-id')?.textContent).toBe('#823 ');
  });

  it('gives each program its own icon', () => {
    for (const [harness, icon, name] of [
      ['claude', 'claude-code', 'Claude Code'],
      ['codex', 'codex', 'Codex'],
      ['agy', 'gemini', 'Gemini'],
      ['opencode', 'other', 'opencode'],
    ] as const) {
      renderBuilder({ builder: makeBuilder({ profile: 'mine', harness, launchUnreadable: null }) });
      const tag = screen.getByRole('img', { name: `${name} (profile mine · ${harness})` });
      expect(tag.classList.contains(`launch-icon--${icon}`)).toBe(true);
      cleanup();
    }
  });

  it('tags no unrecorded builder: the cell\'s title says it', () => {
    renderBuilder({ builder: makeBuilder({ profile: null, harness: null, launchUnreadable: null }) });
    expect(document.querySelector('.builder-profile')).toBeNull();
    expect(screen.queryByRole('img')).toBeNull();
    const cell = document.querySelector('.builder-col-id');
    expect(cell?.textContent).toBe('#823');
    expect(cell?.getAttribute('title')).toBe('Profile: unrecorded');
  });

  it('marks a builder on the default with its program, like any profile (the owner\'s ruling, #2229)', () => {
    renderBuilder({ builder: makeBuilder({ profile: 'default', harness: 'claude' }) });
    expect(screen.getByRole('img', { name: 'Claude Code (profile default · claude)' }).className)
      .toBe('builder-profile launch-icon launch-icon--claude-code');
    expect(document.querySelector('.builder-col-id')?.getAttribute('title')).toBe('Profile: default · claude');
    cleanup();

    // A default whose command names no harness: which program it runs is not known.
    renderBuilder({ builder: makeBuilder({ profile: 'default', harness: null }) });
    expect(screen.getByRole('img', { name: 'Unnamed program (profile default · (none named))' }).className)
      .toBe('builder-profile launch-icon launch-icon--other');
  });

  it('marks a one-off with its program, and a builder whose record could not be read with a warning', () => {
    renderBuilder({ builder: makeBuilder({ profile: 'one-off', harness: 'agy', launchUnreadable: null }) });
    expect(screen.getByRole('img', { name: 'Gemini (profile one-off · agy)' }).className)
      .toBe('builder-profile launch-icon launch-icon--gemini');
    cleanup();

    renderBuilder({ builder: makeBuilder({ profile: null, harness: null, launchUnreadable: '/w/.builder-launch.json: not JSON' }) });
    const unreadable = screen.getByRole('img', { name: 'launch record unreadable: /w/.builder-launch.json: not JSON' });
    expect(unreadable.className).toBe('builder-profile launch-icon launch-icon--unreadable');
    expect(unreadable.getAttribute('title')).toBe('launch record unreadable: /w/.builder-launch.json: not JSON');
  });

  it('keeps the attribution at N>1, before the icon', () => {
    renderBuilder({
      builder: makeBuilder({ spawnedByArchitect: 'web', profile: 'codex', harness: 'codex' }),
      architectCount: 2,
    });
    const cell = document.querySelector('.builder-col-id')!;
    expect(cell.textContent).toBe('#823 · web ');
    expect(cell.lastElementChild?.getAttribute('aria-label')).toBe('Codex (profile codex · codex)');
  });

  it('renders nothing new for a builder served by an older Tower', () => {
    renderBuilder({ builder: makeBuilder() });
    expect(document.querySelector('.builder-profile')).toBeNull();
    expect(document.querySelector('.builder-col-id')?.textContent).toBe('#823');
  });
});

describe('BuilderCard — the builder\'s own estimate (Spec 2458)', () => {
  function progressCell(): HTMLElement {
    return document.querySelector('.builder-col-progress') as HTMLElement;
  }

  it('shows the estimate as plain text, read as the builder\'s estimate', () => {
    renderBuilder({ builder: makeBuilder({ estimate: 40 }) });
    expect(document.querySelector('.progress-pct')?.textContent).toBe("Builder's estimate 40%");
    expect(document.querySelector('.builder-visually-hidden')?.textContent).toBe("Builder's estimate ");
    expect(screen.getByRole('cell', { name: "Builder's estimate 40%" })).toBe(progressCell());
  });

  it('draws no bar', () => {
    renderBuilder({ builder: makeBuilder({ estimate: 40 }) });
    expect(document.querySelector('.progress-bar')).toBeNull();
    expect(document.querySelector('.progress-fill')).toBeNull();
    expect(progressCell().querySelector('[style]')).toBeNull();
  });

  it('shows 100% at 100', () => {
    renderBuilder({ builder: makeBuilder({ estimate: 100 }) });
    expect(progressCell().textContent).toBe("Builder's estimate 100%");
  });

  it('shows 0% when the builder said 0', () => {
    renderBuilder({ builder: makeBuilder({ estimate: 0 }) });
    expect(progressCell().textContent).toBe("Builder's estimate 0%");
  });

  it('leaves the cell empty when the builder has said none, whatever the computed figure', () => {
    renderBuilder({ builder: makeBuilder({ estimate: null, progress: 50 }) });
    expect(progressCell().textContent).toBe('');
    expect(progressCell().children.length).toBe(0);
  });

  it('leaves the cell empty for a soft builder', () => {
    renderBuilder({ builder: makeBuilder({ mode: 'soft', estimate: null, progress: 0 }) });
    expect(progressCell().textContent).toBe('');
  });

  it('leaves the cell empty for an older Tower\'s row, which has no estimate field', () => {
    const builder = makeBuilder({ progress: 75 });
    delete (builder as Partial<OverviewBuilder>).estimate;
    renderBuilder({ builder });
    expect(progressCell().textContent).toBe('');
  });

  it('shows the estimate the same way on a blocked row', () => {
    renderBuilder({ builder: makeBuilder({ estimate: 60, blocked: 'pr', blockedGate: 'pr' }) });
    expect(progressCell().textContent).toBe("Builder's estimate 60%");
    expect(progressCell().querySelector('[class*="blocked"]')).toBeNull();
  });

  it('no longer reads the computed progress (a pin on the source)', () => {
    const source = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'components', 'BuilderCard.tsx'), 'utf8');
    expect(source).not.toMatch(/\.progress\b/);
  });
});
