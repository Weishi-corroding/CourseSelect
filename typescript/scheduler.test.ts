import { describe, expect, it } from 'vitest';
import { generateSchedules } from './src/scheduler';
import type { Section, SelectedCourse } from './src/types';

function section(code: string, id: string, time = '周一.1.2节', weeks = '1-16周', teacher = '甲'): Section {
  return { courseCode: code, courseName: code, cttId: id, classNo: id, teacher, capacity: 30, enrolled: 0, applied: 0, campus: '松江', scope: '', schedule: [{ time, weeks, classroom: '' }] };
}
const selected = (value: Section): SelectedCourse => ({ ...value, credit: '2' });

describe('bounded schedule planning', () => {
  it('allows odd/even weeks and preserves gaps in dotted periods', () => {
    const a = section('a', 'a', '周一.1.2.5.6节', '1-16单周');
    const b = section('b', 'b', '周一.1.2节', '1-16双周');
    const c = section('c', 'c', '周一.3.4节');
    expect(generateSchedules({ courseCodes: ['a', 'b', 'c'], sections: { a: [a], b: [b], c: [c] } }).plans).toHaveLength(1);
    expect(generateSchedules({ courseCodes: ['a', 'b'], sections: { a: [a], b: [{ ...b, schedule: a.schedule }] } }).plans).toHaveLength(0);
  });
  it('protects fixed courses and rejects unknown or duplicate enrolled courses', () => {
    const a = section('a', 'a'), b = section('b', 'b');
    expect(generateSchedules({ courseCodes: ['b'], sections: { b: [b] }, fixedCourses: [selected(a)] }).plans).toEqual([]);
    expect(generateSchedules({ courseCodes: ['a'], sections: { a: [a] }, fixedCourses: [selected(a)] }).messages.join()).toContain('已选课程');
    expect(generateSchedules({ courseCodes: ['b'], sections: { b: [b] }, fixedCourses: [{ ...selected(a), schedule: [] }] }).messages.join()).toContain('无法识别');
  });
  it('excludes incomplete schedules, full sections, and repeated section ids', () => {
    const a = section('a', 'a', '周一.3.4节');
    const missing = { ...a, cttId: 'missing', schedule: [] };
    const full = { ...a, cttId: 'full', enrolled: 30 };
    const result = generateSchedules({ courseCodes: ['a', 'a'], sections: { a: [a, a, missing, full] }, preferences: { onlyAvailable: true } });
    expect(result.excluded).toBe(1); expect(result.plans).toHaveLength(1);
    expect(result.plans[0]!.sections).toEqual([a]);
  });
  it('ranks teacher and timetable preferences and returns only ten plans', () => {
    const choices = Array.from({ length: 25 }, (_, i) => section('a', String(i), i % 2 ? '周五.1.2节' : '周二.10.11节', '1-16周', i === 24 ? '乙' : '甲'));
    const result = generateSchedules({ courseCodes: ['a'], sections: { a: choices }, preferences: { preferredTeacher: '乙', avoidFriday: true, avoidEarly: true, avoidEvening: true } });
    expect(result.plans).toHaveLength(10); expect(result.plans[0]!.sections[0]!.cttId).toBe('24');
    expect(result.plans.map(plan => plan.penalty)).toEqual([16, ...Array(9).fill(116)]);
  });
  it('reports a truncated search without claiming infeasibility or optimality', () => {
    const result = generateSchedules({ courseCodes: ['a', 'b'], sections: { a: [section('a', 'a')], b: [section('b', 'b', '周二.1.2节')] }, maxNodes: 1 });
    expect(result.exhaustive).toBe(false); expect(result.visited).toBe(1); expect(result.plans).toEqual([]);
  });
  it('matches an independent exhaustive weekly-period oracle', () => {
    const groups = Array.from({ length: 4 }, (_, code) => Array.from({ length: 4 }, (_, i) => section(String(code), `${code}-${i}`, `周${'一二三四'[(code + i) % 4]}.1.2节`, i % 2 ? '1-16单周' : '1-16双周', i === 3 ? '乙' : '甲')));
    const oracle: number[] = [];
    for (const a of groups[0]!) for (const b of groups[1]!) for (const c of groups[2]!) for (const d of groups[3]!) {
      const values = [a,b,c,d];
      const occupied = new Set<string>(); let valid = true;
      for (const value of values) {
        const day = value.schedule[0]!.time.slice(0, 2), odd = value.schedule[0]!.weeks.includes('单');
        for (let week = odd ? 1 : 2; week <= 16; week += 2) {
          const key = `${day}-${week}`;
          if (occupied.has(key)) valid = false;
          occupied.add(key);
        }
      }
      if (valid) oracle.push(values.reduce((score, value) => score + (value.teacher === '乙' ? 0 : 100), 0));
    }
    const result = generateSchedules({ courseCodes: ['0', '1', '2', '3'], sections: Object.fromEntries(groups.map((group, index) => [String(index), group])), preferences: { preferredTeacher: '乙' } });
    expect(result.exhaustive).toBe(true);
    expect(result.plans.map(plan => plan.penalty)).toEqual(oracle.sort((a,b) => a-b).slice(0,10));
  });
});

