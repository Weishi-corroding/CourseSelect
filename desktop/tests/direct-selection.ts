// New endpoint verification only. All academic HTTP must hit the local Postman simulation.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { DesktopRuntime } from '../server/runtime';
import { createBackend } from '../server/app';
import { createServerCipher } from '../server/cipher';
import { createVaultStore } from '../server/vault';

const simulation = process.env.ACADEMIC_TEST_BASE || 'http://127.0.0.1:4915/academic';
async function control(mode = 'normal', reset = false) {
  return (await fetch(simulation + '/__control', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ mode, reset }) })).json();
}
const transport: typeof fetch = async (input, init) => {
  const url = new URL(String(input)); assert.equal(url.origin, 'https://webproxy.dhu.edu.cn');
  const response = await fetch(simulation + url.pathname + url.search, init);
  Object.defineProperty(response, 'url', { value: url.href }); return response;
};
async function fixture(mode = 'normal') {
  await control(mode, true);
  const directory = await mkdtemp(join(tmpdir(), 'course-direct-'));
  const storage = createVaultStore(directory, createServerCipher(directory));
  const runtime = new DesktopRuntime({ storage, fetch: transport, notify: async () => {} }, {
    courses: [{ code: 'C001', name: '虚构课程', credit: '2', department: '虚构学院' }],
    sections: { C001: [{ cttId: '1002', courseCode: 'C001', courseName: '虚构课程', classNo: '2', teacher: '测试教师', capacity: 2, enrolled: 2, applied: 3, scope: '', campus: '松江', schedule: [] }] },
  });
  await runtime.dispatch('/login', { username: '202500001', password: 'fixture-password' });
  const service = await createBackend({ directory, port: 0, runtime, staticDirectory: process.env.COURSESELECT_DIRECT_UI_DIR });
  const base = await service.listen();
  const csrf = (await (await fetch(base + '/api/bootstrap')).json()).csrf;
  const state = async () => (await fetch(base + '/api/state')).json();
  const initial = await state();
  const data = { accountId: initial.currentAccount, termId: initial.termId, cttId: '1002', confirm: true };
  const post = (path: string, body = data, token = csrf) => fetch(base + '/api' + path, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-csrf-token': token }, body: JSON.stringify(body),
  });
  const submitCount = async () => (await control(mode)).calls['/dhu/selectcourse/scSubmit'] || 0;
  return { runtime, base, data, state, post, submitCount, async close() { await service.close(); await rm(directory, { recursive: true, force: true }); } };
}
async function main() {
  if (process.argv.includes('--ui-only')) {
    const { chromium } = await import('@playwright/test');
    const browser = await chromium.launch({ headless: true });
    try {
      for (const mode of ['normal', 'captcha', 'full']) {
        const e = await fixture(mode);
        try {
          const page = await browser.newPage();
          page.on('dialog', dialog => { void dialog.dismiss(); throw new Error('Selection must not require a second confirmation'); });
          await page.goto(e.base);
          await page.locator('.cs-course-title').first().click();
          const response = page.waitForResponse(r => r.url().endsWith('/api/select'));
          await page.getByRole('button', { name: '选择课程', exact: true }).click();
          assert.equal((await response).status(), 200);
          if (mode === 'captcha') {
            const dialog = page.getByRole('dialog', { name: '教务验证码' });
            await dialog.waitFor();
            await dialog.getByRole('textbox', { name: '验证码', exact: true }).fill('fixture');
            await dialog.getByRole('button', { name: '确认提交', exact: true }).click();
          }
          const card = page.locator('[data-section-id="1002"]');
          if (mode === 'full') await card.getByRole('alert').waitFor();
          else {
            await page.getByRole('button', { name: '已选该班级', exact: true }).waitFor();
            await card.getByRole('status').filter({ hasText: '选课成功' }).waitFor();
          }
          assert.equal(await page.locator('.cs-notice').count(), 0, 'selection feedback must not appear at the top');
          assert.equal(await page.locator('.error[role="alert"]').count(), 0, 'selection errors must remain on the teaching-class card');
          await card.locator('.cs-selection-feedback').waitFor({ state: 'hidden', timeout: 7000 });
          assert.equal(await e.submitCount(), mode === 'captcha' ? 2 : 1);
          await page.getByRole('button', { name: '任务工作台', exact: true }).click();
          assert.equal(await page.locator('.task').count(), 0, 'one-shot selection must not create a pending plan');
          await page.close();
        } finally { await e.close(); }
      }
      console.log('Production UI verified: click submits once without another confirmation; captcha opens inline and completes enrollment.');
    } finally { await browser.close(); }
    return;
  }
  let checks = 0;
  const successful = await fixture();
  try {
    const bin = process.platform === 'win32' ? 'postman.exe' : 'postman';
    const run = await promisify(execFile)(bin, ['collection', 'run', resolve('../postman/collections/direct-selection'), '--env-var', 'base=' + successful.base], { timeout: 45000 });
    console.log(run.stdout.trim());
    assert.equal(await successful.submitCount(), 1);
    const body = (await control()).lastSubmit;
    assert.deepEqual(body, { cttId: '1002', needMaterial: 'false' });
    assert.equal((await successful.post('/select')).status, 400);
    assert.equal(await successful.submitCount(), 1); checks++;
  } finally { await successful.close(); }
  for (const mode of ['full', 'unknown', 'accepted-unconfirmed', 'captcha', 'slow-select']) {
    const e = await fixture(mode);
    try {
      assert.equal((await e.post('/select', { ...e.data, confirm: false })).status, 400);
      assert.equal((await e.post('/select', { ...e.data, termId: e.data.termId + 1 })).status, 400);
      assert.equal((await e.post('/select', e.data, 'wrong')).status, 403);
      assert.equal(await e.submitCount(), 0);
      if (mode === 'slow-select') {
        const responses = await Promise.all([e.post('/select'), e.post('/select')]);
        assert.deepEqual(responses.map(r => r.status).sort(), [200, 400]);
      } else assert.equal((await e.post('/select')).status, 200);
      let task = (await e.state()).tasks[0];
      assert.equal(task.attempts, 1); assert.equal(await e.submitCount(), 1);
      assert.equal(task.state, mode === 'full' ? 'paused' : mode === 'captcha' ? 'captcha' : mode === 'slow-select' ? 'done' : 'uncertain');
      for (let i = 0; i < 5; i++) await e.runtime.tick();
      assert.equal(await e.submitCount(), 1);
      if (mode === 'captcha') {
        const image = await (await e.post('/captcha', { accountId: e.data.accountId } as any)).json();
        assert(image.image.startsWith('data:image/png;base64,'));
        assert.equal((await e.post('/captcha-submit', { id: task.id, code: 'fixture' } as any)).status, 200);
        task = (await e.state()).tasks[0]; assert.equal(task.state, 'done');
        assert.equal(await e.submitCount(), 2);
        assert.deepEqual((await control(mode)).lastSubmit, { cttId: '1002', needMaterial: 'false', capCode: 'fixture' });
      }
      checks++;
    } finally { await e.close(); }
  }
  console.log(`Direct-selection checks passed: ${checks} scenarios; all upstream requests used the local simulation.`);
}
void main().catch(error => { console.error(error); process.exitCode = 1; });
