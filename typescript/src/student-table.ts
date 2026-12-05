import { load } from "cheerio";
import type { Schedule, SelectedCourse } from "./types";
import type { SavedSemesterCatalog } from "./semester-catalogs";
import { teachingWeeks } from './timetable';

const normalized = (value: string) =>
  value.normalize("NFKC").replace(/\s+/g, "").toLowerCase();

/** Expand to individual lessons so split/merged rows and equivalent week ranges match. */
function scheduleSignature(schedule: Schedule[]): Set<string> | undefined {
  if (!schedule.length) return;
  const signature = new Set<string>();
  try {
    for (const lesson of schedule) {
      const room = normalized(lesson.classroom);
      const time = lesson.time.normalize('NFKC').replace(/\s+/g, '');
      const match = /^(?:星期|周)([一二三四五六日天])[.．,:：、]?(?:第)?([\d.．,，、\-—–~至]+)节?$/.exec(time);
      if (!room || !match) return;
      const day = match[1] === '天' ? '日' : match[1];
      const periods = new Set<number>();
      for (const part of match[2].replace(/[.．]+$/, '').split(/[.．,，、]+/)) {
        const range = /^(\d{1,2})(?:[-—–~至](\d{1,2}))?$/.exec(part);
        if (!range) return;
        const first = Number(range[1]), last = Number(range[2] ?? range[1]);
        if (first < 1 || last > 13 || first > last) return;
        for (let period = first; period <= last; period++) periods.add(period);
      }
      for (const week of teachingWeeks(lesson.weeks))
        for (const period of periods) signature.add(JSON.stringify([day, week, period, room]));
    }
  } catch { return; }
  return signature.size ? signature : undefined;
}
export function matchStudentCourses(
  courses: SelectedCourse[],
  catalog?: SavedSemesterCatalog,
) {
  let matched = 0,
    ambiguous = 0,
    unmatched = 0;
  const rows = courses.map((row) => {
    const candidates =
      catalog?.courses.filter((course) =>
        row.courseCode
          ? course.code === row.courseCode
          : normalized(course.name) === normalized(row.courseName),
      ) ?? [];
    const sections = candidates.flatMap((course) =>
      (catalog?.sections[course.code] ?? []).filter((section) => {
        if (row.cttId) return section.cttId === row.cttId;
        const teachers = section.teacher
          .split(/[,，、;；/\s]+/)
          .map(normalized);
        return (
          !!row.teacher &&
          (normalized(section.teacher) === normalized(row.teacher) ||
            teachers.includes(normalized(row.teacher)))
        );
      }),
    );
    let unique = [
      ...new Map(sections.map((section) => [section.cttId, section])).values(),
    ];
    if (unique.length > 1 && !row.cttId) {
      const expected = scheduleSignature(row.schedule);
      if (expected) {
        const exact = unique.filter(section => {
          const actual = scheduleSignature(section.schedule);
          return !!actual && actual.size === expected.size && [...expected].every(slot => actual.has(slot));
        });
        if (exact.length === 1) unique = exact;
      }
    }
    const course =
      candidates.length === 1
        ? candidates[0]
        : unique.length === 1
          ? candidates.find((course) => course.code === unique[0].courseCode)
          : undefined;
    const section = unique.length === 1 ? unique[0] : undefined;
    const result = {
      ...row,
      courseCode: row.courseCode || course?.code || "",
      credit: row.credit || course?.credit || "",
      cttId: row.cttId || section?.cttId || "",
      classNo: row.classNo || section?.classNo || "",
    };
    if (result.cttId && result.courseCode) matched++;
    else if (unique.length > 1 || candidates.length > 1) ambiguous++;
    else unmatched++;
    return result;
  });
  return { courses: rows, matched, ambiguous, unmatched };
}

const text = (value: unknown) => (value == null ? "" : String(value).trim());
const periods = [
  "一",
  "二",
  "三",
  "四",
  "五",
  "六",
  "七",
  "八",
  "九",
  "十",
  "十一",
  "十二",
  "十三",
];

/** The upstream list contains unscheduled classes; scheduled courses are in the rowspan HTML grid. */
export function parseStudentCourseTable(payload: unknown): SelectedCourse[] {
  const data = payload as {
    success?: unknown;
    list?: unknown;
    content?: unknown;
  } | null;
  if (
    !data ||
    data.success !== true ||
    !Array.isArray(data.list) ||
    typeof data.content !== "string"
  )
    throw new Error("学生课表响应格式无法识别。");
  const $ = load(data.content, {}, false),
    table = $("table").first();
  const rows = table
    .find("tr")
    .filter((_, row) => $(row).closest("table")[0] === table[0]);
  const header = rows
    .first()
    .children("td,th")
    .map((_, cell) => $(cell).text().trim())
    .get();
  if (
    header.length !== 8 ||
    !header[1].includes("星期一") ||
    !header[7].includes("星期日")
  )
    throw new Error("学生课表缺少可识别的星期表头。");
  const courses = new Map<string, SelectedCourse>();
  const schedules = new Map<
    string,
    Map<
      string,
      { weeks: string; day: number; classroom: string; periods: Set<number> }
    >
  >();
  const occupied = Array(7).fill(0);
  let periodRows = 0;
  rows.slice(1).each((_, row) => {
    const cells = $(row).children("td,th");
    const label = cells.first().text().trim().replace(/第|节/g, "");
    const period = /^\d+$/.test(label)
      ? Number(label)
      : periods.indexOf(label) + 1;
    if (period < 1 || period > 13) throw new Error("学生课表节次无法识别。");
    periodRows++;
    let day = 0;
    cells.slice(1).each((_, cell) => {
      while (day < 7 && occupied[day] >= period) day++;
      const span = Number($(cell).attr("rowspan") ?? 1),
        columns = Number($(cell).attr("colspan") ?? 1);
      if (
        !Number.isInteger(span) ||
        span < 1 ||
        period + span > 14 ||
        !Number.isInteger(columns) ||
        columns < 1 ||
        day + columns > 7
      )
        throw new Error("学生课表合并单元格无效。");
      const content = $(cell).clone();
      content.find("script,style").remove();
      content.find("br").replaceWith("\n");
      const lines = content
        .text()
        .split(/\n+/)
        .map((line) => line.replace(/\s+/g, " ").trim())
        .filter(Boolean);
      for (let offset = 0; offset < columns; offset++) {
        const weekday = day + offset + 1;
        occupied[weekday - 1] = period + span - 1;
        for (const line of lines) {
          const match =
            /^(.*?)\s+(\d[\d\s,，、~至\-]*周(?:[（(]?[单双](?:周)?[)）]?)?)\s*(.*)$/.exec(
              line,
            );
          const name = match ? match[1] : line,
            weeks = match?.[2] ?? "";
          const [teacher = "", ...room] = (match?.[3] ?? "").split(/\s+/);
          const classroom = room.join(" "),
            key = JSON.stringify([name, teacher]);
          if (!courses.has(key))
            courses.set(key, {
              courseCode: "",
              courseName: name,
              classNo: "",
              cttId: "",
              teacher,
              credit: "",
              schedule: [],
            });
          const map = schedules.get(key) ?? new Map();
          schedules.set(key, map);
          const slotKey = JSON.stringify([weekday, weeks, classroom]);
          const slot = map.get(slotKey) ?? {
            weeks,
            day: weekday,
            classroom,
            periods: new Set<number>(),
          };
          for (let lesson = period; lesson < period + span; lesson++)
            slot.periods.add(lesson);
          map.set(slotKey, slot);
        }
      }
      day += columns;
    });
  });
  if (!periodRows) throw new Error("学生课表缺少节次数据。");
  for (const [key, course] of courses)
    course.schedule = [...schedules.get(key)!.values()].map((slot) => ({
      weeks: slot.weeks,
      time: `周${["一", "二", "三", "四", "五", "六", "日"][slot.day - 1]}.${[...slot.periods].sort((a, b) => a - b).join(".")}节`,
      classroom: slot.classroom,
    }));
  for (const row of data.list as Record<string, unknown>[]) {
    if (!row || typeof row !== "object" || !text(row.KCMC))
      throw new Error("未排课课程格式无法识别。");
    const key = JSON.stringify([text(row.KCMC), text(row.XM)]);
    const existing = courses.get(key);
    courses.set(key, {
      courseCode: text(row.KCBH),
      courseName: text(row.KCMC),
      teacher: text(row.XM),
      classNo: text(row.SZBH),
      cttId: text(row.ID),
      credit: text(row.XF),
      schedule: existing?.schedule ?? [],
      details: Object.fromEntries(
        Object.entries(row)
          .filter(
            ([key, value]) =>
              !/password|secret|token|cookie|authorization/i.test(key) &&
              ["string", "number", "boolean"].includes(typeof value),
          )
          .map(([key, value]) => [key, String(value)]),
      ),
    });
  }
  return [...courses.values()];
}
