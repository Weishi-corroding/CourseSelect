import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { AcademicClient } from '../../typescript/src/client';
import type { ExamListResult } from '../../typescript/src/types';
import { JW, WEBPROXY, webproxyUrl } from '../../typescript/src/webproxy';
import { createBackend } from '../server/app';
import { DesktopRuntime } from '../server/runtime';
import { createApiClient } from '../src/api';
import type { DesktopView } from '../shared/types';

const examPath = '/dhu/StudentExamQuery/getStudentExam';
const examPage = '/dhu/StudentExamQuery/toPage';
const exam = { KSRQ: '2027-01-08', KSSJD: '09:00–11:00', KCMC: '模拟课程', KC: '松1101', internal: 'ignored' };

afterEach(() => vi.restoreAllMocks());

it('queries the requested account by verified student number through its own academic route', async () => {
  vi.spyOn(AcademicClient.prototype, 'login').mockResolvedValue();
  const requests: Request[] = [];
  let examPayload: unknown = { aaData: [exam] };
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
    const runtime = new DesktopRuntime({
      storage: { read: async () => undefined, write: async () => {} },
      fetch: upstream,
      notify: async () => {},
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
      accountId: firstId, termId: 88,
      exams: [{ date: '2027-01-08', time: '09:00–11:00', courseName: '模拟课程', room: '松1101' }],
    });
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
    await expect(api.request('/exams', { termId: 89 })).resolves.toEqual({ accountId: secondId, termId: 89, exams: [] });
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
    expect(JSON.stringify(state.accounts)).not.toContain(exam.KCMC);
  } finally {
    await service?.close();
    await rm(directory, { recursive: true, force: true });
  }
});
