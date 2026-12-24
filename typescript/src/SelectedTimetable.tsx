import { useEffect, useMemo, useState, type CSSProperties } from "react";
import type { Schedule, SelectedCourse } from "./types";
import { teachingPeriods } from "./timetable";
import { semesterName } from "./semester";

interface Lesson {
  key: string;
  course: SelectedCourse;
  courseIndex: number;
  day: number;
  start: number;
  end: number;
  weeks: number[];
  weekLabel: string;
  classroom: string;
}
interface PositionedLesson extends Lesson {
  lane: number;
  lanes: number;
  layer: number;
  conflict: boolean;
}
const days = ["周一", "周二", "周三", "周四", "周五"];
const weekend = /^(?:星期|周)[六日天]/;
const overlaps = (a: Lesson, b: Lesson) => a.start <= b.end && b.start <= a.end;

function positionDay(events: Lesson[]) {
  const sorted = [...events].sort(
    (a, b) =>
      a.start - b.start || b.end - a.end || a.courseIndex - b.courseIndex,
  );
  const positioned: PositionedLesson[] = [];
  let conflictPairs = 0;
  for (let first = 0; first < sorted.length; ) {
    let last = first + 1,
      end = sorted[first].end;
    while (last < sorted.length && sorted[last].start <= end) {
      end = Math.max(end, sorted[last].end);
      last++;
    }
    const group = sorted.slice(first, last),
      laneEnds: number[] = [];
    const entries = group.map((event, layer) => {
      let lane = laneEnds.findIndex((until) => until < event.start);
      if (lane < 0) lane = laneEnds.length;
      laneEnds[lane] = event.end;
      return { ...event, lane, layer, lanes: 1, conflict: false };
    });
    for (let a = 0; a < entries.length; a++)
      for (let b = a + 1; b < entries.length; b++) {
        if (
          entries[a].courseIndex !== entries[b].courseIndex &&
          overlaps(entries[a], entries[b]) &&
          entries[a].weeks.some((week) => entries[b].weeks.includes(week))
        ) {
          entries[a].conflict = entries[b].conflict = true;
          conflictPairs++;
        }
      }
    positioned.push(
      ...entries.map((event) => ({ ...event, lanes: laneEnds.length })),
    );
    first = last;
  }
  return { events: positioned, conflictPairs };
}

export default function SelectedTimetable({
  courses,
  termId,
}: {
  courses: SelectedCourse[];
  termId: number;
}) {
  const [week, setWeek] = useState(0),
    [day, setDay] = useState(0),
    [activeKey, setActiveKey] = useState<string>();
  useEffect(() => {
    setWeek(0);
    setDay(0);
    setActiveKey(undefined);
  }, [termId]);
  const model = useMemo(() => {
    const events: Lesson[] = [],
      unplaced: { course: SelectedCourse; schedule: Schedule[] }[] = [];
    let maxWeek = 0;
    courses.forEach((course, courseIndex) => {
      const unresolved: Schedule[] = [];
      const groups = new Map<
        string,
        {
          day: number;
          weeks: number[];
          weekLabel: string;
          classroom: string;
          periods: Set<number>;
        }
      >();
      for (const schedule of course.schedule) {
        try {
          if (weekend.test(schedule.time.normalize("NFKC").replace(/\s+/g, "")))
            continue;
          const periods = teachingPeriods(schedule);
          if (!periods.length) throw new Error("No periods");
          for (const slot of periods) {
            maxWeek = Math.max(maxWeek, ...slot.weeks);
            const key = JSON.stringify([
              slot.weekday,
              slot.weeks,
              schedule.classroom.trim(),
            ]);
            const group = groups.get(key) ?? {
              day: slot.weekday,
              weeks: slot.weeks,
              weekLabel: schedule.weeks,
              classroom: schedule.classroom,
              periods: new Set<number>(),
            };
            group.periods.add(slot.period);
            groups.set(key, group);
          }
        } catch {
          unresolved.push(schedule);
        }
      }
      for (const [key, group] of groups) {
        const periods = [...group.periods].sort((a, b) => a - b);
        for (let index = 0; index < periods.length; ) {
          const start = periods[index];
          let end = start;
          while (++index < periods.length && periods[index] === end + 1)
            end = periods[index];
          events.push({
            key: JSON.stringify([courseIndex, key, start, end]),
            course,
            courseIndex,
            day: group.day,
            start,
            end,
            weeks: group.weeks,
            weekLabel: group.weekLabel,
            classroom: group.classroom,
          });
        }
      }
      if (!course.schedule.length || unresolved.length)
        unplaced.push({ course, schedule: unresolved });
    });
    return { events, unplaced, maxWeek: maxWeek || 30 };
  }, [courses]);
  useEffect(() => {
    if (week > model.maxWeek) setWeek(0);
  }, [week, model.maxWeek]);
  const grid = useMemo(() => {
    const events = model.events.filter(
      (event) =>
        (!week || event.weeks.includes(week)) && (!day || event.day === day),
    );
    const visibleDays = days
      .map((label, index) => ({ label, number: index + 1 }))
      .filter((item) => !day || item.number === day);
    const columns = visibleDays.map((item) =>
      positionDay(events.filter((event) => event.day === item.number)),
    );
    return {
      columns,
      visibleDays,
      count: new Set(events.map((event) => event.courseIndex)).size,
      conflictPairs: columns.reduce(
        (sum, column) => sum + column.conflictPairs,
        0,
      ),
    };
  }, [model, week, day]);
  const active = grid.columns
    .flatMap((column) => column.events)
    .find((event) => event.key === activeKey);
  useEffect(() => {
    if (activeKey && !active) setActiveKey(undefined);
  }, [activeKey, active]);

  return (
    <section
      className="cs-calendar"
      aria-label="已选课程表视图"
      onKeyDown={(event) => {
        if (event.key === "Escape") setActiveKey(undefined);
      }}
    >
      <div className="cs-calendar-toolbar">
        <div>
          <strong>{semesterName(termId)}课程表</strong>
          <span role="status" aria-live="polite" aria-atomic="true">
            {week ? `第 ${week} 周` : "全部教学周"}
            {day ? ` · ${days[day - 1]}` : ""} · {grid.count} 门已排课课程
            {grid.conflictPairs ? ` · ${grid.conflictPairs} 组时间冲突` : ""}
          </span>
        </div>
        <label>
          教学周
          <select
            aria-label="课表教学周"
            value={week}
            onChange={(event) => setWeek(Number(event.target.value))}
          >
            <option value={0}>全部周次</option>
            {Array.from({ length: model.maxWeek }, (_, index) => (
              <option key={index + 1} value={index + 1}>
                第 {index + 1} 周
              </option>
            ))}
          </select>
        </label>
        <label>
          查看星期
          <select
            aria-label="课表星期"
            value={day}
            onChange={(event) => setDay(Number(event.target.value))}
          >
            <option value={0}>整周</option>
            {days.map((label, index) => (
              <option key={label} value={index + 1}>
                {label}
              </option>
            ))}
          </select>
        </label>
      </div>
      <p className="cs-calendar-hint">
        点击或聚焦卡片查看详情，按 Esc 收起。可按教学周或星期筛选课表。
      </p>
      <div
        className={`cs-calendar-scroll${grid.count ? "" : " is-empty"}`}
        tabIndex={0}
        role="region"
        aria-label={day ? `${days[day - 1]}课程表` : "工作日课程表"}
      >
        <div
          className={`cs-calendar-board${day ? " cs-calendar-single-day" : ""}`}
          style={{ "--cs-day-count": grid.visibleDays.length } as CSSProperties}
          aria-label={`${semesterName(termId)}已选课程表`}
        >
          <div className="cs-calendar-grid-header">
            <span>节次</span>
            {grid.visibleDays.map((item) => (
              <span key={item.number}>{item.label}</span>
            ))}
          </div>
          <div className="cs-calendar-grid-body">
            <div className="cs-calendar-time-axis" aria-hidden="true">
              {Array.from({ length: 13 }, (_, index) => (
                <div key={index}>
                  <strong>{index + 1}</strong>
                  <small>第 {index + 1} 节</small>
                </div>
              ))}
            </div>
            {grid.columns.map((column, columnIndex) => (
              <section
                className="cs-calendar-day-lane"
                aria-label={`${grid.visibleDays[columnIndex].label}课程`}
                key={grid.visibleDays[columnIndex].number}
              >
                <h4 className="cs-calendar-day-heading">
                  {grid.visibleDays[columnIndex].label}
                </h4>
                {!column.events.length && (
                  <p className="cs-calendar-day-empty">无课</p>
                )}
                {column.events.map((event) => {
                  const width =
                    event.lanes === 1
                      ? 100
                      : Math.max(56, 100 - (event.lanes - 1) * 26);
                  const left =
                    event.lanes === 1
                      ? 0
                      : (event.lane * (100 - width)) / (event.lanes - 1);
                  const periodLabel = `第 ${event.start}${event.end === event.start ? "" : `–${event.end}`} 节`;
                  const label = `${event.course.courseName}，${days[event.day - 1]}第${event.start}${event.end === event.start ? "" : `至${event.end}`}节，${event.weekLabel}，${event.course.teacher || "教师未提供"}，${event.classroom || "教室未提供"}${event.conflict ? "，与其他课程时间冲突" : ""}`;
                  return (
                    <button
                      key={event.key}
                      type="button"
                      aria-label={label}
                      aria-pressed={activeKey === event.key}
                      title={`${label}\n课程 ${event.course.courseCode || "未提供"} · 教学班 ${event.course.cttId || "未提供"}`}
                      onClick={() => setActiveKey(event.key)}
                      onFocus={() => setActiveKey(event.key)}
                      className={`cs-calendar-card cs-calendar-tone-${event.courseIndex % 4}${event.lanes > 1 ? " is-layered" : ""}${event.conflict ? " is-conflict" : ""}${event.end === event.start ? " is-short" : ""}${activeKey === event.key ? " is-active" : ""}`}
                      style={
                        {
                          "--card-start": event.start - 1,
                          "--card-span": event.end - event.start + 1,
                          "--card-left": `${left}%`,
                          "--card-width": `${width}%`,
                          "--card-layer": (event.layer % 20) + 1,
                        } as CSSProperties
                      }
                    >
                      <span className="cs-calendar-card-content">
                        <span className="cs-calendar-card-period">
                          {periodLabel}
                        </span>
                        {event.conflict && (
                          <span className="cs-calendar-conflict-mark">
                            冲突
                          </span>
                        )}
                        <strong className="cs-calendar-card-title">
                          {event.course.courseName}
                        </strong>
                        <span className="cs-calendar-card-person">
                          {event.course.teacher || "教师未提供"}
                        </span>
                        <span className="cs-calendar-card-room">
                          {event.classroom || "教室未提供"}
                        </span>
                        <span className="cs-calendar-weeks">
                          {event.weekLabel}
                        </span>
                        <span className="cs-calendar-card-meta">
                          {event.course.courseCode || "课程代码未提供"}
                          {event.course.classNo
                            ? ` · ${event.course.classNo}班`
                            : ""}
                          {event.course.credit
                            ? ` · ${event.course.credit}学分`
                            : ""}
                        </span>
                        <span className="cs-calendar-card-id">
                          教学班 {event.course.cttId || "未提供"}
                        </span>
                      </span>
                    </button>
                  );
                })}
              </section>
            ))}
          </div>
        </div>
      </div>
      {active && (
        <aside
          className="cs-calendar-details"
          aria-live="polite"
          aria-label="课程卡片详情"
        >
          <div>
            <strong>{active.course.courseName}</strong>
            <p>
              {days[active.day - 1]} · 第 {active.start}
              {active.end === active.start ? "" : `–${active.end}`} 节 ·{" "}
              {active.weekLabel} · {active.course.teacher || "教师未提供"} ·{" "}
              {active.classroom || "教室未提供"}
            </p>
            <small>
              课程 {active.course.courseCode || "未提供"} · 教学班{" "}
              {active.course.cttId || "未提供"}
              {active.course.classNo ? ` · ${active.course.classNo}班` : ""}
              {active.course.credit ? ` · ${active.course.credit}学分` : ""}
              {active.conflict ? " · 与其他课程存在同周时间冲突" : ""}
            </small>
          </div>
          <button
            type="button"
            className="link-button"
            aria-label="收起课程卡片详情"
            onClick={() => setActiveKey(undefined)}
          >
            收起
          </button>
        </aside>
      )}
      {!grid.count && (
        <p className="panel-note">
          {day
            ? `${days[day - 1]}${week ? `第 ${week} 周` : ""}暂无已排课课程。`
            : week
              ? "该教学周暂无已排课课程。"
              : "该学期暂无可排入课程表的课次。"}
        </p>
      )}
      {!!model.unplaced.length && (
        <section
          className="cs-calendar-unplaced"
          aria-label="未排课与时间待确认课程"
        >
          <h4>
            未排课与时间待确认 <span>{model.unplaced.length}</span>
          </h4>
          {model.unplaced.map(({ course, schedule }, index) => (
            <article key={index}>
              <strong>{course.courseName}</strong>
              <p>
                {course.teacher || "教师未提供"} ·{" "}
                {course.courseCode || "课程代码未提供"} · 教学班{" "}
                {course.cttId || "未提供"}
              </p>
              {schedule.length ? (
                schedule.map((lesson, index) => (
                  <small key={index}>
                    {lesson.weeks} {lesson.time} {lesson.classroom}
                  </small>
                ))
              ) : (
                <small>校方未提供固定上课时间。</small>
              )}
            </article>
          ))}
        </section>
      )}
    </section>
  );
}
