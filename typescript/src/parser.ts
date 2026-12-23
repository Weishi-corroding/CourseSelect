import { load } from 'cheerio';
import type { Schedule, Section, SelectedCourse } from './types';
import { detectCampus as campus } from './catalog';
export { campus };
const text = (value: unknown) => value === null || value === undefined ? '' : String(value).trim();
const number = (value: unknown) => Number.isFinite(Number(value)) ? Number(value) : 0;
export function parseSections(html: string, courseCode: string, courseName = ''): Section[] {
  // The endpoint returns bare <tr> rows; document parsing discards their cells.
  const $ = load(html, {}, false), result: Section[] = [];
  $('tr').each((_, row) => {
    if ($(row).children('th').length) return;
    const cells = $(row).children('td'); if (cells.length < 10) return;
    const t = (index: number) => cells.eq(index).text().trim();
    const schedule: Schedule[] = [];
    cells.eq(10).find('table tr').each((_, line) => { const values = $(line).children('td'); if (values.length >= 2) schedule.push({ weeks: values.eq(0).text().trim(), time: values.eq(1).text().trim(), classroom: values.eq(2).text().trim() }); });
    if (!/^\d+$/.test(t(3))) return;
    // Official HTML columns: capacity, applications, enrollments (not the legacy Python JSON keys).
    result.push({ courseCode: t(0) || courseCode, courseName: t(1) || courseName, cttId: t(3), classNo: t(4), capacity: number(t(5)), enrolled: number(t(7)), applied: number(t(6)), scope: t(8), teacher: t(9), schedule,
      campus: campus(schedule.map(s => s.classroom).join(' '), t(8)) });
  });
  return result;
}
export function selectedRows(payload: unknown): Record<string, unknown>[] {
  if (Array.isArray(payload)) return payload as Record<string, unknown>[];
  if (!payload || typeof payload !== 'object') throw new Error('已选课程响应格式无法识别。');
  const data = payload as Record<string, unknown>;
  if (data.success === false || data.success === 'false') throw new Error('教务系统拒绝了查询，请检查当前登录状态。');
  // enrollCourses is authoritative even when empty; selectedCourses contains applications, not enrollments.
  for (const key of ['enrollCourses', 'aaData', 'data', 'rows', 'result', 'courses', 'list', 'object']) {
    if (Array.isArray(data[key])) return data[key] as Record<string, unknown>[];
    if (data[key] && typeof data[key] === 'object') return selectedRows(data[key]);
  }
  if (['courseCode', 'kcbh', 'cttId', 'classNo'].some(key => key in data)) return [data];
  throw new Error('已选课程响应缺少可识别的课程列表，已停止处理。');
}
export function parseSelected(payload: unknown): SelectedCourse[] {
  return selectedRows(payload).map(row => ({ courseCode: text(row.courseCode ?? row.kcbh ?? row.crCode ?? row.courseNo), courseName: text(row.courseName ?? row.kcmc ?? row.crName ?? row.courseNm),
    classNo: text(row.classNo ?? row.bjh ?? row.classNum), cttId: text(row.cttId ?? row.jxbdm ?? row.courseId), teacher: text(row.teachName ?? row.techName ?? row.teacherName ?? row.teacher ?? row.jsxm), credit: text(row.credit ?? row.xf),
    category: text(row.catetory ?? row.courseAttr ?? row.courseType ?? row.kcsx), className: text(row.className ?? row.teachingClass ?? row.bjmc),
    details: Object.fromEntries(Object.entries(row).filter(([key, value]) => key.length <= 100 && !/password|secret|token|cookie|authorization/i.test(key) && ['string', 'number', 'boolean'].includes(typeof value)).map(([key, value]) => [key, String(value).slice(0, 4000)])),
    schedule: [1, 2, 3, 4].flatMap(i => row[`classTime${i}`] || row[`useWeek${i}`] ? [{ weeks: text(row[`useWeek${i}`]), time: text(row[`classTime${i}`]), classroom: text(row[`classRoom${i}`]) }] : []) }));
}
export function parseApplications(payload: unknown): SelectedCourse[] | undefined {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return undefined;
  const data = payload as Record<string, unknown>;
  if (!Object.hasOwn(data, 'selectedCourses')) return undefined;
  if (!Array.isArray(data.selectedCourses)) throw new Error('已申请课程响应格式无法识别。');
  return parseSelected(data.selectedCourses);
}
export function selectionMessage(value: unknown): string {
  const message = (field: unknown): string => typeof field === 'string' ? field.trim()
    : Array.isArray(field) ? field.map(message).filter(Boolean).join('；') : '';
  if (!value || typeof value !== 'object' || Array.isArray(value)) return message(value);
  const data = value as Record<string, unknown>;
  return message(data.msg) || message(data.message);
}
export function selectionResult(value: unknown): 'accepted' | 'captcha' | 'already' | 'rejected' | 'uncertain' {
  if (value === true) return 'accepted';
  if (value && typeof value === 'object') {
    const data = value as Record<string, unknown>;
    const message = selectionMessage(data);
    if (message === 'F' || data.capType === 'Empty') return 'captcha';
    if (/已经选了|不允许再次选择/.test(message)) return 'already';
    return data.success === true ? 'accepted' : data.success === false || data.success === 'false' ? 'rejected' : 'uncertain';
  }
  return /已经选了|不允许再次选择/.test(text(value)) ? 'already' : value === false || value === 'false' ? 'rejected' : 'uncertain';
}
