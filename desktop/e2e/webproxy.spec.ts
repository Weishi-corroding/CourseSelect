import { test, expect } from '@playwright/test';

test.afterEach(async ({ request }) => {
  if (process.env.COURSESELECT_WEBPROXY_E2E !== '1') return;
  const state = await (await request.get('/api/state')).json();
  const account = state.accounts.find((a: { username: string }) => a.username === '202500001');
  if (!account) return;
  const csrf = (await (await request.get('/api/bootstrap')).json()).csrf;
  await request.post('/api/remove-account', { headers: { 'x-csrf-token': csrf }, data: { id: account.id } });
});

test('completes explicit Enterprise WeChat MFA through the browser and protected backend', async ({ page, request }, info) => {
  test.skip(process.env.COURSESELECT_WEBPROXY_E2E !== '1', 'Start the local Postman simulation and set COURSESELECT_WEBPROXY_E2E=1');
  const control = async (body = {}) => (await request.post((process.env.ACADEMIC_TEST_BASE || 'http://127.0.0.1:4900/academic') + '/__control', { data: body })).json();
  await control({ mode: 'mfa', reset: true });
  await page.goto('/');
  await page.getByRole('button', { name: /添加账号$/ }).click();
  await page.getByLabel('统一认证账号', { exact: true }).fill('202500001');
  await page.getByLabel('统一认证密码', { exact: true }).fill('fixture-password');
  await page.getByRole('button', { name: '通过 WebProxy 登录', exact: true }).click();
  const verification = page.getByRole('form', { name: '202500001 企业微信验证' });
  await expect(verification).toBeVisible();
  expect((await control()).calls['/esc-sso/message/code']).toBeUndefined();
  await verification.getByRole('button', { name: '发送企业微信验证码', exact: true }).click();
  const code = verification.getByLabel('202500001 企业微信验证码', { exact: true });
  await expect(code).toBeEnabled();
  await expect(code).toHaveAttribute('type', 'password');
  await expect(verification.getByRole('button', { name: /秒后可重发/ })).toBeDisabled();
  await code.fill('000000');
  await verification.getByRole('button', { name: '完成 WebProxy 登录', exact: true }).click();
  await expect(code).toHaveValue('');
  await expect(verification).toBeVisible();
  await page.screenshot({ animations: 'disabled', path: info.outputPath('webproxy-verification.png') });
  await code.fill('123456');
  await verification.getByRole('button', { name: '完成 WebProxy 登录', exact: true }).click();
  await expect(verification).toHaveCount(0);
  const state = await (await request.get('/api/state')).json();
  expect(state.accounts.find((a: { username: string }) => a.username === '202500001')?.signedIn).toBe(true);
  const calls = (await control()).calls;
  expect(calls['/esc-sso/message/code']).toBe(1);
  expect(calls['/dhu/selectcourse/scSubmit']).toBeUndefined();
  expect(calls['/dhu/selectcourse/cancelSC']).toBeUndefined();
});
