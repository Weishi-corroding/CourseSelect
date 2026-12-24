import { useState } from 'react';
import type { AccountView, ExamListResult } from './types';
import { semesters } from './semester';
import SemesterPicker from './SemesterPicker';

export default function ExamList({ account, initialTermId, disabled, request }: {
  account: AccountView;
  initialTermId: number;
  disabled: boolean;
  request(path: string, body: Record<string, unknown>): Promise<ExamListResult>;
}) {
  const [termId, setTermId] = useState(semesters.some(([id]) => id === initialTermId) ? initialTermId : semesters[0][0]);
  const [result, setResult] = useState<ExamListResult>();
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const canQuery = account.signedIn || account.savedPassword;

  async function query() {
    setLoading(true);
    setError('');
    setResult(undefined);
    try {
      setResult(await request('/exams', { accountId: account.id, termId }));
    } catch (error) {
      setError(error instanceof Error ? error.message : '考试列表查询失败，请稍后重试。');
    } finally {
      setLoading(false);
    }
  }

  return <section aria-label="考试列表">
    <div className="cs-toolbar">
      <SemesterPicker termId={termId} disabled={disabled || loading} label="考试学期" onChange={id => {
        setTermId(id);
        setResult(undefined);
        setError('');
      }}/>
      <button type="button" className="secondary" disabled={disabled || loading || !canQuery} onClick={() => void query()}>
        {loading ? '正在查询…' : '查询考试'}
      </button>
    </div>
    {!canQuery && <p className="panel-note">请登录教务账号后查询考试。</p>}
    {error && <p role="alert" className="cs-notice">{error}</p>}
    {result && <>
      <p role="status" className="panel-note">{result.exams.length ? `共 ${result.exams.length} 场考试` : '该学期暂无考试安排。'}</p>
      {!!result.exams.length && <table className="cs-exams" aria-label="考试安排">
        <thead><tr><th scope="col">考试日期</th><th scope="col">考试时间</th><th scope="col">课程名称</th><th scope="col">考场</th></tr></thead>
        <tbody>{result.exams.map(({ date, time, courseName, room }, index) => <tr key={index}>
          <td>{date || '—'}</td><td>{time || '—'}</td><td>{courseName || '—'}</td><td>{room || '—'}</td>
        </tr>)}</tbody>
      </table>}
    </>}
  </section>;
}
