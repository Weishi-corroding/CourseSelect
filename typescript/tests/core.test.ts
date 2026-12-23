import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AcademicClient, officialUrl } from '../src/client';
import { CourseSelectManager } from '../src/manager';
import { parseSections, parseSelected, selectionResult } from '../src/parser';
import type { CourseSelectView } from '../src/types';
import { teachingWeeks, teachingSlots, projectTimetable, validateSemester } from '../src/timetable';
import type { SavedTimetable } from '../src/types';

const origin = process.env.ACADEMIC_TEST_BASE || 'http://127.0.0.1:4900/academic';
const transport: typeof fetch = async (input, init) => {
  const official = new URL(String(input));
  const response = await fetch(origin + official.pathname + official.search, init);
  Object.defineProperty(response, 'url', { value: official.href }); return response;
};
async function control(mode = 'normal', reset = false) {
  const response = await fetch(origin + '/__control', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mode, reset }) });
  const value = await response.json(); expect(value.contract).toBe('dhu-academic-contract'); return value;
}
beforeEach(async () => { await control('normal', true); });
async function environment() {
  let saved: unknown; const notices: unknown[] = [];
  const host = { storage: { async read() { return saved === undefined ? undefined : structuredClone(saved); }, async write(value: unknown) { saved = structuredClone(value); } }, fetch: transport,
    async notify(value: unknown) { notices.push(value); } };
  const manager = new CourseSelectManager(host);
  await manager.dispatch('/login', { username: 'fixture-student', password: 'fixture-password' });
  await manager.dispatch('/catalog', { termId: 88 }); await manager.dispatch('/sections', { courseCode: 'C001' }); await manager.dispatch('/plan', { cttId: '1002' });
  return { manager, host, saved: () => saved, notices };
}
describe('CourseSelect portable core against the stateful Postman contract', () => {
  it('keeps historical semester queries separate from current enrollment and restores the account-specific cache offline', async () => {
    const { manager, host } = await environment();
    await manager.dispatch('/login', { username: '202500001', password: 'fixture-password' });
    await manager.dispatch('/selected');
    const before = await manager.dispatch<CourseSelectView>('/state');
    const result = await manager.dispatch<import('../src/types').SelectedSemesterView>('/selected/semester', { termId: 85 });
    expect(result).toMatchObject({ termId: 85, readOnly: true, cached: false, timetable: { source: 'student-table' } });
    expect(result.timetable.courses).toEqual(expect.arrayContaining([expect.objectContaining({ courseName: '虚构历史课程' })]));
    const after = await manager.dispatch<CourseSelectView>('/state');
    expect(after.accounts).toEqual(before.accounts);
    expect(after.tasks).toEqual(before.tasks);
    const fetch = vi.fn<typeof globalThis.fetch>(async () => { throw new Error('Offline history'); });
    const restarted = new CourseSelectManager({ ...host, fetch });
    const cached = await restarted.dispatch<import('../src/types').SelectedSemesterView>('/selected/semester', { termId: 85 });
    expect(cached.cached).toBe(true);
    expect(cached.timetable.courses).toEqual(result.timetable.courses);
    expect(fetch).not.toHaveBeenCalled();
  });
  it('restores multiple semester catalogs and sections after restart without upstream requests', async () => {
    const { manager, host } = await environment();
    const fall = await manager.dispatch<CourseSelectView>('/state');
    await manager.dispatch('/catalog', { termId: 89 });
    const fetch = vi.fn<typeof globalThis.fetch>(async () => { throw new Error('Offline restart'); });
    const restarted = new CourseSelectManager({ ...host, fetch });
    const restored = await restarted.dispatch<CourseSelectView>('/catalog', { termId: 88 });
    expect(restored.courses).toEqual(fall.courses);
    expect(restored.sections).toEqual(fall.sections);
    expect(restored.catalogInfo).toEqual(fall.catalogInfo);
    expect((restored as any).semesterCatalogs).toBeUndefined();
    await restarted.dispatch('/catalog', { termId: 89 });
    expect(fetch).not.toHaveBeenCalled();
  });
  it('reads saved timetables without rewriting the catalog and returns an isolated snapshot', async () => {
    const { manager, host } = await environment(); await manager.dispatch('/selected');
    const writes = vi.spyOn(host.storage, 'write');
    try {
      const value = await manager.dispatch<Pick<CourseSelectView, 'accounts'>>('/timetables');
      value.accounts[0]!.timetable!.courses.length = 0;
      expect((await manager.dispatch<Pick<CourseSelectView, 'accounts'>>('/timetables')).accounts[0]!.timetable!.courses).toHaveLength(1);
      expect(writes).not.toHaveBeenCalled();
    } finally { writes.mockRestore(); }
  });
  it('saves an account-specific timetable and keeps its semester separate from the course catalog', async () => {
    const { manager, host } = await environment();
    let view = await manager.dispatch<CourseSelectView>('/selected');
    expect(view.accounts[0]!.timetable).toMatchObject({ termId: 88, anchorMonday: null, courses: [{ cttId: '1001' }] });
    await manager.dispatch('/timetable/semester', { accountId: view.currentAccount, anchorMonday: '2026-09-07', anchorWeek: 1 });
    await manager.dispatch('/catalog', { termId: 99 });
    view = await new CourseSelectManager(host).dispatch<CourseSelectView>('/state');
    expect(view.termId).toBe(99); expect(view.accounts[0]!.timetable).toMatchObject({ termId: 88, anchorMonday: '2026-09-07', anchorWeek: 1 });
    await manager.dispatch('/selected');
    view = await manager.dispatch<CourseSelectView>('/state');
    expect(view.accounts[0]!.timetable!.anchorMonday).toBe('2026-09-07');
  });
  it('uses CAS RSA and separate cookies, then parses enrollCourses rather than first preferences', async () => {
    const { manager, saved } = await environment();
    const value = await manager.dispatch<CourseSelectView>('/selected');
    expect(value.accounts[0]!.selected[0]).toMatchObject({ courseCode: 'C001', cttId: '1001', classNo: '1' });
    expect(value.accounts[0]!.selected).toHaveLength(1);
    expect(JSON.stringify(saved())).not.toContain('fixture-password');
    expect(JSON.stringify(value)).not.toContain('JSESSIONID');
    const state = await control(); expect(state.calls['/dhu/PublicQuery/getSelectCourseTermList']).toBe(2);
    expect(value.courses).toHaveLength(3);
  });
  it('preserves complete cached catalog when a later pagination response is empty', async () => {
    const { manager } = await environment(); await control('empty-page');
    await expect(manager.dispatch('/catalog')).rejects.toMatchObject({ code: 'ACADEMIC_INCOMPLETE' });
    expect((await manager.dispatch<CourseSelectView>('/state')).courses).toHaveLength(3);
  });
  it('does not submit a paused plan and persists successful selection for restart deduplication', async () => {
    const { manager, host } = await environment(); await manager.tick();
    expect((await control()).calls['/dhu/selectcourse/scSubmit']).toBeUndefined();
    const task = (await manager.dispatch<CourseSelectView>('/state')).tasks[0]!;
    await manager.dispatch('/start', { id: task.id, confirm: true }); await manager.tick();
    expect((await manager.dispatch<CourseSelectView>('/state')).tasks[0]!.state).toBe('done');
    await new CourseSelectManager(host).tick();
    expect((await control()).calls['/dhu/selectcourse/scSubmit']).toBe(1);
  });
  it('requires real user-entered CAPTCHA, then confirms the enrolled section', async () => {
    const { manager } = await environment(); await control('captcha');
    const task = (await manager.dispatch<CourseSelectView>('/state')).tasks[0]!;
    await manager.dispatch('/start', { id: task.id, confirm: true }); await manager.tick();
    expect((await manager.dispatch<CourseSelectView>('/state')).tasks[0]!.state).toBe('captcha');
    await manager.tick(); expect((await control()).calls['/dhu/selectcourse/scSubmit']).toBe(1);
    const view = await manager.dispatch<CourseSelectView>('/captcha-submit', { id: task.id, code: 'fixture' });
    expect(view.tasks[0]!.state).toBe('done');
  });
  it('never repeats an uncertain enrollment after a restart', async () => {
    const { manager, host } = await environment(); await control('unknown');
    const task = (await manager.dispatch<CourseSelectView>('/state')).tasks[0]!;
    await manager.dispatch('/start', { id: task.id, confirm: true }); await manager.tick();
    expect((await manager.dispatch<CourseSelectView>('/state')).tasks[0]!.state).toBe('uncertain');
    await new CourseSelectManager(host).tick(); expect((await control()).calls['/dhu/selectcourse/scSubmit']).toBe(1);
  });
  it('does not interpret a false response containing the word true as success', async () => {
    const { manager } = await environment(); await control('false-with-true');
    const task = (await manager.dispatch<CourseSelectView>('/state')).tasks[0]!;
    await manager.dispatch('/start', { id: task.id, confirm: true }); await manager.tick();
    expect((await manager.dispatch<CourseSelectView>('/state')).tasks[0]!.state).toBe('watching');
  });
  it('does not drop a current class when a replacement has no seats', async () => {
    const { manager } = await environment(); await manager.dispatch('/selected'); await control('full');
    await expect(manager.dispatch('/upgrade', { currentCttId: '1001', cttId: '1002', confirm: true })).rejects.toMatchObject({ code: 'ACADEMIC_FULL' });
    expect((await control()).calls['/dhu/selectcourse/cancelSC']).toBeUndefined();
  });
  it('requires explicit confirmation and submits immediately after an accepted drop', async () => {
    const { manager, host } = await environment(); await manager.dispatch('/selected');
    await expect(manager.dispatch('/upgrade', { currentCttId: '1001', cttId: '1002' })).rejects.toMatchObject({ code: 'ACADEMIC_INPUT' });
    const drop = vi.spyOn(AcademicClient.prototype, 'drop'), select = vi.spyOn(AcademicClient.prototype, 'select'), selected = vi.spyOn(AcademicClient.prototype, 'selected'), writes = vi.spyOn(host.storage, 'write');
    try {
      const result = await manager.dispatch<CourseSelectView>('/upgrade', { currentCttId: '1001', cttId: '1002', confirm: true });
      expect(result.accounts[0]!.selected.map(c => c.cttId)).toEqual(['1002']);
      expect((await control()).calls['/dhu/selectcourse/cancelSC']).toBe(1);
      expect(selected).toHaveBeenCalledTimes(1);
      expect(drop.mock.invocationCallOrder[0]).toBeLessThan(select.mock.invocationCallOrder[0]);
      expect(select.mock.invocationCallOrder[0]).toBeLessThan(selected.mock.invocationCallOrder[0]);
      expect(drop.mock.invocationCallOrder[0]).toBeLessThan(writes.mock.invocationCallOrder[0]);
      expect(select.mock.invocationCallOrder[0]).toBeLessThan(writes.mock.invocationCallOrder[0]);
    } finally { drop.mockRestore(); select.mockRestore(); selected.mockRestore(); writes.mockRestore(); }
  });
  it('never selects a replacement after an uncertain drop', async () => {
    const { manager } = await environment(); await manager.dispatch('/selected'); await control('drop-unknown');
    await expect(manager.dispatch('/upgrade', { currentCttId: '1001', cttId: '1002', confirm: true })).rejects.toThrow();
    const task = (await manager.dispatch<CourseSelectView>('/state')).tasks.find(t => t.kind === 'upgrade')!;
    await expect(manager.dispatch('/start', { id: task.id, confirm: true })).rejects.toMatchObject({ code: 'ACADEMIC_UNCERTAIN' });
    await manager.tick();
    expect((await control()).calls['/dhu/selectcourse/scSubmit']).toBeUndefined();
  });
  it('rejects an external CAS ticket redirect without visiting it', async () => {
    await control('external-redirect');
    await expect(new AcademicClient(transport).login('fixture-student', 'fixture-password')).rejects.toMatchObject({ code: 'ACADEMIC_REDIRECT' });
  });
});
describe('response and nested table parsers', () => {
  it('preserves an authoritative empty enrollment list', () => { expect(parseSelected({ enrollCourses: [], selectedCourses: [{ courseCode: 'not-enrolled' }] })).toEqual([]); });
  it('refuses to treat an unknown enrollment response as an empty roster', () => { expect(() => parseSelected({ success: true, newLayout: [] })).toThrow(); });
  it('keeps unrecognized mutation responses uncertain', () => { expect(selectionResult({ renamedSuccess: true })).toBe('uncertain'); expect(selectionResult('true')).toBe('uncertain'); });
  it('takes only parent cells rather than nested schedule cells', () => {
    const html = '<table><tr><td>C001</td><td>课程</td><td>学院</td><td>1002</td><td>2</td><td>30</td><td>29</td><td>0</td><td>松江</td><td>教师</td><td><table><tr><td>1-16周</td><td>周一.1.2节</td><td>松1101</td></tr></table></td></tr></table>';
    expect(parseSections(html, 'C001')[0]).toMatchObject({ capacity: 30, applied: 29, enrolled: 0, campus: '松江', schedule: [{ weeks: '1-16周', time: '周一.1.2节', classroom: '松1101' }] });
  });
  it.each(['http://jwgl.dhu.edu.cn/', 'https://jwgl.dhu.edu.cn.evil.test/', 'https://user:secret@cas.dhu.edu.cn/'])('blocks %s', url => { expect(() => officialUrl(url)).toThrow(); });
  it('recognizes only explicit success', () => { expect(selectionResult({ success: false, msg: 'true' })).toBe('rejected'); expect(selectionResult({ success: true, msg: 'F' })).toBe('captcha'); });
});

describe('saved teaching timetable', () => {
  it('keeps a partially missing lesson so the course cannot be falsely marked as ended', () => {
    const courses = parseSelected({ enrollCourses: [{ courseCode: 'C1', jxbdm: 1, classNo: 1, courseName: '部分缺失',
      useWeek1: '1-8周', classTime1: '周一.1.2节', useWeek2: '9-16周', classTime2: null }] });
    const table: SavedTimetable = { termId: 88, checkedAt: 1, anchorMonday: '2026-11-23', anchorWeek: 9, courses };
    expect(projectTimetable(table, Date.parse('2026-11-24T12:00:00+08:00'))[0]!.state).toBe('unknown');
  });
  it('parses mixed odd and even ranges clause by clause', () => {
    expect(teachingWeeks('1-7周(单), 8-12周(双),15周')).toEqual([1,3,5,7,8,10,12,15]);
  });
  it.each(['待定', '1-31周', '8-3周', '1-16周补课'])('rejects unknown weeks %s', value => { expect(() => teachingWeeks(value)).toThrow(); });
  it('preserves gaps in enumerated lesson periods', () => {
    const slots = teachingSlots({ weeks: '3-18周', time: '周三.1.2.5.6节', classroom: '' });
    expect(slots.map(s => [s.weekday,s.startMinute,s.endMinute])).toEqual([[3,495,585],[3,780,870]]);
  });
  it('ends only after the last actual lesson, including odd/even weeks and future classes', () => {
    const table: SavedTimetable = { termId: 88, checkedAt: 1, anchorMonday: '2026-11-23', anchorWeek: 9, courses: [
      { courseCode: 'C1', courseName: '单周课', classNo: '1', cttId: '1', teacher: '', credit: '', schedule: [{ weeks: '1-9周(单)', time: '周二.1.2节', classroom: '' }] },
      { courseCode: 'C2', courseName: '未来课', classNo: '1', cttId: '2', teacher: '', credit: '', schedule: [{ weeks: '12-16周', time: '周二.1.2节', classroom: '' }] },
      { courseCode: 'C3', courseName: '缺课表', classNo: '1', cttId: '3', teacher: '', credit: '', schedule: [] },
    ] };
    expect(projectTimetable(table, Date.parse('2026-11-24T09:44:59+08:00')).map(c=>c.state)).toEqual(['active','active','unknown']);
    expect(projectTimetable(table, Date.parse('2026-11-24T09:45:00+08:00')).map(c=>c.state)).toEqual(['ended','active','unknown']);
  });
  it.each(['2026-11-24', '2026-02-30', 'invalid'])('refuses an invalid Monday %s', monday => { expect(() => validateSemester(monday, 9)).toThrow(); });
});
