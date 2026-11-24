import { beforeEach, describe, expect, it } from 'vitest';
import { AcademicClient, officialUrl } from '../src/client';
import { CourseSelectManager } from '../src/manager';
import { parseSections, parseSelected, selectionResult } from '../src/parser';
import type { CourseSelectView } from '../src/types';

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
  await manager.dispatch('/catalog'); await manager.dispatch('/sections', { courseCode: 'C001' }); await manager.dispatch('/plan', { cttId: '1002' });
  return { manager, host, saved: () => saved, notices };
}
describe('CourseSelect portable core against the stateful Postman contract', () => {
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
    const { manager } = await environment(); await control('full');
    await expect(manager.dispatch('/upgrade', { currentCttId: '1001', cttId: '1002', confirm: true })).rejects.toMatchObject({ code: 'ACADEMIC_FULL' });
    expect((await control()).calls['/dhu/selectcourse/cancelSC']).toBeUndefined();
  });
  it('requires explicit confirmation and completes drop/readback before replacement selection', async () => {
    const { manager } = await environment();
    await expect(manager.dispatch('/upgrade', { currentCttId: '1001', cttId: '1002' })).rejects.toMatchObject({ code: 'ACADEMIC_INPUT' });
    const result = await manager.dispatch<CourseSelectView>('/upgrade', { currentCttId: '1001', cttId: '1002', confirm: true });
    expect(result.accounts[0]!.selected.map(c => c.cttId)).toEqual(['1002']);
    expect((await control()).calls['/dhu/selectcourse/cancelSC']).toBe(1);
  });
  it('never selects a replacement after an uncertain drop', async () => {
    const { manager } = await environment(); await control('drop-unknown');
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
    expect(parseSections(html, 'C001')[0]).toMatchObject({ capacity: 30, enrolled: 29, campus: '松江', schedule: [{ weeks: '1-16周', time: '周一.1.2节', classroom: '松1101' }] });
  });
  it.each(['http://jwgl.dhu.edu.cn/', 'https://jwgl.dhu.edu.cn.evil.test/', 'https://user:secret@cas.dhu.edu.cn/'])('blocks %s', url => { expect(() => officialUrl(url)).toThrow(); });
  it('recognizes only explicit success', () => { expect(selectionResult({ success: false, msg: 'true' })).toBe('rejected'); expect(selectionResult({ success: true, msg: 'F' })).toBe('captcha'); });
});
