import type { Course, Schedule, Section } from './types';

export function detectCampus(classroom: string, scope = '') {
  if (/^松|松江|大学生体育中心|刘翔体育场|学院楼|图文|化工楼|复材大楼|综合实验楼|工程训练中心/.test(classroom)) return '松江';
  if (/^延|延安路|^[1-4]教|逸夫楼|^逸\d|^中[南北]|^3[北南主]|旭日楼|管理楼|IECB/.test(classroom)) return '延安路';
  return scope.includes('松江') ? '松江' : scope.includes('延安路') ? '延安路' : '';
}

export interface ClassFilters { teacher: string; campus: string; available: boolean; day: number; period: number }
export function lessonTime(time: string) {
  const match = /(?:周|星期)([一二三四五六日天])\s*[.．:：、\s]\s*([\d.．、,，\s-]+)节/.exec(time);
  if (!match) return { day: 0, periods: [] as number[] };
  const periods = new Set<number>();
  for (const part of match[2].split(/[.．、,，\s]+/).filter(Boolean)) {
    const range = /^(\d+)-(\d+)$/.exec(part);
    const start = Number(range ? range[1] : part), end = Number(range ? range[2] : part);
    if (start < 1 || end > 13 || start > end) return { day: 0, periods: [] as number[] };
    for (let i = start; i <= end; i++) periods.add(i);
  }
  return { day: '一二三四五六日'.indexOf(match[1].replace('天', '日')) + 1, periods: [...periods] };
}

export function filterClassSections(sections: Section[], filters: ClassFilters) {
  const teacher = filters.teacher.trim().toLowerCase();
  return sections.filter(section => {
    if (teacher && !section.teacher.toLowerCase().includes(teacher)) return false;
    if (filters.available && section.capacity <= section.enrolled) return false;
    const campusMatches = (value: string) => !filters.campus || (filters.campus === 'unknown' ? !value : filters.campus === value);
    const matches = (slot: Schedule) => {
      const time = lessonTime(slot.time);
      return campusMatches(detectCampus(slot.classroom, section.scope)) && (!filters.day || filters.day === time.day) && (!filters.period || time.periods.includes(filters.period));
    };
    if (filters.day || filters.period) return section.schedule.some(matches);
    return !filters.campus || (section.schedule.length ? section.schedule.some(matches) : campusMatches(section.campus));
  });
}

export function catalogPage(courses: Course[], query: string, page: number, size: number, sort: string, sections: Record<string, Section[]> = {}, filters?: ClassFilters) {
  const keyword = query.trim().toLowerCase();
  const filtered = (code: string) => filters ? filterClassSections(sections[code] ?? [], filters) : sections[code] ?? [];
  const active = filters && (filters.teacher.trim() || filters.campus || filters.available || filters.day || filters.period);
  const matches = courses.filter(course => `${course.code} ${course.name}`.toLowerCase().includes(keyword) && (!active || filtered(course.code).length > 0));
  const compare = new Intl.Collator('zh-CN', { numeric: true });
  const seats = (code: string) => Math.max(0, ...filtered(code).map(section => section.capacity - section.enrolled));
  matches.sort((a, b) => (sort === 'seats' ? seats(b.code) - seats(a.code) : sort === 'name' ? compare.compare(a.name, b.name) : 0) || compare.compare(a.code, b.code));
  const pages = Math.max(1, Math.ceil(matches.length / size)), current = Math.max(1, Math.min(page, pages));
  return { total: matches.length, page: current, pages, courses: matches.slice((current - 1) * size, current * size) };
}
