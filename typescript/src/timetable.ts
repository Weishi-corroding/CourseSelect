import type { SavedTimetable, SelectedCourse, Schedule } from './types';

const DAY = 86400000;
// DHU published bell times, also used by XxtSign/server/import-timetable.ts.
// https://jw.dhu.edu.cn/2020/0831/c9979a250547/page.psp
const BELLS = [[495,540],[540,585],[605,650],[650,695],[780,825],[825,870],[890,935],[935,980],[980,1025],[1080,1125],[1125,1170],[1190,1235],[1235,1280]];
export interface TeachingSlot { weekday: number; weeks: number[]; startMinute: number; endMinute: number }
export interface TimetableCourse { key: string; course: SelectedCourse; state: 'active' | 'ended' | 'unknown'; slots: TeachingSlot[]; endsAt: number | null; reason: string }
export function validateSemester(anchorMonday: string, anchorWeek: number) {
  const date = Date.parse(anchorMonday + 'T00:00:00+08:00');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(anchorMonday) || !Number.isFinite(date)
    || new Date(date + 8 * 3600000).toISOString().slice(0,10) !== anchorMonday || new Date(date + 8 * 3600000).getUTCDay() !== 1
    || !Number.isInteger(anchorWeek) || anchorWeek < 1 || anchorWeek > 30) throw new Error('请设置有效的周一日期及 1–30 的对应教学周。');
  return { anchorMonday, anchorWeek };
}
export function teachingWeeks(value: string): number[] {
  // Parse each comma-separated clause separately so mixed odd/even ranges stay correct.
  const normalized = value.normalize('NFKC').replace(/\s+/g, '').replace(/[（]/g,'(').replace(/[）]/g,')');
  const result = new Set<number>();
  for (const clause of normalized.split(/[,，、;；]+/)) {
    const match = clause.match(/^(\d{1,2})(?:[-—–~至](\d{1,2}))?(?:周)?(?:\(?([单双])(?:周)?\)?)?(?:周)?$/);
    if (!match) throw new Error('无法识别教学周次。');
    const first = Number(match[1]), last = Number(match[2] ?? match[1]);
    if (first < 1 || last > 30 || first > last) throw new Error('教学周次超出范围。');
    for (let week = first; week <= last; week++) if (!match[3] || week % 2 === (match[3] === '单' ? 1 : 0)) result.add(week);
  }
  if (!result.size) throw new Error('未提供有效的教学周次。');
  return [...result].sort((a,b) => a-b);
}
export function teachingSlots(schedule: Schedule): TeachingSlot[] {
  const weeks = teachingWeeks(schedule.weeks);
  const value = schedule.time.normalize('NFKC').replace(/\s+/g,'');
  const match = value.match(/^(?:星期|周)([一二三四五六日天])(?:[.．,:：、])?(?:第)?([\d.．,，、\-—–~至]+)节?$/);
  if (!match) throw new Error('无法识别上课星期或节次。');
  const weekday = match[1] === '天' ? 7 : '一二三四五六日'.indexOf(match[1]!) + 1;
  const periods = new Set<number>();
  for (const part of match[2]!.replace(/[.．]+$/,'').split(/[.．,，、]+/)) {
    const range = part.match(/^(\d{1,2})(?:[-—–~至](\d{1,2}))?$/);
    if (!range) throw new Error('无法识别节次。');
    const first = Number(range[1]), last = Number(range[2] ?? range[1]);
    if (first < 1 || last > BELLS.length || first > last) throw new Error('节次超出范围。');
    for (let n = first; n <= last; n++) periods.add(n);
  }
  // Dotted periods enumerate lessons. Preserve gaps rather than monitoring through them.
  const groups: number[][] = [];
  for (const n of [...periods].sort((a,b)=>a-b)) { const group = groups.at(-1); if (group && group.at(-1) === n-1) group.push(n); else groups.push([n]); }
  return groups.map(group => ({ weekday, weeks, startMinute: BELLS[group[0]!-1]![0]!, endMinute: BELLS[group.at(-1)!-1]![1]! }));
}
export function timetableCourseKey(course: SelectedCourse) { return `${course.courseCode}:${course.cttId}:${course.classNo}`; }
export function teachingPeriods(schedule: Schedule) {
  return teachingSlots(schedule).flatMap(slot => BELLS.flatMap(([start, end], index) =>
    start! >= slot.startMinute && end! <= slot.endMinute
      ? [{ weekday: slot.weekday, period: index + 1, weeks: slot.weeks }] : []));
}
export function projectTimetable(timetable: SavedTimetable, now = Date.now()): TimetableCourse[] {
  if (!timetable.termId || !timetable.anchorMonday) throw new Error('请先保存本学期课表并设置学期周次。');
  validateSemester(timetable.anchorMonday, timetable.anchorWeek);
  const firstMonday = Date.parse(timetable.anchorMonday + 'T00:00:00+08:00') - (timetable.anchorWeek - 1) * 7 * DAY;
  return timetable.courses.map(course => {
    const key = timetableCourseKey(course);
    try {
      if (!course.schedule.length) throw new Error('缺少上课周次和时间，请在教务系统补齐课表。');
      const slots = course.schedule.flatMap(teachingSlots);
      const endsAt = Math.max(...slots.map(slot => firstMonday + ((slot.weeks.at(-1)! - 1) * 7 + slot.weekday - 1) * DAY + slot.endMinute * 60000));
      return { key, course, slots, endsAt, state: now < endsAt ? 'active' : 'ended', reason: '' };
    } catch (error) { return { key, course, slots: [], endsAt: null, state: 'unknown', reason: (error as Error).message }; }
  });
}
