import { afterEach, describe, expect, it, vi } from 'vitest';
import { AcademicClient } from '../src/client';
import { CourseSelectManager } from '../src/manager';
import type { CourseSelectView, SelectedCourse } from '../src/types';

afterEach(() => vi.restoreAllMocks());

describe('portable application account isolation', () => {
  async function environment() {
    const identities = new WeakMap<AcademicClient, string>();
    const course: SelectedCourse = { courseCode: 'C1', courseName: '测试课程', classNo: '1', cttId: '101', teacher: '', credit: '1', schedule: [] };
    const rosters = new Map([['first', [course]], ['second', [course]]]);
    vi.spyOn(AcademicClient.prototype, 'login').mockImplementation(async function (this: AcademicClient, username) { identities.set(this, username); });
    const reads = vi.spyOn(AcademicClient.prototype, 'selected').mockImplementation(async function (this: AcademicClient) {
      return { courses: [], termId: 88, applications: structuredClone(rosters.get(identities.get(this)!)!) };
    });
    const drops = vi.spyOn(AcademicClient.prototype, 'withdrawApplication').mockImplementation(async function (this: AcademicClient) {
      rosters.set(identities.get(this)!, []);
      return { success: true };
    });
    const fetcher = vi.fn<typeof fetch>(async () => { throw new Error('Network forbidden'); });
    const manager = new CourseSelectManager({ storage: { read: async () => undefined, write: async () => {} }, fetch: fetcher, notify: async () => {} });
    await manager.dispatch('/login', { username: 'first', password: 'fixture' });
    await manager.dispatch('/login', { username: 'second', password: 'fixture' });
    const state = await manager.dispatch<CourseSelectView>('/state');
    return { manager, first: state.accounts[0]!.id, second: state.accounts[1]!.id, rosters, reads, drops, fetcher };
  }

  it('refreshes the requested account while preserving the current account', async () => {
    const e = await environment();
    const state = await e.manager.dispatch<CourseSelectView>('/applications', { accountId: e.first });
    expect(state.currentAccount).toBe(e.second);
    expect(state.accounts[0]!.applications?.courses).toHaveLength(1);
    expect(state.accounts[1]!.applications).toBeUndefined();
    expect(e.fetcher).not.toHaveBeenCalled();
  });

  it('withdraws only the requested account even when both accounts have the same course', async () => {
    const e = await environment();
    await e.manager.dispatch('/applications/withdraw', { accountId: e.first, termId: 88, courseCode: 'C1', classNo: '1', confirm: true });
    expect(e.rosters.get('first')).toEqual([]);
    expect(e.rosters.get('second')).toHaveLength(1);
    expect(e.drops).toHaveBeenCalledExactlyOnceWith('C1', '1');
    expect(e.fetcher).not.toHaveBeenCalled();
  });

  it('rejects an unknown explicit account before any upstream request', async () => {
    const e = await environment();
    await expect(e.manager.dispatch('/applications/withdraw', { accountId: 'missing', termId: 88, courseCode: 'C1', classNo: '1', confirm: true })).rejects.toMatchObject({ code: 'ACADEMIC_ACCOUNT' });
    expect(e.reads).not.toHaveBeenCalled();
    expect(e.drops).not.toHaveBeenCalled();
  });
});
