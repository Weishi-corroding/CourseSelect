import { useEffect, useMemo, useRef, useState } from 'react';
import type { Course, Section, SelectedCourse } from './types';
import { generateSchedules, type SchedulerPreferences, type SchedulerResult } from './scheduler';
import SelectedTimetable from './SelectedTimetable';
import './smart-scheduler.css';

export interface SmartSchedulerProps {
  courses: Course[];
  sections: Record<string, Section[]>;
  fixedCourses?: SelectedCourse[];
  termId?: number;
  disabled?: boolean;
  onAddPlan?: (sections: Section[]) => Promise<void>;
}

export default function SmartScheduler({ courses, sections, fixedCourses, disabled, onAddPlan, termId = 0 }: SmartSchedulerProps) {
  const [query, setQuery] = useState('');
  const [codes, setCodes] = useState<string[]>([]);
  const [preferences, setPreferences] = useState<SchedulerPreferences>({ avoidEarly: true, avoidEvening: true });
  const [result, setResult] = useState<SchedulerResult>();
  const [preview, setPreview] = useState<string>();
  const [adding, setAdding] = useState(false), [message, setMessage] = useState('');
  const pending = useRef(false);
  const matches = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase();
    return courses.filter(course => `${course.code} ${course.name}`.toLocaleLowerCase().includes(needle));
  }, [courses, query]);
  const signature = JSON.stringify({ codes, preferences, sections: codes.map(code => sections[code]), fixedCourses });
  const [resultSignature, setResultSignature] = useState('');
  const currentResult = signature === resultSignature ? result : undefined;
  useEffect(() => { setCodes([]); setResult(undefined); setMessage(''); }, [courses.map(course => course.code).join('|')]);
  function toggle(code: string) { setCodes(previous => previous.includes(code) ? previous.filter(value => value !== code) : previous.length < 12 ? [...previous, code] : previous); }
  function generate() {
    setMessage('');
    setResult(generateSchedules({ courseCodes: codes, sections, fixedCourses, preferences }));
    setResultSignature(signature);
    setPreview(undefined);
  }
  async function addPlan(plan: Section[]) {
    if (pending.current || disabled || !onAddPlan) return;
    pending.current = true; setAdding(true); setMessage('');
    try { await onAddPlan(plan); setMessage('方案已加入待选。'); }
    catch (error) { setMessage(error instanceof Error ? error.message : '加入待选失败，请检查待选列表后重试。'); }
    finally { pending.current = false; setAdding(false); }
  }
  return <div className="cs-scheduler">
    <h3>智能排课</h3>
    <p>选择最多 12 门课程，按教学周和上课时间生成最多 10 套无冲突方案。已有课表中的 {fixedCourses?.length ?? 0} 门课程作为固定安排。</p>
    <p className="panel-note">使用当前学期缓存，缺少或无法识别时间的班级会排除。余量可能变化，跨校区通勤和选课资格需自行确认。</p>
    <label>查找课程<input type="search" value={query} onChange={event => setQuery(event.target.value)} placeholder="课程名称或代码" /></label>
    <div className="cs-scheduler-chosen" aria-label="已选待排课程">
      {codes.map(code => <button type="button" className="secondary" key={code} aria-label={`移除 ${courses.find(course => course.code === code)?.name ?? code}`} onClick={() => toggle(code)}>{courses.find(course => course.code === code)?.name ?? code} ×</button>)}
    </div>
    <fieldset className="cs-scheduler-courses"><legend>待排课程，已选 {codes.length} / 12</legend>
      {matches.slice(0, 60).map(course => <label key={course.code}><input type="checkbox" checked={codes.includes(course.code)} disabled={!codes.includes(course.code) && codes.length >= 12} onChange={() => toggle(course.code)} /><span>{course.name} <small>{course.code} · {course.credit} 学分 · {sections[course.code]?.length ?? 0} 个缓存班级</small></span></label>)}
      {matches.length > 60 && <p>共 {matches.length} 门匹配课程，显示前 60 门，请输入名称或代码缩小范围。</p>}
      {!matches.length && <p>没有匹配的课程。</p>}
    </fieldset>
    <fieldset className="cs-scheduler-preferences"><legend>排课偏好</legend>
      {([['avoidEarly', '尽量避开早八'], ['avoidEvening', '尽量避开晚课'], ['avoidFriday', '尽量周五空闲'], ['onlyAvailable', '只选缓存中有余量的班级']] as const).map(([key, label]) => <label key={key}><input type="checkbox" checked={!!preferences[key]} onChange={event => setPreferences(previous => ({ ...previous, [key]: event.target.checked }))} />{label}</label>)}
      <label>偏好教师<input value={preferences.preferredTeacher ?? ''} onChange={event => setPreferences(previous => ({ ...previous, preferredTeacher: event.target.value }))} placeholder="教师姓名，可留空" /></label>
    </fieldset>
    <p className="panel-note">偏好为软约束，分数越低越优。每段早课、晚课或周五课程按实际周数累计 1 分，未匹配偏好教师的每门课程加 100 分。</p>
    <button type="button" className="primary compact" disabled={!codes.length || adding} onClick={generate}>生成课表方案</button>
    {result && !currentResult && <p role="status">排课条件或缓存已变化，请重新生成方案。</p>}
    <div aria-live="polite">
      {message && <p role="status">{message}</p>}
      {currentResult && <>
        <p>{currentResult.exhaustive ? '已完成最优方案搜索' : '已达到搜索上限，当前方案可能并非全局最优'} · 检查 {currentResult.visited} 个班级组合节点 · 排除 {currentResult.excluded} 个时间不明的班级</p>
        {currentResult.messages.map(value => <p key={value}>{value}</p>)}
        {currentResult.plans.map((plan, index) => <article className="cs-scheduler-plan" key={plan.sections.map(section => section.cttId).join('|')}>
          <h4>方案 {index + 1} · 偏好得分 {plan.penalty}</h4>
          <ol>{plan.sections.map(section => <li key={section.cttId}><strong>{section.courseName}</strong> · {section.teacher || '教师未提供'} · {section.classNo} 班
            <small>课程编号 {section.cttId} · {section.campus || '校区未提供'} · 缓存余量 {Math.max(0, section.capacity - section.enrolled)}</small>
            {section.schedule.map((entry, entryIndex) => <small key={entryIndex}>{entry.weeks} {entry.time} {entry.classroom}</small>)}
          </li>)}</ol>
          <button type="button" className="secondary" aria-expanded={preview === plan.sections.map(section => section.cttId).join('|')} onClick={() => setPreview(previous => previous === plan.sections.map(section => section.cttId).join('|') ? undefined : plan.sections.map(section => section.cttId).join('|'))}>{preview === plan.sections.map(section => section.cttId).join('|') ? '收起课表' : '展开课表预览'}</button>
          {preview === plan.sections.map(section => section.cttId).join('|') && <SelectedTimetable termId={termId} courses={[...(fixedCourses ?? []), ...plan.sections.map(section => ({ ...section, credit: courses.find(course => course.code === section.courseCode)?.credit ?? '' }))]} />}
          {onAddPlan && <button type="button" className="secondary" disabled={disabled || adding} onClick={() => void addPlan(plan.sections)}>{adding ? '正在加入…' : '整套加入待选'}</button>}
        </article>)}
      </>}
    </div>
  </div>;
}
