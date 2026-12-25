import { useState, type FormEvent } from 'react';
import type { AccountView, ExamListResult, SavedExamList } from './types';
import { semesters } from './semester';
import SemesterPicker from './SemesterPicker';
import ExamCalendar from './ExamCalendar';

export default function ExamList({ account, initialTermId, disabled, request, onResult }: {
  account: AccountView;
  initialTermId: number;
  disabled: boolean;
  request(path: string, body: Record<string, unknown>): Promise<ExamListResult>;
  onResult?(result: ExamListResult): void;
}) {
  const [termId, setTermId] = useState(semesters.some(([id]) => id === initialTermId) ? initialTermId : semesters[0][0]);
  const [localCache, setLocalCache] = useState<Record<string, SavedExamList>>({});
  const [viewMode, setViewMode] = useState<'list' | 'calendar'>(() => {
    try { return localStorage.getItem('course-select:exam-mode') === 'calendar' ? 'calendar' : 'list'; } catch { return 'list'; }
  });
  const [adding, setAdding] = useState(false);
  const [courseName, setCourseName] = useState('');
  const [date, setDate] = useState('');
  const [time, setTime] = useState('');
  const [room, setRoom] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const canQuery = account.signedIn || account.savedPassword;
  const key = String(termId);
  const accountCached = account.exams?.[key];
  const localCached = localCache[key];
  const saved = localCached && (!accountCached || localCached.checkedAt >= accountCached.checkedAt) ? localCached : accountCached;

  function changeViewMode(mode: 'list' | 'calendar') {
    setViewMode(mode);
    try { localStorage.setItem('course-select:exam-mode', mode); } catch {}
  }

  function applyResult(next: ExamListResult) {
    const snapshot: SavedExamList = { termId: next.termId, checkedAt: next.checkedAt ?? Date.now(), exams: next.exams };
    setLocalCache(previous => ({ ...previous, [String(next.termId)]: snapshot }));
    onResult?.({ ...next, checkedAt: snapshot.checkedAt });
  }

  async function query() {
    setLoading(true);
    setError('');
    try {
      applyResult(await request('/exams', { accountId: account.id, termId }));
    } catch (error) {
      setError(error instanceof Error ? error.message : '考试列表查询失败，请稍后重试。');
    } finally {
      setLoading(false);
    }
  }

  async function addManual(event: FormEvent) {
    event.preventDefault();
    setLoading(true);
    setError('');
    try {
      applyResult(await request('/exams/add', {
        accountId: account.id,
        termId,
        courseName: courseName.trim(),
        date: date.trim(),
        time: time.trim(),
        room: room.trim(),
      }));
      setCourseName('');
      setDate('');
      setTime('');
      setRoom('');
      setAdding(false);
    } catch (error) {
      setError(error instanceof Error ? error.message : '添加考试信息失败，请稍后重试。');
    } finally {
      setLoading(false);
    }
  }

  async function removeManual(id: string) {
    setLoading(true);
    setError('');
    try {
      applyResult(await request('/exams/remove', { accountId: account.id, termId, id }));
    } catch (error) {
      setError(error instanceof Error ? error.message : '删除考试信息失败，请稍后重试。');
    } finally {
      setLoading(false);
    }
  }

  return <section aria-label="考试列表">
    <div className="cs-toolbar">
      <SemesterPicker termId={termId} disabled={disabled || loading} label="考试学期" onChange={id => {
        setTermId(id);
        setError('');
      }}/>
      <div className="cs-exam-toolbar-actions">
        <button type="button" className="secondary" disabled={disabled || loading} onClick={() => { setAdding(v => !v); setError(''); }}>
          {adding ? '收起添加' : '手动添加'}
        </button>
        <button type="button" className="secondary" disabled={disabled || loading || !canQuery} onClick={() => void query()}>
          {loading ? '正在查询…' : '查询考试'}
        </button>
      </div>
    </div>
    {adding && <form className="cs-exam-form" aria-label="手动添加考试" onSubmit={event => void addManual(event)}>
      <div className="cs-exam-form-grid">
        <label>
          课程名称
          <input aria-label="考试课程名称" placeholder="如：数据结构" value={courseName} onChange={e => setCourseName(e.target.value)} required maxLength={120} disabled={disabled || loading}/>
        </label>
        <label>
          考试日期
          <input type="date" aria-label="考试日期" value={date} onChange={e => setDate(e.target.value)} required disabled={disabled || loading}/>
        </label>
        <label>
          考试时间
          <input aria-label="考试时间" placeholder="如：09:00–11:00（选填）" value={time} onChange={e => setTime(e.target.value)} maxLength={60} disabled={disabled || loading}/>
        </label>
        <label>
          考场
          <input aria-label="考场" placeholder="如：松1101（选填）" value={room} onChange={e => setRoom(e.target.value)} maxLength={100} disabled={disabled || loading}/>
        </label>
      </div>
      <div className="cs-actions">
        <button type="submit" className="primary compact" disabled={disabled || loading || !courseName.trim() || !date.trim()}>保存考试</button>
        <button type="button" className="secondary" disabled={disabled || loading} onClick={() => setAdding(false)}>取消</button>
      </div>
    </form>}
    {!canQuery && <p className="panel-note">请登录教务账号后查询考试；未登录也可手动添加考试记录。</p>}
    {error && <p role="alert" className="cs-notice">{error}</p>}
    {saved && <>
      <div className="cs-selected-displaybar">
        <span role="status">
          {saved.exams.length ? `共 ${saved.exams.length} 场考试` : '该学期暂无考试安排。'}
          {saved.checkedAt ? ` · 更新于 ${new Date(saved.checkedAt).toLocaleString('zh-CN')}` : ''}
        </span>
        <div className="cs-view-switch" role="group" aria-label="考试查看模式">
          <button type="button" aria-pressed={viewMode === 'list'} onClick={() => changeViewMode('list')}>列表</button>
          <button type="button" aria-pressed={viewMode === 'calendar'} onClick={() => changeViewMode('calendar')}>日历</button>
        </div>
      </div>
      {viewMode === 'calendar'
        ? <ExamCalendar exams={saved.exams} termId={termId} onRemoveManual={id => void removeManual(id)} />
        : !!saved.exams.length && <table className="cs-exams" aria-label="考试安排">
            <thead><tr><th scope="col">考试日期</th><th scope="col">考试时间</th><th scope="col">课程名称</th><th scope="col">考场</th></tr></thead>
            <tbody>{saved.exams.map(({ id, manual, date, time, courseName, room }, index) => <tr key={id ?? index}>
              <td>{date || '—'}</td>
              <td>{time || '—'}</td>
              <td>
                <span>{courseName || '—'}</span>
                {manual && <span className="cs-exam-manual-tag">手动</span>}
              </td>
              <td>
                <div className="cs-exam-room-cell">
                  <span>{room || '—'}</span>
                  {manual && id && <button type="button" className="link-button" aria-label={`删除手动考试 ${courseName || '未知课程'}`} disabled={disabled || loading} onClick={() => void removeManual(id)}>删除</button>}
                </div>
              </td>
            </tr>)}</tbody>
          </table>}
    </>}
  </section>;
}
