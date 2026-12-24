import {
  beforeEach,
  afterEach,
  describe,
  expect,
  it,
  vi,
  type MockInstance,
} from "vitest";
import { DesktopRuntime, type DesktopView } from "../server/runtime";
import { AcademicClient, CourseSelectError } from "../../typescript/src/client";
import { semesterName } from "../../typescript/src/semester";
import type { SelectedSemesterView } from "../../typescript/src/types";
import type { Section, SelectedCourse } from "../../typescript/src/types";

const sections: Section[] = [101, 102, 201, 301].map((n) => ({
  cttId: String(n),
  courseCode: "C" + Math.floor(n / 100),
  courseName: "测试课程" + n,
  classNo: String(n % 100),
  teacher: "测试教师",
  capacity: 30,
  enrolled: 20,
  applied: 0,
  campus: "松江",
  scope: "",
  schedule: [],
}));
const current: SelectedCourse = {
  cttId: "901",
  courseCode: "C0",
  courseName: "旧课程",
  classNo: "1",
  teacher: "旧教师",
  credit: "3",
  schedule: [],
};
function catalog() {
  return {
    courses: [1, 2, 3].map((n) => ({
      code: "C" + n,
      name: "测试课程" + n,
      credit: "3",
      department: "学院",
    })),
    sections: Object.fromEntries(
      [1, 2, 3].map((n) => [
        "C" + n,
        sections.filter((s) => s.courseCode === "C" + n),
      ]),
    ),
  };
}
let roster: SelectedCourse[], stored: any, time: number;
let select: MockInstance<AcademicClient["select"]>,
  drop: MockInstance<AcademicClient["drop"]>,
  available: MockInstance<AcademicClient["available"]>;
beforeEach(() => {
  roster = [structuredClone(current)];
  stored = undefined;
  time = Date.parse("2026-12-01T17:00:00+08:00");
  vi.spyOn(AcademicClient.prototype, "login").mockResolvedValue();
  vi.spyOn(AcademicClient.prototype, "studentNumber").mockResolvedValue('fictional');
  vi.spyOn(AcademicClient.prototype, "selected").mockImplementation(
    async () => ({ courses: structuredClone(roster), termId: 88 }),
  );
  vi.spyOn(AcademicClient.prototype, "access").mockResolvedValue({
    success: true,
  });
  available = vi
    .spyOn(AcademicClient.prototype, "available")
    .mockImplementation(async (code) =>
      sections
        .filter((s) => s.courseCode === code)
        .map((s) => ({ cttId: s.cttId, maxCnt: 30, enrollCnt: 20 })),
    );
  select = vi
    .spyOn(AcademicClient.prototype, "select")
    .mockImplementation(async (key) => {
      const section = sections.find((s) => s.cttId === key);
      if (section && !roster.some((s) => s.cttId === key))
        roster.push({ ...section, credit: "3" });
      return { success: true };
    });
  drop = vi
    .spyOn(AcademicClient.prototype, "drop")
    .mockImplementation(async (code, classNo) => {
      roster = roster.filter(
        (c) => c.courseCode !== code || c.classNo !== classNo,
      );
      return { success: true };
    });
});
afterEach(() => vi.restoreAllMocks());
async function env(minimumInterval?: () => number) {
  const fetch = vi.fn<typeof globalThis.fetch>(async () => {
    throw new Error("Real HTTP forbidden in unit tests");
  });
  const host = {
    storage: {
      read: async () => structuredClone(stored),
      write: async (value: unknown) => {
        stored = structuredClone(value);
      },
    },
    fetch: fetch as typeof globalThis.fetch,
    notify: vi.fn(async () => {}),
    now: () => time,
    minimumInterval,
  };
  const manager = new DesktopRuntime(host, catalog());
  await manager.dispatch("/login", {
    username: "fictional",
    password: "fictional-password",
    remember: true,
  });
  const state = () => manager.dispatch<DesktopView>("/state");
  const plan = async (cttId = "101") => {
    await manager.dispatch("/plan", { cttId });
    return (await state()).tasks.find((t) => !t.once && t.candidates.some(s => s.cttId === cttId))!;
  };
  const start = async (ids: string[], body = {}) =>
    manager.dispatch("/desktop/start-many", {
      ids,
      mode: "pickup",
      confirm: true,
      ...body,
    });
  const run = async () => {
    await manager.tick();
    await manager.drain();
  };
  return { manager, host, fetch, state, plan, start, run };
}
describe("desktop parity engine", () => {
  it.each([
    [{ success: false, msg: '选课未开放，请稍后再试。' }, '选课未开放，请稍后再试。'],
    [{ success: false, msg: ['当前不在选课时间内！', '请查看选课通知。'] }, '当前不在选课时间内！；请查看选课通知。'],
    [{ success: false, message: '该课程不属于本轮选课任务。' }, '该课程不属于本轮选课任务。'],
    [{ success: false, msg: [], message: ['不满足选课条件。'] }, '不满足选课条件。'],
    [{ success: false }, '教务未返回课程选课权限检查的具体原因。'],
  ])('shows the actual upgrade access-check message for %j', async (response, expected) => {
    const e = await env();
    await e.manager.dispatch('/selected');
    await e.manager.dispatch('/desktop/upgrade-plan', { currentCttId: '901', cttIds: ['101'], confirm: true });
    vi.mocked(AcademicClient.prototype.access).mockResolvedValue(response);
    await e.start([(await e.state()).tasks[0].id]); await e.run();
    const state = await e.state();
    expect(state.tasks[0].message).toBe(expected);
    expect(state.logs.at(-1)?.message).toContain(expected);
    expect(state.logs.at(-1)?.message).toBe(`fictional · 测试课程101 (101)：${expected}`);
    expect(available).not.toHaveBeenCalled(); expect(select).not.toHaveBeenCalled(); expect(drop).not.toHaveBeenCalled();
  });
  it('preserves an already-selected access message when no planned candidate is in the enrollment result', async () => {
    const e = await env();
    await e.manager.dispatch('/selected');
    await e.manager.dispatch('/desktop/upgrade-plan', { currentCttId: '901', cttIds: ['101'], confirm: true });
    vi.mocked(AcademicClient.prototype.access).mockResolvedValue({ success: false, msg: ['已经选了其他班级，不允许再次选择。'] });
    await e.start([(await e.state()).tasks[0].id]); await e.run();
    expect((await e.state()).tasks[0].message).toBe('已经选了其他班级，不允许再次选择。');
    expect(select).not.toHaveBeenCalled();
  });
  it('allows one-shot selection while a monitor is waiting for its next refresh', async () => {
    const e = await env(), monitor = await e.plan('101');
    await e.start([monitor.id]);
    const before = (await e.state()).tasks.find(t => t.id === monitor.id);
    select.mockResolvedValue({ success: false, msg: ['未开放选课任务！'] });
    await e.manager.dispatch('/select', { cttId: '201', termId: 89, confirm: true });
    const state = await e.state();
    expect(select).toHaveBeenCalledExactlyOnceWith('201', '');
    expect(state.tasks.find(t => t.id === monitor.id)).toEqual(before);
    expect(state.tasks.find(t => t.once)).toMatchObject({ state: 'paused', section: { cttId: '201' } });
  });
  it.each(['101', '201'])('allows one-shot class %s while a pickup refresh is inflight', async cttId => {
    const e = await env(), monitor = await e.plan('101');
    let release!: () => void;
    available.mockResolvedValue([]).mockImplementationOnce(async () => {
      await new Promise<void>(resolve => { release = resolve; }); return [];
    });
    select.mockResolvedValue({ success: false, msg: ['选课未开放'] });
    await e.start([monitor.id]); await e.manager.tick();
    await vi.waitFor(() => expect(release).toBeTypeOf('function'));
    try {
      await e.manager.dispatch('/select', { cttId, termId: 89, confirm: true });
      expect(select).toHaveBeenCalledExactlyOnceWith(cttId, '');
      expect((await e.state()).tasks.find(t => t.id === monitor.id)).toMatchObject({ state: 'watching', attempts: 0 });
      expect((await e.state()).running).toBe(1);
    } finally { release(); await e.manager.drain(); }
    time += 500; await e.run();
    expect(available).toHaveBeenCalledTimes(2);
    expect((await e.state()).tasks.find(t => t.id === monitor.id)?.state).toBe('watching');
  });
  it('allows a concurrent submission for the same class without releasing the monitor course lock', async () => {
    const e = await env(), monitor = await e.plan('101');
    await e.manager.dispatch('/selected');
    await e.manager.dispatch('/desktop/upgrade-plan', { currentCttId: '901', cttIds: ['102'], confirm: true });
    const upgrade = (await e.state()).tasks.find(t => t.mode === 'upgrade')!;
    let release!: () => void;
    select.mockResolvedValue({ success: false, msg: ['选课未开放'] }).mockImplementationOnce(async () => {
      await new Promise<void>(resolve => { release = resolve; }); return { success: false, msg: ['选课未开放'] };
    });
    await e.start([monitor.id, upgrade.id]); await e.manager.tick();
    await vi.waitFor(() => expect(release).toBeTypeOf('function'));
    try {
      await e.manager.dispatch('/select', { cttId: '101', termId: 89, confirm: true });
      expect(select).toHaveBeenCalledTimes(2);
      expect((await e.state()).tasks.find(t => t.id === monitor.id)?.state).toBe('pending');
      expect((await e.state()).running).toBe(1);
      await e.manager.tick();
      expect(available).toHaveBeenCalledTimes(1);
      expect(drop).not.toHaveBeenCalled();
    } finally { release(); await e.manager.drain(); }
    expect((await e.state()).tasks.find(t => t.id === monitor.id)?.state).toBe('watching');
  });
  it('allows one-shot CAPTCHA submission while another monitor is submitting', async () => {
    const e = await env();
    let release!: () => void;
    select.mockImplementation(async (cttId, code) => {
      if (cttId === '201') await new Promise<void>(resolve => { release = resolve; });
      return cttId === '101' && !code ? { success: false, msg: 'F' } : { success: false, msg: ['选课未开放'] };
    });
    await e.manager.dispatch('/select', { cttId: '101', termId: 89, confirm: true });
    const once = (await e.state()).tasks.find(t => t.once)!;
    const monitor = await e.plan('201'); await e.start([monitor.id], { mode: 'direct' }); await e.manager.tick();
    await vi.waitFor(() => expect(release).toBeTypeOf('function'));
    try {
      await e.manager.dispatch('/captcha-submit', { id: once.id, code: 'fixture' });
      expect(select).toHaveBeenLastCalledWith('101', 'fixture');
      expect((await e.state()).tasks.find(t => t.id === monitor.id)?.state).toBe('pending');
      expect((await e.state()).tasks.find(t => t.id === once.id)).toMatchObject({ once: true, state: 'paused', message: '选课未开放' });
      expect((await e.state()).running).toBe(1);
    } finally { release(); await e.manager.drain(); }
  });
  it.each(['pickup', 'direct', 'upgrade'])('sends %s requests despite a blocked persistence queue', async mode => {
    const e = await env();
    let task;
    if (mode === 'upgrade') {
      await e.manager.dispatch('/selected');
      await e.manager.dispatch('/desktop/upgrade-plan', { currentCttId: '901', cttIds: ['101'], confirm: true });
      task = (await e.state()).tasks[0];
    } else task = await e.plan('101');
    await e.start([task.id], mode === 'direct' ? { mode } : {});
    let release!: () => void;
    const blocked = new Promise<void>(resolve => { release = resolve; });
    const write = vi.spyOn(e.host.storage, 'write').mockImplementation(async value => {
      await blocked; stored = structuredClone(value);
    });
    const saving = e.manager.dispatch('/desktop/settings', { interval: 0.2 });
    select.mockResolvedValue({ success: false, msg: ['选课未开放'] });
    try {
      await vi.waitFor(() => expect(write).toHaveBeenCalled());
      await e.manager.tick();
      await vi.waitFor(() => expect(select).toHaveBeenCalledExactlyOnceWith('101', ''));
      if (mode === 'upgrade') expect(drop).toHaveBeenCalledExactlyOnceWith('C0', '1');
    } finally {
      release(); await saving; await e.manager.drain();
    }
    expect((await e.state()).tasks[0].message).toBe('选课未开放');
  });
  it('submits a matched upgrade candidate without querying later courses', async () => {
    const e = await env(); await e.manager.dispatch('/selected');
    await e.manager.dispatch('/desktop/upgrade-plan', { currentCttId: '901', cttIds: ['101', '201'], confirm: true });
    await e.start([(await e.state()).tasks[0].id]); await e.run();
    expect(available).toHaveBeenCalledExactlyOnceWith('C1');
    expect(vi.mocked(AcademicClient.prototype.access)).toHaveBeenCalledExactlyOnceWith('C1');
    expect(select).toHaveBeenCalledExactlyOnceWith('101', '');
  });
  it('keeps candidate priority when courses are interleaved', async () => {
    const e = await env(); await e.manager.dispatch('/selected');
    await e.manager.dispatch('/desktop/upgrade-plan', { currentCttId: '901', cttIds: ['101', '201', '102'], confirm: true });
    available.mockImplementation(async code => code === 'C1'
      ? [{ cttId: '102', maxCnt: 30, enrollCnt: 20 }]
      : [{ cttId: '201', maxCnt: 30, enrollCnt: 20 }]);
    await e.start([(await e.state()).tasks[0].id]); await e.run();
    expect(available.mock.calls.map(call => call[0])).toEqual(['C1', 'C2']);
    expect(select).toHaveBeenCalledExactlyOnceWith('201', '');
  });
  it('counts each pickup refresh once for merged candidates and preserves the count after stopping and restart', async () => {
    const e = await env(), task = await e.plan('101'); await e.plan('102');
    available.mockResolvedValue([101, 102].map(cttId => ({ cttId, maxCnt: 30, enrollCnt: 30 })));
    await e.start([task.id]);
    const write = vi.spyOn(e.host.storage, 'write');
    for (let i = 0; i < 101; i++) { await e.run(); time += 500; }
    expect(available).toHaveBeenCalledTimes(101);
    expect(AcademicClient.prototype.access).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
    expect(select).not.toHaveBeenCalled();
    expect((await e.state()).tasks[0]).toMatchObject({ checks: 101, attempts: 0 });
    await e.manager.dispatch('/stop-all');
    expect(write).toHaveBeenCalledOnce();
    const restarted = new DesktopRuntime(e.host, catalog());
    expect((await restarted.dispatch<DesktopView>('/state')).tasks[0]).toMatchObject({ state: 'paused', checks: 101 });
  });
  it('counts response time toward the pickup period and resumes normal polling after an initACC error', async () => {
    const e = await env(), task = await e.plan('101');
    available.mockRestore();
    await e.start([task.id], { pickupInterval: 0.1 });
    const started = time, calls: number[] = [];
    e.fetch.mockImplementation(async (url) => {
      if (!String(url).endsWith('/initACC')) throw new Error('Unexpected request');
      calls.push(time - started);
      time += 65;
      return Response.json(calls.length === 1
        ? { success: false, msg: ['当前不在选课时间内！'] }
        : { success: true, aaData: [{ cttId: 101, maxCnt: 36, enrollCnt: 36 }] });
    });
    const write = vi.spyOn(e.host.storage, 'write');
    await e.run();
    expect((await e.state()).tasks[0].message).toBe('当前不在选课时间内！');
    time += 4999; await e.run();
    expect(calls).toEqual([0]);
    time += 1; await e.run();
    time += 34; await e.run();
    expect(calls).toEqual([0, 5065]);
    time += 1; await e.run();
    expect(calls).toEqual([0, 5065, 5165]);
    expect(write).not.toHaveBeenCalled();
    expect(select).not.toHaveBeenCalled();
  });
  it('keeps a pickup on its scheduled clock across timer jitter and skips missed rounds', async () => {
    const e = await env(), task = await e.plan('101');
    await e.start([task.id], { pickupInterval: 0.1 });
    const base = time;
    available.mockImplementation(async () => {
      time += 55;
      return [{ cttId: 101, maxCnt: 36, enrollCnt: 36 }];
    });
    for (const [target, actual] of [[100, 110], [200, 201], [300, 309], [400, 820]]) {
      time = base + actual;
      await e.manager.tick(base + target);
      await e.manager.drain();
    }
    expect(available).toHaveBeenCalledTimes(4);
    await e.run();
    expect(available).toHaveBeenCalledTimes(4);
    time = base + 920;
    await e.run();
    expect(available).toHaveBeenCalledTimes(5);
  });
  it('submits a replacement immediately after an accepted drop with no enrollment query in between', async () => {
    const e = await env(); await e.manager.dispatch('/selected');
    await e.manager.dispatch('/desktop/upgrade-plan', { currentCttId: '901', cttIds: ['101'], confirm: true });
    const events: string[] = [], task = (await e.state()).tasks[0];
    available.mockImplementation(async () => { events.push('available'); return [{ cttId: '101', maxCnt: 30, enrollCnt: 29 }]; });
    drop.mockImplementation(async () => { events.push('drop'); roster = []; return { success: true }; });
    select.mockImplementation(async () => { events.push('select'); roster.push({ ...sections[0], credit: '3' }); return { success: true }; });
    vi.mocked(AcademicClient.prototype.selected).mockImplementation(async () => { events.push('selected'); return { courses: structuredClone(roster), termId: 88 }; });
    await e.start([task.id]); await e.run();
    expect(events).toEqual(['available', 'drop', 'select', 'selected']);
    expect((await e.state()).tasks[0]).toMatchObject({ state: 'done', dropConfirmed: true });
  });
  it.each(['rejected', 'unknown', 'lost'])('does not submit a replacement when the upgrade drop is %s', async outcome => {
    const e = await env(); await e.manager.dispatch('/selected');
    await e.manager.dispatch('/desktop/upgrade-plan', { currentCttId: '901', cttIds: ['101'], confirm: true });
    if (outcome === 'lost') drop.mockRejectedValue(new Error('lost response'));
    else drop.mockResolvedValue(outcome === 'rejected' ? { success: false } : {});
    const selected = vi.mocked(AcademicClient.prototype.selected); selected.mockClear();
    await e.start([(await e.state()).tasks[0].id]); await e.run();
    expect(select).not.toHaveBeenCalled(); expect(selected).not.toHaveBeenCalled();
    expect((await e.state()).tasks[0].state).toBe(outcome === 'rejected' ? 'failed' : 'uncertain');
  });
  it('submits immediately after pickup availability and only reads enrollment after submission', async () => {
    const e = await env(), task = await e.plan('101');
    const events: string[] = [];
    const selected = vi.mocked(AcademicClient.prototype.selected);
    selected.mockImplementation(async () => { events.push('selected'); return { courses: structuredClone(roster), termId: 88 }; });
    available.mockImplementation(async () => { events.push('available'); return [{ cttId: '101', maxCnt: 30, enrollCnt: 29 }]; });
    select.mockImplementation(async () => { events.push('select'); roster.push({ ...sections[0], credit: '3' }); return { success: true }; });
    await e.start([task.id]); await e.run();
    expect(events).toEqual(['available', 'select', 'selected']);
    expect((await e.state()).tasks.find(t => t.id === task.id)?.state).toBe('done');
  });
  it('does not query enrollment between finding a vacancy and a rejected pickup submission', async () => {
    const e = await env(), task = await e.plan('101');
    const selected = vi.mocked(AcademicClient.prototype.selected); selected.mockClear();
    select.mockResolvedValue({ success: false, msg: ['录取人数已满，请重选其它课程！'] });
    await e.start([task.id]); await e.run();
    expect(select).toHaveBeenCalledExactlyOnceWith('101', '');
    expect(selected).not.toHaveBeenCalled();
    expect((await e.state()).tasks.find(t => t.id === task.id)?.message).toBe('录取人数已满，请重选其它课程！');
  });
  it('clears completed plans in scope while preserving paused plans and one-shot records', async () => {
    const e = await env(), completed = await e.plan('101');
    await e.start([completed.id]); await e.run();
    const paused = await e.plan('201');
    let state = await e.state(); const first = state.currentAccount;
    await e.manager.dispatch('/select', { cttId: '301', termId: state.termId, confirm: true });
    await e.manager.dispatch('/login', { username: 'second', password: 'fixture-password' });
    const other = await e.plan('102'); await e.start([other.id]); await e.run();
    const before = await e.state(), submitted = select.mock.calls.length;
    await e.manager.dispatch('/desktop/clear-successful', { accountId: first });
    state = await e.state();
    expect(state.tasks.some(task => task.id === completed.id)).toBe(false);
    expect(state.tasks.some(task => task.id === paused.id)).toBe(true);
    expect(state.tasks.some(task => task.id === other.id)).toBe(true);
    expect(state.tasks.some(task => task.once && task.state === 'done')).toBe(true);
    expect(state.accounts).toEqual(before.accounts);
    expect(select).toHaveBeenCalledTimes(submitted);
    await e.manager.dispatch('/desktop/clear-successful', { allAccounts: true });
    expect((await e.state()).tasks.filter(task => !task.once && task.state === 'done')).toHaveLength(0);
    await expect(e.manager.dispatch('/desktop/clear-successful', { accountId: 'unknown' })).rejects.toThrow();
  });
  it('keeps dependent plans runnable when their completed preparatory drop is cleared', async () => {
    const e = await env(), plan = await e.plan('101');
    await e.manager.dispatch('/desktop/drop-plan', { courseCode: current.courseCode, classNo: current.classNo });
    const preparatory = (await e.state()).tasks.find(task => task.mode === 'drop')!;
    select.mockResolvedValue({ success: false, msg: '选课未开放' });
    await e.start([preparatory.id, plan.id], { mode: 'direct' });
    await e.run(); await e.run();
    await e.manager.dispatch('/desktop/clear-successful');
    const state = await e.state();
    expect(state.tasks.some(task => task.id === preparatory.id)).toBe(false);
    expect(state.tasks.find(task => task.id === plan.id)?.prerequisites).toEqual([]);
    const attempts = select.mock.calls.length;
    time += 1000; await e.run();
    expect(select.mock.calls.length).toBeGreaterThan(attempts);
    expect((await e.state()).tasks.find(task => task.id === plan.id)?.state).toBe('watching');
  });
  it('uses independent direct retry and pickup polling intervals in a mixed batch', async () => {
    const e = await env();
    await e.manager.dispatch('/desktop/settings', { interval: 0.2, pickupInterval: 2 });
    const pickup = await e.plan('101'), direct = await e.plan('201');
    await e.manager.dispatch('/desktop/task-mode', { id: direct.id, mode: 'direct' });
    available.mockResolvedValue([{ cttId: '101', maxCnt: 30, enrollCnt: 30 }]);
    select.mockResolvedValue({ success: false, msg: '尚未开放' });
    await e.manager.dispatch('/desktop/start-many', { ids: [pickup.id, direct.id], confirm: true });
    expect((await e.state()).tasks.map(t => t.interval)).toEqual([2, 0.2]);
    await e.run();
    time += 250;
    await e.run();
    expect(available).toHaveBeenCalledTimes(1);
    expect(select).toHaveBeenCalledTimes(2);
    expect(select.mock.calls.every(call => call[0] === '201')).toBe(true);
  });
  it('migrates legacy settings to a pickup interval and discards the saved cap', async () => {
    const e = await env();
    stored.settings.interval = 0.3; stored.settings.concurrency = 1; delete stored.settings.pickupInterval;
    const state = await new DesktopRuntime(e.host, catalog()).dispatch<DesktopView>('/state');
    expect(state.settings).toMatchObject({ interval: 0.3, pickupInterval: 0.3 });
    expect(state.settings).not.toHaveProperty('concurrency');
    await expect(e.manager.dispatch('/desktop/settings', { pickupInterval: 0 })).rejects.toThrow('捡漏间隔');
  });
  it('keeps one-shot submissions separate from explicit plans and never starts them as monitors', async () => {
    const e = await env(), before = await e.state();
    select.mockResolvedValue({ success: false, msg: ['未开放选课任务！'] });
    await e.manager.dispatch('/select', { cttId: '101', termId: before.termId, confirm: true });
    let state = await e.state();
    expect(state.tasks.filter(t => !t.once)).toHaveLength(0);
    expect(state.tasks[0]).toMatchObject({ once: true, state: 'paused', message: '未开放选课任务！' });
    await expect(e.start([state.tasks[0].id])).rejects.toThrow('单次提交记录');
    const plan = await e.plan('101');
    state = await e.state();
    expect(state.tasks.filter(t => !t.once)).toHaveLength(1);
    expect(plan.once).not.toBe(true);
    const snapshot = structuredClone(plan);
    await e.manager.dispatch('/select', { cttId: '101', termId: before.termId, confirm: true });
    expect((await e.state()).tasks.find(t => t.id === plan.id)).toEqual(snapshot);
    expect(select).toHaveBeenCalledTimes(2);
  });
  it.each([{ success: false, msg: '选课未开放' }, { success: false, message: '不在选课时间内' }, { success: false, msg: ['未开放选课任务！'] }, { success: false, message: ['不在选课时间内', '请稍后重试'] }])('shows the academic rejection message verbatim', async response => {
    const e = await env(), task = await e.plan();
    select.mockResolvedValue(response);
    await e.start([task.id], { mode: 'direct' }); await e.run();
    const message = response.msg ?? response.message;
    expect((await e.state()).tasks[0].message).toBe(Array.isArray(message) ? message.join('；') : message);
    expect((await e.state()).tasks[0].state).toBe('watching');
  });
  it("persists per-account historical selections, enriches from the same semester, and does not change current enrollment or tasks", async () => {
    const e = await env();
    await e.manager.dispatch("/selected");
    const before = await e.state();
    const historical = {
      ...current,
      cttId: "",
      courseCode: "",
      classNo: "",
      credit: "",
      courseName: "历史课程",
      teacher: "历史教师",
    };
    const query = vi
      .spyOn(AcademicClient.prototype, "selectedSemester")
      .mockResolvedValue([historical]);
    const catalogQuery = vi
      .spyOn(AcademicClient.prototype, "catalog")
      .mockResolvedValue([
        { code: "H87", name: "历史课程", credit: "2", department: "学院" },
      ]);
    vi.spyOn(AcademicClient.prototype, "sections").mockResolvedValue([
      {
        ...sections[0],
        courseCode: "H87",
        courseName: "历史课程",
        teacher: "历史教师",
        cttId: "87001",
        classNo: "2",
      },
    ]);
    const result = await e.manager.dispatch<SelectedSemesterView>(
      "/selected/semester",
      { termId: 85 },
    );
    expect(result).toMatchObject({
      termId: 85,
      readOnly: true,
      cached: false,
      timetable: {
        source: "student-table",
        courses: [
          { cttId: "87001", courseCode: "H87", classNo: "2", credit: "2" },
        ],
      },
    });
    expect(query).toHaveBeenCalledWith("fictional", 85);
    expect(catalogQuery).toHaveBeenCalledWith(85);
    const after = await e.state();
    expect(after.termId).toBe(before.termId);
    expect(after.accounts).toEqual(before.accounts);
    expect(after.tasks).toEqual(before.tasks);
    const restarted = new DesktopRuntime(e.host, catalog());
    const cached = await restarted.dispatch<SelectedSemesterView>(
      "/selected/semester",
      { termId: 85 },
    );
    expect(cached.cached).toBe(true);
    expect(cached.timetable.courses).toEqual(result.timetable.courses);
    expect(query).toHaveBeenCalledTimes(1);
    expect(select).not.toHaveBeenCalled();
    expect(drop).not.toHaveBeenCalled();
  });
  it("rejects a historical-period drop before sending a cancellation", async () => {
    const e = await env();
    await expect(
      e.manager.dispatch("/drop", {
        courseCode: "C0",
        classNo: "1",
        termId: 85,
        confirm: true,
      }),
    ).rejects.toThrow("选课学期已变化");
    expect(drop).not.toHaveBeenCalled();
  });
  it("names autumn and spring terms across the calendar-year boundary", () => {
    expect([85, 88, 89, 27, 71].map(semesterName)).toEqual([
      "2026春",
      "2026秋",
      "2027春",
      "2019春",
      "2018春",
    ]);
  });
  it("switches semester courses and cached sections together without repeating upstream reads", async () => {
    const e = await env(),
      original = await e.state();
    const load = vi
      .spyOn(AcademicClient.prototype, "catalog")
      .mockResolvedValue([
        {
          code: "F88",
          name: "虚构秋季课程",
          credit: "2",
          department: "虚构学院",
        },
      ]);
    const fallSection = {
      ...sections[0],
      courseCode: "F88",
      courseName: "虚构秋季课程",
      cttId: "88001",
    };
    vi.spyOn(AcademicClient.prototype, "sections").mockResolvedValue([
      fallSection,
    ]);
    await e.manager.dispatch("/catalog", { termId: 88 });
    expect(await e.state()).toMatchObject({
      termId: 88,
      catalogInfo: { termName: "2026秋" },
      courses: [{ code: "F88" }],
      sections: {},
    });
    await e.manager.dispatch("/sections", { courseCode: "F88" });
    await e.manager.dispatch("/catalog", { termId: 89 });
    expect((await e.state()).courses).toEqual(original.courses);
    expect((await e.state()).sections).toEqual(original.sections);
    await e.manager.dispatch("/catalog", { termId: 88 });
    expect((await e.state()).sections.F88).toEqual([fallSection]);
    expect(load).toHaveBeenCalledTimes(1);
    await e.manager.dispatch("/catalog", { termId: 88, reload: true });
    expect(load).toHaveBeenCalledTimes(2);
  });
  it("keeps the displayed semester and data after a failed semester request", async () => {
    const e = await env(),
      before = await e.state();
    vi.spyOn(AcademicClient.prototype, "catalog").mockRejectedValue(
      new Error("学期数据不可用"),
    );
    await expect(
      e.manager.dispatch("/catalog", { termId: 88 }),
    ).rejects.toThrow("学期数据不可用");
    const after = await e.state();
    expect(after.termId).toBe(before.termId);
    expect(after.catalogInfo).toEqual(before.catalogInfo);
    expect(after.courses).toEqual(before.courses);
    expect(after.sections).toEqual(before.sections);
  });
  it("rejects a one-shot replacement with no seats instead of silently starting a monitor", async () => {
    const e = await env();
    await e.manager.dispatch("/selected");
    available.mockResolvedValue([]);
    await expect(
      e.manager.dispatch("/upgrade", {
        currentCttId: "901",
        cttId: "101",
        confirm: true,
      }),
    ).rejects.toMatchObject({ code: "ACADEMIC_FULL" });
    expect(drop).not.toHaveBeenCalled();
    expect((await e.state()).tasks).toHaveLength(0);
  });
  it('sends a one-shot drop before saving or scheduling, confirms it by readback, and creates no task on success', async () => {
    const e = await env();
    await e.manager.dispatch('/selected');
    const writes = vi.spyOn(e.host.storage, 'write'), tick = vi.spyOn(e.manager, 'tick');
    const selected = vi.mocked(AcademicClient.prototype.selected); selected.mockClear();
    drop.mockImplementationOnce(async () => {
      expect((await e.state()).tasks).toHaveLength(0);
      expect(writes).not.toHaveBeenCalled();
      roster = [];
      return { success: true };
    });
    await e.manager.dispatch('/drop', { courseCode: 'C0', classNo: '1', termId: 88, confirm: true });
    expect(drop).toHaveBeenCalledExactlyOnceWith('C0', '1');
    expect(selected).toHaveBeenCalledOnce();
    expect(drop.mock.invocationCallOrder[0]).toBeLessThan(selected.mock.invocationCallOrder[0]);
    expect(selected.mock.invocationCallOrder[0]).toBeLessThan(writes.mock.invocationCallOrder[0]);
    expect(tick).not.toHaveBeenCalled();
    expect((await e.state()).tasks).toHaveLength(0);
    expect((await e.state()).accounts[0].selected).toHaveLength(0);
    expect(e.host.notify).toHaveBeenCalledWith(expect.objectContaining({ title: '退课完成', route: '/selected' }));
  });
  it.each(['rejected', 'unknown', 'unconfirmed', 'confirmation-timeout'] as const)('adds a fallback task only after a one-shot drop is %s', async outcome => {
    const e = await env(); await e.manager.dispatch('/selected');
    if (outcome === 'confirmation-timeout')
      vi.mocked(AcademicClient.prototype.selected).mockRejectedValueOnce(new DOMException('Timed out', 'TimeoutError'));
    drop.mockImplementationOnce(async () => {
      expect((await e.state()).tasks).toHaveLength(0);
      return outcome === 'rejected' ? { success: false } : outcome === 'unknown' ? {} : { success: true };
    });
    await expect(e.manager.dispatch('/drop', { courseCode: 'C0', classNo: '1', confirm: true }))
      .rejects.toMatchObject({ code: outcome === 'rejected' ? 'ACADEMIC_REJECTED' : 'ACADEMIC_UNCERTAIN' });
    expect((await e.state()).tasks).toHaveLength(1);
    expect((await e.state()).tasks[0]).toMatchObject({ mode: 'drop', state: outcome === 'rejected' ? 'failed' : 'uncertain', current: { courseCode: 'C0', classNo: '1' } });
    expect(e.host.notify).not.toHaveBeenCalledWith(expect.objectContaining({ title: '退课完成' }));
    await e.run(); expect(drop).toHaveBeenCalledOnce();
    if (outcome !== 'rejected') {
      await expect(e.manager.dispatch('/drop', { courseCode: 'C0', classNo: '1', confirm: true }))
        .rejects.toMatchObject({ code: 'ACADEMIC_UNCERTAIN' });
      expect((await e.state()).tasks).toHaveLength(1);
      expect(drop).toHaveBeenCalledOnce();
    }
  });
  it('blocks concurrent one-shot drops without creating a pending task', async () => {
    const e = await env(); await e.manager.dispatch('/selected');
    let release!: () => void;
    drop.mockImplementationOnce(async () => {
      await new Promise<void>(resolve => { release = resolve; });
      roster = []; return { success: true };
    });
    const body = { courseCode: 'C0', classNo: '1', confirm: true };
    const pending = e.manager.dispatch('/drop', body);
    await vi.waitFor(() => expect(release).toBeTypeOf('function'));
    try {
      expect((await e.state()).tasks).toHaveLength(0);
      expect(await e.manager.busy()).toBe(true);
      await expect(e.manager.dispatch('/drop', body)).rejects.toThrow('正在退课');
      expect(drop).toHaveBeenCalledOnce();
    } finally { release(); await pending; }
    expect((await e.state()).tasks).toHaveLength(0);
  });
  it('reuses the failed fallback task when a manual retry succeeds', async () => {
    const e = await env(); await e.manager.dispatch('/selected');
    drop.mockResolvedValueOnce({ success: false });
    const body = { courseCode: 'C0', classNo: '1', confirm: true };
    await expect(e.manager.dispatch('/drop', body)).rejects.toMatchObject({ code: 'ACADEMIC_REJECTED' });
    const task = (await e.state()).tasks[0];
    await e.manager.dispatch('/drop', body);
    expect((await e.state()).tasks).toHaveLength(1);
    expect((await e.state()).tasks[0]).toMatchObject({ id: task.id, state: 'done', dropConfirmed: true });
  });
  it("keeps an unconfirmed one-shot drop visible instead of reporting false success", async () => {
    const e = await env();
    drop.mockRejectedValueOnce(new Error("unknown"));
    await expect(
      e.manager.dispatch("/drop", {
        courseCode: "C0",
        classNo: "1",
        confirm: true,
      }),
    ).rejects.toMatchObject({ code: "ACADEMIC_UNCERTAIN" });
    expect((await e.state()).tasks[0].state).toBe("uncertain");
    const restarted = new DesktopRuntime(e.host, catalog());
    await restarted.tick(); await restarted.drain();
    expect(drop).toHaveBeenCalledOnce();
  });
  it("automatically relogs after a recognized expired-login response, while retaining unknown-write protection", async () => {
    const e = await env(),
      task = await e.plan();
    select.mockRejectedValueOnce(
      new CourseSelectError("ACADEMIC_SESSION", "expired"),
    );
    await e.start([task.id], { mode: "direct" });
    await e.run();
    expect((await e.state()).tasks[0].state).toBe("watching");
    expect(AcademicClient.prototype.login).toHaveBeenCalledTimes(2);
    time += 500;
    await e.run();
    expect((await e.state()).tasks[0].state).toBe("done");
  });
  it.each(['direct', 'pickup'])('continues %s submissions at the configured interval after a timeout', async mode => {
    const e = await env(), task = await e.plan();
    select.mockRejectedValueOnce(new CourseSelectError('ACADEMIC_NETWORK', '请求超时', true));
    await e.start([task.id], { mode, interval: 0.5, pickupInterval: 0.5 });
    await e.run();
    expect((await e.state()).tasks[0]).toMatchObject({ state: 'watching', attempts: 1 });
    expect((await e.state()).tasks[0].message).toContain('超时');
    time += 499; await e.run();
    expect(select).toHaveBeenCalledTimes(1);
    time += 1; await e.run();
    expect(select).toHaveBeenCalledTimes(2);
    expect((await e.state()).tasks[0].state).toBe('done');
  });
  it('keeps an explicit stop while a submission times out', async () => {
    const e = await env(), task = await e.plan();
    let release!: () => void;
    select.mockImplementationOnce(async () => {
      await new Promise<void>(resolve => { release = resolve; });
      throw new DOMException('Timed out', 'TimeoutError');
    });
    await e.start([task.id], { mode: 'direct' });
    await e.manager.tick();
    await vi.waitFor(() => expect(release).toBeTypeOf('function'));
    await e.manager.dispatch('/stop-all');
    release(); await e.manager.drain();
    expect((await e.state()).tasks[0].state).toBe('paused');
    time += 60_000; await e.run();
    expect(select).toHaveBeenCalledTimes(1);
  });
  it('retries a timed-out upgrade selection without dropping the old course again', async () => {
    const e = await env();
    await e.manager.dispatch('/selected');
    await e.manager.dispatch('/desktop/upgrade-plan', { currentCttId: '901', cttIds: ['101'], confirm: true });
    const task = (await e.state()).tasks[0];
    select.mockRejectedValueOnce(new DOMException('Timed out', 'TimeoutError'));
    await e.start([task.id]); await e.run();
    expect((await e.state()).tasks[0]).toMatchObject({ state: 'watching', dropConfirmed: true });
    time += 1000; await e.run();
    expect(drop).toHaveBeenCalledTimes(1);
    expect(select).toHaveBeenCalledTimes(2);
    expect((await e.state()).tasks[0].state).toBe('done');
  });
  it('allows another manual one-shot submission after a timeout without starting a monitor', async () => {
    const e = await env();
    select.mockRejectedValueOnce(new DOMException('Timed out', 'TimeoutError'));
    await e.manager.dispatch('/select', { cttId: '101', termId: 89, confirm: true });
    expect((await e.state()).tasks[0]).toMatchObject({ state: 'paused', once: true });
    time += 60_000; await e.run();
    expect(select).toHaveBeenCalledTimes(1);
    await e.manager.dispatch('/select', { cttId: '101', termId: 89, confirm: true });
    expect(select).toHaveBeenCalledTimes(2);
    expect((await e.state()).tasks).toHaveLength(1);
    expect((await e.state()).tasks[0].state).toBe('done');
  });
  it('retains a pending result when confirmation times out after the submission was accepted', async () => {
    const e = await env(), task = await e.plan();
    vi.mocked(AcademicClient.prototype.selected).mockRejectedValueOnce(new DOMException('Timed out', 'TimeoutError'));
    await e.start([task.id], { mode: 'direct' }); await e.run();
    expect((await e.state()).tasks[0].state).toBe('uncertain');
    time += 60_000; await e.run();
    expect(select).toHaveBeenCalledTimes(1);
  });
  it("requires explicit manual reconciliation before retrying an unconfirmed failed attempt", async () => {
    const e = await env(),
      task = await e.plan();
    select.mockRejectedValueOnce(new Error("lost"));
    await e.start([task.id], { mode: "direct" });
    await e.run();
    await expect(
      e.manager.dispatch("/desktop/reconcile", { id: task.id }),
    ).rejects.toThrow("人工核对");
    await e.manager.dispatch("/desktop/reconcile", {
      id: task.id,
      confirm: true,
    });
    expect((await e.state()).tasks[0].state).toBe("paused");
    expect(select).toHaveBeenCalledTimes(1);
    await e.start([task.id], { mode: "direct" });
    await e.run();
    expect(select).toHaveBeenCalledTimes(2);
  });
  it("grabs all course details transactionally and persists their actual semester metadata", async () => {
    const e = await env();
    vi.spyOn(AcademicClient.prototype, "catalog").mockResolvedValue(
      catalog().courses,
    );
    vi.spyOn(AcademicClient.prototype, "sections").mockImplementation(
      async (code) => sections.filter((s) => s.courseCode === code),
    );
    await e.manager.dispatch("/desktop/fetch", { termId: 99, skipWait: true });
    await vi.waitFor(async () =>
      expect((await e.state()).fetchProgress.running).toBe(false),
    );
    const state = await e.state();
    expect(state.termId).toBe(99);
    expect(state.fetchProgress.current).toBe(3);
    expect(state.sections.C1).toHaveLength(2);
    const restart = new DesktopRuntime(e.host, catalog());
    expect(
      (await restart.dispatch<DesktopView>("/state")).catalogInfo.termId,
    ).toBe(99);
  });
  it("keeps the old snapshot if any full-fetch response fails", async () => {
    const e = await env(),
      before = await e.state();
    vi.spyOn(AcademicClient.prototype, "catalog").mockResolvedValue(
      catalog().courses,
    );
    vi.spyOn(AcademicClient.prototype, "sections")
      .mockResolvedValueOnce([sections[0]])
      .mockRejectedValue(new Error("offline"));
    await e.manager.dispatch("/desktop/fetch", {
      termId: 99,
      codes: "C1,C2",
      skipWait: true,
    });
    await vi.waitFor(async () =>
      expect((await e.state()).fetchProgress.running).toBe(false),
    );
    const after = await e.state();
    expect(after.termId).toBe(before.termId);
    expect(after.sections).toEqual(before.sections);
  });
  it.each([85, 86, 87, 89])("preserves the snapshot when semester %s returns an empty upstream catalog", async (termId) => {
    const e = await env(), before = await e.state();
    e.fetch.mockImplementation(async () => Response.json({ success: true, iTotalRecords: 0, iTotalDisplayRecords: 0, aaData: [] }));
    await e.manager.dispatch("/desktop/fetch", { termId, skipWait: true });
    await vi.waitFor(async () => expect((await e.state()).fetchProgress.running).toBe(false));
    const after = await e.state();
    expect(after.termId).toBe(before.termId);
    expect(after.courses).toEqual(before.courses);
    expect(after.sections).toEqual(before.sections);
    expect(after.catalogInfo).toEqual(before.catalogInfo);
    expect(after.fetchProgress.message).toContain("已保留原数据");
    expect(after.fetchProgress.message).not.toContain("完成 0");
    const restarted = new DesktopRuntime(e.host, catalog());
    expect((await restarted.dispatch<DesktopView>("/state")).courses).toEqual(before.courses);
  });
  it("cancels a full fetch without replacing the previous snapshot", async () => {
    const e = await env(),
      before = await e.state();
    vi.spyOn(AcademicClient.prototype, "catalog").mockResolvedValue(
      catalog().courses,
    );
    let release!: () => void;
    vi.spyOn(AcademicClient.prototype, "sections").mockImplementation(
      async () => {
        await new Promise<void>((r) => {
          release = r;
        });
        return [sections[0]];
      },
    );
    await e.manager.dispatch("/desktop/fetch", { termId: 99, skipWait: true });
    await vi.waitFor(() => expect(release).toBeTypeOf("function"));
    await e.manager.dispatch("/desktop/fetch-stop");
    release();
    await vi.waitFor(async () =>
      expect((await e.state()).fetchProgress.running).toBe(false),
    );
    expect((await e.state()).sections).toEqual(before.sections);
  });
  it("only saves a paused plan and never leaks passwords or cookie jars in the view", async () => {
    const e = await env();
    await e.plan();
    await e.run();
    expect(select).not.toHaveBeenCalled();
    expect(e.fetch).not.toHaveBeenCalled();
    expect(JSON.stringify(await e.state())).not.toContain("fictional-password");
    expect(JSON.stringify(await e.state())).not.toContain("cookies");
  });
  it("executes direct attempts at a subsecond configurable interval after explicit rejection", async () => {
    select.mockResolvedValue({ success: false, msg: "Full" });
    const e = await env(),
      task = await e.plan();
    await e.start([task.id], { mode: "direct", interval: 0.1 });
    await e.run();
    expect(select).toHaveBeenCalledTimes(1);
    time += 99;
    await e.run();
    expect(select).toHaveBeenCalledTimes(1);
    time += 1;
    await e.run();
    expect(select).toHaveBeenCalledTimes(2);
  });
  it.each(["direct", "pickup"] as const)("enforces the server minimum for %s without changing saved intervals", async (mode) => {
    select.mockResolvedValue({ success: false, msg: "Full" });
    available.mockResolvedValue([{ cttId: 101, maxCnt: 30, enrollCnt: 30 }]);
    const e = await env(() => 0.5);
    const task = await e.plan();
    await e.manager.dispatch("/desktop/settings", { interval: 0.1, pickupInterval: 0.1 });
    await e.start([task.id], { mode });
    const calls = mode === "direct" ? select : available;
    await e.run();
    expect(calls).toHaveBeenCalledTimes(1);
    const state = await e.state();
    expect(state.settings).toMatchObject({ interval: 0.1, pickupInterval: 0.1 });
    expect(state.tasks[0]).toMatchObject({ interval: 0.1, nextAt: time + 500 });
    expect(state.logs.find((entry) => entry.message.startsWith("已启动"))?.message)
      .toContain("抢课间隔 0.1 秒，捡漏间隔 0.1 秒。");
    time += 499;
    await e.run();
    expect(calls).toHaveBeenCalledTimes(1);
    time += 1;
    await e.run();
    expect(calls).toHaveBeenCalledTimes(2);
  });
  it("starts all eligible direct workers without applying a legacy concurrency cap", async () => {
    const e = await env();
    await e.manager.dispatch("/desktop/settings", { concurrency: 2 });
    const tasks = await Promise.all(["101", "201", "301"].map(e.plan));
    let inflight = 0,
      max = 0;
    const releases: (() => void)[] = [];
    select.mockImplementation(async () => {
      inflight++;
      max = Math.max(max, inflight);
      await new Promise<void>((resolve) => releases.push(resolve));
      inflight--;
      return { success: false };
    });
    await e.start(
      tasks.map((t) => t.id),
      { mode: "direct" },
    );
    await e.manager.tick();
    await vi.waitFor(() => expect(releases).toHaveLength(3));
    expect(max).toBe(3);
    releases.splice(0).forEach((r) => r());
    await e.manager.drain();
    expect(max).toBe(3);
  });
  it("queries each course once for grouped pickup candidates and selects one winner", async () => {
    const e = await env(),
      a = await e.plan("101"),
      b = await e.plan("102");
    await e.start([a.id, b.id]);
    await e.run();
    expect(available).toHaveBeenCalledTimes(1);
    expect(select).toHaveBeenCalledTimes(1);
    expect(select).toHaveBeenCalledWith("101", "");
    expect(a.id).toBe(b.id);
    expect((await e.state()).tasks).toHaveLength(1);
    expect((await e.state()).tasks[0].candidates.map(s => s.cttId)).toEqual(['101', '102']);
  });
  it('keeps one persisted pickup monitor, polls once per round and chooses any candidate with a vacancy', async () => {
    const e = await env();
    const task = await e.plan('101'); await e.plan('102'); await e.plan('102');
    expect((await e.state()).tasks).toHaveLength(1);
    const restored = new DesktopRuntime(e.host, catalog());
    expect((await restored.dispatch<DesktopView>('/state')).tasks[0].candidates).toHaveLength(2);
    available.mockResolvedValue([{ cttId: '101', maxCnt: 30, enrollCnt: 30 }, { cttId: '102', maxCnt: 30, enrollCnt: 30 }]);
    await e.manager.dispatch('/desktop/start-many', { ids: [task.id], confirm: true });
    await e.run(); expect(available).toHaveBeenCalledTimes(1); expect(select).not.toHaveBeenCalled();
    time += 1000;
    available.mockResolvedValue([{ cttId: '101', maxCnt: 30, enrollCnt: 30 }, { cttId: '102', maxCnt: 30, enrollCnt: 29 }]);
    await e.run();
    expect(available).toHaveBeenCalledTimes(2); expect(select).toHaveBeenCalledExactlyOnceWith('102', '');
  });
  it.each([
    { targets: ['102', '101'], expected: ['101', '102'] },
    { targets: ['101'], expected: ['101'] },
    { targets: ['102'], expected: ['102'] },
  ])('matches numeric availability rows to $targets through the HTTP client across repeated rounds', async ({ targets, expected }) => {
    vi.mocked(AcademicClient.prototype.access).mockRestore();
    available.mockRestore();
    select.mockRestore();
    const e = await env();
    for (const id of targets) await e.plan(id);
    const [task] = (await e.state()).tasks;
    await e.start([task.id]);
    const submitted: string[] = [], polls: string[] = [];
    let vacant: number | undefined;
    e.fetch.mockImplementation(async (url, init) => {
      const path = new URL(String(url)).pathname;
      const fields = new URLSearchParams(String(init?.body));
      if (path.endsWith('/initACC')) {
        polls.push(fields.get('courseCode')!);
        // An unplanned section always has seats. The API sorts by class, not plan order.
        return Response.json({ success: true, aaData: [
          { cttId: 100, maxCnt: 36, enrollCnt: 32 },
          ...[101, 102].map(cttId => ({ cttId, maxCnt: 36, enrollCnt: vacant === cttId ? 35 : 36 })),
        ] });
      }
      if (path.endsWith('/scSubmit')) {
        submitted.push(fields.get('cttId')!);
        return Response.json({ success: false, msg: ['录取人数已满'] });
      }
      throw new Error('Unexpected request');
    });
    for (vacant of [undefined, 101, 102, undefined]) {
      await e.run();
      time += 1000;
    }
    expect(polls).toEqual(['C1', 'C1', 'C1', 'C1']);
    expect(submitted).toEqual(expected);
    expect((await e.state()).tasks).toMatchObject([
      { state: 'watching', checks: 4, failures: 0, attempts: expected.length },
    ]);
  });
  it('rotates among vacant pickup candidates after explicit rejections without reordering the plan', async () => {
    const e = await env(), task = await e.plan('101');
    await e.plan('102');
    select.mockResolvedValue({ success: false, msg: '此班不允许选课' });
    await e.start([task.id]);
    for (let i = 0; i < 3; i++) { await e.run(); time += 1000; }
    expect(select.mock.calls.map(call => call[0])).toEqual(['101', '102', '101']);
    expect(available).toHaveBeenCalledTimes(3);
    expect((await e.state()).tasks[0].candidates.map(c => c.cttId)).toEqual(['101', '102']);
    available.mockResolvedValue([{ cttId: 101, maxCnt: 30, enrollCnt: 29 }]);
    await e.run();
    expect(select).toHaveBeenLastCalledWith('101', '');
    expect(select).toHaveBeenCalledTimes(4);
  });
  it('reports missing or invalid candidate data without hiding another valid vacancy or flooding logs', async () => {
    const e = await env(), task = await e.plan('101');
    await e.plan('102');
    await e.start([task.id]);
    available.mockResolvedValue([{ cttId: 102, maxCnt: 30, enrollCnt: 30 }]);
    for (let i = 0; i < 2; i++) { await e.run(); time += 1000; }
    const state = await e.state();
    expect(state.tasks[0].message).toContain('未返回有效余位数据：101');
    expect(state.logs.filter(l => l.message.includes('未返回有效余位数据'))).toHaveLength(1);
    available.mockResolvedValue([
      { cttId: 101, maxCnt: 30, enrollCnt: null as unknown as number },
      { cttId: 102, maxCnt: 30, enrollCnt: 29 },
    ]);
    await e.run();
    expect(select).toHaveBeenCalledExactlyOnceWith('102', '');
  });
  it('does not duplicate a merged pickup poll when repeated ticks overlap a slow availability response', async () => {
    const e = await env(), task = await e.plan('101'); await e.plan('102');
    let release!: () => void;
    const waiting = new Promise<void>(resolve => { release = resolve; });
    available.mockImplementation(async () => {
      await waiting;
      return [{ cttId: '101', maxCnt: 30, enrollCnt: 30 }, { cttId: '102', maxCnt: 30, enrollCnt: 29 }];
    });
    await e.start([task.id]); await e.manager.tick();
    try {
      await vi.waitFor(() => expect(available).toHaveBeenCalledOnce());
      for (let i = 0; i < 10; i++) { time += 1000; await e.manager.tick(); }
      expect(available).toHaveBeenCalledOnce();
      expect(AcademicClient.prototype.access).not.toHaveBeenCalled();
      expect(select).not.toHaveBeenCalled();
      expect((await e.state()).running).toBe(1);
    } finally { release(); await e.manager.drain(); }
    await e.manager.tick(); await e.manager.drain();
    expect(available).toHaveBeenCalledOnce();
    expect(select).toHaveBeenCalledExactlyOnceWith('102', '');
    expect((await e.state()).tasks).toHaveLength(1);
    expect((await e.state()).tasks[0]).toMatchObject({ state: 'done', checks: 1, attempts: 1 });
  });
  it('runs same-course teaching classes concurrently only after selecting direct mode', async () => {
    const e = await env();
    const task = await e.plan('101'); await e.plan('102');
    await e.manager.dispatch('/desktop/task-mode', { id: task.id, mode: 'direct' });
    const releases: (() => void)[] = [];
    select.mockImplementation(async () => { await new Promise<void>(resolve => releases.push(resolve)); return { success: false }; });
    await e.manager.dispatch('/desktop/start-many', { ids: [task.id], confirm: true });
    await e.manager.tick();
    await vi.waitFor(() => expect(releases).toHaveLength(2));
    expect(available).not.toHaveBeenCalled();
    expect((await e.state()).running).toBe(2);
    releases.forEach(release => release()); await e.manager.drain();
    expect(select.mock.calls.map(c => c[0])).toEqual(['101', '102']);
  });
  it('preserves independently configured task modes in a mixed batch and forbids editing running tasks', async () => {
    const e = await env(), pickup = await e.plan('101'), direct = await e.plan('201');
    await e.manager.dispatch('/desktop/task-mode', { id: direct.id, mode: 'direct' });
    await e.manager.dispatch('/desktop/start-many', { ids: [pickup.id, direct.id], confirm: true });
    expect((await e.state()).tasks.map(t => t.mode)).toEqual(['pickup', 'direct']);
    await expect(e.manager.dispatch('/desktop/task-mode', { id: pickup.id, mode: 'direct' })).rejects.toThrow('停止任务');
    await e.run(); expect(available).toHaveBeenCalledExactlyOnceWith('C1');
  });
  it("checks all upgrade candidates, drops only after a vacancy and confirms the replacement", async () => {
    const e = await env();
    await e.manager.dispatch("/selected");
    available.mockImplementation(async (code) =>
      sections
        .filter((s) => s.courseCode === code)
        .map((s) => ({
          cttId: s.cttId,
          maxCnt: 30,
          enrollCnt: s.cttId === "201" ? 20 : 30,
        })),
    );
    await e.manager.dispatch("/desktop/upgrade-plan", {
      currentCttId: "901",
      cttIds: ["101", "201"],
      confirm: true,
    });
    const task = (await e.state()).tasks[0];
    await e.start([task.id]);
    await e.run();
    expect(drop).toHaveBeenCalledTimes(1);
    expect(select).toHaveBeenCalledWith("201", "");
    expect((await e.state()).tasks[0]).toMatchObject({
      state: "done",
      dropConfirmed: true,
    });
    expect(roster.map((s) => s.cttId)).toEqual(["201"]);
  });
  it("never drops an old course when every upgrade candidate is full", async () => {
    const e = await env();
    await e.manager.dispatch("/selected");
    available.mockResolvedValue([]);
    await e.manager.dispatch("/desktop/upgrade-plan", {
      currentCttId: "901",
      cttIds: ["101", "201"],
      confirm: true,
    });
    await e.start([(await e.state()).tasks[0].id]);
    await e.run();
    expect(drop).not.toHaveBeenCalled();
    expect(select).not.toHaveBeenCalled();
  });
  it("does not select after an uncertain preparatory drop, including after restart", async () => {
    drop.mockRejectedValue(new Error("lost response"));
    const e = await env(),
      task = await e.plan();
    await e.manager.dispatch("/desktop/drop-plan", {
      courseCode: "C0",
      classNo: "1",
    });
    const pending = (await e.state()).tasks.find((t) => t.mode === "drop")!;
    await e.start([pending.id, task.id], { mode: "direct" });
    await e.run();
    await e.run();
    expect(select).not.toHaveBeenCalled();
    expect((await e.state()).tasks.find((t) => t.id === task.id)?.state).toBe(
      "paused",
    );
    const restarted = new DesktopRuntime(e.host, catalog());
    await restarted.tick();
    await restarted.drain();
    expect(drop).toHaveBeenCalledTimes(1);
  });
  it("waits for confirmed drop plans before launching direct selection", async () => {
    const e = await env(),
      task = await e.plan();
    await e.manager.dispatch("/desktop/drop-plan", {
      courseCode: "C0",
      classNo: "1",
    });
    const pending = (await e.state()).tasks.find((t) => t.mode === "drop")!;
    await e.start([pending.id, task.id], { mode: "direct" });
    await e.run();
    expect(select).not.toHaveBeenCalled();
    await e.run();
    expect(select).toHaveBeenCalledTimes(1);
    expect(drop.mock.invocationCallOrder[0]).toBeLessThan(
      select.mock.invocationCallOrder[0],
    );
  });
  it("waits until an absolute Hong Kong schedule and supports cancellation", async () => {
    const e = await env(),
      task = await e.plan();
    await e.start([task.id], {
      mode: "direct",
      scheduledAt: "2026-12-01T17:00:02+08:00",
    });
    await e.run();
    expect(select).not.toHaveBeenCalled();
    time += 1999;
    await e.run();
    expect(select).not.toHaveBeenCalled();
    time++;
    await e.run();
    expect(select).toHaveBeenCalledTimes(1);
    const other = await e.plan("201");
    await e.start([other.id], { scheduledAt: "2026-12-01T17:00:05+08:00" });
    await e.manager.dispatch("/stop-all");
    time += 5000;
    await e.run();
    expect(select).toHaveBeenCalledTimes(1);
  });
  it("pauses missed schedules instead of running them on a later day", async () => {
    const e = await env(),
      task = await e.plan();
    await e.start([task.id], { scheduledAt: "2026-12-01T17:00:01+08:00" });
    time += 62000;
    await e.run();
    expect(select).not.toHaveBeenCalled();
    expect((await e.state()).tasks[0].state).toBe("paused");
  });
  it("stops while a read is inflight without sending a later selection", async () => {
    const e = await env(),
      task = await e.plan();
    let release!: () => void;
    available.mockImplementation(async () => {
      await new Promise<void>((r) => {
        release = r;
      });
      return [{ cttId: "101", maxCnt: 30, enrollCnt: 20 }];
    });
    await e.start([task.id]);
    await e.manager.tick();
    await vi.waitFor(() => expect(release).toBeTypeOf("function"));
    await e.manager.dispatch("/stop-all");
    release();
    await e.manager.drain();
    expect(select).not.toHaveBeenCalled();
  });
  it("persists unknown submissions, blocks alternate plans and never retries them on restart", async () => {
    const e = await env(),
      task = await e.plan();
    select.mockRejectedValue(new Error("lost"));
    await e.start([task.id], { mode: "direct" });
    await e.run();
    expect((await e.state()).tasks[0].state).toBe("uncertain");
    const other = await e.plan("102");
    await expect(e.start([other.id], { mode: "direct" })).rejects.toThrow(
      "未确认",
    );
    const restarted = new DesktopRuntime(e.host, catalog());
    time += 60000;
    await restarted.tick();
    await restarted.drain();
    expect(select).toHaveBeenCalledTimes(1);
  });
  it("recovers a previously persisted pending task as uncertain", async () => {
    const e = await env();
    await e.plan();
    stored.tasks[0].state = "pending";
    const restarted = new DesktopRuntime(e.host, catalog());
    expect(
      (await restarted.dispatch<DesktopView>("/state")).tasks[0].state,
    ).toBe("uncertain");
  });
  it("requires real CAPTCHA input and confirms success after entering it", async () => {
    const e = await env(),
      task = await e.plan();
    select.mockResolvedValueOnce({ success: false, msg: "F" });
    await e.start([task.id], { mode: "direct" });
    await e.run();
    expect((await e.state()).tasks[0].state).toBe("captcha");
    await e.run();
    expect(select).toHaveBeenCalledTimes(1);
    await e.manager.dispatch("/captcha-submit", {
      id: task.id,
      code: "entered",
    });
    expect(select).toHaveBeenLastCalledWith("101", "entered");
    expect((await e.state()).tasks[0].state).toBe("done");
  });
  it("refreshes expired sessions through one account login and keeps catalog semester isolated", async () => {
    const e = await env();
    available.mockRejectedValueOnce(
      new CourseSelectError("ACADEMIC_SESSION", "expired"),
    );
    const task = await e.plan();
    await e.start([task.id]);
    await e.run();
    expect(AcademicClient.prototype.login).toHaveBeenCalledTimes(2);
    const state = await e.state();
    expect(state.termId).toBe(89);
    expect(state.accounts[0].timetable?.termId).toBe(88);
  });
  it("supports account rename, password replacement, batch login and account deletion", async () => {
    const e = await env(),
      account = (await e.state()).people[0];
    await e.manager.dispatch("/desktop/account-save", {
      id: account.id,
      name: "重命名",
      username: account.username,
      password: "new-password",
      remember: true,
    });
    await e.manager.dispatch("/desktop/login-many", {
      accountIds: [account.id],
    });
    expect(AcademicClient.prototype.login).toHaveBeenLastCalledWith(
      account.username,
      "new-password",
    );
    expect(JSON.stringify(await e.state())).not.toContain("new-password");
    await e.manager.dispatch("/remove-account", { id: account.id });
    expect((await e.state()).accounts).toHaveLength(0);
  });
  it("supports manual unknown IDs for direct mode and rejects them for pickup", async () => {
    const e = await env(),
      task = await e.plan("999999");
    await expect(e.start([task.id])).rejects.toThrow("只支持直接");
    select.mockResolvedValue({ success: false });
    await e.start([task.id], { mode: "direct" });
    await e.run();
    expect(select).toHaveBeenCalledWith("999999", "");
  });
  it("keeps PushPlus secrets out of state/logs and uses exact HTTPS endpoint only when configured", async () => {
    const e = await env();
    e.fetch.mockResolvedValue(Response.json({ code: 200 }) as never);
    await e.manager.dispatch("/desktop/settings", {
      pushToken: "private-push-token",
      theme: "light",
    });
    expect(JSON.stringify(await e.state())).not.toContain("private-push-token");
    expect(e.fetch).not.toHaveBeenCalled();
    await e.manager.dispatch("/desktop/push-test");
    expect(e.fetch.mock.calls[0][0]).toBe("https://www.pushplus.plus/send");
    expect(JSON.stringify(await e.state())).not.toContain("private-push-token");
  });
  it("deletes selected plans, exports filtered-free logs and persists settings", async () => {
    const e = await env(),
      a = await e.plan("101"),
      b = await e.plan("201");
    await e.manager.dispatch("/desktop/remove-many", { ids: [a.id, b.id] });
    expect((await e.state()).tasks).toHaveLength(0);
    await e.manager.dispatch("/desktop/settings", {
      interval: 0.2,
      pickupInterval: 2,
      theme: "light",
    });
    const restarted = new DesktopRuntime(e.host, catalog());
    expect(
      (await restarted.dispatch<DesktopView>("/state")).settings,
    ).toMatchObject({ interval: 0.2, pickupInterval: 2, theme: "light" });
    expect(await e.manager.exportLogs()).toContain("登录成功");
    await e.manager.dispatch("/desktop/clear-logs");
    expect(await e.manager.exportLogs()).toBe("");
  });
});
