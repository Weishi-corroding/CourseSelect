import { expect, test } from '@playwright/test';

test('queries the selected exam semester, caches results across switches, and shows empty results and errors', async ({ page }) => {
  const state = await (await page.request.get('/api/state')).json();
  delete state.catalogRef;
  const account = { id: 'exam-user', username: 'exam-user', signedIn: true, savedPassword: false, selected: [] };
  await page.route('**/api/state', route => route.fulfill({ json: { ...state, accounts: [account], currentAccount: account.id } }));
  const calls: { accountId: string; termId: number }[] = [];
  await page.route('**/api/exams', async route => {
    const body = route.request().postDataJSON();
    calls.push(body);
    if (body.termId === 85) return route.fulfill({ status: 502, json: { error: { message: '教务考试查询暂时不可用。' } } });
    const exams = body.termId === 89 ? [{ date: '2027-06-21', time: '09:00–11:00', courseName: '模拟课程', room: '松1101' }] : [];
    await route.fulfill({ json: { ...body, checkedAt: 1_700_000_000_000, exams } });
  });

  await page.goto('/');
  await page.getByRole('button', { name: '考试列表', exact: true }).click();
  const panel = page.getByRole('region', { name: '考试列表' });
  const query = panel.getByRole('button', { name: '查询考试' });
  const previous = panel.getByRole('button', { name: '上一学期' });
  const next = panel.getByRole('button', { name: '下一学期' });
  await expect(panel.getByRole('spinbutton', { name: '考试学期' })).toHaveText('2027春');
  await query.click();
  const table = panel.getByRole('table', { name: '考试安排' });
  for (const value of ['2027-06-21', '09:00–11:00', '模拟课程', '松1101'])
    await expect(table.getByRole('cell', { name: value, exact: true })).toBeVisible();

  await previous.click();
  await expect(table).toHaveCount(0);
  await expect(panel.getByRole('spinbutton', { name: '考试学期' })).toHaveText('2026秋');
  await query.click();
  await expect(panel.getByRole('status')).toContainText('该学期暂无考试安排。');

  await previous.click();
  await query.click();
  await expect(panel.getByRole('alert')).toHaveText('教务考试查询暂时不可用。');

  // Switching back to cached semesters immediately shows the cached exam lists without new requests.
  await next.click();
  await expect(panel.getByRole('status')).toContainText('该学期暂无考试安排。');
  await next.click();
  await expect(table.getByRole('cell', { name: '模拟课程', exact: true })).toBeVisible();

  // Switching away to another tab and returning preserves the cached exam list.
  await page.getByRole('button', { name: '课程查询', exact: true }).click();
  await page.getByRole('button', { name: '考试列表', exact: true }).click();
  await expect(table.getByRole('cell', { name: '模拟课程', exact: true })).toBeVisible();

  // Switching to calendar view shows the exam on its date and reveals details on hover.
  await panel.getByRole('button', { name: '日历', exact: true }).click();
  const examButton = panel.getByRole('button', { name: /模拟课程/ });
  await expect(examButton).toBeVisible();
  await examButton.hover();
  const tooltip = panel.getByRole('tooltip');
  await expect(tooltip).toContainText('模拟课程');
  await expect(tooltip).toContainText('2027-06-21');
  await expect(tooltip).toContainText('松1101');

  expect(calls).toEqual([89, 88, 85].map(termId => ({ accountId: account.id, termId })));
});
