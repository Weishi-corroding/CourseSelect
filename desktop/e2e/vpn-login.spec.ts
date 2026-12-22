import { test, expect } from '@playwright/test';

test('offers VPN beside batch login without separate VPN credentials', async ({ page, request }, info) => {
  const csrf = (await (await request.get('/api/bootstrap')).json()).csrf;
  const post = (path: string, data: unknown) => request.post('/api' + path, { headers: { 'x-csrf-token': csrf }, data });
  const initial = await (await post('/desktop/account-save', { username: 'vpn-ui-fixture', password: 'fictional-only' })).json();
  const person = initial.people.find((a: { username: string }) => a.username === 'vpn-ui-fixture');
  let submitted: unknown;
  await page.route('**/api/state', async route => {
    const response = await route.fetch();
    await route.fulfill({ json: { ...await response.json(), vpnAvailable: true } });
  });
  await page.route('**/api/desktop/login-many', async route => {
    submitted = route.request().postDataJSON();
    await route.fulfill({ json: { ...initial, vpnAvailable: true } });
  });
  try {
    await page.goto('/');
    await page.getByRole('button', { name: '账号与设置', exact: true }).click();
    const picker = page.getByLabel('更新登录态使用的链路', { exact: true });
    const login = page.getByRole('button', { name: '更新所选账号登录态', exact: true });
    await expect(picker).toHaveValue('webproxy');
    expect(await picker.evaluate(el => getComputedStyle(el).borderWidth)).toBe('0px');
    expect(await login.evaluate(el => el.nextElementSibling?.getAttribute('aria-label'))).toBe('更新登录态使用的链路');
    await page.getByLabel('批量登录 vpn-ui-fixture', { exact: true }).check();
    await picker.selectOption('vpn'); await login.click();
    await expect.poll(() => submitted).toEqual({ accountIds: [person.id], connectionMode: 'vpn' });
    expect(JSON.stringify(submitted)).not.toContain('fictional-only');
    await expect(page.getByLabel('VPN 密码', { exact: true })).toHaveCount(0);
    await page.screenshot({ path: info.outputPath('vpn-login-option.png') });
  } finally {
    await post('/remove-account', { id: person.id });
  }
});
