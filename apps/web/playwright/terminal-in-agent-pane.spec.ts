import { expect, test } from '@playwright/test';

/**
 * Spec 2136: run only by the `terminal-in-agent-pane` project, beside the terminal suites it re-runs
 * unchanged. It shows they ran against the Terminal inside AgentPane with the setting off: the page in
 * that mode, the setting read once and off, the Claude Code control offering only to turn the view on,
 * no part of the view in the page and no conversation request.
 */
test('the terminal fixture draws its Terminal inside AgentPane, with the setting off', async ({ page }) => {
  const asked: string[] = [];
  page.on('request', request => asked.push(`${request.method()} ${new URL(request.url()).pathname}`));
  await page.goto('/playwright/fixture/terminal.html');
  await expect(page.locator('body')).toHaveAttribute('data-terminal-in', 'agent-pane');
  await expect(page.locator('.agent-pane .terminal-container')).toHaveCount(1);
  await page.getByRole('button', { name: 'Conversation view', exact: true }).click();
  await expect(page.locator('.conversation-control-panel').getByRole('button')).toHaveText(['Turn on the conversation view (every agent, every device)']);
  await page.keyboard.press('Escape');
  await expect(page.locator('.cv-view, .agent-pane-view, .agent-pane-terminal-covered, [inert]')).toHaveCount(0);
  expect(asked.filter(request => request.endsWith('/api/conversation-view/setting'))).toEqual(['GET /playwright/fixture/api/conversation-view/setting']);
  expect(asked.filter(request => request.includes('/api/conversation/') || /ConversationView/.test(request))).toEqual([]);
});
