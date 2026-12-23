import { test, expect } from '@playwright/test';

test('offers direct login and persists the account connection choice', async ({ page, request }, info) => {
  await page.goto('/');
  await page.getByRole('button', { name: /添加账号$/ }).click();
  await expect(page.getByLabel('登录链路', { exact: true })).toHaveValue('webproxy');
  await page.getByLabel('登录链路', { exact: true }).selectOption('direct');
  await expect(page.getByRole('button', { name: '直连登录', exact: true })).toBeVisible();

  await page.getByRole('button', { name: '账号与设置', exact: true }).click();
  await page.getByLabel('选课人名称', { exact: true }).fill('直连测试用户');
  await page.getByLabel('选课人账号', { exact: true }).fill('direct-fixture');
  await page.getByRole('button', { name: '添加选课人', exact: true }).click();
  await expect(page.locator('.people-list')).toContainText('直连测试用户');
  await page.getByLabel('批量登录 直连测试用户', { exact: true }).check();
  const picker = page.getByLabel('更新登录态使用的链路', { exact: true });
  await picker.selectOption('direct');
  const update = page.getByRole('button', { name: '更新所选账号登录态', exact: true });
  const buttonBox = (await update.boundingBox())!, pickerBox = (await picker.boundingBox())!;
  expect(pickerBox.x).toBeGreaterThanOrEqual(buttonBox.x + buttonBox.width);
  expect(Math.abs(pickerBox.y + pickerBox.height / 2 - buttonBox.y - buttonBox.height / 2)).toBeLessThan(2);
  expect(await picker.evaluate(el => getComputedStyle(el).borderWidth)).toBe('0px');
  await update.click();
  await expect(page.locator('.people-list')).toContainText('直连');
  await page.screenshot({ path: info.outputPath('batch-login-connection.png') });
  let state = await (await request.get('/api/state')).json();
  const account = state.people.find((a: { username: string }) => a.username === 'direct-fixture');
  expect(account.connectionMode).toBe('direct');
  await page.reload();
  await page.getByRole('button', { name: '账号与设置', exact: true }).click();
  await expect(page.locator('.people-list .work-row').filter({ hasText: 'direct-fixture' })).toContainText('直连');
  await page.getByLabel('批量登录 直连测试用户', { exact: true }).check();
  await picker.selectOption('webproxy');
  await update.click();
  await expect.poll(async () => {
    state = await (await request.get('/api/state')).json();
    return state.people.find((a: { id: string }) => a.id === account.id).connectionMode;
  }).toBe('webproxy');
  const csrf = (await (await request.get('/api/bootstrap')).json()).csrf;
  await request.post('/api/remove-account', { headers: { 'x-csrf-token': csrf }, data: { id: account.id } });
});
