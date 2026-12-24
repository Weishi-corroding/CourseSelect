import { AcademicClient, CourseSelectError, isRequestTimeout } from './client';
import { hasWebProxySession } from './webproxy';
import { selectionResult, selectionMessage } from './parser';
import { rememberApplications, applicationView, withdrawApplication, type ApplicationDropLedger } from './applications';
import type { ApplicationSnapshot } from './types';
import type { SerializedCookieJar } from 'tough-cookie';
import type { AccountView, CourseSelectView, Host, Section, SelectedCourse, SelectionTask, SavedTimetable } from './types';
import { validateSemester } from './timetable';
import { bundledCatalog, catalogMeta } from './snapshot';
import { semesterName } from './semester';
import { readSemesterCatalogs, type SemesterCatalogs } from './semester-catalogs';
import { savedSelection, rememberSelection } from './selected-semesters';
import { matchStudentCourses } from './student-table';
import type { SelectedSemesterView } from './types';

interface Account { id: string; username: string; password?: string; cookies: SerializedCookieJar; selected: SelectedCourse[]; applications?: ApplicationSnapshot; expired?: boolean; timetable?: SavedTimetable; selectedSemesters?: Record<string, SavedTimetable> }
interface State { version: 1; sectionFormat?: number; catalogRevision?: string; catalogInfo?: CourseSelectView['catalogInfo']; semesterCatalogs?: SemesterCatalogs; accounts: Account[]; currentAccount: string; termId: number; courses: CourseSelectView['courses']; sections: CourseSelectView['sections']; tasks: SelectionTask[]; drops: Record<string, 'pending' | 'done'>; applicationDrops?: ApplicationDropLedger }
export class CourseSelectManager {
  private state?: State;
  private clients = new Map<string, AcademicClient>();
  private pendingLogins = new Map<string, AcademicClient>();
  private queue: Promise<unknown> = Promise.resolve();
  private now: () => number;
  constructor(private host: Host) { this.now = host.now ?? Date.now; }
  private async load() {
    if (this.state) return;
    const value = await this.host.storage.read() as State | undefined;
    if (value !== undefined && (value.version !== 1 || !Array.isArray(value.accounts) || !Array.isArray(value.tasks) || !value.sections)) throw new CourseSelectError('ACADEMIC_STORAGE', '教务本地数据无法读取，原数据未覆盖。');
    this.state = value ?? { version: 1, accounts: [], currentAccount: '', termId: 89, courses: [], sections: {}, tasks: [], drops: {} };
    this.state.semesterCatalogs = readSemesterCatalogs(this.state.semesterCatalogs);
    const bundledInfo = { termId: catalogMeta.termId, termName: semesterName(catalogMeta.termId), recordedAt: catalogMeta.recordedAt };
    if (!this.state.semesterCatalogs[String(catalogMeta.termId)] || this.state.catalogRevision !== catalogMeta.revision)
      this.state.semesterCatalogs[String(catalogMeta.termId)] = { ...bundledCatalog(), info: bundledInfo };
    if ((this.state.catalogRevision !== catalogMeta.revision || this.state.sectionFormat !== 2) && this.state.termId === catalogMeta.termId)
      Object.assign(this.state, bundledCatalog(), { catalogInfo: bundledInfo });
    Object.assign(this.state, { sectionFormat: 2, catalogRevision: catalogMeta.revision });
    this.rememberCatalog();
    for (const account of this.state.accounts) {
      if (!hasWebProxySession(account.cookies)) account.expired = true;
      if (account.timetable && !account.selectedSemesters?.[String(account.timetable.termId)]) rememberSelection(account, account.timetable);
    }
  }
  private async save() {
    this.rememberCatalog();
    for (const account of this.state!.accounts) { const client = this.clients.get(account.id); if (client) account.cookies = client.snapshot(); }
    await this.host.storage.write(this.state);
  }
  private async selectionCatalog(account: Account, termId: number, rows: SelectedCourse[]) {
    const existing = this.state!.semesterCatalogs![String(termId)];
    const catalog = existing ? structuredClone(existing) : { courses: await this.read(account, client => client.catalog(termId)), sections: {} as Record<string, Section[]>, info: { termId, termName: semesterName(termId), recordedAt: new Date(this.now()).toISOString() } };
    const normalize = (name: string) => name.normalize('NFKC').replace(/\s+/g, '').toLowerCase();
    for (const course of catalog.courses.filter(course => rows.some(row => !row.cttId && normalize(row.courseName) === normalize(course.name))))
      if (!catalog.sections[course.code]) catalog.sections[course.code] = await this.read(account, client => client.sections(course.code, termId, course.name));
    this.state!.semesterCatalogs![String(termId)] = catalog;
    if (termId === this.state!.termId) this.state!.sections = catalog.sections;
    return catalog;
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
      if (this.pendingLogins.get(account.id)?.challenge()) throw new CourseSelectError('ACADEMIC_MFA_REQUIRED', '请完成企业微信登录验证。');
      if (!account.password) throw error;
      const next = new AcademicClient(this.host.fetch);
      try { await next.login(account.username, account.password); }
      catch (error) { if (error instanceof CourseSelectError && error.code === 'ACADEMIC_MFA_REQUIRED') this.pendingLogins.set(account.id, next); throw error; }
      this.clients.set(account.id, next); account.expired = false; await this.save(); return action(next);
    }
  }
  private view(): CourseSelectView {
    return { accounts: this.state!.accounts.map(a => ({ id: a.id, username: a.username, signedIn: !a.expired, savedPassword: !!a.password, selected: a.selected, applications: applicationView(a, this.state!.applicationDrops), timetable: a.timetable, loginChallenge: this.pendingLogins.get(a.id)?.challenge() })),
      currentAccount: this.state!.currentAccount, termId: this.state!.termId, catalogInfo: this.state!.catalogInfo?.termId === this.state!.termId ? this.state!.catalogInfo : { termId: this.state!.termId, termName: semesterName(this.state!.termId), recordedAt: this.state!.termId === catalogMeta.termId ? catalogMeta.recordedAt : '' }, courses: this.state!.courses, sections: this.state!.sections, tasks: this.state!.tasks, background: false };
  }
  private rememberCatalog() {
    const { termId, courses, sections } = this.state!;
    const info = this.view().catalogInfo!;
    this.state!.semesterCatalogs![String(termId)] = { courses, sections, info: { ...info } };
  }
  private async notify(task: SelectionTask, title: string) {
    await this.host.notify({ id: `academic:${task.id}:${task.state}`, title, body: `${task.section.courseName} · ${task.section.classNo}班\n${task.message}`, route: '/school' }).catch(() => {});
  }
  private async selected(account: Account, provided?: { courses: SelectedCourse[]; termId: number | null; applications?: SelectedCourse[] }) {
    const result = provided ?? await this.read(account, client => client.selected()); account.selected = result.courses; rememberApplications(account, result, this.now(), this.state!.applicationDrops ??= {});
    const previous = result.termId === null ? account.timetable : savedSelection(account, result.termId);
    account.timetable = { termId: result.termId, checkedAt: this.now(), courses: structuredClone(result.courses),
      anchorMonday: previous?.termId === result.termId ? previous?.anchorMonday ?? null : null,
      anchorWeek: previous?.termId === result.termId ? previous?.anchorWeek ?? 1 : 1, source: 'selection' };
    rememberSelection(account, account.timetable);
    for (const [key, status] of Object.entries(this.state!.drops)) if (status === 'pending' && key.startsWith(account.id + ':')
      && !account.selected.some(c => key === `${account.id}:${c.courseCode}:${c.classNo}`)) this.state!.drops[key] = 'done';
    for (const task of this.state!.tasks.filter(t => t.accountId === account.id && t.kind === 'upgrade' && t.current)) {
      task.dropConfirmed = this.state!.drops[`${account.id}:${task.current!.courseCode}:${task.current!.classNo}`] === 'done';
    }
    for (const task of this.state!.tasks.filter(t => t.accountId === account.id && ['uncertain', 'pending'].includes(t.state))) {
      if (account.selected.some(c => c.cttId === task.section.cttId || c.courseCode === task.section.courseCode && c.classNo === task.section.classNo)) { task.state = 'done'; task.message = '已在已选课程中确认。'; } else if (result.applications?.some(c => c.cttId === task.section.cttId || c.courseCode === task.section.courseCode && c.classNo === task.section.classNo)) { task.state = 'done'; task.message = '已在申请列表中确认，等待录取。'; }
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
    task.state = 'pending'; task.message = '提交已开始，等待教务确认。'; task.attempts++; task.updatedAt = this.now();
    let responseReceived = false;
    try {
      const response = await this.client(account).select(task.section.cttId, captcha);
      responseReceived = true;
      const result = selectionResult(response);
      if (result === 'captcha') { task.state = 'captcha'; task.message = '需要图片验证码，请打开选课页输入后确认。'; await this.save(); await this.notify(task, '选课需要验证码'); return; }
      if (result === 'accepted' || result === 'already') {
        const currentSelection = await this.read(account, client => client.selected());
        const selected = await this.selected(account, currentSelection);
        const applied = currentSelection.applications?.some(c => c.cttId === task.section.cttId || c.courseCode === task.section.courseCode && c.classNo === task.section.classNo);
        const confirmed = selected.some(c => c.cttId === task.section.cttId || c.courseCode === task.section.courseCode && c.classNo === task.section.classNo);
        task.state = confirmed || applied ? 'done' : 'uncertain'; task.message = confirmed ? '已选课程回读确认成功。' : applied ? '选课申请已提交，等待录取。' : '教务已接受，但已选及申请列表尚未确认，请手动刷新。';
      } else if (result === 'uncertain') { task.state = 'uncertain'; task.message = '教务返回了无法识别的结果，已停止自动重发；请查询已选课程。'; }
      else { task.state = 'watching'; task.message = selectionMessage(response) || '未能解析教务返回的具体原因。'; task.nextAt = this.now() + task.interval * 1000; }
    } catch (error) {
      if (!responseReceived && isRequestTimeout(error)) {
        task.state = task.once ? 'paused' : 'watching';
        task.message = task.once ? '本次选课请求超时，可再次点击选择课程。' : '选课请求超时，继续监控并按原间隔重试。';
        task.nextAt = this.now() + task.interval * 1000;
      } else { task.state = 'uncertain'; task.message = '请求结果未确认，已停止自动重发；请查询已选课程。'; }
    }
    await this.save(); if (['done', 'uncertain'].includes(task.state)) await this.notify(task, task.state === 'done' ? account.selected.some(c => c.cttId === task.section.cttId) ? '选课成功' : '选课申请已提交' : '选课结果待确认');
  }
  private async route(path: string, body: Record<string, unknown>) {
    if (path === '/__tick') { await this.runDue(); return this.view(); }
    if (path === '/state') return this.view();
    if (path === '/timetables') return { accounts: this.view().accounts };
    if (['/login/code', '/login/verify', '/login/cancel'].includes(path)) {
      const account = this.account(String(body.accountId ?? this.state!.currentAccount));
      if (path === '/login/cancel') { this.pendingLogins.delete(account.id); return this.view(); }
      const client = this.pendingLogins.get(account.id);
      if (!client?.challenge()) { this.pendingLogins.delete(account.id); throw new CourseSelectError('ACADEMIC_VERIFICATION', '登录验证已过期，请重新输入密码登录。'); }
      if (path === '/login/code') await client.sendLoginCode();
      else {
        await client.verifyLoginCode(String(body.code ?? ''));
        this.clients.set(account.id, client); this.pendingLogins.delete(account.id); account.expired = false;
      }
      return this.view();
    }
    if (path === '/login') {
      const username = String(body.username ?? '').trim(), password = String(body.password ?? '');
      if (!username || !password || username.length > 128 || password.length > 512) throw new CourseSelectError('ACADEMIC_INPUT', '请输入有效的统一认证账号和密码。');
      let account = this.state!.accounts.find(a => a.username === username);
      if (account && this.pendingLogins.get(account.id)?.challenge()) { this.state!.currentAccount = account.id; return this.view(); }
      const client = new AcademicClient(this.host.fetch);
      const next: Account = { id: account?.id ?? globalThis.crypto.randomUUID(), username, cookies: client.snapshot(), expired: true, selected: account?.selected ?? [], applications: account?.applications, timetable: account?.timetable, selectedSemesters: account?.selectedSemesters, ...(body.remember === true ? { password } : {}) };
      if (account) this.state!.accounts[this.state!.accounts.indexOf(account)] = next; else this.state!.accounts.push(next);
      this.state!.currentAccount = next.id; this.clients.delete(next.id);
      try { await client.login(username, password); next.expired = false; this.clients.set(next.id, client); }
      catch (error) { if (error instanceof CourseSelectError && error.code === 'ACADEMIC_MFA_REQUIRED') this.pendingLogins.set(next.id, client); else throw error; }
      await this.save(); return this.view();
    }
    if (path === '/account') { this.account(String(body.id)); this.state!.currentAccount = String(body.id); return this.view(); }
    if (path === '/remove-account') {
      const id = String(body.id); this.account(id); this.state!.accounts = this.state!.accounts.filter(a => a.id !== id); this.clients.delete(id); this.pendingLogins.delete(id);
      this.state!.tasks = this.state!.tasks.filter(t => t.accountId !== id); this.state!.currentAccount = this.state!.accounts[0]?.id ?? ''; return this.view();
    }
    if (path === '/stop-all') { for (const task of this.state!.tasks) if (task.state === 'watching') { task.state = 'paused'; task.message = '后台监控已停止。'; } return this.view(); }
    if (path === '/timetable/semester') {
      const target = this.account(String(body.accountId ?? this.state!.currentAccount));
      if (!target.timetable?.termId) throw new CourseSelectError('ACADEMIC_TIMETABLE', '请先刷新该账号的已选课程，保存本学期课表。');
      if (body.termId !== undefined && Number(body.termId) !== target.timetable.termId) throw new CourseSelectError('ACADEMIC_INPUT', '请先切换到当前课表学期。');
      const semester = validateSemester(String(body.anchorMonday ?? ''), Number(body.anchorWeek));
      Object.assign(target.timetable, semester); return this.view();
    }
    if (path === '/catalog') {
      const term = Number(body.termId ?? this.state!.termId);
      if (!Number.isInteger(term) || term < 1 || term > 10000) throw new CourseSelectError('ACADEMIC_INPUT', '学期无效。');
      const useCache = body.termId !== undefined && body.reload !== true;
      if (term === this.state!.termId && useCache) return this.view();
      const cached = useCache ? this.state!.semesterCatalogs![String(term)] : undefined;
      if (cached || term === catalogMeta.termId) {
        this.rememberCatalog();
        Object.assign(this.state!, cached ? { courses: structuredClone(cached.courses), sections: structuredClone(cached.sections), catalogInfo: { ...cached.info } } : { ...bundledCatalog(), catalogInfo: { termId: term, termName: semesterName(term), recordedAt: catalogMeta.recordedAt } }, { termId: term, catalogRevision: catalogMeta.revision });
        return this.view();
      }
    }
    const account = this.account();
    if (path === '/applications' || path === '/applications/withdraw') {
      const target = body.accountId === undefined ? account : this.account(String(body.accountId));
      const refresh = async () => {
        const result = await this.read(target, client => client.selected());
        if (result.applications === undefined) throw new CourseSelectError('ACADEMIC_FORMAT', '教务响应未提供已申请课程，原缓存已保留。');
        await this.selected(target, result);
      };
      if (path === '/applications') await refresh();
      else await withdrawApplication(target, body, this.state!.applicationDrops ??= {}, {
        refresh, save: () => this.save(), submit: (code, classNo) => this.client(target).withdrawApplication(code, classNo),
      });
      return this.view();
    }
    if (path === '/selected') { await this.selected(body.accountId ? this.account(String(body.accountId)) : account); return this.view(); }
    if (path === '/selected/semester') {
      const target = body.accountId ? this.account(String(body.accountId)) : account, termId = Number(body.termId);
      if (!Number.isInteger(termId) || termId < 1 || termId > 10000) throw new CourseSelectError('ACADEMIC_INPUT', '请选择有效学期。');
      const cached = savedSelection(target, termId);
      if (cached && body.reload !== true) {
        const match = matchStudentCourses(cached.courses, this.state!.semesterCatalogs![String(termId)]), timetable = { ...cached, courses: match.courses };
        rememberSelection(target, timetable);
        return { accountId: target.id, termId, timetable, cached: true, readOnly: true, catalogMatch: { matched: match.matched, ambiguous: match.ambiguous, unmatched: match.unmatched } } satisfies SelectedSemesterView;
      }
      if (body.reload === true) {
        const current = await this.read(target, client => client.selected());
        rememberApplications(target, current, this.now(), this.state!.applicationDrops ??= {});
        if (current.termId === termId) {
          await this.selected(target, current);
          return { accountId: target.id, termId, timetable: target.timetable!, cached: false, readOnly: false } satisfies SelectedSemesterView;
        }
      }
      const courses = await this.read(target, async client => client.selectedSemester(await client.studentNumber(), termId));
      let catalog = this.state!.semesterCatalogs![String(termId)], warning: string | undefined;
      try { if (courses.length) catalog = await this.selectionCatalog(target, termId, courses); }
      catch { warning = '该学期课程库暂时无法补全，已保留课表记录。'; }
      const match = matchStudentCourses(courses, catalog);
      const snapshot: SavedTimetable = { termId, checkedAt: this.now(), courses: match.courses, anchorMonday: cached?.anchorMonday ?? null, anchorWeek: cached?.anchorWeek ?? 1, source: 'student-table' };
      rememberSelection(target, snapshot);
      return { accountId: target.id, termId, timetable: snapshot, cached: false, readOnly: true, catalogMatch: { matched: match.matched, ambiguous: match.ambiguous, unmatched: match.unmatched, warning } } satisfies SelectedSemesterView;
    }
    if (path === '/catalog') {
      const term = Number(body.termId ?? this.state!.termId); if (!Number.isSafeInteger(term) || term < 1 || term > 10000) throw new CourseSelectError('ACADEMIC_INPUT', '学期编号无效。');
      const courses = await this.read(account, client => client.catalog(term));
      this.rememberCatalog();
      if (term !== this.state!.termId) this.state!.sections = {};
      this.state!.termId = term; this.state!.courses = courses; this.state!.catalogInfo = { termId: term, termName: semesterName(term), recordedAt: new Date(this.now()).toISOString() }; return this.view();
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
      if (body.termId !== undefined && Number(body.termId) !== account.timetable?.termId) throw new CourseSelectError('ACADEMIC_INPUT', '选课学期已变化，请刷新已选课程后再操作。');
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
      const enrolled = account.selected, current = enrolled.find(c => c.cttId === body.currentCttId);
      if (body.termId !== undefined && Number(body.termId) !== account.timetable?.termId) throw new CourseSelectError('ACADEMIC_INPUT', '选课学期已变化，请刷新已选课程后再操作。');
      if (!current || current.cttId === section.cttId) throw new CourseSelectError('ACADEMIC_INPUT', '请选择有效的当前课程与不同目标班级。');
      if (enrolled.some(c => c.cttId === section.cttId || c.courseCode === section.courseCode && c.classNo === section.classNo)) throw new CourseSelectError('ACADEMIC_INPUT', '目标班级已经选中，未退掉当前课程。');
      const seats = await this.read(account, client => client.available(section.courseCode));
      if (!seats.some(c => String(c.cttId) === section.cttId && Number(c.maxCnt) > Number(c.enrollCnt))) throw new CourseSelectError('ACADEMIC_FULL', '目标班级当前没有空位，未退掉旧课。');
      // Send the drop and replacement before persisting their results.
      const task: SelectionTask = { id: globalThis.crypto.randomUUID(), accountId: account.id, section, kind: 'upgrade', current,
        state: 'paused', interval: 10, nextAt: this.now(), message: '准备确认退课与换课。', attempts: 0, updatedAt: this.now() };
      this.state!.tasks.push(task);
      const key = `${account.id}:${current.courseCode}:${current.classNo}`;
      if (this.state!.drops[key] === 'pending') throw new CourseSelectError('ACADEMIC_UNCERTAIN', '已有退课结果待确认，请先在教务系统核对。');
      this.state!.drops[key] = 'pending';
      try {
        const result = selectionResult(await this.client(account).drop(current.courseCode, current.classNo));
        if (result === 'rejected' || result === 'captcha') {
          delete this.state!.drops[key]; task.state = 'failed';
          throw new CourseSelectError('ACADEMIC_REJECTED', '教务拒绝退课，未继续选课。');
        }
        if (result !== 'accepted') throw new CourseSelectError('ACADEMIC_UNCERTAIN', '退课结果未知，已停止后续选课，请回查已选。');
        this.state!.drops[key] = 'done'; task.dropConfirmed = true;
        account.selected = account.selected.filter(c => c.courseCode !== current.courseCode || c.classNo !== current.classNo);
      } catch (error) {
        if (task.state !== 'failed') task.state = 'uncertain';
        task.message = error instanceof Error ? error.message : '退课结果未知，已停止后续选课。';
        await this.save(); throw error;
      }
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
        if (['ACADEMIC_SESSION', 'ACADEMIC_LOGIN', 'ACADEMIC_VERIFICATION', 'ACADEMIC_MFA_REQUIRED'].includes(error.code)) { task.state = 'paused'; await this.save(); await this.notify(task, '选课监控需要登录'); }
        else { task.nextAt = this.now() + Math.max(30000, task.interval * 1000); await this.save(); }
      }
    }
  }
}
