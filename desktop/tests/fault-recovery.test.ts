import { afterEach, expect, it, vi } from 'vitest';
import { DesktopRuntime, type DesktopView } from '../server/runtime';
import { AcademicClient } from '../../typescript/src/client';
import type { Section, SelectedCourse } from '../../typescript/src/types';

afterEach(() => vi.restoreAllMocks());
const section: Section = { cttId: '101', courseCode: 'C1', courseName: '虚构课程', classNo: '1', teacher: '教师', campus: '', scope: '', capacity: 30, enrolled: 10, applied: 0, schedule: [] };

it.each([false, true])('does not replay a lost selection response across ticks and restart, committed=%s', async committed => {
  let saved: unknown;
  let roster: SelectedCourse[] = [];
  vi.spyOn(AcademicClient.prototype, 'login').mockResolvedValue();
  vi.spyOn(AcademicClient.prototype, 'selected').mockImplementation(async () => ({ courses: structuredClone(roster), termId: 89 }));
  vi.spyOn(AcademicClient.prototype, 'access').mockResolvedValue({ success: true });
  const submit = vi.spyOn(AcademicClient.prototype, 'select').mockImplementation(async () => {
    if (committed) roster = [{ ...section, credit: '2' }];
    throw new TypeError('Simulated connection lost after submission');
  });
  const host = {
    storage: { read: async () => structuredClone(saved), write: async (value: unknown) => { saved = structuredClone(value); } },
    fetch: (async () => { throw new Error('Real HTTP forbidden'); }) as typeof fetch,
    notify: async () => {},
  };
  const catalog = { courses: [{ code: 'C1', name: section.courseName, credit: '2', department: '' }], sections: { C1: [section] } };
  const runtime = new DesktopRuntime(host, catalog);
  await runtime.dispatch('/login', { username: 'fictional', password: 'fixture', remember: true });
  await runtime.dispatch('/select', { cttId: section.cttId, termId: 89, confirm: true });
  const first = await runtime.dispatch<DesktopView>('/state');
  expect(first.tasks[0].state).toBe('uncertain');
  for (let i = 0; i < 4; i++) { await runtime.tick(); await runtime.drain(); }
  const restarted = new DesktopRuntime(host, catalog);
  await restarted.dispatch('/state');
  for (let i = 0; i < 4; i++) { await restarted.tick(); await restarted.drain(); }
  expect(submit).toHaveBeenCalledTimes(1);
  await restarted.dispatch('/selected');
  const checked = await restarted.dispatch<DesktopView>('/state');
  expect(checked.tasks[0].state).toBe(committed ? 'done' : 'uncertain');
  await restarted.tick(); await restarted.drain();
  expect(submit).toHaveBeenCalledTimes(1);
});
