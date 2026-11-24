import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import type { CourseSelectView, Section, SelectionTask } from './types';
import './style.css';
const empty: CourseSelectView = { accounts: [], currentAccount: '', termId: 88, courses: [], sections: {}, tasks: [], background: false };
export interface CourseSelectPanelProps { request<T>(path: string, body?: Record<string, unknown>): Promise<T>; onError(error: unknown): void }
export default function CourseSelectPanel({ request, onError }: CourseSelectPanelProps) {
  const [state, setState] = useState(empty), [tab, setTab] = useState<'selected' | 'catalog' | 'tasks'>('selected');
  const [username, setUsername] = useState(''), [password, setPassword] = useState(''), [remember, setRemember] = useState(false);
  const [busy, setBusy] = useState(false), [notice, setNotice] = useState(''), [adding, setAdding] = useState(false);
  const [query, setQuery] = useState(''), [teacher, setTeacher] = useState(''), [campus, setCampus] = useState(''), [available, setAvailable] = useState(false);
  const [term, setTerm] = useState(88), [opened, setOpened] = useState(''), [captcha, setCaptcha] = useState<{ id: string; image: string; code: string } | null>(null);
  const [oldCourse, setOldCourse] = useState('');
  const account = state.accounts.find(a => a.id === state.currentAccount);
  const [semesterMonday, setSemesterMonday] = useState(''), [semesterWeek, setSemesterWeek] = useState(1);
  useEffect(() => { setSemesterMonday(account?.timetable?.anchorMonday ?? ''); setSemesterWeek(account?.timetable?.anchorWeek ?? 1); }, [account?.id, account?.timetable?.anchorMonday, account?.timetable?.anchorWeek]);
  const refresh = useCallback(() => request<CourseSelectView>('/state').then(value => { setState(value); setTerm(value.termId); }), [request]);
  useEffect(() => { let active = true; const update = () => { if (active) void refresh().catch(onError); }; update(); const timer = setInterval(update, 10000); return () => { active = false; clearInterval(timer); }; }, [refresh, onError]);
  async function action(path: string, body: Record<string, unknown> = {}, message = '') {
    if (busy) return; setBusy(true); setNotice('');
    try { const value = await request<CourseSelectView>(path, body); setState(value); setNotice(message); }
    catch (error) { onError(error); }
    finally { setBusy(false); }
  }
  async function login(event: FormEvent) {
    event.preventDefault(); const value = password; setPassword('');
    await action('/login', { username, password: value, remember }, '统一认证登录成功。'); setAdding(false);
  }
  const courses = useMemo(() => state.courses.filter(course => `${course.code} ${course.name}`.toLowerCase().includes(query.toLowerCase())), [state.courses, query]);
  const sections = (code: string) => (state.sections[code] ?? []).filter(section => (!teacher || section.teacher.includes(teacher)) && (!campus || section.campus === campus) && (!available || section.capacity > section.enrolled));
  const tasks = state.tasks.filter(task => task.accountId === state.currentAccount);
  async function openCourse(code: string) { setOpened(code); if (!state.sections[code]) await action('/sections', { courseCode: code }); }
  async function begin(task: SelectionTask) {
    if (!window.confirm(`开始监控 ${task.section.courseName} ${task.section.classNo}班？\n出现空位后会自动尝试选课；验证码和不确定结果会暂停处理。`)) return;
    await action('/start', { id: task.id, confirm: true, interval: task.interval }, '已启动手机选课监控。');
  }
  async function showCaptcha(task: SelectionTask) { try { const value = await request<{ image: string }>('/captcha'); setCaptcha({ id: task.id, image: value.image, code: '' }); } catch (e) { onError(e); } }
  async function replace(section: Section) {
    const current = account?.selected.find(c => c.cttId === oldCourse); if (!current) { setNotice('请先在已选课程中选择要替换的旧班级。'); return; }
    if (!window.confirm(`确认换课？\n先退掉 ${current.courseName} ${current.classNo}班，再尝试选择 ${section.courseName} ${section.classNo}班。\n两个操作无法保证同时成功，可能失去旧班级。`)) return;
    await action('/upgrade', { cttId: section.cttId, currentCttId: current.cttId, confirm: true }, '换课流程已结束，请核对任务与已选列表。');
  }
  return <section className="course-select">
    <header className="cs-heading"><div><h2>教务与选课</h2><p>东华大学统一认证 · 手机直连教务系统</p></div><button className="secondary" onClick={() => setAdding(v => !v)} disabled={busy}>{adding ? '收起账号' : '添加账号'}</button></header>
    {notice && <p role="status" className="cs-notice">{notice}</p>}
    {(!account || adding) && <form className="cs-login" onSubmit={event => void login(event)}>
      <label>统一认证学号<input autoComplete="username" value={username} onChange={e => setUsername(e.target.value)} required disabled={busy}/></label>
      <label>统一认证密码<input autoComplete="current-password" type="password" value={password} onChange={e => setPassword(e.target.value)} required disabled={busy}/></label>
      <label className="cs-checkbox"><input type="checkbox" checked={remember} onChange={e => setRemember(e.target.checked)}/>在本机加密保存密码，登录失效时自动重登</label>
      <button className="primary" disabled={busy || !username.trim() || !password}>{busy ? '正在登录…' : '登录教务'}</button>
      <p>学习通与教务账号分别登录；不从桌面项目导入账号密码。</p>
    </form>}
    {!!state.accounts.length && <div className="cs-account"><label>当前选课人<select value={state.currentAccount} onChange={e => void action('/account', { id: e.target.value })} disabled={busy}>{state.accounts.map(a => <option key={a.id} value={a.id}>{a.username}{a.signedIn ? '' : ' · 登录失效'}</option>)}</select></label>
      <button className="link-button" disabled={busy} onClick={() => { if (window.confirm('删除该选课人及其本机监控任务？')) void action('/remove-account', { id: state.currentAccount }); }}>移除账号</button></div>}
    {account && <>
      <nav className="cs-tabs" aria-label="教务功能">{(['selected', 'catalog', 'tasks'] as const).map((item, i) => <button key={item} aria-current={tab === item ? 'page' : undefined} onClick={() => setTab(item)}>{['已选课程', '课程查询', '待选与监控'][i]}</button>)}</nav>
      {tab === 'selected' && <><div className="cs-toolbar"><h3>已选课程</h3><button className="secondary" disabled={busy} onClick={() => void action('/selected', {}, '已刷新已选课程。')}>{busy ? '正在读取…' : '刷新已选课程'}</button></div>
        {account.timetable && <div className="cs-timetable"><p>本学期课表已保存 · 学期 {account.timetable.termId ?? '未知'} · {new Date(account.timetable.checkedAt).toLocaleString('zh-CN')}</p><p>作业与签到监控按下方学期周次判断是否结课；请在手机设置中关联此教务账号。</p><div className="cs-toolbar"><label>某一周的周一<input type="date" value={semesterMonday} onChange={e => setSemesterMonday(e.target.value)} disabled={busy}/></label><label>对应教学周<input type="number" min="1" max="30" value={semesterWeek} onChange={e => setSemesterWeek(Number(e.target.value))} disabled={busy}/></label><button className="secondary" disabled={busy || !semesterMonday} onClick={() => void action('/timetable/semester', { accountId: account.id, anchorMonday: semesterMonday, anchorWeek: semesterWeek }, '课表学期已保存。')}>保存课表学期</button></div></div>}
        {!account.selected.length && <p className="panel-note">点击刷新，从教务系统读取已选课程。</p>}
        <div className="cs-list">{account.selected.map(course => <article key={`${course.courseCode}:${course.classNo}`}><h4>{course.courseName}</h4><p>{course.courseCode} · {course.classNo}班 · {course.teacher} · {course.credit}学分</p>
          {course.schedule.map((s, i) => <small key={i}>{s.weeks} {s.time} {s.classroom}</small>)}
          <div className="cs-actions"><button className="secondary" disabled={busy} onClick={() => { setOldCourse(course.cttId); setTab('catalog'); setNotice(`已选择旧班级：${course.courseName}。在目标班级点击“换至此班级”。`); }}>作为换课旧班级</button>
            <button className="link-button" disabled={busy} onClick={() => { if (window.confirm(`确认退掉 ${course.courseName} ${course.classNo}班？此操作会修改教务选课记录。`)) void action('/drop', { courseCode: course.courseCode, classNo: course.classNo, confirm: true }, '已确认退课并回读列表。'); }}>退课</button></div>
        </article>)}</div></>}
      {tab === 'catalog' && <><div className="cs-toolbar"><label>学期编号<input type="number" min="1" max="10000" value={term} onChange={e => setTerm(Number(e.target.value))} disabled={busy}/></label><button className="secondary" disabled={busy} onClick={() => void action('/catalog', { termId: term }, '学期开课列表已更新。')}>{busy ? '正在获取…' : '获取学期开课'}</button></div>
        <div className="cs-filters"><input aria-label="课程代码或名称" placeholder="课程代码 / 名称" value={query} onChange={e => setQuery(e.target.value)}/><input aria-label="教师筛选" placeholder="已加载班级的教师" value={teacher} onChange={e => setTeacher(e.target.value)}/><select aria-label="校区筛选" value={campus} onChange={e => setCampus(e.target.value)}><option value="">所有校区</option><option>松江</option><option>延安路</option></select><label className="cs-checkbox"><input type="checkbox" checked={available} onChange={e => setAvailable(e.target.checked)}/>只看有余量班级</label></div>
        <p className="panel-note">共 {state.courses.length} 门课程，匹配 {courses.length} 门。班级详情按需加载，避免一次请求全部课程。</p>
        <div className="cs-list">{courses.slice(0, 100).map(course => <article key={course.code}><button className="cs-course-title" onClick={() => void openCourse(course.code)} disabled={busy}><strong>{course.name}</strong><span>{course.code} · {course.credit}学分 · {course.department}</span></button>
          {opened === course.code && <><button className="link-button" disabled={busy} onClick={() => void action('/sections', { courseCode: course.code })}>刷新班级</button>{sections(course.code).map(section => <div className="cs-section" key={section.cttId}><h4>{section.classNo}班 · {section.teacher}</h4><p>{section.campus || '校区未提供'} · 余量 {Math.max(0, section.capacity - section.enrolled)}/{section.capacity} · 班级 ID {section.cttId}</p>{section.schedule.map((s, i) => <small key={i}>{s.weeks} {s.time} {s.classroom}</small>)}<small>{section.scope}</small><div className="cs-actions"><button className="secondary" disabled={busy} onClick={() => void action('/plan', { cttId: section.cttId }, '已加入待选，尚未开始请求。')}>加入待选</button>{oldCourse && <button className="secondary" disabled={busy} onClick={() => void replace(section)}>换至此班级</button>}</div></div>)}{state.sections[course.code] && !sections(course.code).length && <p>没有匹配班级。</p>}</>}
        </article>)}</div>{courses.length > 100 && <p className="panel-note">当前显示前 100 门，请输入课程名称或代码缩小范围。</p>}</>}
      {tab === 'tasks' && <><h3>待选与捡漏监控</h3><p className="panel-note">启动后在手机后台检查余量；遇到验证码、登录失效或不确定结果时暂停。通知使用本机系统通知。</p>
        {!state.background && tasks.some(t => t.state === 'watching') && <p className="cs-notice">手机后台总开关已停止，任务等待恢复。</p>}
        {!tasks.length && <p>请先在课程查询中把目标班级加入待选。</p>}
        <div className="cs-list">{tasks.map(task => <article key={task.id}><h4>{task.section.courseName} · {task.section.classNo}班</h4><p>{task.section.teacher} · {task.section.cttId}</p><p role="status">{task.message}</p><small>状态：{task.state} · 已提交 {task.attempts} 次 · 检查间隔 {task.interval} 秒</small>
          <div className="cs-actions">{['paused', 'failed'].includes(task.state) && <button className="primary compact" disabled={busy} onClick={() => void begin(task)}>开始监控</button>}{task.state === 'watching' && <button className="secondary" disabled={busy} onClick={() => void action('/pause', { id: task.id })}>停止</button>}{task.state === 'captcha' && <button className="secondary" disabled={busy} onClick={() => void showCaptcha(task)}>输入验证码</button>}{['uncertain', 'pending'].includes(task.state) && <button className="secondary" disabled={busy} onClick={() => void action('/selected')}>回查已选课程</button>}<button className="link-button" disabled={busy || ['pending', 'uncertain'].includes(task.state)} onClick={() => void action('/remove-task', { id: task.id })}>移除</button></div>
        </article>)}</div></>}
    </>}
    {captcha && <div className="cs-captcha" role="dialog" aria-modal="true" aria-label="教务验证码"><h3>输入教务验证码</h3><img src={captcha.image} alt="教务验证码"/><input aria-label="验证码" value={captcha.code} onChange={e => setCaptcha({ ...captcha, code: e.target.value })}/><div className="cs-actions"><button className="primary compact" disabled={busy || !captcha.code} onClick={async () => { await action('/captcha-submit', { id: captcha.id, code: captcha.code }); setCaptcha(null); }}>确认提交</button><button className="secondary" onClick={() => setCaptcha(null)}>取消</button></div></div>}
  </section>;
}
