import { load } from 'cheerio';
import type { Schedule, Section, SelectedCourse } from './types';
const text = (value: unknown) => value === null || value === undefined ? '' : String(value).trim();
const number = (value: unknown) => Number.isFinite(Number(value)) ? Number(value) : 0;
export function campus(classroom: string, scope = '') {
  if (/^松|松江|大学生体育中心|刘翔体育场|学院楼|图文|化工楼|复材大楼|综合实验楼|工程训练中心/.test(classroom)) return '松江';
  if (/^延|延安路|^[1-4]教|逸夫楼|^逸\d|^中[南北]|^3[北南主]|旭日楼|管理楼|IECB/.test(classroom)) return '延安路';
  return scope.includes('松江') ? '松江' : scope.includes('延安路') ? '延安路' : '';
}
export function parseSections(html: string, courseCode: string, courseName = ''): Section[] {
  const $ = load(html), result: Section[] = [];
  $('tr').each((_, row) => {
    if ($(row).children('th').length) return;
    const cells = $(row).children('td'); if (cells.length < 10) return;
    const t = (index: number) => cells.eq(index).text().trim();
    const schedule: Schedule[] = [];
    cells.eq(10).find('table tr').each((_, line) => { const values = $(line).children('td'); if (values.length >= 2) schedule.push({ weeks: values.eq(0).text().trim(), time: values.eq(1).text().trim(), classroom: values.eq(2).text().trim() }); });
    if (!/^\d+$/.test(t(3))) return;
    result.push({ courseCode: t(0) || courseCode, courseName: t(1) || courseName, cttId: t(3), classNo: t(4), capacity: number(t(5)), enrolled: number(t(6)), applied: number(t(7)), scope: t(8), teacher: t(9), schedule,
      campus: campus(schedule.map(s => s.classroom).join(' '), t(8)) });
  });
  return result;
}
export function selectedRows(payload: unknown): Record<string, unknown>[] {
  if (Array.isArray(payload)) return payload as Record<string, unknown>[];
  if (!payload || typeof payload !== 'object') throw new Error('已选课程响应格式无法识别。');
  const data = payload as Record<string, unknown>;
  if (data.success === false || data.success === 'false') throw new Error('教务系统拒绝了查询，请检查当前登录状态。');
  // enrollCourses is authoritative even when empty; selectedCourses is a preference list.
  for (const key of ['enrollCourses', 'aaData', 'data', 'rows', 'result', 'courses', 'list', 'object']) {
    if (Array.isArray(data[key])) return data[key] as Record<string, unknown>[];
    if (data[key] && typeof data[key] === 'object') return selectedRows(data[key]);
  }
  if (['courseCode', 'kcbh', 'cttId', 'classNo'].some(key => key in data)) return [data];
  throw new Error('已选课程响应缺少可识别的课程列表，已停止处理。');
}
export function parseSelected(payload: unknown): SelectedCourse[] {
  return selectedRows(payload).map(row => ({ courseCode: text(row.courseCode ?? row.kcbh), courseName: text(row.courseName ?? row.kcmc),
    classNo: text(row.classNo), cttId: text(row.cttId ?? row.jxbdm), teacher: text(row.teachName ?? row.techName), credit: text(row.credit ?? row.xf),
    schedule: [1, 2, 3, 4].flatMap(i => row[`classTime${i}`] || row[`useWeek${i}`] ? [{ weeks: text(row[`useWeek${i}`]), time: text(row[`classTime${i}`]), classroom: text(row[`classRoom${i}`]) }] : []) }));
}
export function selectionResult(value: unknown): 'accepted' | 'captcha' | 'already' | 'rejected' | 'uncertain' {
  if (value === true) return 'accepted';
  if (value && typeof value === 'object') {
    const data = value as Record<string, unknown>;
    if (data.msg === 'F' || data.capType === 'Empty') return 'captcha';
    if (/已经选了|不允许再次选择/.test(text(data.msg ?? data.message))) return 'already';
    return data.success === true ? 'accepted' : data.success === false || data.success === 'false' ? 'rejected' : 'uncertain';
  }
  return /已经选了|不允许再次选择/.test(text(value)) ? 'already' : value === false || value === 'false' ? 'rejected' : 'uncertain';
}
