import { test, expect } from '@playwright/test';

test('builds a cached schedule and adds the whole plan without starting enrollment', async ({ page }) => {
  const writes: string[] = [];
  page.on('request', request => {
    if (request.method() === 'POST') writes.push(new URL(request.url()).pathname);
  });
  await page.goto('/');
  await page.getByRole('button', { name: '账号与设置', exact: true }).click();
  await page.getByLabel('选课人名称', { exact: true }).fill('虚构排课用户');
  await page.getByLabel('选课人账号', { exact: true }).fill('scheduler-fixture');
  await page.getByRole('button', { name: '添加选课人', exact: true }).click();
  await expect(page.getByText('虚构排课用户 · scheduler-fixture', { exact: false })).toBeVisible();
  await page.getByRole('button', { name: '课程与已选', exact: true }).click();
  await page.getByRole('button', { name: '智能排课', exact: true }).click();
  await page.getByLabel('查找课程', { exact: true }).fill('130101');
  await page.locator('.cs-scheduler-courses input[type=checkbox]').check();
  await page.getByRole('button', { name: '生成课表方案', exact: true }).click();
  await expect(page.locator('.cs-scheduler-plan').first()).toBeVisible();
  await page.getByRole('button', { name: '展开课表预览', exact: true }).first().click();
  await expect(page.locator('.cs-calendar').first()).toBeVisible();
  await page.getByRole('button', { name: '整套加入待选', exact: true }).first().click();
  await expect(page.getByText('方案已加入待选。', { exact: true })).toBeVisible();
  expect(writes).toContain('/api/plan');
  expect(writes).not.toContain('/api/select');
  expect(writes).not.toContain('/api/start');
  await page.getByRole('button', { name: '待选与监控', exact: true }).click();
  await expect(page.locator('.cs-list')).toContainText('数据结构');
  await expect(page.locator('.cs-list')).toContainText('paused');
});
