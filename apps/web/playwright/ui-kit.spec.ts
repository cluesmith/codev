import { expect, test, type Locator } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { FRAME_CONTROL, type DashboardState } from '@cluesmith/codev-types';

test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

const architects = ['main', 'sibling'].map(name => ({ name, terminalId: name, port: 0, pid: 1 }));
const state: DashboardState = {
  architect: architects[0],
  architects,
  builders: [],
  utils: [],
  annotations: [],
  workspaceName: 'Example workspace',
};

async function expectTouchTarget(control: Locator) {
  const box = await control.boundingBox();
  expect(box?.width).toBeGreaterThanOrEqual(44);
  expect(box?.height).toBeGreaterThanOrEqual(44);
}

test.beforeEach(async ({ page }) => {
  await page.route('**/api/**', (route) => route.abort());
  await page.route('**/api/state', (route) => route.fulfill({ json: state }));
  await page.route('**/api/conversation-view/setting', (route) => route.fulfill({ json: { setting: 'off' } }));
  await page.routeWebSocket('**/ws/terminal/*', (socket) => {
    for (const frame of [
      { type: 'size', payload: { cols: 100, rows: 24, holder: 'other', by: 'Desktop' } },
      { type: 'replay-complete', payload: {} },
    ]) {
      socket.send(Buffer.concat([Buffer.from([FRAME_CONTROL]), Buffer.from(JSON.stringify(frame))]));
    }
  });
});

test('workspace tabs and terminal controls are touch-sized without page overflow', async ({ page }) => {
  await page.goto('/');
  expect(await page.evaluate(() => matchMedia('(any-pointer: coarse)').matches)).toBe(true);
  const tabs = page.getByRole('tablist', { name: 'Content tabs' });
  await tabs.getByRole('tab', { name: 'main', exact: true }).tap();
  const resize = page.getByRole('button', { name: "Use this window's size" });
  await expect(resize).toBeVisible();

  for (const width of [390, 360]) {
    await page.setViewportSize({ width, height: 844 });
    for (const tab of await tabs.getByRole('tab').all()) await expectTouchTarget(tab);
    await expectTouchTarget(page.getByRole('button', { name: 'Refresh terminal' }));
    await expectTouchTarget(resize);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
  }
});

test('Remove Architect traps focus, restores it on Escape, and passes axe at phone width', async ({ page }) => {
  // The remove trigger is desktop-only. Keep the real split view while exercising its actual
  // dialog in the same touch viewport; CSS and all other media queries still see the phone.
  await page.addInitScript(() => {
    const match = window.matchMedia.bind(window);
    window.matchMedia = (query) => match(query === '(max-width: 768px)' ? '(min-width: 768px)' : query);
  });
  let removals = 0;
  await page.route('**/api/architects/sibling', (route) => {
    removals++;
    return route.fulfill({ status: 409, json: { error: 'Architect could not be removed.' } });
  });
  await page.goto('/');
  const trigger = page.getByRole('button', { name: 'Close sibling' });
  await trigger.press('Enter');

  const dialog = page.getByRole('alertdialog', { name: /Remove architect sibling/ });
  const cancel = dialog.getByRole('button', { name: 'Cancel' });
  const remove = dialog.getByRole('button', { name: 'Remove' });
  await expect(cancel).toBeFocused();
  await expectTouchTarget(cancel);
  await expectTouchTarget(remove);
  await page.keyboard.press('Shift+Tab');
  await expect(remove).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(cancel).toBeFocused();
  const audit = await new AxeBuilder({ page }).include('[role="alertdialog"]').analyze();
  expect(audit.violations).toEqual([]);

  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(trigger).toBeFocused();
  expect(removals).toBe(0);

  await trigger.press('Enter');
  await remove.tap();
  await expect(dialog.getByRole('alert')).toHaveText('Architect could not be removed.');
  await cancel.tap();
  await expect(dialog).toHaveCount(0);
  await expect(trigger).toBeFocused();
  expect(removals).toBe(1);
});
