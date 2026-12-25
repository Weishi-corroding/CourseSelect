import { useEffect, useMemo, useState } from 'react';
import type { StudentExam } from './types';
import { semesterName } from './semester';

interface ParsedExam {
  key: string;
  index: number;
  exam: StudentExam;
  dateKey: string;
  monthKey: string;
  year: number;
  month: number;
  day: number;
}

interface CalendarCell {
  dateKey: string;
  year: number;
  month: number;
  day: number;
  outside: boolean;
  today: boolean;
  row: number;
  col: number;
  exams: ParsedExam[];
}

const weekdays = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];

function pad(n: number) {
  return String(n).padStart(2, '0');
}

function toMonthKey(year: number, month: number) {
  return `${year}-${pad(month)}`;
}

function parseExamDate(raw: string): { year: number; month: number; day: number; dateKey: string; monthKey: string } | null {
  const match = raw.trim().match(/(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})/);
  if (!match) return null;
  const year = Number(match[1]), month = Number(match[2]), day = Number(match[3]);
  if (year < 2000 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) return null;
  const check = new Date(year, month - 1, day);
  if (check.getFullYear() !== year || check.getMonth() !== month - 1 || check.getDate() !== day) return null;
  return {
    year,
    month,
    day,
    dateKey: `${year}-${pad(month)}-${pad(day)}`,
    monthKey: toMonthKey(year, month),
  };
}

function shiftMonth(monthKey: string, delta: number): string {
  const [y, m] = monthKey.split('-').map(Number);
  const next = new Date(y, m - 1 + delta, 1);
  return toMonthKey(next.getFullYear(), next.getMonth() + 1);
}

function todayKey() {
  const now = new Date();
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

export default function ExamCalendar({ exams, termId, onRemoveManual }: {
  exams: StudentExam[];
  termId: number;
  onRemoveManual?(id: string): void;
}) {
  const model = useMemo(() => {
    const byDate = new Map<string, ParsedExam[]>();
    const monthCounts = new Map<string, number>();
    const unplaced: StudentExam[] = [];
    exams.forEach((exam, index) => {
      const parsed = parseExamDate(exam.date);
      if (!parsed) {
        unplaced.push(exam);
        return;
      }
      const item: ParsedExam = {
        key: `${index}:${parsed.dateKey}:${exam.time}:${exam.courseName}`,
        index,
        exam,
        ...parsed,
      };
      const list = byDate.get(parsed.dateKey);
      if (list) list.push(item);
      else byDate.set(parsed.dateKey, [item]);
      monthCounts.set(parsed.monthKey, (monthCounts.get(parsed.monthKey) ?? 0) + 1);
    });
    for (const list of byDate.values()) {
      list.sort((a, b) => a.exam.time.localeCompare(b.exam.time) || a.exam.courseName.localeCompare(b.exam.courseName));
    }
    const examMonths = [...monthCounts.keys()].sort();
    return { byDate, monthCounts, examMonths, unplaced };
  }, [exams]);

  const defaultMonth = useMemo(() => {
    if (model.examMonths.length) return model.examMonths[0];
    const now = new Date();
    return toMonthKey(now.getFullYear(), now.getMonth() + 1);
  }, [model.examMonths]);

  const [monthKey, setMonthKey] = useState(defaultMonth);
  const [hoveredKey, setHoveredKey] = useState<string | null>(null);
  const [activeKey, setActiveKey] = useState<string | null>(null);

  useEffect(() => {
    setMonthKey(defaultMonth);
    setHoveredKey(null);
    setActiveKey(null);
  }, [termId, defaultMonth]);

  const [year, month] = monthKey.split('-').map(Number);

  const monthOptions = useMemo(() => {
    const set = new Set(model.examMonths);
    set.add(monthKey);
    return [...set].sort();
  }, [model.examMonths, monthKey]);

  const cells = useMemo(() => {
    const first = new Date(year, month - 1, 1);
    const startOffset = (first.getDay() + 6) % 7;
    const daysInMonth = new Date(year, month, 0).getDate();
    const total = Math.ceil((startOffset + daysInMonth) / 7) * 7;
    const today = todayKey();
    const result: CalendarCell[] = [];
    for (let i = 0; i < total; i++) {
      const date = new Date(year, month - 1, 1 - startOffset + i);
      const y = date.getFullYear(), m = date.getMonth() + 1, d = date.getDate();
      const dateKey = `${y}-${pad(m)}-${pad(d)}`;
      result.push({
        dateKey,
        year: y,
        month: m,
        day: d,
        outside: m !== month,
        today: dateKey === today,
        row: Math.floor(i / 7),
        col: i % 7,
        exams: model.byDate.get(dateKey) ?? [],
      });
    }
    return result;
  }, [year, month, model.byDate]);

  const monthExamCount = model.monthCounts.get(monthKey) ?? 0;
  const active = useMemo(() => {
    if (!activeKey) return undefined;
    for (const cell of cells) {
      const found = cell.exams.find(item => item.key === activeKey);
      if (found) return { item: found, weekday: weekdays[cell.col] };
    }
    return undefined;
  }, [activeKey, cells]);

  return (
    <section
      className="cs-calendar cs-exam-calendar"
      aria-label="考试日历视图"
      onKeyDown={event => {
        if (event.key === 'Escape') {
          setHoveredKey(null);
          setActiveKey(null);
        }
      }}
    >
      <div className="cs-calendar-toolbar">
        <div>
          <strong>{semesterName(termId)}考试日历</strong>
          <span aria-live="polite" aria-atomic="true">
            {year} 年 {month} 月 · 本月 {monthExamCount} 场考试 · 全学期共 {exams.length} 场
          </span>
        </div>
        <div className="cs-exam-month-nav">
          <button
            type="button"
            className="secondary"
            aria-label="上一月"
            onClick={() => setMonthKey(current => shiftMonth(current, -1))}
          >
            上一月
          </button>
          <select
            aria-label="考试月份"
            value={monthKey}
            onChange={event => setMonthKey(event.target.value)}
          >
            {monthOptions.map(option => {
              const [y, m] = option.split('-').map(Number);
              const count = model.monthCounts.get(option) ?? 0;
              return (
                <option key={option} value={option}>
                  {y} 年 {m} 月{count ? `（${count} 场）` : ''}
                </option>
              );
            })}
          </select>
          <button
            type="button"
            className="secondary"
            aria-label="下一月"
            onClick={() => setMonthKey(current => shiftMonth(current, 1))}
          >
            下一月
          </button>
        </div>
      </div>
      <p className="cs-calendar-hint">
        悬停日程查看考试详情，点击或聚焦可固定在下方查看，按 Esc 收起。
      </p>
      <div className="cs-exam-calendar-frame" role="region" aria-label={`${year}年${month}月考试日历`}>
        <div className="cs-exam-calendar-board">
          <div className="cs-exam-calendar-header" aria-hidden="true">
            {weekdays.map(label => (
              <span key={label}>{label}</span>
            ))}
          </div>
          <div className="cs-exam-calendar-grid">
            {cells.map(cell => (
              <div
                key={cell.dateKey}
                className={`cs-exam-day${cell.outside ? ' is-outside' : ''}${cell.today ? ' is-today' : ''}${cell.exams.length ? ' has-exams' : ''}`}
                data-date={cell.dateKey}
              >
                <span className="cs-exam-day-num">
                  {cell.outside ? `${cell.month}/${cell.day}` : cell.day}
                </span>
                {!!cell.exams.length && (
                  <div className="cs-exam-events">
                    {cell.exams.map(item => (
                      <div
                        key={item.key}
                        className={`cs-exam-event-wrap${hoveredKey === item.key ? ' is-hovered' : ''}`}
                        onMouseEnter={() => setHoveredKey(item.key)}
                        onMouseLeave={() => setHoveredKey(prev => (prev === item.key ? null : prev))}
                      >
                        <button
                          type="button"
                          className={`cs-exam-event cs-calendar-tone-${item.index % 4}${activeKey === item.key ? ' is-active' : ''}`}
                          aria-label={`${item.exam.courseName || '未知课程'}，${item.exam.date}，${item.exam.time || '时间未提供'}，${item.exam.room || '考场未提供'}`}
                          aria-pressed={activeKey === item.key}
                          onClick={() => setActiveKey(prev => (prev === item.key ? null : item.key))}
                          onFocus={() => setActiveKey(item.key)}
                        >
                          <span className="cs-exam-event-title">{item.exam.courseName || '未知课程'}</span>
                          {item.exam.time && <span className="cs-exam-event-time">{item.exam.time}</span>}
                        </button>
                        {hoveredKey === item.key && (
                          <div
                            role="tooltip"
                            className={`cs-exam-popover${cell.row === 0 ? ' is-below' : ''}${cell.col <= 1 ? ' is-left' : cell.col >= 5 ? ' is-right' : ''}`}
                          >
                            <strong>
                              {item.exam.courseName || '未知课程'}
                              {item.exam.manual && <span className="cs-exam-manual-tag">手动</span>}
                            </strong>
                            <p>日期：{item.exam.date}（{weekdays[cell.col]}）</p>
                            <p>时间：{item.exam.time || '未提供'}</p>
                            <p>考场：{item.exam.room || '未提供'}</p>
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      </div>
      {active && (
        <aside className="cs-calendar-details" aria-live="polite" aria-label="考试详情">
          <div>
            <strong>
              {active.item.exam.courseName || '未知课程'}
              {active.item.exam.manual && <span className="cs-exam-manual-tag">手动</span>}
            </strong>
            <p>
              {active.item.exam.date}（{active.weekday}）· {active.item.exam.time || '时间未提供'} ·{' '}
              {active.item.exam.room || '考场未提供'}
            </p>
          </div>
          <div className="cs-exam-detail-actions">
            {active.item.exam.manual && active.item.exam.id && onRemoveManual && (
              <button
                type="button"
                className="link-button"
                aria-label={`删除手动考试 ${active.item.exam.courseName || '未知课程'}`}
                onClick={() => {
                  onRemoveManual(active.item.exam.id!);
                  setActiveKey(null);
                }}
              >
                删除
              </button>
            )}
            <button
              type="button"
              className="link-button"
              aria-label="收起考试详情"
              onClick={() => setActiveKey(null)}
            >
              收起
            </button>
          </div>
        </aside>
      )}
      {!monthExamCount && (
        <p className="panel-note">
          {year} 年 {month} 月暂无考试安排{model.examMonths.length ? '，可切换上方月份查看。' : '。'}
        </p>
      )}
      {!!model.unplaced.length && (
        <section className="cs-calendar-unplaced" aria-label="日期待确认考试">
          <h4>
            日期待确认 <span>{model.unplaced.length}</span>
          </h4>
          {model.unplaced.map((exam, index) => (
            <article key={index}>
              <strong>{exam.courseName || '未知课程'}</strong>
              <p>
                {exam.date || '日期未提供'} · {exam.time || '时间未提供'} · {exam.room || '考场未提供'}
              </p>
            </article>
          ))}
        </section>
      )}
    </section>
  );
}
