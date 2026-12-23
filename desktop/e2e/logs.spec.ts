import { test, expect } from '@playwright/test';

test('opens logs at the bottom and follows updates until the user scrolls up', async ({ page }) => {
  const logs = Array.from({ length: 200 }, (_, i) => ({ id: i + 1, at: Date.now(), level: 'info', message: `测试日志 ${i + 1}` }));
  await page.route('**/api/state', async route => {
    const response = await route.fetch({ headers: { ...route.request().headers(), 'if-none-match': '' } });
    await route.fulfill({ response, json: { ...await response.json(), logs } });
  });
  await page.goto('/');
  await page.getByRole('button', { name: '运行日志', exact: true }).click();
  const panel = page.getByRole('log');
  const atBottom = () => panel.evaluate(el => el.scrollHeight - el.scrollTop - el.clientHeight <= 1);
  await expect.poll(atBottom).toBe(true);
  expect(await panel.evaluate(el => el.scrollTop)).toBeGreaterThan(0);
  await panel.evaluate(el => { el.scrollTop = 0; el.dispatchEvent(new Event('scroll')); });
  logs.push({ id: 201, at: Date.now(), level: 'info', message: '测试日志 201' });
  await expect(panel.locator('div').last()).toContainText('测试日志 201');
  expect(await panel.evaluate(el => el.scrollTop)).toBe(0);
  await panel.evaluate(el => { el.scrollTop = el.scrollHeight; el.dispatchEvent(new Event('scroll')); });
  logs.push({ id: 202, at: Date.now(), level: 'info', message: '测试日志 202' });
  await expect(panel.locator('div').last()).toContainText('测试日志 202');
  await expect.poll(atBottom).toBe(true);
  await panel.evaluate(el => { el.scrollTop = 0; el.dispatchEvent(new Event('scroll')); });
  await page.getByRole('button', { name: '账号与设置', exact: true }).click();
  await page.getByRole('button', { name: '运行日志', exact: true }).click();
  await expect.poll(atBottom).toBe(true);
});
