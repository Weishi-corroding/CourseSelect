import type { ApplicationSnapshot, SelectedCourse } from './types';
import { semesterName } from './semester';

export default function AppliedCourses({ snapshot, signedIn, busy, onRefresh, onWithdraw }: {
  snapshot?: ApplicationSnapshot; signedIn: boolean; busy: boolean;
  onRefresh(): void; onWithdraw(course: SelectedCourse): void;
}) {
  return <section className="cs-applications" aria-label="已申请课程">
    <div className="cs-toolbar"><h3>已申请课程{snapshot?.termId ? ` · ${semesterName(snapshot.termId)}` : ''}</h3>
      <button className="secondary" disabled={busy || !signedIn} onClick={onRefresh}>{snapshot ? '刷新已申请课程' : '获取已申请课程'}</button></div>
    <p className="panel-note">这里显示当前选课学期的申请；申请不等于已录取，不计入上方已选课程表。</p>
    {!signedIn && <p className="panel-note">请登录教务账号后刷新或退选申请。</p>}
    {snapshot ? <><p className="panel-note">共 {snapshot.courses.length} 门 · 更新于 {new Date(snapshot.checkedAt).toLocaleString('zh-CN')}</p>
      {!snapshot.courses.length && <p>当前暂无已申请课程。</p>}
      <div className="cs-list">{snapshot.courses.map((course, index) => {
        const pending = snapshot.pendingWithdrawals?.includes(`${course.courseCode}:${course.classNo}`);
        return <article key={`${course.courseCode}:${course.classNo}:${course.cttId}:${index}`}>
          <h4>{course.courseName || course.courseCode || '课程名称未提供'}</h4>
          <p>{course.courseCode || '课程代码未提供'} · {course.classNo ? `${course.classNo}班` : '班序未提供'} · {course.teacher || '教师未提供'} · {course.credit ? `${course.credit}学分` : '学分未提供'}</p>
          <p>教学班课程编号 {course.cttId || '未提供'}</p>
          {course.schedule.map((item, i) => <small key={i}>{item.weeks} {item.time} {item.classroom}</small>)}
          <div className="cs-actions"><button type="button" className="link-button" aria-label={`退选申请 ${course.courseName || course.courseCode}`} disabled={busy || !signedIn || !course.courseCode || !course.classNo || pending} onClick={() => onWithdraw(course)}>退选申请</button></div>
          {(!course.courseCode || !course.classNo) && <p className="panel-note">课程代码或班序缺失，请到教务系统核对后操作。</p>}
          {pending && <p role="status">退选结果待确认，请刷新列表或到教务系统核对。</p>}
        </article>;
      })}</div></> : <p className="panel-note">尚未获取申请列表，请点击获取。</p>}
  </section>;
}
