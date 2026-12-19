/**
 * Spec 2141, plan phase 4: the conversation view's line channel on the terminal's own connection, as
 * scenarios over a `PaneDriver`. Nothing of it is drawn yet: what the channel says is `data-lines` on
 * the view. Run against the stub Tower's pane fixture by `conversation-view.spec.ts`, and against a
 * real scratch Tower in phase 9.
 */

import { expect } from '@playwright/test';
import { prompt, resetFixtures } from '../../__tests__/conversation/fixtures.js';
import type { PaneDriver } from './driver.js';
import { expectConversation, type PaneScenario } from './view.scenarios.js';

/** The control frames only the conversation view's box sends. */
const BOX_FRAMES = ['line-hello', 'ping', 'line', 'key', 'draft'];

function boxFrames(controls: readonly string[]): string[] {
  return controls.filter(type => BOX_FRAMES.includes(type));
}

/**
 * What a tab turned to its conversation sends: the hello and ping, then, to a Tower that moves drafts
 * (a real one; the stub Tower does not), the take of Claude Code's draft on entering (Issue #2260).
 */
function expectEntered(frames: readonly string[]): void {
  expect(frames.slice(0, 2)).toEqual(['line-hello', 'ping']);
  // One take at most, whatever entering moments came together (shown, focus in the box).
  expect(frames.slice(2).length).toBeLessThanOrEqual(1);
  expect(frames.slice(2).filter(type => type !== 'draft')).toEqual([]);
}

/** The tab's control frames once none has been sent for a while: the page has settled. */
async function settledControls(driver: PaneDriver, id: string): Promise<string[]> {
  let before = (await driver.terminalTraffic(id)).controls;
  for (;;) {
    await driver.page.waitForTimeout(400);
    const now = (await driver.terminalTraffic(id)).controls;
    if (now.length === before.length) return now;
    before = now;
  }
}

const nothingNewOff: PaneScenario = {
  name: 'Spec 2141 (phase 4): with the setting off, on a codex tab, and on a Claude Code tab not turned to its conversation, the terminal\'s connection carries no frame of the box\'s',
  async run(driver) {
    resetFixtures();
    await driver.setSetting('off');
    await driver.openPage([
      { id: 'architect', harness: 'claude', pane: 'left', entries: [prompt('The architect says')] },
      { id: 'builder-codex', harness: 'codex', pane: 'right' },
    ]);
    for (const id of ['architect', 'builder-codex']) expect(boxFrames(await settledControls(driver, id)), id).toEqual([]);

    // The setting on: still nothing, on either tab, until a tab is turned to its conversation.
    await driver.setSetting('on');
    await driver.page.waitForTimeout(500);
    for (const id of ['architect', 'builder-codex']) expect(boxFrames(await settledControls(driver, id)), id).toEqual([]);

    // Turned to its conversation, the Claude Code tab asks its Tower once; the codex tab, not turned to its own, stays silent.
    await driver.tab('architect').getByRole('button', { name: 'Conversation view', exact: true }).click();
    await expectConversation(driver.tab('architect'));
    await expect(driver.tab('architect').locator('.cv-view')).toHaveAttribute('data-lines', 'ready');
    expectEntered(boxFrames(await settledControls(driver, 'architect')));
    expect(boxFrames(await settledControls(driver, 'builder-codex'))).toEqual([]);
  },
};

const turnedOnMidSession: PaneScenario = {
  name: 'Spec 2141 (phase 4): the view turned on with the terminal open asks on the terminal\'s one connection, without reconnecting it or sending a size',
  async run(driver) {
    resetFixtures();
    await driver.setSetting('off');
    await driver.openPage([{ id: 'architect', harness: 'claude', pane: 'left', entries: [prompt('The architect says')] }]);
    const controls = await settledControls(driver, 'architect');
    const before = await driver.terminalTraffic('architect');
    expect(before.connections).toBe(1);

    // The tab's one switch turns the setting on and the tab to its conversation (Issue #2226).
    await driver.tab('architect').getByRole('button', { name: 'Conversation view', exact: true }).click();
    await expectConversation(driver.tab('architect'));
    await expect(driver.tab('architect').locator('.cv-view')).toHaveAttribute('data-lines', 'ready');

    const after = await settledControls(driver, 'architect');
    expect(after.slice(0, controls.length)).toEqual(controls);
    expectEntered(after.slice(controls.length));
    const now = await driver.terminalTraffic('architect');
    expect({ connections: now.connections, resizes: now.resizes, frames: now.frames }).toEqual({
      connections: 1,
      resizes: before.resizes,
      frames: before.frames,
    });
  },
};

export const channelScenarios: readonly PaneScenario[] = [nothingNewOff, turnedOnMidSession];
