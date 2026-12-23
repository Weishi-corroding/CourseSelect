import { test, expect } from '@playwright/test';

test('merges teaching classes and saves a per-task borderless mode menu', async ({ page, request }, info) => {
  const csrf = (await (await request.get('/api/bootstrap')).json()).csrf;
  const post = (path: string, data: unknown) => request.post('/api' + path, { headers: { 'x-csrf-token': csrf }, data });
  const response = await post('/desktop/account-save', { username: 'task-modes-fixture' });
  const initial = await response.json();
  const account = initial.people.find((a: { username: string }) => a.username === 'task-modes-fixture');
  try {
    await post('/desktop/settings', { interval: 0.2, pickupInterval: 2 });
    await post('/account', { id: account.id });
    await post('/plan', { cttId: '294277' });
    await post('/plan', { cttId: '294278' });
    await page.goto('/');
    await page.getByRole('button', { name: '任务工作台', exact: true }).click();
    await expect(page.getByLabel('抢课间隔', { exact: true })).toHaveValue('0.2');
    await expect(page.getByLabel('捡漏间隔', { exact: true })).toHaveValue('2');
    await expect(page.getByLabel('并发上限', { exact: true })).toHaveCount(0);
    await expect(page.locator('.task')).toHaveCount(1);
    await expect(page.locator('.task')).toContainText('294278');
    const picker = page.getByLabel('任务启动模式 294277', { exact: true });
    await expect(picker).toHaveValue('pickup');
    expect(await picker.evaluate(el => getComputedStyle(el).borderWidth)).toBe('0px');
    const row = (await page.locator('.task').boundingBox())!, menu = (await picker.boundingBox())!;
    expect(menu.x).toBeGreaterThan(row.x + row.width / 2);
    await picker.selectOption('direct');
    await expect.poll(async () => (await (await request.get('/api/state')).json()).tasks.find((t: { accountId: string }) => t.accountId === account.id).mode).toBe('direct');
    await page.reload();
    await page.getByRole('button', { name: '任务工作台', exact: true }).click();
    await expect(picker).toHaveValue('direct');
    await page.screenshot({ path: info.outputPath('task-mode.png') });
  } finally {
    await post('/remove-account', { id: account.id });
    await post('/desktop/settings', { interval: initial.settings.interval, pickupInterval: initial.settings.pickupInterval });
  }
});
