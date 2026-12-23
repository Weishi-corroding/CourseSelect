import { CookieJar } from "tough-cookie";
import { parseSections } from "../../typescript/src/parser";
import { detectCampus } from "../../typescript/src/catalog";
import type { Course, Section } from "../../typescript/src/types";
import type { State, DesktopTask } from "./runtime";
const object = (value: unknown): Record<string, any> => {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("配置格式无效，未导入。");
  return value as Record<string, any>;
};
const array = (value: unknown): any[] => {
  if (!Array.isArray(value)) throw new Error("配置列表格式无效，未导入。");
  return value;
};
const text = (value: unknown) => String(value ?? "").trim();
const count = (value: unknown) => {
  const n = Number(value ?? 0);
  if (!Number.isFinite(n) || n < 0) throw new Error("课程人数无效。");
  return n;
};
const safe = (key: string) => {
  if (!key || ["__proto__", "constructor", "prototype"].includes(key))
    throw new Error("配置标识无效。");
  return key;
};

export function decodeCatalog(value: unknown): {
  termId: number;
  courses: Course[];
  sections: Record<string, Section[]>;
} {
  const data = object(value),
    termId = Number(data.termId ?? data.meta?.termId ?? data.meta?.term_id);
  if (!Number.isInteger(termId) || termId < 1 || termId > 10000)
    throw new Error("课程文件必须包含有效学期编号。");
  let courses: Course[] = [];
  const sections: Record<string, Section[]> = {};
  const push = (row: Section) => {
    safe(row.courseCode);
    if (!/^\d{1,16}$/.test(row.cttId)) throw new Error("教学班编号无效。");
    row.capacity = count(row.capacity);
    row.enrolled = count(row.enrolled);
    row.applied = count(row.applied);
    (sections[row.courseCode] ??= []).push(row);
  };
  if (Array.isArray(data.rows)) {
    const map = new Map<string, Course>();
    for (const r of data.rows) {
      map.set(safe(text(r.code)), {
        code: text(r.code),
        name: text(r.name),
        credit: text(r.credit),
        department: text(r.department),
      });
      push({
        cttId: text(r.id),
        classNo: text(r.classNo),
        courseCode: text(r.code),
        courseName: text(r.name),
        teacher: text(r.teacher),
        capacity: count(r.capacity),
        enrolled: count(r.enrolled),
        applied: count(r.applied),
        scope: text(r.scope),
        campus: text(r.campus),
        schedule: array(r.schedule).map((s) => ({
          weeks: text(s.weeks),
          time: text(s.time),
          classroom: text(s.classroom),
        })),
      });
    }
    courses = [...map.values()];
  } else {
    for (const raw of array(data.courses)) {
      const course = {
        code: safe(text(raw.code ?? raw.kcbh)),
        name: text(raw.name ?? raw.kcmc),
        credit: text(raw.credit ?? raw.xf),
        department: text(raw.department ?? raw.orgname),
      };
      courses.push(course);
      if (data.sections) {
        for (const row of array(data.sections[course.code] ?? []))
          push({
            cttId: text(row.cttId),
            classNo: text(row.classNo),
            courseCode: course.code,
            courseName: course.name,
            teacher: text(row.teacher),
            capacity: count(row.capacity),
            enrolled: count(row.enrolled),
            applied: count(row.applied),
            scope: text(row.scope),
            campus: text(row.campus),
            schedule: array(row.schedule).map((s) => ({
              weeks: text(s.weeks),
              time: text(s.time),
              classroom: text(s.classroom),
            })),
          });
      } else if (raw.timetable?.raw_html) {
        for (const row of parseSections(
          raw.timetable.raw_html,
          course.code,
          course.name,
        ))
          push(row);
      } else {
        const canonical =
          raw.timetable?.count_schema === 2 || data.meta?.count_schema === 2;
        for (const row of array(raw.timetable?.classes ?? [])) {
          const schedule = array(row.schedule ?? []).map((s) => ({
            weeks: text(s.weeks),
            time: text(s.time ?? s.time_slot),
            classroom: text(s.classroom),
          }));
          push({
            cttId: text(row.cttId),
            classNo: text(row.classNo),
            courseCode: course.code,
            courseName: course.name,
            teacher: text(row.teacher_name ?? row.teacher),
            capacity: count(row.maxCnt),
            enrolled: count(canonical ? row.enrollCnt : row.applyCnt),
            applied: count(canonical ? row.applyCnt : row.enrollCnt),
            scope: text(row.selection_scope),
            campus: detectCampus(
              schedule.map((s) => s.classroom).join(" "),
              text(row.selection_scope),
            ),
            schedule,
          });
        }
      }
    }
  }
  if (
    courses.length > 40000 ||
    Object.values(sections).flat().length > 100000 ||
    new Set(courses.map((c) => c.code)).size !== courses.length
  )
    throw new Error("课程文件过大或课程代码重复。");
  const ids = Object.values(sections)
    .flat()
    .map((s) => s.cttId);
  if (new Set(ids).size !== ids.length)
    throw new Error("课程文件含重复教学班编号。");
  return { termId, courses, sections };
}

export function importLegacy(
  state: State,
  files: Record<string, unknown>,
  now: number,
): State {
  if (files["courses_full.json"])
    Object.assign(state, decodeCatalog(files["courses_full.json"]));
  const accountsData = files["accounts.json"];
  const accounts = accountsData
    ? array(
        Array.isArray(accountsData)
          ? accountsData
          : object(accountsData).accounts,
      )
    : [];
  const cookies = files["cookies.json"] ? object(files["cookies.json"]) : {};
  const plans = files["courses.json"] ? object(files["courses.json"]) : {};
  const drops = files["delete_courses.json"]
    ? object(files["delete_courses.json"])
    : {};
  if (accounts.length > 500) throw new Error("账号数量过多。");
  for (const raw of accounts) {
    const username = text(raw.username),
      name = text(raw.name || raw.username);
    if (
      !username ||
      username.length > 128 ||
      !name ||
      name.length > 100 ||
      String(raw.password ?? "").length > 512
    )
      throw new Error("账号字段无效。");
    let account = state.accounts.find((a) => a.username === username);
    if (state.accounts.some((a) => a.id !== account?.id && a.name === name))
      throw new Error("存在重复显示名称，请先修改旧配置。");
    if (!account) {
      account = {
        id: crypto.randomUUID(),
        name,
        username,
        cookies: new CookieJar().serializeSync()!,
        selected: [],
        expired: true,
      };
      state.accounts.push(account);
    }
    account.name = name;
    if (raw.password) account.password = String(raw.password);
    const cookie = cookies[name];
    if (cookie !== undefined) {
      if (typeof cookie !== "string" || cookie.length > 32000)
        throw new Error("旧 Cookie 格式无效。");
      // Imported raw cookie strings require a fresh login on the chosen connection.
      account.cookies = new CookieJar().serializeSync()!;
      account.expired = true;
    }
  }
  for (const [name, values] of Object.entries(plans)) {
    const account =
      state.accounts.find((a) => a.name === name) ??
      (() => {
        throw new Error("待选计划引用不存在的选课人。");
      })();
    for (const raw of array(values)) {
      const key = text(raw);
      if (!/^\d{1,16}$/.test(key)) throw new Error("待选课程编号无效。");
      if (
        state.tasks.some(
          (t) =>
            t.accountId === account.id &&
            t.section.cttId === key &&
            t.mode !== "drop" &&
            t.state !== "done",
        )
      )
        continue;
      const section = Object.values(state.sections)
        .flat()
        .find((s) => s.cttId === key) ?? {
        cttId: key,
        courseCode: "",
        courseName: "手工课程",
        classNo: "",
        teacher: "",
        capacity: 0,
        enrolled: 0,
        applied: 0,
        scope: "",
        campus: "",
        schedule: [],
      };
      state.tasks.push(makeTask(account.id, section, now));
    }
  }
  for (const [name, values] of Object.entries(drops)) {
    const account =
      state.accounts.find((a) => a.name === name) ??
      (() => {
        throw new Error("待退计划引用不存在的选课人。");
      })();
    for (const value of array(values)) {
      const courseCode = safe(text(value.courseCode)),
        classNo = text(value.classNo);
      if (!classNo || classNo.length > 16) throw new Error("待退班序无效。");
      if (
        state.tasks.some(
          (t) =>
            t.accountId === account.id &&
            t.mode === "drop" &&
            t.current?.courseCode === courseCode &&
            t.current.classNo === classNo &&
            t.state !== "done",
        )
      )
        continue;
      const section = {
        cttId: "",
        courseCode,
        classNo,
        courseName: courseCode,
        teacher: "",
        capacity: 0,
        enrolled: 0,
        applied: 0,
        scope: "",
        campus: "",
        schedule: [],
      };
      const task = makeTask(account.id, section, now);
      task.mode = "drop";
      task.current = { ...section, credit: "" };
      state.tasks.push(task);
    }
  }
  const settings = files["settings.json"] ? object(files["settings.json"]) : {};
  if (typeof settings.dark_mode === "boolean")
    state.settings.theme = settings.dark_mode ? "dark" : "light";
  if (
    typeof settings.push_token === "string" &&
    settings.push_token.length <= 256
  )
    state.settings.pushToken = settings.push_token;
  state.currentAccount ||= state.accounts[0]?.id ?? "";
  return state;
}
function makeTask(
  accountId: string,
  section: Section,
  now: number,
): DesktopTask {
  return {
    id: crypto.randomUUID(),
    accountId,
    section,
    candidates: [section],
    mode: "pickup",
    kind: "select",
    state: "paused",
    interval: 1,
    nextAt: now,
    message: "导入的计划，等待手动确认启动。",
    attempts: 0,
    updatedAt: now,
    prerequisites: [],
    failures: 0,
  };
}
