import { describe, expect, it, vi } from 'vitest';
import { catalogPage, filterClassSections, lessonTime } from './src/catalog';
import { CourseSelectManager } from './src/manager';
import { AcademicClient } from './src/client';
import { CookieJar } from 'tough-cookie';
import { catalogMeta, bundledCatalog } from './src/snapshot';
import type { CourseSelectView, Section } from './src/types';

const section: Section = { cttId: '294277', classNo: '1', courseCode: '130101', courseName: '数据结构', teacher: '教师', capacity: 95, enrolled: 89, applied: 0, scope: '', campus: '松江', schedule: [
  { weeks: '1-16周', time: '周二.3.4节', classroom: '松1346' }, { weeks: '1-16周', time: '周三.5.6节', classroom: '延101' },
] };
const filters = { teacher: '', campus: '', available: false, day: 0, period: 0 };

describe('portable course catalog', () => {
  it('requires campus, weekday and period on the same lesson', () => {
    expect(filterClassSections([section], { ...filters, campus: '松江', day: 3, period: 5 })).toEqual([]);
    expect(filterClassSections([section], { ...filters, campus: '延安路', day: 3, period: 5 })).toHaveLength(1);
    expect(filterClassSections([section], { ...filters, day: 2, period: 5 })).toEqual([]);
  });
  it('uses admitted counts instead of applications and parses period gaps', () => {
    expect(filterClassSections([section, { ...section, cttId: '2', enrolled: 95 }], { ...filters, available: true })).toEqual([section]);
    expect(lessonTime('周一.1.2.5.6节')).toEqual({ day: 1, periods: [1, 2, 5, 6] });
  });
  it('paginates courses and includes courses past the old 100-course limit', () => {
    const courses = Array.from({ length: 125 }, (_, index) => ({ code: String(index).padStart(3, '0'), name: `课程${index}`, credit: '3', department: '学院' }));
    const page = catalogPage(courses, '', 7, 20, 'code');
    expect(page.total).toBe(125); expect(page.pages).toBe(7); expect(page.courses.map(course => course.code)).toEqual(['120', '121', '122', '123', '124']);
    expect(catalogPage(courses, '124', 99, 20, 'code').courses[0].code).toBe('124');
  });
  it('invalidates old reversed-count caches without writing or making a network request', async () => {
    const write = vi.fn(), fetcher = vi.fn();
    const state = { version: 1, accounts: [], currentAccount: '', termId: 89, courses: [], sections: { '130101': [section] }, tasks: [], drops: {} };
    const manager = new CourseSelectManager({ storage: { read: async () => structuredClone(state), write }, fetch: fetcher, notify: async () => {} });
    const view = await manager.dispatch<CourseSelectView>('/state');
    expect(view.courses).toHaveLength(1643); expect(Object.values(view.sections).flat()).toHaveLength(2997); expect(view.termId).toBe(89);
    expect(view.sections['130101'].map(s => s.enrolled)).toEqual([89, 95, 81, 70]);
    expect(write).not.toHaveBeenCalled(); expect(fetcher).not.toHaveBeenCalled();
  });
  it('queries all snapshot teachers before expanding and reloads without login or HTTP', async () => {
    const fetcher = vi.fn();
    const manager = new CourseSelectManager({ storage: { read: async () => undefined, write: async () => {} }, fetch: fetcher, notify: async () => {} });
    const view = await manager.dispatch<CourseSelectView>('/catalog', { termId: 89 });
    const result = catalogPage(view.courses, '130101', 1, 20, 'code', view.sections, { ...filters, teacher: '冯向阳', available: true });
    expect(result.courses.map(c => c.code)).toEqual(['130101']);
    expect(fetcher).not.toHaveBeenCalled();
  });
  it('preserves explicitly refreshed sections when the snapshot revision is unchanged', async () => {
    const catalog = bundledCatalog(); catalog.sections['130101'][0].enrolled = 94;
    const state = { version: 1, sectionFormat: 2, catalogRevision: catalogMeta.revision, accounts: [], currentAccount: '', termId: 89, ...catalog, tasks: [], drops: {} };
    const manager = new CourseSelectManager({ storage: { read: async () => state, write: async () => {} }, fetch: vi.fn(), notify: async () => {} });
    const view = await manager.dispatch<CourseSelectView>('/state');
    expect(view.sections['130101'][0].enrolled).toBe(94);
  });
  it('keeps the course catalog semester separate when refreshing the enrolled timetable', async () => {
    const selected = vi.spyOn(AcademicClient.prototype, 'selected').mockResolvedValue({ courses: [], termId: 88 });
    try {
      const state = { version: 1, sectionFormat: 2, accounts: [{ id: 'fixture', username: 'fixture', cookies: new CookieJar().serializeSync(), selected: [] }], currentAccount: 'fixture', termId: 89, courses: [], sections: {}, tasks: [], drops: {} };
      const fetcher = vi.fn();
      const manager = new CourseSelectManager({ storage: { read: async () => structuredClone(state), write: async () => {} }, fetch: fetcher, notify: async () => {} });
      const view = await manager.dispatch<CourseSelectView>('/selected');
      expect(view.termId).toBe(89); expect(view.accounts[0].timetable!.termId).toBe(88);
      expect(fetcher).not.toHaveBeenCalled();
    } finally { selected.mockRestore(); }
  });
});
