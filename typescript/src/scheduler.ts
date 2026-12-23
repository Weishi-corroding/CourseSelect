import { teachingSlots, type TeachingSlot } from './timetable';
import type { Section, SelectedCourse } from './types';

export interface SchedulerPreferences {
  avoidEarly?: boolean;
  avoidEvening?: boolean;
  avoidFriday?: boolean;
  preferredTeacher?: string;
  onlyAvailable?: boolean;
}
export interface SchedulePlan { sections: Section[]; penalty: number }
export interface SchedulerResult {
  plans: SchedulePlan[];
  exhaustive: boolean;
  visited: number;
  excluded: number;
  messages: string[];
}
export interface SchedulerInput {
  courseCodes: string[];
  sections: Record<string, Section[]>;
  fixedCourses?: SelectedCourse[];
  preferences?: SchedulerPreferences;
  maxNodes?: number;
}

export function slotsConflict(a: TeachingSlot[], b: TeachingSlot[]): boolean {
  return a.some(x => b.some(y => x.weekday === y.weekday
    && x.startMinute < y.endMinute && y.startMinute < x.endMinute
    && x.weeks.some(week => y.weeks.includes(week))));
}

function parseSlots(course: Pick<Section, 'schedule'>): TeachingSlot[] {
  if (!course.schedule.length) throw new Error('缺少上课时间');
  return course.schedule.flatMap(teachingSlots);
}

// Lower scores are preferred. Time penalties count actual teaching weeks.
function penalty(section: Section, slots: TeachingSlot[], preferences: SchedulerPreferences): number {
  const early = preferences.avoidEarly ? slots.reduce((sum, slot) => sum + (slot.startMinute < 9 * 60 ? slot.weeks.length : 0), 0) : 0;
  const evening = preferences.avoidEvening ? slots.reduce((sum, slot) => sum + (slot.endMinute > 18 * 60 ? slot.weeks.length : 0), 0) : 0;
  const friday = preferences.avoidFriday ? slots.reduce((sum, slot) => sum + (slot.weekday === 5 ? slot.weeks.length : 0), 0) : 0;
  const preferred = preferences.preferredTeacher?.trim();
  return early + evening + friday + (preferred && !section.teacher.includes(preferred) ? 100 : 0);
}

/** Produces the best ten plans within a bounded search. Never assumes unknown times are free. */
export function generateSchedules(input: SchedulerInput): SchedulerResult {
  const result: SchedulerResult = { plans: [], exhaustive: true, visited: 0, excluded: 0, messages: [] };
  const codes = [...new Set(input.courseCodes)];
  if (!codes.length || codes.length > 12) {
    result.messages.push('请选择 1–12 门课程。'); return result;
  }
  const preferences = input.preferences ?? {};
  const fixed = input.fixedCourses ?? [];
  let fixedSlots: TeachingSlot[][];
  try { fixedSlots = fixed.map(parseSlots); }
  catch { result.messages.push('已选课中存在无法识别的上课时间，请补齐后排课。'); return result; }
  if (fixed.some(course => codes.includes(course.courseCode))) {
    result.messages.push('待排课程包含已选课程，请先取消勾选相同课程。'); return result;
  }
  for (let i = 0; i < fixedSlots.length; i++) {
    if (fixedSlots.slice(0, i).some(slots => slotsConflict(slots, fixedSlots[i]!))) {
      result.messages.push('已有课表包含同周时间冲突，请先确认课表。'); return result;
    }
  }
  const groups = codes.map(code => {
    const seen = new Set<string>();
    const candidates = (input.sections[code] ?? []).flatMap(section => {
      if (section.courseCode !== code || !section.cttId || seen.has(section.cttId)) return [];
      seen.add(section.cttId);
      if (preferences.onlyAvailable && section.capacity <= section.enrolled) return [];
      try {
        const slots = parseSlots(section);
        if (fixedSlots.some(other => slotsConflict(slots, other))) return [];
        return [{ section, slots, penalty: penalty(section, slots, preferences) }];
      } catch { result.excluded++; return []; }
    }).sort((a, b) => a.penalty - b.penalty || a.section.cttId.localeCompare(b.section.cttId));
    if (!candidates.length) result.messages.push(`课程 ${code} 没有满足条件且时间可识别的教学班。`);
    return candidates;
  }).sort((a, b) => a.length - b.length);
  if (groups.some(group => !group.length)) return result;
  const rawLimit = input.maxNodes ?? 80000;
  const maxNodes = Number.isFinite(rawLimit) ? Math.max(1, Math.min(500000, Math.floor(rawLimit))) : 80000;
  const lower = Array(groups.length + 1).fill(0) as number[];
  for (let i = groups.length - 1; i >= 0; i--) lower[i] = lower[i + 1]! + groups[i]![0]!.penalty;
  const chosen: typeof groups[number] = [];
  function visit(index: number, score: number) {
    if (result.plans.length === 10 && score + lower[index]! >= result.plans[9]!.penalty) return;
    if (index === groups.length) {
      result.plans.push({ sections: chosen.map(item => item.section).sort((a,b) => codes.indexOf(a.courseCode) - codes.indexOf(b.courseCode)), penalty: score });
      result.plans.sort((a,b) => a.penalty - b.penalty);
      if (result.plans.length > 10) result.plans.pop();
      return;
    }
    for (const candidate of groups[index]!) {
      if (result.visited >= maxNodes) { result.exhaustive = false; return; }
      result.visited++;
      if (chosen.some(other => slotsConflict(other.slots, candidate.slots))) continue;
      chosen.push(candidate); visit(index + 1, score + candidate.penalty); chosen.pop();
      if (!result.exhaustive) return;
    }
  }
  visit(0, 0);
  if (!result.plans.length) result.messages.push(result.exhaustive
    ? '未找到无冲突方案，请减少课程或放宽余量筛选。'
    : '搜索上限内尚未找到方案，请减少课程或放宽余量筛选后重试。');
  return result;
}
