import data from './catalog-snapshot.json';
import type { Course, Section } from './types';

export const catalogMeta = data.meta;
export function bundledCatalog() {
  const courses = new Map<string, Course>();
  const sections: Record<string, Section[]> = {};
  for (const row of data.rows) {
    courses.set(row.code, { code: row.code, name: row.name, credit: row.credit, department: row.department });
    (sections[row.code] ??= []).push({ cttId: row.id, classNo: row.classNo, courseCode: row.code, courseName: row.name,
      teacher: row.teacher, capacity: row.capacity, enrolled: row.enrolled, applied: row.applied, scope: row.scope, campus: row.campus,
      schedule: row.schedule.map(({ weeks, time, classroom }) => ({ weeks, time, classroom })) });
  }
  return { courses: [...courses.values()], sections };
}
