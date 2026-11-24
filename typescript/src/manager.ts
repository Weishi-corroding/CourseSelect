import { AcademicClient, CourseSelectError } from './client';
import { selectionResult } from './parser';
import type { SerializedCookieJar } from 'tough-cookie';
import type { AccountView, CourseSelectView, Host, Section, SelectedCourse, SelectionTask, SavedTimetable } from './types';
import { validateSemester } from './timetable';

interface Account { id: string; username: string; password?: string; cookies: SerializedCookieJar; selected: SelectedCourse[]; expired?: boolean; timetable?: SavedTimetable }
interface State { version: 1; accounts: Account[]; currentAccount: string; termId: number; courses: CourseSelectView['courses']; sections: CourseSelectView['sections']; tasks: SelectionTask[]; drops: Record<string, 'pending' | 'done'> }
export class CourseSelectManager {
  private state?: State;
  private clients = new Map<string, AcademicClient>();
  private queue: Promise<unknown> = Promise.resolve();
  private now: () => number;
  constructor(private host: Host) { this.now = host.now ?? Date.now; }
  private async load() {
    if (this.state) return;
    const value = await this.host.storage.read() as State | undefined;
    if (value !== undefined && (value.version !== 1 || !Array.isArray(value.accounts) || !Array.isArray(value.tasks) || !value.sections)) throw new CourseSelectError('ACADEMIC_STORAGE', '教务本地数据无法读取，原数据未覆盖。');
    this.state = value ?? { version: 1, accounts: [], currentAccount: '', termId: 88, courses: [], sections: {}, tasks: [], drops: {} };
  }
  private async save() {
    for (const account of this.state!.accounts) { const client = this.clients.get(account.id); if (client) account.cookies = client.snapshot(); }
    await this.host.storage.write(this.state);
  }
  private account(id = this.state!.currentAccount) {
    const account = this.state!.accounts.find(a => a.id === id);
    if (!account) throw new CourseSelectError('ACADEMIC_ACCOUNT', '请先添加并登录教务账号。'); return account;
  }
  private client(account: Account) { if (!this.clients.has(account.id)) this.clients.set(account.id, new AcademicClient(this.host.fetch, account.cookies)); return this.clients.get(account.id)!; }
  private async read<T>(account: Account, action: (client: AcademicClient) => Promise<T>): Promise<T> {
    try { const result = await action(this.client(account)); account.expired = false; return result; }
    catch (error) {
      if (!(error instanceof CourseSelectError && error.code === 'ACADEMIC_SESSION')) throw error;
      account.expired = true; await this.save();
      if (!account.password) throw error;
      const next = new AcademicClient(this.host.fetch); await next.login(account.username, account.password);
      this.clients.set(account.id, next); account.expired = false; await this.save(); return action(next);
    }
  }
  private view(): CourseSelectView {
    return { accounts: this.state!.accounts.map(a => ({ id: a.id, username: a.username, signedIn: !a.expired, savedPassword: !!a.password, selected: a.selected, timetable: a.timetable })),
      currentAccount: this.state!.currentAccount, termId: this.state!.termId, courses: this.state!.courses, sections: this.state!.sections, tasks: this.state!.tasks, background: false };
  }
  private async notify(task: SelectionTask, title: string) {
    await this.host.notify({ id: `academic:${task.id}:${task.state}`, title, body: `${task.section.courseName} · ${task.section.classNo}班\n${task.message}`, route: '/school' }).catch(() => {});
  }
  private async selected(account: Account) {
    const result = await this.read(account, client => client.selected()); account.selected = result.courses;
    const previous = account.timetable;
    account.timetable = { termId: result.termId, checkedAt: this.now(), courses: structuredClone(result.courses),
      anchorMonday: previous?.termId === result.termId ? previous?.anchorMonday ?? null : null,
      anchorWeek: previous?.termId === result.termId ? previous?.anchorWeek ?? 1 : 1 };
    if (result.termId) this.state!.termId = result.termId;
    for (const [key, status] of Object.entries(this.state!.drops)) if (status === 'pending' && key.startsWith(account.id + ':')
      && !account.selected.some(c => key === `${account.id}:${c.courseCode}:${c.classNo}`)) this.state!.drops[key] = 'done';
    for (const task of this.state!.tasks.filter(t => t.accountId === account.id && t.kind === 'upgrade' && t.current)) {
      task.dropConfirmed = this.state!.drops[`${account.id}:${task.current!.courseCode}:${task.current!.classNo}`] === 'done';
    }
    for (const task of this.state!.tasks.filter(t => t.accountId === account.id && ['uncertain', 'pending'].includes(t.state))) {
      if (account.selected.some(c => c.cttId === task.section.cttId || c.courseCode === task.section.courseCode && c.classNo === task.section.classNo)) { task.state = 'done'; task.message = '已在已选课程中确认。'; }
    }
    await this.save(); return result.courses;
  }
  dispatch<T>(path: string, body: Record<string, unknown> = {}): Promise<T> {
    const readonly = path === '/state' || path === '/timetables';
    const operation = this.queue.catch(() => {}).then(async () => { await this.load(); try { const value = await this.route(path, body); if (!readonly) await this.save(); return (readonly ? structuredClone(value) : value) as T; }
      catch (error) { if (!readonly) await this.save(); throw error; } });
    this.queue = operation.catch(() => {}); return operation;
  }
  private section(cttId: string) {
    const section = Object.values(this.state!.sections).flat().find(s => s.cttId === cttId);
    if (!section) throw new CourseSelectError('ACADEMIC_SECTION', '请先查询并选择有效的开课班级。'); return section;
  }
  private async submit(task: SelectionTask, captcha = '') {
    const account = this.account(task.accountId);
    if (['pending', 'uncertain'].includes(task.state)) throw new CourseSelectError('ACADEMIC_UNCERTAIN', '已有提交结果待确认，先刷新已选课程，不重复发送。');
    if (account.expired) throw new CourseSelectError('ACADEMIC_SESSION', '请先重新登录教务账号。');
    task.state = 'pending'; task.message = '提交已开始，等待教务确认。'; task.attempts++; task.updatedAt = this.now(); await this.save();
    try {
      const result = selectionResult(await this.client(account).select(task.section.cttId, captcha));
      if (result === 'captcha') { task.state = 'captcha'; task.message = '需要图片验证码，请打开选课页输入后确认。'; await this.save(); await this.notify(task, '选课需要验证码'); return; }
      if (result === 'accepted' || result === 'already') {
        const selected = await this.selected(account);
        const confirmed = selected.some(c => c.cttId === task.section.cttId || c.courseCode === task.section.courseCode && c.classNo === task.section.classNo);
        task.state = confirmed ? 'done' : 'uncertain'; task.message = confirmed ? '已选课程回读确认成功。' : '教务已接受，但已选列表尚未确认，请手动刷新。';
      } else if (result === 'uncertain') { task.state = 'uncertain'; task.message = '教务返回了无法识别的结果，已停止自动重发；请查询已选课程。'; }
      else { task.state = 'watching'; task.message = '本次选课未获接受，等待下一次余量检查。'; task.nextAt = this.now() + task.interval * 1000; }
    } catch (error) { task.state = 'uncertain'; task.message = '请求结果未确认，已停止自动重发；请查询已选课程。'; }
    await this.save(); if (['done', 'uncertain'].includes(task.state)) await this.notify(task, task.state === 'done' ? '选课成功' : '选课结果待确认');
  }
  private async route(path: string, body: Record<string, unknown>) {
    if (path === '/__tick') { await this.runDue(); return this.view(); }
    if (path === '/state') return this.view();
    if (path === '/timetables') return { accounts: this.view().accounts };
    if (path === '/login') {
      const username = String(body.username ?? '').trim(), password = String(body.password ?? '');
      if (!username || !password || username.length > 128 || password.length > 512) throw new CourseSelectError('ACADEMIC_INPUT', '请输入有效的统一认证账号和密码。');
      const client = new AcademicClient(this.host.fetch); await client.login(username, password);
      let account = this.state!.accounts.find(a => a.username === username);
      const next: Account = { id: account?.id ?? globalThis.crypto.randomUUID(), username, cookies: client.snapshot(), selected: account?.selected ?? [], timetable: account?.timetable, ...(body.remember === true ? { password } : {}) };
      if (account) this.state!.accounts[this.state!.accounts.indexOf(account)] = next; else this.state!.accounts.push(next);
      this.state!.currentAccount = next.id; this.clients.set(next.id, client); await this.save(); return this.view();
    }
    if (path === '/account') { this.account(String(body.id)); this.state!.currentAccount = String(body.id); return this.view(); }
    if (path === '/remove-account') {
      const id = String(body.id); this.account(id); this.state!.accounts = this.state!.accounts.filter(a => a.id !== id); this.clients.delete(id);
      this.state!.tasks = this.state!.tasks.filter(t => t.accountId !== id); this.state!.currentAccount = this.state!.accounts[0]?.id ?? ''; return this.view();
    }
    if (path === '/stop-all') { for (const task of this.state!.tasks) if (task.state === 'watching') { task.state = 'paused'; task.message = '手机后台监控已停止。'; } return this.view(); }
    if (path === '/timetable/semester') {
      const target = this.account(String(body.accountId ?? this.state!.currentAccount));
      if (!target.timetable?.termId) throw new CourseSelectError('ACADEMIC_TIMETABLE', '请先刷新该账号的已选课程，保存本学期课表。');
      const semester = validateSemester(String(body.anchorMonday ?? ''), Number(body.anchorWeek));
      Object.assign(target.timetable, semester); return this.view();
    }
    const account = this.account();
    if (path === '/selected') { await this.selected(body.accountId ? this.account(String(body.accountId)) : account); return this.view(); }
    if (path === '/catalog') {
      const term = Number(body.termId ?? this.state!.termId); if (!Number.isSafeInteger(term) || term < 1 || term > 10000) throw new CourseSelectError('ACADEMIC_INPUT', '学期编号无效。');
      const courses = await this.read(account, client => client.catalog(term));
      if (term !== this.state!.termId) this.state!.sections = {};
      this.state!.termId = term; this.state!.courses = courses; return this.view();
    }
    if (path === '/sections') {
      const code = String(body.courseCode), course = this.state!.courses.find(c => c.code === code);
      if (!course) throw new CourseSelectError('ACADEMIC_INPUT', '请从学期开课列表选择课程。');
      this.state!.sections[code] = await this.read(account, client => client.sections(code, this.state!.termId, course.name)); return this.view();
    }
    if (path === '/plan') {
      const section = this.section(String(body.cttId));
      if (this.state!.tasks.some(t => t.accountId === account.id && t.section.cttId === section.cttId && !['done', 'failed'].includes(t.state))) return this.view();
      this.state!.tasks.push({ id: globalThis.crypto.randomUUID(), accountId: account.id, section, kind: 'select', state: 'paused', interval: 10, nextAt: this.now(), message: '已加入待选计划，尚未启动。', attempts: 0, updatedAt: this.now() }); return this.view();
    }
    if (path === '/start' || path === '/pause' || path === '/captcha-submit' || path === '/remove-task') {
      const task = this.state!.tasks.find(t => t.id === body.id && t.accountId === account.id);
      if (!task) throw new CourseSelectError('ACADEMIC_INPUT', '任务不存在。');
      if (path === '/remove-task') { if (['pending', 'uncertain'].includes(task.state)) throw new CourseSelectError('ACADEMIC_UNCERTAIN', '待确认的任务保留用于防重，请先刷新已选课程。'); this.state!.tasks = this.state!.tasks.filter(t => t !== task); }
      if (path === '/pause' && task.state === 'watching') { task.state = 'paused'; task.message = '已停止监控。'; }
      if (path === '/start') {
        if (task.kind === 'upgrade' && !task.dropConfirmed) throw new CourseSelectError('ACADEMIC_UNCERTAIN', '旧课退课尚未确认，请先刷新已选课程，不能直接继续换课。');
        if (body.confirm !== true || ['pending', 'uncertain', 'done'].includes(task.state)) throw new CourseSelectError('ACADEMIC_INPUT', '请核对目标班级并确认启动。');
        const interval = Number(body.interval ?? 10); if (!Number.isFinite(interval) || interval < 5 || interval > 300) throw new CourseSelectError('ACADEMIC_INPUT', '检查间隔请设置为 5–300 秒。');
        task.interval = interval; task.state = 'watching'; task.message = '等待查询余量；发现空位后尝试选课。'; task.nextAt = this.now();
      }
      if (path === '/captcha-submit') {
        if (task.state !== 'captcha' || typeof body.code !== 'string' || !/^[a-zA-Z0-9]{1,16}$/.test(body.code)) throw new CourseSelectError('ACADEMIC_INPUT', '请输入当前验证码。');
        await this.submit(task, body.code);
      }
      return this.view();
    }
    if (path === '/captcha') {
      const bytes = new Uint8Array(await this.read(account, client => client.captcha())); let raw = ''; for (const byte of bytes) raw += String.fromCharCode(byte);
      return { image: 'data:image/png;base64,' + btoa(raw) };
    }
    if (path === '/drop') {
      if (body.confirm !== true) throw new CourseSelectError('ACADEMIC_INPUT', '请明确确认退课。');
      const courses = await this.selected(account), selected = courses.find(c => c.courseCode === body.courseCode && c.classNo === String(body.classNo));
      if (!selected) throw new CourseSelectError('ACADEMIC_INPUT', '已选列表中没有该课程班级。');
      const key = `${account.id}:${selected.courseCode}:${selected.classNo}`;
      if (this.state!.drops[key] === 'pending') throw new CourseSelectError('ACADEMIC_UNCERTAIN', '已有退课结果待确认，请先在教务系统核对。');
      this.state!.drops[key] = 'pending'; await this.save();
      try {
        const result = selectionResult(await this.client(account).drop(selected.courseCode, selected.classNo));
        if (result === 'uncertain') throw new CourseSelectError('ACADEMIC_UNCERTAIN', '退课返回格式无法识别，已保留待确认记录；请先核对已选课程。');
        if (result !== 'accepted') { delete this.state!.drops[key]; throw new CourseSelectError('ACADEMIC_REJECTED', '教务系统没有确认退课成功。'); }
        await this.selected(account);
        if ((this.state!.drops[key] as 'pending' | 'done') !== 'done') throw new CourseSelectError('ACADEMIC_UNCERTAIN', '退课已接受，列表尚未回读确认。');
      } catch (error) { await this.save(); throw error; }
      return this.view();
    }
    if (path === '/upgrade') {
      if (body.confirm !== true) throw new CourseSelectError('ACADEMIC_INPUT', '请确认先退旧课、再选目标班级。');
      const section = this.section(String(body.cttId));
      const enrolled = await this.selected(account), current = enrolled.find(c => c.cttId === body.currentCttId);
      if (!current || current.cttId === section.cttId) throw new CourseSelectError('ACADEMIC_INPUT', '请选择有效的当前课程与不同目标班级。');
      if (enrolled.some(c => c.cttId === section.cttId || c.courseCode === section.courseCode && c.classNo === section.classNo)) throw new CourseSelectError('ACADEMIC_INPUT', '目标班级已经选中，未退掉当前课程。');
      const seats = await this.read(account, client => client.available(section.courseCode));
      if (!seats.some(c => String(c.cttId) === section.cttId && Number(c.maxCnt) > Number(c.enrollCnt))) throw new CourseSelectError('ACADEMIC_FULL', '目标班级当前没有空位，未退掉旧课。');
      // Use the same durable drop and selection paths; never call either twice after an unknown result.
      const task: SelectionTask = { id: globalThis.crypto.randomUUID(), accountId: account.id, section, kind: 'upgrade', current,
        state: 'paused', interval: 10, nextAt: this.now(), message: '准备确认退课与换课。', attempts: 0, updatedAt: this.now() };
      this.state!.tasks.push(task); await this.save();
      await this.route('/drop', { courseCode: current.courseCode, classNo: current.classNo, confirm: true });
      await this.submit(task);
      if (task.state !== 'done') { task.message = '旧课已退，目标班级尚未确认选中。请立即核对已选课程。'; if (task.state === 'watching') task.state = 'failed'; await this.notify(task, '换课需要确认'); }
      return this.view();
    }
    throw new CourseSelectError('ACADEMIC_ROUTE', '不支持的教务操作。');
  }
  async tick() {
    await this.dispatch('/__tick');
  }
  async timing() {
    await this.load(); const watching = this.state!.tasks.filter(t => t.state === 'watching');
    return { active: watching.length > 0, interval: watching.length ? Math.max(5000, Math.min(30000, ...watching.map(t => t.interval * 1000))) : 30000 };
  }
  private async runDue() {
    for (const task of this.state!.tasks.filter(t => t.state === 'watching' && t.nextAt <= this.now())) {
      task.nextAt = this.now() + task.interval * 1000;
      const account = this.account(task.accountId);
      try {
        const available = await this.read(account, client => client.available(task.section.courseCode));
        if (available.some(c => String(c.cttId) === task.section.cttId && Number(c.maxCnt) > Number(c.enrollCnt))) await this.submit(task);
        else { task.message = '班级暂未出现空位，继续监控。'; await this.save(); }
      } catch (e) {
        const error = e as CourseSelectError;
        task.message = error.message;
        if (['ACADEMIC_SESSION', 'ACADEMIC_LOGIN', 'ACADEMIC_VERIFICATION'].includes(error.code)) { task.state = 'paused'; await this.save(); await this.notify(task, '选课监控需要登录'); }
        else { task.nextAt = this.now() + Math.max(30000, task.interval * 1000); await this.save(); }
      }
    }
  }
}
