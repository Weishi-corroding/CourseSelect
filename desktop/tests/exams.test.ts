import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { AcademicClient } from '../../typescript/src/client';
import type { ExamListResult } from '../../typescript/src/types';
import { JW, WEBPROXY, webproxyUrl } from '../../typescript/src/webproxy';
import { createBackend } from '../server/app';
import { createServerCipher } from '../server/cipher';
import { DesktopRuntime } from '../server/runtime';
import { createVaultStore } from '../server/vault';
import { createApiClient } from '../src/api';
import type { DesktopView } from '../shared/types';

const examPath = '/dhu/StudentExamQuery/getStudentExam';
const examPage = '/dhu/StudentExamQuery/toPage';
const exam = { KSRQ: '2027-01-08', KSSJD: '09:00–11:00', KCMC: '模拟课程', KC: '松1101', internal: 'ignored' };

afterEach(() => vi.restoreAllMocks());

it('queries and caches exam lists per account and semester without overwriting cache on errors', async () => {
  vi.spyOn(AcademicClient.prototype, 'login').mockResolvedValue();
  const requests: Request[] = [];
  let examPayload: unknown = { aaData: [exam] };
  let clock = 1_700_000_000_000;
  const upstream: typeof fetch = async (input, init) => {
    const request = new Request(input, init);
    requests.push(request);
    const url = new URL(request.url);
    let response: Response;
    if (url.pathname.endsWith('/dhu/studentui/initstudinfo')) {
      response = Response.json({ success: true, studBasis: { basisNo: url.origin === JW ? '100000001' : '100000002' } }, {
        headers: { 'Set-Cookie': 'exam-test=fixture; Path=/; Secure' },
      });
    } else if (url.pathname.endsWith(examPath)) response = Response.json(examPayload);
    else throw new Error('Unexpected upstream request');
    Object.defineProperty(response, 'url', { value: request.url });
    return response;
  };
  const directory = await mkdtemp(join(tmpdir(), 'course-exams-'));
  let service: Awaited<ReturnType<typeof createBackend>> | undefined;
  try {
    const cipher = createServerCipher(directory);
    const storage = createVaultStore(directory, cipher);
    const runtime = new DesktopRuntime({
      storage,
      fetch: upstream,
      notify: async () => {},
      now: () => (clock += 1000),
    });
    service = await createBackend({ directory, port: 0, runtime });
    const base = await service.listen();
    const fetcher: typeof fetch = async (input, init) => fetch(new URL(String(input), base), init);
    const api = createApiClient(fetcher);
    const first = await api.request<DesktopView>('/login', { username: 'first-login', password: 'fixture', connectionMode: 'direct' });
    const second = await api.request<DesktopView>('/login', { username: 'second-login', password: 'fixture', connectionMode: 'webproxy' });
    const firstId = first.currentAccount, secondId = second.currentAccount;
    expect(firstId).not.toBe(secondId);

    await expect(api.request('/exams', { accountId: firstId, termId: 86 })).rejects.toThrow('请选择有效的考试学期');
    await expect(api.request('/exams', { accountId: 'unknown', termId: 88 })).rejects.toThrow('请先添加并选择教务账号');
    expect(requests).toHaveLength(0);

    const result = await api.request<ExamListResult>('/exams', { accountId: firstId, termId: 88, studentCode: '100000099' });
    expect(result).toEqual({
      accountId: firstId, termId: 88, checkedAt: result.checkedAt,
      exams: [{ date: '2027-01-08', time: '09:00–11:00', courseName: '模拟课程', room: '松1101' }],
    });
    expect(result.checkedAt).toBeGreaterThan(1_700_000_000_000);
    const direct = requests.at(-1)!;
    expect(direct.url).toBe(JW + examPath);
    expect(direct.method).toBe('POST');
    expect(direct.headers.get('accept')).toBe('application/json, text/javascript, */*; q=0.01');
    expect(direct.headers.get('origin')).toBe(JW);
    expect(direct.headers.get('referer')).toBe(JW + examPage);
    expect(direct.headers.get('x-requested-with')).toBe('XMLHttpRequest');
    expect(direct.headers.get('content-type')).toBe('application/x-www-form-urlencoded;charset=UTF-8');
    expect(direct.headers.get('cookie')).toBe('exam-test=fixture');
    expect(Object.fromEntries(await direct.formData())).toEqual({
      sEcho: '1', iColumns: '4', sColumns: '', iDisplayStart: '0', iDisplayLength: '-1',
      mDataProp_0: 'KSRQ', mDataProp_1: 'KSSJD', mDataProp_2: 'KCMC', mDataProp_3: 'KC',
      iSortCol_0: '0', sSortDir_0: 'asc', iSortingCols: '1',
      bSortable_0: 'false', bSortable_1: 'false', bSortable_2: 'false', bSortable_3: 'false',
      studentCode: '100000001', currentYerm: '20262027a',
    });

    examPayload = { aaData: [] };
    const secondResult = await api.request<ExamListResult>('/exams', { termId: 89 });
    expect(secondResult).toEqual({ accountId: secondId, termId: 89, checkedAt: secondResult.checkedAt, exams: [] });
    const proxy = requests.at(-1)!;
    expect(proxy.url).toBe(webproxyUrl(JW + examPath));
    expect(proxy.headers.get('origin')).toBe(WEBPROXY);
    expect(proxy.headers.get('referer')).toBe(webproxyUrl(JW + examPage));
    expect(proxy.headers.get('cookie')).toBe('exam-test=fixture');
    const proxyForm = await proxy.formData();
    expect(proxyForm.get('studentCode')).toBe('100000002');
    expect(proxyForm.get('currentYerm')).toBe('20262027s');

    examPayload = { success: false, aaData: [] };
    await expect(api.request('/exams', { termId: 89 })).rejects.toThrow('教务考试列表响应格式无法识别');
    examPayload = { aaData: [{ unrelated: 'row' }] };
    await expect(api.request('/exams', { termId: 89 })).rejects.toThrow('教务考试列表包含无法识别的记录');

    const state = await api.request<DesktopView>('/state');
    expect(state.currentAccount).toBe(secondId);
    const firstAccount = state.accounts.find(a => a.id === firstId);
    const secondAccount = state.accounts.find(a => a.id === secondId);
    expect(firstAccount?.exams).toEqual({
      '88': { termId: 88, checkedAt: result.checkedAt, exams: result.exams },
    });
    expect(secondAccount?.exams).toEqual({
      '89': { termId: 89, checkedAt: secondResult.checkedAt, exams: [] },
    });

    // Cached exam lists survive backend restarts without calling upstream.
    await service.close();
    service = undefined;
    const offlineFetch = vi.fn<typeof fetch>(async () => {
      throw new Error('Offline restart must not call upstream');
    });
    const restarted = new DesktopRuntime({
      storage: createVaultStore(directory, createServerCipher(directory)),
      fetch: offlineFetch,
      notify: async () => {},
    });
    const restoredState = await restarted.dispatch<DesktopView>('/state');
    expect(restoredState.accounts.find(a => a.id === firstId)?.exams).toEqual({
      '88': { termId: 88, checkedAt: result.checkedAt, exams: result.exams },
    });
    expect(restoredState.accounts.find(a => a.id === secondId)?.exams).toEqual({
      '89': { termId: 89, checkedAt: secondResult.checkedAt, exams: [] },
    });
    expect(offlineFetch).not.toHaveBeenCalled();

    // Changing an account's username clears its cached exams.
    const renamed = await restarted.dispatch<DesktopView>('/desktop/account-save', {
      id: firstId,
      name: 'first-login',
      username: 'different-user',
      password: 'fixture',
      connectionMode: 'direct',
    });
    expect(renamed.accounts.find(a => a.id === firstId)?.exams).toBeUndefined();
  } finally {
    await service?.close();
    await rm(directory, { recursive: true, force: true });
  }
});

it('allows adding and removing manual exams and preserves them across refreshes and restarts', async () => {
  vi.spyOn(AcademicClient.prototype, 'login').mockResolvedValue();
  const directory = await mkdtemp(join(tmpdir(), 'course-exams-manual-'));
  let service: Awaited<ReturnType<typeof createBackend>> | undefined;
  try {
    const upstream: typeof fetch = async (input, init) => {
      const request = new Request(input, init);
      const url = new URL(request.url);
      let response: Response;
      if (url.pathname.endsWith('/dhu/studentui/initstudinfo')) {
        response = Response.json({ success: true, studBasis: { basisNo: '100000003' } });
      } else if (url.pathname.endsWith(examPath)) {
        response = Response.json({ aaData: [exam] });
      } else throw new Error('Unexpected upstream request');
      Object.defineProperty(response, 'url', { value: request.url });
      return response;
    };
    const runtime = new DesktopRuntime({
      storage: createVaultStore(directory, createServerCipher(directory)),
      fetch: upstream,
      notify: async () => {},
    });
    service = await createBackend({ directory, port: 0, runtime });
    const base = await service.listen();
    const api = createApiClient((input, init) => fetch(new URL(String(input), base), init));
    const view = await api.request<DesktopView>('/login', { username: 'manual-user', password: 'fixture', connectionMode: 'direct' });
    const accountId = view.currentAccount;

    await expect(api.request('/exams/add', { accountId, termId: 86, courseName: '高等数学', date: '2027-01-12' })).rejects.toThrow('请选择有效的考试学期');
    await expect(api.request('/exams/add', { accountId, termId: 88, courseName: '  ', date: '2027-01-12' })).rejects.toThrow('请输入有效的考试课程名称');
    await expect(api.request('/exams/add', { accountId, termId: 88, courseName: '高等数学', date: '' })).rejects.toThrow('请输入有效的考试日期');

    const added = await api.request<ExamListResult>('/exams/add', {
      accountId,
      termId: 88,
      courseName: '高等数学',
      date: '2027-01-12',
      time: '14:00–16:00',
      room: '松1203',
    });
    expect(added.exams).toHaveLength(1);
    expect(added.exams[0]).toMatchObject({
      courseName: '高等数学',
      date: '2027-01-12',
      time: '14:00–16:00',
      room: '松1203',
      manual: true,
    });
    const manualId = added.exams[0].id!;
    expect(manualId).toBeTruthy();

    // Refreshing from DHU preserves manually added exams alongside official ones.
    const refreshed = await api.request<ExamListResult>('/exams', { accountId, termId: 88 });
    expect(refreshed.exams).toHaveLength(2);
    expect(refreshed.exams[0]).toMatchObject({ courseName: '模拟课程', room: '松1101' });
    expect(refreshed.exams[1]).toMatchObject({ id: manualId, courseName: '高等数学', manual: true });

    // Persists across restart.
    await service.close();
    service = undefined;
    const restarted = new DesktopRuntime({
      storage: createVaultStore(directory, createServerCipher(directory)),
      fetch: async () => { throw new Error('Offline restart'); },
      notify: async () => {},
    });
    const restored = await restarted.dispatch<DesktopView>('/state');
    expect(restored.accounts[0].exams?.['88']?.exams).toHaveLength(2);

    // Removing the manual exam leaves the official DHU exam intact.
    const afterRemove = await restarted.dispatch<ExamListResult>('/exams/remove', {
      accountId,
      termId: 88,
      id: manualId,
    });
    expect(afterRemove.exams).toHaveLength(1);
    expect(afterRemove.exams[0].courseName).toBe('模拟课程');
    await expect(restarted.dispatch('/exams/remove', { accountId, termId: 88, id: manualId })).rejects.toThrow('未找到该手动添加的考试记录');
  } finally {
    await service?.close();
    await rm(directory, { recursive: true, force: true });
  }
});
