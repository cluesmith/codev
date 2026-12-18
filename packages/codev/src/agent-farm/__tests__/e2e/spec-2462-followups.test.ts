/** Spec 2462: the two existing Attention Tracking groups, against a scratch Tower and stand-in main. */
import type { APIRequestContext, Locator } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect } from './tower-auth.js';
import {
  expectReceived, openTowerAttention, openWorkspaceAttention, readRequests,
  scrollsSideways, threadOpen, useStandInMain, WIDTHS, withMain, type Workspace,
} from './requests-suite.js';

useStandInMain();

function at(offsetDays: number): string {
  return new Date(Date.now() + offsetDays * 24 * 60 * 60 * 1000).toISOString();
}

async function post(request: APIRequestContext, ws: Workspace, route: string, data: object) {
  const res = await request.post(`${ws.url}api/decisions/${route}`, { data });
  expect(res.ok(), await res.text()).toBe(true);
  return res.json();
}

async function picture(group: Locator, name: string): Promise<void> {
  const dir = process.env.FOLLOWUP_SCREENSHOTS;
  if (dir) mkdirSync(dir, { recursive: true });
  const path = dir ? join(dir, `${name}.png`) : test.info().outputPath(`${name}.png`);
  // The actual phone-sized viewport is checked before this. Keep its width for the picture, but
  // make room vertically for all three expanded cards inside each page's scrolling pane.
  const page = group.page();
  const viewport = page.viewportSize();
  const fullHeight = await group.evaluate((element) => element.scrollHeight + 300);
  const taller = viewport !== null && viewport.height < fullHeight;
  try {
    if (taller) await page.setViewportSize({ width: viewport.width, height: fullHeight });
    await group.screenshot({ path, animations: 'disabled' });
  } finally {
    if (taller) await page.setViewportSize(viewport);
  }
  await test.info().attach(name, { path, contentType: 'image/png' });
}

for (const [width, viewport] of WIDTHS) {
  test(`follow-ups in both Tracking groups on ${width}, without changing the open list`, async ({ page, request }) => {
    test.setTimeout(180_000);
    await page.setViewportSize(viewport);
    await withMain(request, { decisionsFile: true, listed: true }, async (ws) => {
      const trackedTitle = 'Review the build notes';
      const tracked = await post(request, ws, 'requests', { text: trackedTitle, requestId: 'owner-request' });
      await post(request, ws, 'requests/track', { id: tracked.id, answers: 0 });
      const previous = await readRequests(request, ws);
      const dueTitle = 'Check the migration';
      const futureTitle = 'Review the archive';
      const overdue = await post(request, ws, 'followups', {
        from: 'main', title: dueTitle, owes: 'Tell the owner whether the migration completed', due: at(-1),
        text: 'The migration finished. Checking the result.',
      });
      const future = await post(request, ws, 'followups', {
        from: 'main', title: futureTitle, owes: 'Summarize the archive review for the owner', due: at(2),
      });
      expect((await readRequests(request, ws)).open).toEqual(previous.open);

      for (const place of ['tower', 'workspace'] as const) {
        const machine = place === 'tower';
        if (machine) await openTowerAttention(page);
        else await openWorkspaceAttention(page, ws);
        const scope = page.locator(machine ? '#machine-tab-panel-decisions' : '.decisions-view');
        const count = scope.locator(machine ? '.codev-machine-decisions__count' : '.decisions-count');
        await expect(count).toHaveText(machine ? '· 1 waiting' : '1 waiting', { timeout: 15_000 });
        const tracking = scope.locator(machine ? '.codev-machine-decisions__tracking' : '.decisions-tracking');
        await tracking.locator('summary').click();
        await expect(tracking.locator('summary')).toHaveText(/^Tracking\s*3$/);
        await expect(tracking.getByRole('article', { name: trackedTitle })).toBeVisible();
        const late = tracking.getByRole('article', { name: dueTitle });
        const upcoming = tracking.getByRole('article', { name: futureTitle });
        await expect(late).toContainText('main follows up');
        await expect(late).toContainText('Tell the owner whether the migration completed');
        await expect(late).toContainText('Overdue:');
        await expect(late).toContainText('Latest news:');
        await expect(upcoming).toContainText('Due:');
        await expect(upcoming).not.toContainText('Overdue:');
        await expect(late.getByRole('button', { name: 'Track', exact: true })).toHaveCount(0);
        await expect(late.locator('.decisions-thread-awaiting')).toHaveCount(0);
        expect(await scrollsSideways(page)).toBe(false);
        expect(await tracking.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
        await picture(tracking, `tracking-${place}-${viewport.width}`);
      }

      const late = page.locator('.decisions-tracking').getByRole('article', { name: dueTitle });
      const replyBox = late.getByRole('textbox', { name: 'Reply to main' });
      await replyBox.fill('Please include the final check.');
      await late.getByRole('button', { name: 'Send', exact: true }).click();
      const thread = late.getByRole('list', { name: 'Follow-up thread' });
      await expect(thread).toContainText('Please include the final check.');
      await expectReceived(`REPLY ${overdue.id}: ${dueTitle}`);
      await post(request, ws, 'answer', { id: overdue.id, from: 'main', answer: 'The final check passed.' });
      await expect(thread.getByRole('listitem')).toHaveCount(3, { timeout: 15_000 });
      await expect(thread.getByRole('listitem').last()).toContainText('The final check passed.');
      await expect(late.locator('.decisions-thread-awaiting')).toHaveCount(0);
      await late.getByRole('button', { name: 'Done', exact: true }).click();
      await expect(late).toHaveCount(0);
      expect(await threadOpen(request, ws, overdue.id)).toBe(false);
      expect(await threadOpen(request, ws, future.id)).toBe(true);
      await expectReceived(`DONE ${overdue.id}: the owner ended this follow-up.`);
      expect((await readRequests(request, ws)).open).toEqual(previous.open);
    });
  });
}
