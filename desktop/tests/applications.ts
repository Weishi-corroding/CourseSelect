// Focused new-feature checks. All school HTTP is routed to a local Postman fixture.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createBackend } from '../server/app';
import { DesktopRuntime } from '../server/runtime';
import { createVaultStore } from '../server/vault';
import { createServerCipher } from '../server/cipher';
import { CourseSelectManager } from '../../typescript/src/manager';
import { parseApplications, parseSelected } from '../../typescript/src/parser';

const simulation = process.env.ACADEMIC_TEST_BASE || 'http://127.0.0.1:4916/academic';
async function control(mode?: string, reset = false) {
  return (await fetch(simulation + '/__control', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ mode, reset }) })).json();
}
const wire: typeof fetch = async (input, init) => {
  const url = new URL(String(input)); assert.equal(url.origin, 'https://webproxy.dhu.edu.cn');
  const response = await fetch(simulation + url.pathname + url.search, init);
  Object.defineProperty(response, 'url', { value: url.href }); return response;
};
async function fixture(mode = 'normal') {
  await control(mode, true);
  const directory = await mkdtemp(join(tmpdir(), 'course-applications-'));
  const storage = createVaultStore(directory, createServerCipher(directory));
  const runtime = new DesktopRuntime({ storage, fetch: wire, notify: async () => {} }, {
    courses: [{ code: 'C001', name: '虚构课程', credit: '2', department: '虚构学院' }],
    sections: { C001: [{ cttId: '1002', courseCode: 'C001', courseName: '虚构课程', classNo: '2', teacher: '测试教师', capacity: 2, enrolled: 1, applied: 0, campus: '松江', scope: '', schedule: [] }] },
  });
  await runtime.dispatch('/login', { username: '202500001', password: 'fixture-password' });
  const service = await createBackend({ directory, port: 0, runtime, staticDirectory: process.env.COURSESELECT_APPLICATIONS_UI_DIR });
  const base = await service.listen(), csrf = (await (await fetch(base + '/api/bootstrap')).json()).csrf;
  const post = (path: string, data: object = {}, token = csrf) => fetch(base + '/api' + path, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-csrf-token': token }, body: JSON.stringify(data),
  });
  const state = async () => (await (await fetch(base + '/api/state')).json());
  return { base, runtime, post, state, async close() { await service.close(); await rm(directory, { recursive: true, force: true }); } };
}
const withdrawal = { termId: 88, courseCode: 'C002', classNo: '3', confirm: true };
const cancelCount = async () => (await control()).calls['/dhu/selectcourse/cancelSC'] || 0;
async function main() {
  if (process.argv.includes('--ui-only')) {
    const { chromium } = await import('@playwright/test');
    const e = await fixture(), browser = await chromium.launch({ headless: true });
    try {
      await e.post('/applications');
      const page = await browser.newPage();
      page.on('dialog', dialog => { void dialog.accept(); });
      await page.goto(e.base);
      await page.getByRole('button', { name: '已选课程', exact: true }).click();
      const region = page.getByRole('region', { name: '已申请课程', exact: true });
      await region.getByRole('heading', { name: '虚构申请课程', exact: true }).waitFor();
      assert(await region.evaluate(element => !!(document.querySelector('.cs-selected-displaybar')!.compareDocumentPosition(element) & Node.DOCUMENT_POSITION_FOLLOWING)));
      await page.getByRole('button', { name: '课程表', exact: true }).click();
      assert(await region.isVisible());
      await page.getByRole('button', { name: '列表', exact: true }).click();
      const response = page.waitForResponse(r => r.url().endsWith('/api/applications/withdraw'));
      await region.getByRole('button', { name: '退选申请 虚构申请课程', exact: true }).click();
      assert.equal((await response).status(), 200);
      await region.getByText('当前暂无已申请课程。', { exact: true }).waitFor();
      assert.equal((await control()).lastCancel.cancelType, '2');
      const account = (await e.state()).accounts[0]; assert.deepEqual(account.selected.map((c: any) => c.cttId), ['1001']);
      console.log('Production UI verified: applications below selected list/table, withdrawal removes application only (cancelType=2).');
    } finally { await browser.close(); await e.close(); }
    return;
  }
  assert.deepEqual(parseSelected({ enrollCourses: [], selectedCourses: [{ courseCode: 'C002' }] }), []);
  assert.equal(parseApplications({ selectedCourses: [{ courseCode: 'C002', classNo: 3 }] })![0].classNo, '3');
  assert.deepEqual(parseApplications({ selectedCourses: [] }), []);
  assert.equal(parseApplications({ enrollCourses: [] }), undefined);
  assert.throws(() => parseApplications({ selectedCourses: {} }));
  const e = await fixture();
  try {
    const bin = process.platform === 'win32' ? 'postman.exe' : 'postman';
    const run = await promisify(execFile)(bin, ['collection', 'run', resolve('../postman/collections/applications'), '--env-var', 'base=' + e.base], { timeout: 45000 });
    console.log(run.stdout.trim());
    assert.deepEqual((await control()).lastCancel, { courseCode: 'C002', classNo: '3', cancelType: '2' });
    assert.equal((await e.post('/drop', { termId: 88, courseCode: 'C001', classNo: '1', confirm: true })).status, 200);
    assert.equal((await control()).lastCancel.cancelType, '1');
  } finally { await e.close(); }
  for (const mode of ['application-drop-rejected', 'application-drop-unknown', 'application-drop-unconfirmed', 'application-drop-lost-response', 'application-drop-slow']) {
    const e = await fixture(mode);
    try {
      await e.post('/applications');
      assert.equal((await e.post('/applications/withdraw', { ...withdrawal, confirm: false })).status, 400);
      assert.equal((await e.post('/applications/withdraw', { ...withdrawal, termId: 89 })).status, 400);
      assert.equal((await e.post('/applications/withdraw', { ...withdrawal, courseCode: 'C001', classNo: '1' })).status, 400);
      assert.equal((await e.post('/applications/withdraw', withdrawal, 'wrong')).status, 403);
      assert.equal(await cancelCount(), 0);
      if (mode === 'application-drop-slow') {
        const responses = await Promise.all([e.post('/applications/withdraw', withdrawal), e.post('/applications/withdraw', withdrawal)]);
        assert.deepEqual(responses.map(r => r.status).sort(), [200, 400]);
      } else {
        assert.equal((await e.post('/applications/withdraw', withdrawal)).status, 400);
        if (mode !== 'application-drop-rejected') {
          assert.equal((await e.post('/applications/withdraw', withdrawal)).status, 400);
          assert.equal(await cancelCount(), 1);
        }
      }
      const account = (await e.state()).accounts[0];
      assert.deepEqual(account.selected.map((c: any) => c.cttId), ['1001']);
      assert.equal(account.applications.courses.length, ['application-drop-slow', 'application-drop-lost-response'].includes(mode) ? 0 : 1);
      assert.equal((await control()).lastCancel.cancelType, '2');
    } finally { await e.close(); }
  }
  for (const mode of ['applications-missing', 'enrollment-empty', 'application-submit']) {
    const e = await fixture();
    try {
      await e.post('/applications'); await control(mode);
      if (mode === 'applications-missing') {
        assert.equal((await e.post('/applications')).status, 400);
        assert.equal((await e.state()).accounts[0].applications.courses.length, 1);
      } else if (mode === 'enrollment-empty') {
        await e.post('/applications'); const account = (await e.state()).accounts[0];
        assert.equal(account.selected.length, 0); assert.equal(account.timetable.courses.length, 0); assert.equal(account.applications.courses.length, 1);
      } else {
        const initial = await e.state();
        assert.equal((await e.post('/select', { accountId: initial.currentAccount, termId: initial.termId, cttId: '1002', confirm: true })).status, 200);
        const current = await e.state();
        assert.equal(current.tasks[0].state, 'done'); assert(current.tasks[0].message.includes('申请'));
        assert(!current.accounts[0].selected.some((c: any) => c.cttId === '1002'));
        assert(current.accounts[0].applications.courses.some((c: any) => c.cttId === '1002'));
      }
    } finally { await e.close(); }
  }
  await control('normal', true);
  let saved: unknown;
  const manager = new CourseSelectManager({ fetch: wire, notify: async () => {}, storage: { read: async () => saved, write: async value => { saved = structuredClone(value); } } });
  await manager.dispatch('/login', { username: '202500001', password: 'fixture-password' });
  const mobile = await manager.dispatch<any>('/applications'); assert.equal(mobile.accounts[0].applications.courses.length, 1);
  const after = await manager.dispatch<any>('/applications/withdraw', withdrawal);
  assert.equal(after.accounts[0].applications.courses.length, 0); assert.equal(after.accounts[0].selected.length, 1);
  assert.equal((await control()).lastCancel.cancelType, '2');
  console.log('Application checks passed: separate lists, empty/missing data, application vs enrollment confirmation, both runtimes, type-2 withdrawal/type-1 enrolled drop, no duplicate replay.');
}
void main().catch(error => { console.error(error); process.exitCode = 1; });
