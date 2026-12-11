import type { CourseSelectView } from './types';
import { semesterName } from './semester';

type CatalogSource = Pick<CourseSelectView, 'termId' | 'courses' | 'sections' | 'catalogInfo'>;
const text = (value: unknown) => String(value ?? '').trim();
const count = (value: number) => Number.isFinite(value) && value >= 0 ? value : null;

/** Export only catalog fields; never serialize the surrounding account/task state. */
export function catalogDocument(source: CatalogSource, info = source.catalogInfo) {
  const courses = source.courses.map(course => ({
    code: text(course.code), name: text(course.name), credit: text(course.credit), department: text(course.department),
  }));
  const sections = Object.fromEntries(courses
    .filter(course => Object.hasOwn(source.sections, course.code))
    .map(course => [course.code, source.sections[course.code].map(section => ({
      cttId: text(section.cttId), classNo: text(section.classNo), courseCode: course.code, courseName: course.name,
      teacher: text(section.teacher), campus: text(section.campus), scope: text(section.scope),
      capacity: count(section.capacity), enrolled: count(section.enrolled), applied: count(section.applied),
      schedule: section.schedule.map(item => ({ weeks: text(item.weeks), time: text(item.time), classroom: text(item.classroom) })),
    }))]));
  return {
    version: 1,
    termId: source.termId,
    catalogInfo: { termId: source.termId, termName: semesterName(source.termId), recordedAt: text(info?.recordedAt) },
    exportedAt: new Date().toISOString(),
    counts: { courses: courses.length, cachedCourses: Object.keys(sections).length, sections: Object.values(sections).reduce((sum, rows) => sum + rows.length, 0) },
    courses,
    sections,
  };
}

export function downloadCatalog(source: CatalogSource, info = source.catalogInfo) {
  const data = JSON.stringify(catalogDocument(source, info), null, 2) + '\n';
  const url = URL.createObjectURL(new Blob([data], { type: 'application/json;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = `courseselect-catalog-term-${source.termId}.json`;
  document.body.append(link);
  try { link.click(); }
  finally { link.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000); }
}
