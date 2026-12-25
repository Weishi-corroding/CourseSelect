import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import type { CourseSelectView, Section, SelectionTask, SelectedSemesterView, ConnectionMode } from './types';
import { catalogPage, filterClassSections } from './catalog';
import { catalogMeta } from './snapshot';
import { semesterName } from './semester';
import SemesterPicker from './SemesterPicker';
import SelectedTimetable from './SelectedTimetable';
import WebProxyVerification from './WebProxyVerification';
import AppliedCourses from './AppliedCourses';
import ExamList from './ExamList';
import SmartScheduler from './SmartScheduler';
import { downloadCatalog } from './catalog-export';
import './style.css';
const empty: CourseSelectView = { accounts: [], currentAccount: '', termId: 89, courses: [], sections: {}, tasks: [], background: false };
type SelectionFeedback = { text: string; error: boolean };
const tabs = { selected: '已选课程', catalog: '课程查询', exams: '考试列表', scheduler: '智能排课', tasks: '待选与监控' } as const;
export interface CourseSelectPanelProps { currentAccountId?: string; request<T>(path: string, body?: Record<string, unknown>): Promise<T>; onError(error: unknown): void; onClearError?(): void; onCatalogChange?(): void; platform?: 'android' | 'desktop'; catalogInfo?: { termId: number; termName: string; recordedAt: string } }
export default function CourseSelectPanel({ currentAccountId, request, onError, onClearError, onCatalogChange, platform = 'android', catalogInfo }: CourseSelectPanelProps) {
  const [state, setState] = useState(empty), [tab, setTab] = useState<keyof typeof tabs>('catalog');
  const [username, setUsername] = useState(''), [password, setPassword] = useState(''), [remember, setRemember] = useState(false);
  const [connectionMode, setConnectionMode] = useState<ConnectionMode>('webproxy');
  const [busy, setBusy] = useState(false), [notice, setNotice] = useState(''), [adding, setAdding] = useState(false);
  const [selectionFeedback, setSelectionFeedback] = useState<Record<string, SelectionFeedback>>({});
  const [query, setQuery] = useState(''), [teacher, setTeacher] = useState(''), [campus, setCampus] = useState(''), [available, setAvailable] = useState(false);
  const [opened, setOpened] = useState<Set<string>>(new Set()), [captcha, setCaptcha] = useState<{ id: string; image: string; code: string; feedbackKey?: string } | null>(null);
  const pending = useRef(false), revision = useRef(0);
  const feedbackTimers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const info = state.catalogInfo ?? (catalogInfo?.termId === state.termId ? catalogInfo : state.termId === catalogMeta.termId ? catalogMeta : undefined);
  const [page, setPage] = useState(1), [pageSize, setPageSize] = useState(20), [sort, setSort] = useState('code');
  const [day, setDay] = useState(0), [period, setPeriod] = useState(0);
  const [oldCourse, setOldCourse] = useState('');
  const [oldCourseTerm, setOldCourseTerm] = useState<number>();
  const account = state.accounts.find(a => a.id === state.currentAccount);
  useEffect(() => {
    for (const timer of feedbackTimers.current.values()) clearTimeout(timer);
    feedbackTimers.current.clear();
    setSelectionFeedback({});
  }, [account?.id, state.termId]);
  useEffect(() => () => {
    for (const timer of feedbackTimers.current.values()) clearTimeout(timer);
    feedbackTimers.current.clear();
  }, []);
  const [selectedTerm, setSelectedTerm] = useState<number>(), [selectedView, setSelectedView] = useState<SelectedSemesterView>();
  const [selectedMode, setSelectedMode] = useState<'list' | 'timetable'>(() => { try { return localStorage.getItem('course-select:selected-mode') === 'timetable' ? 'timetable' : 'list'; } catch { return 'list'; } });
  function changeSelectedMode(mode: 'list' | 'timetable') { setSelectedMode(mode); try { localStorage.setItem('course-select:selected-mode', mode); } catch {} }
  const selectedTermId = selectedTerm ?? account?.timetable?.termId ?? state.termId;
  const selection = selectedView?.accountId === account?.id && selectedView?.termId === selectedTermId ? selectedView : undefined;
  const selectedTimetable = selection?.timetable ?? (account?.timetable?.termId === selectedTermId ? account.timetable : undefined);
  const selectedCourses = selectedTimetable?.courses ?? [];
  const canEditSelection = !!selection && !selection.readOnly && !selection.cached;
  const knownCurrentTerm = account?.applications && account.applications.checkedAt >= (account.timetable?.source === 'selection' ? account.timetable.checkedAt : 0) ? account.applications.termId : account?.timetable?.source === 'selection' ? account.timetable.termId : undefined;
  const canDropSelection = !!account?.signedIn && (canEditSelection || knownCurrentTerm === selectedTermId);
  useEffect(() => { setSelectedTerm(undefined); setSelectedView(undefined); setOldCourse(''); setOldCourseTerm(undefined); setCaptcha(null); if (!account) setTab('catalog'); }, [account?.id]);
  const [semesterMonday, setSemesterMonday] = useState(''), [semesterWeek, setSemesterWeek] = useState(1);
  useEffect(() => { setSemesterMonday(account?.timetable?.anchorMonday ?? ''); setSemesterWeek(account?.timetable?.anchorWeek ?? 1); }, [account?.id, account?.timetable?.anchorMonday, account?.timetable?.anchorWeek]);
  const refresh = useCallback(async () => { if (pending.current) return; const started = revision.current; const next = await request<CourseSelectView>('/state'); if (started === revision.current && !pending.current) setState(next); }, [request]);
  useEffect(() => { setOpened(new Set()); setPage(1); }, [state.termId]);
  useEffect(() => { setPage(1); }, [query, pageSize, sort, teacher, campus, available, day, period]);
  useEffect(() => { let active = true; const update = () => { if (active) void refresh().catch(onError); }; update(); const timer = setInterval(update, 10000); return () => { active = false; clearInterval(timer); }; }, [refresh, onError, currentAccountId]);
  function showSelectionFeedback(key: string, text: string, error: boolean, dismiss = true) {
    clearTimeout(feedbackTimers.current.get(key));
    feedbackTimers.current.delete(key);
    setSelectionFeedback(previous => ({ ...previous, [key]: { text, error } }));
    if (!dismiss) return;
    const timer = setTimeout(() => {
      if (feedbackTimers.current.get(key) !== timer) return;
      feedbackTimers.current.delete(key);
      setSelectionFeedback(previous => { const next = { ...previous }; delete next[key]; return next; });
    }, 5000);
    feedbackTimers.current.set(key, timer);
  }
  function reportSelection(key: string, task: SelectionTask) {
    showSelectionFeedback(key, task.message, ['paused', 'failed', 'uncertain'].includes(task.state));
  }
  async function action(path: string, body: Record<string, unknown> = {}, message = '', feedbackKey?: string) {
    if (pending.current) return; pending.current = true; revision.current++; setBusy(true); setNotice(''); onClearError?.();
    if (feedbackKey) showSelectionFeedback(feedbackKey, '正在提交…', false, false);
    try { const value = await request<CourseSelectView>(path, body); setState(value);
      if (!feedbackKey) setNotice(message);
      if (path === '/catalog') onCatalogChange?.();
      if (['/drop','/selected','/timetable/semester','/applications/withdraw'].includes(path)) {
        const target = value.accounts.find(a => a.id === value.currentAccount), timetable = target?.timetable;
        if (target && timetable?.termId === selectedTermId) setSelectedView({ accountId: target.id, termId: selectedTermId, timetable, cached: false, readOnly: false });
      }
      return value;
    }
    catch (error) {
      if (feedbackKey) showSelectionFeedback(feedbackKey, error instanceof Error ? error.message : '请求失败，请稍后重试。', true);
      else onError(error);
    }
    finally { pending.current = false; setBusy(false); }
  }
  function exportCatalog() {
    onClearError?.();
    try { downloadCatalog(state, info); setNotice('已下载当前学期完整课程缓存（不受筛选和分页影响）；未缓存的班级不会重新抓取。'); }
    catch (error) { onError(error); }
  }
  async function loadSelected(termId: number, reload = false) {
    if (!account || pending.current) return;
    pending.current = true; revision.current++; setBusy(true); setNotice(''); onClearError?.();
    try {
      const value = await request<SelectedSemesterView>('/selected/semester', { accountId: account.id, termId, reload });
      const next = await request<CourseSelectView>('/state');
      setState(next); setSelectedTerm(termId); setSelectedView(value);
      if (!next.accounts.find(a => a.id === account.id)?.applications) setState(await request<CourseSelectView>('/applications', { accountId: account.id }));
    } catch (error) { onError(error); }
    finally { pending.current = false; setBusy(false); }
  }
  async function login(event: FormEvent) {
    event.preventDefault(); const value = password; setPassword('');
    const effectiveMode = state.features?.directLogin === false ? 'webproxy' : connectionMode;
    await action('/login', { username, password: value, remember: platform === 'desktop' || remember, ...(platform === 'desktop' ? { connectionMode: effectiveMode } : {}) }, '密码已提交；如学校要求二次验证，请继续完成验证。'); setAdding(false);
  }
  const catalog = useMemo(() => catalogPage(state.courses, query, page, pageSize, sort, state.sections, { teacher, campus, available, day, period }), [state.courses, state.sections, query, page, pageSize, sort, teacher, campus, available, day, period]);
  const sections = (code: string) => filterClassSections(state.sections[code] ?? [], { teacher, campus, available, day, period });
  const tasks = state.tasks.filter(task => task.accountId === state.currentAccount);
  const plannedTasks = tasks.filter(task => !task.once);
  async function openCourse(code: string) {
    const wasOpen = opened.has(code);
    setOpened(previous => { const next = new Set(previous); if (wasOpen) next.delete(code); else next.add(code); return next; });
  }
  async function begin(task: SelectionTask) {
    if (!window.confirm(`开始监控 ${task.section.courseName} ${task.section.classNo}班？\n出现空位后会自动尝试选课；验证码和不确定结果会暂停处理。`)) return;
    await action('/start', { id: task.id, confirm: true, interval: task.interval }, '已启动选课监控。');
  }
  async function selectCourse(section: Section) {
    if (!account) return;
    const key = `${account.id}:${state.termId}:${section.cttId}`;
    const next = await action('/select', { accountId: account.id, termId: state.termId, cttId: section.cttId, confirm: true }, '', key);
    const task = next?.tasks.filter(t => t.once && t.accountId === account.id && t.section.cttId === section.cttId && t.attempts > 0).at(-1);
    if (task) { reportSelection(key, task); if (task.state === 'captcha') await showCaptcha(task); }
    else if (next) showSelectionFeedback(key, '提交结果暂未确认，请回查已选课程。', true);
  }
  async function showCaptcha(task: SelectionTask) {
    const feedbackKey = task.once ? `${task.accountId}:${state.termId}:${task.section.cttId}` : undefined;
    try { const value = await request<{ image: string }>('/captcha', { accountId: task.accountId }); setCaptcha({ id: task.id, image: value.image, code: '', feedbackKey }); }
    catch (error) {
      if (feedbackKey) showSelectionFeedback(feedbackKey, error instanceof Error ? error.message : '验证码加载失败。', true);
      else onError(error);
    }
  }
  async function submitCaptcha() {
    if (!captcha) return;
    const next = await action('/captcha-submit', { id: captcha.id, code: captcha.code }, '', captcha.feedbackKey);
    if (next && captcha.feedbackKey) {
      const task = next.tasks.find(task => task.id === captcha.id);
      if (task) reportSelection(captcha.feedbackKey, task);
      else showSelectionFeedback(captcha.feedbackKey, '提交结果暂未确认，请回查已选课程。', true);
    }
    setCaptcha(null);
  }
  async function replace(section: Section) {
    const current = account?.selected.find(c => c.cttId === oldCourse); if (!current) { setNotice('请先在已选课程中选择要替换的旧班级。'); return; }
    if (!window.confirm(`确认换课？\n先退掉 ${current.courseName} ${current.classNo}班，再尝试选择 ${section.courseName} ${section.classNo}班。\n两个操作无法保证同时成功，可能失去旧班级。`)) return;
    await action('/upgrade', { cttId: section.cttId, currentCttId: current.cttId, termId: oldCourseTerm, confirm: true }, '换课流程已结束，请核对任务与已选列表。');
  }
  async function addSchedulePlan(plan: Section[]) {
    if (!account || pending.current) throw new Error('请先选择账号并等待当前操作完成。');
    pending.current = true; revision.current++; setBusy(true); setNotice(''); onClearError?.();
    let added = 0;
    try {
      for (const section of plan) {
        if (plannedTasks.some(task => task.section.cttId === section.cttId && task.state !== 'done')) continue;
        const next = await request<CourseSelectView>('/plan', { accountId: account.id, cttId: section.cttId });
        setState(next); added++;
      }
      setNotice(`已加入 ${added} 个教学班到待选，已有任务已保留。请到待选列表核对后手动启动。`);
    } catch (error) {
      onError(error);
      throw new Error(`已加入 ${added} 个教学班，其余加入失败。请先检查待选列表。`);
    } finally { pending.current = false; setBusy(false); }
  }
  if (currentAccountId !== undefined && currentAccountId !== state.currentAccount) return <section className="course-select"><p role="status">正在同步选课人…</p></section>;
  return <section className="course-select">
    <WebProxyVerification accounts={state.accounts} act={action} />
    <header className="cs-heading"><div><h2>教务与选课</h2><p>东华大学 · 本地课程查询与选课</p></div><button className="secondary" onClick={() => setAdding(v => !v)} disabled={busy}>{adding ? '收起账号' : '添加账号'}</button></header>
    {notice && <p role="status" className="cs-notice">{notice}</p>}
    {adding && <form className="cs-login" onSubmit={event => void login(event)}>
      {platform === 'desktop' && state.features?.directLogin !== false && <label>登录链路<select aria-label="登录链路" value={connectionMode} onChange={e => setConnectionMode(e.target.value as ConnectionMode)} disabled={busy}><option value="webproxy">WebProxy</option><option value="direct">直连（需能访问学校认证与教务）</option></select></label>}
      <label>统一认证账号（学号 / 手机号 / 身份证号）<input aria-label="统一认证账号" autoComplete="username" value={username} onChange={e => setUsername(e.target.value)} required disabled={busy}/></label>
      <label>统一认证密码<input autoComplete="current-password" type="password" value={password} onChange={e => setPassword(e.target.value)} required disabled={busy}/></label>
      {platform !== 'desktop' && <label className="cs-checkbox"><input type="checkbox" checked={remember} onChange={e => setRemember(e.target.checked)}/>在本机加密保存密码；二次验证需手动完成</label>}
      <button className="primary" disabled={busy || !username.trim() || !password}>{busy ? '正在登录…' : platform === 'desktop' && state.features?.directLogin !== false && connectionMode === 'direct' ? '直连登录' : '通过 WebProxy 登录'}</button>
      <p>查询无需登录；选课和实时刷新需要登录教务账号。</p>
    </form>}
    {!!state.accounts.length && <div className="cs-account"><label>当前选课人<select value={state.currentAccount} onChange={e => void action('/account', { id: e.target.value })} disabled={busy}>{state.accounts.map(a => <option key={a.id} value={a.id}>{a.username}{a.signedIn ? '' : ' · 登录失效'}</option>)}</select></label>
      <button className="link-button" disabled={busy} onClick={() => { if (window.confirm('删除该选课人及其本机监控任务？')) void action('/remove-account', { id: state.currentAccount }); }}>移除账号</button></div>}
    <>
      <nav className="cs-tabs" aria-label="教务功能">{(Object.keys(tabs) as Array<keyof typeof tabs>).filter(item => item !== 'exams' || platform === 'desktop').map(item => <button key={item} data-tab={item} aria-current={tab === item ? 'page' : undefined} disabled={busy || !account && item !== 'catalog' && item !== 'scheduler' && item !== 'exams'} onClick={() => { setTab(item); if (item === 'selected') void loadSelected(selectedTermId); }}>{tabs[item]}</button>)}</nav>
      {tab === 'exams' && (account ? <ExamList key={account.id} account={account} initialTermId={knownCurrentTerm ?? state.termId} disabled={busy} request={request} onResult={result => {
        setState(previous => ({
          ...previous,
          accounts: previous.accounts.map(item => item.id === result.accountId
            ? { ...item, exams: { ...item.exams, [String(result.termId)]: { termId: result.termId, checkedAt: result.checkedAt, exams: result.exams } } }
            : item),
        }));
      }} /> : <p className="panel-note">请添加并登录教务账号后查询考试。</p>)}
      {tab === 'selected' && account && <><div className="cs-toolbar"><SemesterPicker termId={selectedTermId} disabled={busy} label="已选课程学期" onChange={termId => void loadSelected(termId)}/><button className="secondary" disabled={busy} onClick={() => void loadSelected(selectedTermId, true)}>{busy ? '正在读取…' : '刷新已选课程'}</button></div>
        {selectedTimetable && <div className="cs-timetable"><p>{semesterName(selectedTermId)}课表已保存 · {new Date(selectedTimetable.checkedAt).toLocaleString('zh-CN')}{selection?.cached ? ' · 本地快照' : ''}</p>{!canEditSelection && <p>{canDropSelection ? '退课时会先回查教务记录；换课请先刷新已选课程。' : '课表记录仅供查看；请登录并刷新当前选课学期后退课或换课。'}</p>}{selection?.catalogMatch && <p>教学班编号已确定 {selection.catalogMatch.matched} 门{selection.catalogMatch.ambiguous ? ` · ${selection.catalogMatch.ambiguous} 门匹配不唯一` : ""}{selection.catalogMatch.unmatched ? ` · ${selection.catalogMatch.unmatched} 门尚未匹配` : ""}{selection.catalogMatch.warning ? ` · ${selection.catalogMatch.warning}` : ""}</p>}{selectedTimetable.source !== 'student-table' && account.timetable?.termId === selectedTermId && <><p>{platform === 'android' ? '作业与签到监控使用下方课表周次。' : '设置本学期教学周次。'}</p><div className="cs-toolbar"><label>某一周的周一<input type="date" value={semesterMonday} onChange={e => setSemesterMonday(e.target.value)} disabled={busy}/></label><label>对应教学周<input type="number" min="1" max="30" value={semesterWeek} onChange={e => setSemesterWeek(Number(e.target.value))} disabled={busy}/></label><button className="secondary" disabled={busy || !semesterMonday} onClick={() => void action('/timetable/semester', { accountId: account.id, termId: selectedTermId, anchorMonday: semesterMonday, anchorWeek: semesterWeek }, '课表学期已保存。')}>保存课表学期</button></div></>}</div>}
        {!selectedCourses.length && <p className="panel-note">{selectedTimetable ? '该学期暂无已选课程。' : '点击刷新，从教务系统读取该学期已选课程。'}</p>}
        <div className="cs-selected-displaybar"><span>{selectedCourses.length} 门已选课程</span><div className="cs-view-switch" role="group" aria-label="已选课程查看模式"><button type="button" aria-pressed={selectedMode === 'list'} onClick={() => changeSelectedMode('list')}>列表</button><button type="button" aria-pressed={selectedMode === 'timetable'} onClick={() => changeSelectedMode('timetable')}>课程表</button></div></div>
        {selectedMode === 'timetable' && <SelectedTimetable courses={selectedCourses} termId={selectedTermId}/>}
        {selectedMode === 'list' && <div className="cs-list">{selectedCourses.map((course, index) => <article className="cs-selected-course" key={`${course.courseCode}:${course.cttId}:${course.courseName}:${index}`}><div className="cs-selected-course-content"><h4>{course.courseName}</h4><p>{course.courseCode || '课程代码未提供'} · {course.classNo ? `${course.classNo}班` : '班序未提供'} · {course.teacher || '教师未提供'} · {course.credit ? `${course.credit}学分` : '学分未提供'}</p>
          <p>教学班课程编号 {course.cttId || '未提供'}{course.category ? ` · ${course.category}` : ''}{course.className ? ` · ${course.className}` : ''}</p>
          {platform === 'desktop' && course.details && <details><summary>全部教务字段</summary><dl>{Object.entries(course.details).map(([key, value]) => <div key={key}><dt>{key}</dt><dd>{value}</dd></div>)}</dl></details>}
          {course.schedule.map((s, i) => <small key={i}>{s.weeks} {s.time} {s.classroom}</small>)}
          {canEditSelection && <div className="cs-actions"><button className="secondary" disabled={busy || !course.cttId} onClick={() => { setOldCourse(course.cttId); setOldCourseTerm(selectedTermId); setTab('catalog'); setNotice(`已选择旧班级：${course.courseName}。在目标班级点击“换至此班级”。`); }}>作为换课旧班级</button></div>}
          </div><button className="secondary cs-enrolled-drop" disabled={busy || !canDropSelection || !course.courseCode || !course.classNo}
            title={!canDropSelection ? '历史课表仅供查看；请刷新当前选课学期后退课。' : '退掉这门已录取课程，提交后回查确认。'}
            onClick={() => { if (window.confirm(`确认退掉 ${course.courseName} ${course.classNo}班的已录取课程？此操作会修改教务选课记录。`)) void action('/drop', { accountId: account.id, courseCode: course.courseCode, classNo: course.classNo, termId: selectedTermId, confirm: true }, '已确认退课并回读列表。'); }}>退课</button>
        </article>)}</div>}
        <AppliedCourses snapshot={account.applications} signedIn={account.signedIn} busy={busy}
          onRefresh={() => void action('/applications', { accountId: account.id })}
          onWithdraw={course => { if (window.confirm(`确认撤销 ${course.courseName} ${course.classNo}班的选课申请？`)) void action('/applications/withdraw', { accountId: account.id, termId: account.applications?.termId ?? null, courseCode: course.courseCode, classNo: course.classNo, confirm: true }, '退选申请已回查确认。'); }}/></>}
      {tab === 'catalog' && <><div className="cs-toolbar"><SemesterPicker termId={state.termId} disabled={busy} label="课程学期" onChange={termId => void action('/catalog', { termId })}/><button className="secondary" disabled={busy} onClick={() => void action('/catalog', { termId: state.termId, reload: true }, '当前学期课程已重新加载。')}>{busy ? '正在加载…' : '重新加载课程快照'}</button>{platform === 'desktop' && <button className="secondary" disabled={busy || !state.courses.length} title="下载当前学期完整课程缓存，不受筛选或分页影响" onClick={exportCatalog}>下载 JSON</button>}</div>
        <p className="panel-note">{semesterName(state.termId)} · 快照时间 {info?.recordedAt || '未提供'}。已申请人数与已录人数均为快照数据；登录后可手动刷新班级。</p><div className="cs-filters"><input aria-label="课程代码或名称" placeholder="课程代码 / 名称" value={query} onChange={e => setQuery(e.target.value)}/><input aria-label="教师筛选" placeholder="教师姓名" value={teacher} onChange={e => setTeacher(e.target.value)}/><select aria-label="校区筛选" value={campus} onChange={e => setCampus(e.target.value)}><option value="">所有校区</option><option>松江</option><option>延安路</option><option value="unknown">校区未提供</option></select>
          <select aria-label="上课星期" value={day} onChange={e => setDay(Number(e.target.value))}><option value="0">全部星期</option>{['一','二','三','四','五','六','日'].map((name, index) => <option key={name} value={index + 1}>周{name}</option>)}</select>
          <select aria-label="上课节次" value={period} onChange={e => setPeriod(Number(e.target.value))}><option value="0">全部节次</option>{Array.from({ length: 13 }, (_, index) => <option key={index} value={index + 1}>第 {index + 1} 节</option>)}</select>
          <label className="cs-checkbox"><input type="checkbox" checked={available} onChange={e => setAvailable(e.target.checked)}/>只看有余量班级</label></div>
        <p className="panel-note">共 {state.courses.length} 门课程，筛选匹配 {catalog.total} 门。{state.courses.every(course => state.sections[course.code]) ? '全部教学班已缓存，展开与筛选无需联网。' : '部分教学班尚未缓存，展开课程后可点击“刷新班级”获取。'}</p>
        <div className="cs-toolbar"><label>排序<select aria-label="课程排序" value={sort} onChange={e => setSort(e.target.value)}><option value="code">课程代码</option><option value="name">课程名称</option><option value="seats">班级余量优先</option></select></label><label>每页<select aria-label="每页课程数" value={pageSize} onChange={e => setPageSize(Number(e.target.value))}>{[20,50,100].map(size => <option key={size} value={size}>{size} 门课程</option>)}</select></label></div>
        <div className="cs-list">{catalog.courses.map(course => <article key={course.code}><button className="cs-course-title" aria-expanded={opened.has(course.code)} aria-controls={'cs-sections-' + course.code} onClick={() => void openCourse(course.code)} disabled={busy}><strong>{course.name}</strong><span>课程代码 {course.code} · {course.credit}学分 · {course.department}</span><small>{state.sections[course.code] ? `匹配 ${sections(course.code).length} / 共 ${state.sections[course.code].length} 个教学班` : '没有缓存班级'}</small></button>
          {opened.has(course.code) && <div id={'cs-sections-' + course.code}><button className="link-button" disabled={busy || !account} onClick={() => void action('/sections', { courseCode: course.code })}>刷新班级</button>{!state.sections[course.code] && <p>该学期教学班尚未缓存，请点击“刷新班级”获取。</p>}{sections(course.code).map(section => { const directTask = tasks.filter(t => t.once && t.section.cttId === section.cttId).at(-1); const feedback = selectionFeedback[`${account?.id}:${state.termId}:${section.cttId}`]; const selected = !!account?.selected.some(c => c.cttId === section.cttId || c.courseCode === section.courseCode && c.classNo === section.classNo); const applied = !!account?.applications?.courses.some(c => c.cttId === section.cttId || c.courseCode === section.courseCode && c.classNo === section.classNo); return <div className="cs-section" key={section.cttId} data-section-id={section.cttId}><h4>{section.classNo}班 · {section.teacher || '教师未提供'}</h4><p className="cs-section-id">教学班课程编号 {section.cttId}</p><p>{section.campus || '校区未提供'} · 已申请 {section.applied ?? '未提供'} · 已录 {section.enrolled} / 容量 {section.capacity} · 余量 {Math.max(0, section.capacity - section.enrolled)}</p>{section.schedule.map((s, i) => <small key={i}>{s.weeks} {s.time} {s.classroom}</small>)}<div className="cs-actions">{platform === 'desktop' && <button className="primary compact" disabled={busy || !account?.signedIn || selected || applied || !!directTask && ['pending', 'uncertain', 'watching'].includes(directTask.state)} onClick={() => void (directTask?.state === 'captcha' ? showCaptcha(directTask) : selectCourse(section))}>{selected ? '已选该班级' : applied ? '已申请该班级' : directTask?.state === 'captcha' ? '输入验证码' : '选择课程'}</button>}<button className="secondary" disabled={busy || !account} onClick={() => void action('/plan', { cttId: section.cttId }, '已加入待选，尚未开始请求。')}>加入待选</button>{oldCourse && <button className="secondary" disabled={busy} onClick={() => void replace(section)}>换至此班级</button>}</div>{feedback && <div className={"cs-selection-feedback" + (feedback.error ? " is-error" : "")} role={feedback.error ? "alert" : "status"}>{feedback.text}</div>}{directTask?.state === 'uncertain' && <><button className="link-button" disabled={busy} onClick={() => void action('/selected', { accountId: directTask.accountId })}>回查本次选课结果</button><button className="link-button" disabled={busy} onClick={() => { if (window.confirm('请先在教务系统核对本次提交确实没有生效，再解除暂停。')) void action('/desktop/reconcile', { id: directTask.id, accountId: directTask.accountId, confirm: true }); }}>核对后解除暂停</button></>}</div>; })}{!busy && state.sections[course.code] && !sections(course.code).length && <p>{state.sections[course.code].length ? '没有符合当前筛选条件的班级，请调整教师、校区、时间或余量筛选。' : '该学期未查询到开课班级，可点击“刷新班级”重试。'}</p>}</div>}
        </article>)}</div>
        <nav className="cs-pagination" aria-label="课程分页"><button className="secondary" disabled={busy || catalog.page === 1} onClick={() => setPage(catalog.page - 1)}>上一页</button><span>第 {catalog.page} / {catalog.pages} 页 · 共 {catalog.total} 门课程</span><button className="secondary" disabled={busy || catalog.page === catalog.pages} onClick={() => setPage(catalog.page + 1)}>下一页</button></nav></>}
      {tab === 'scheduler' && <SmartScheduler key={`${state.termId}:${account?.id ?? ''}`} termId={state.termId} courses={state.courses} sections={state.sections} fixedCourses={account?.timetable?.termId === state.termId ? account.timetable.courses : []} disabled={busy || !account} onAddPlan={account ? addSchedulePlan : undefined} />}
      {tab === 'tasks' && account && <><h3>待选与捡漏监控</h3><p className="panel-note">启动后在应用运行时检查余量；遇到验证码、登录失效或不确定结果时暂停。通知使用本机系统通知。</p>
        {platform === 'android' && !state.background && plannedTasks.some(t => t.state === 'watching') && <p className="cs-notice">手机后台总开关已停止，任务等待恢复。</p>}
        {!plannedTasks.length && <p>请先在课程查询中把目标班级加入待选。</p>}
        <div className="cs-list">{plannedTasks.map(task => <article key={task.id}><h4>{task.section.courseName} · {task.section.teacher || '教师未提供'} · 课程编号 {task.section.cttId}</h4><p>课程代码 {task.section.courseCode} · {task.section.classNo}班</p><p role="status">{task.message}</p><small>状态：{task.state} · 已提交 {task.attempts} 次 · 检查间隔 {task.interval} 秒</small>
          <div className="cs-actions">{['paused', 'failed'].includes(task.state) && <button className="primary compact" disabled={busy} onClick={() => void begin(task)}>开始监控</button>}{task.state === 'watching' && <button className="secondary" disabled={busy} onClick={() => void action('/pause', { id: task.id })}>停止</button>}{task.state === 'captcha' && <button className="secondary" disabled={busy} onClick={() => void showCaptcha(task)}>输入验证码</button>}{['uncertain', 'pending'].includes(task.state) && <button className="secondary" disabled={busy} onClick={() => void action('/selected')}>回查已选课程</button>}<button className="link-button" disabled={busy || ['pending', 'uncertain'].includes(task.state)} onClick={() => void action('/remove-task', { id: task.id })}>移除</button></div>
        </article>)}</div></>}
    </>
    {captcha && <div className="cs-captcha" role="dialog" aria-modal="true" aria-label="教务验证码"><h3>输入教务验证码</h3><img src={captcha.image} alt="教务验证码"/><input aria-label="验证码" value={captcha.code} onChange={e => setCaptcha({ ...captcha, code: e.target.value })}/><div className="cs-actions"><button className="primary compact" disabled={busy || !captcha.code} onClick={() => void submitCaptcha()}>确认提交</button><button className="secondary" onClick={() => setCaptcha(null)}>取消</button></div></div>}
  </section>;
}
