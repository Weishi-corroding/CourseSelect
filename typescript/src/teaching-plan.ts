/** Read-only interpretation of initTSCourses. Unknown server fields remain in raw. */
export interface PlanCourse {
  code: string;
  name: string;
  credit: number | null;
  yearTerm: string;
  smallSort: string;
  direction: string;
  categoryDescription: string;
  countsTowardCredit: boolean | null;
  countsTowardGpa: boolean | null;
}
export interface PlanScoreAttempt {
  semester: string;
  score: number | string | null;
  credit: number | null;
  /** Fourth tuple item: meaning is not established by the supplied response. */
  serverFlag: unknown;
}
export interface TeachingPlan {
  groups: string[];
  categoryNames: string[];
  requiredCredits: Record<string, number | null>;
  coursesByGroup: Record<string, PlanCourse[]>;
  categoriesByGroup: Record<string, string[]>;
  recordedCoursesByCategory: Record<string, PlanCourse[]>;
  categoryRequirements: Record<
    string,
    {
      scope: string;
      requiredCredit: number | null;
      courses: PlanCourse[];
      /** Keep separate from earned credits: this field is zero in the sample. */
      reportedScores: number | null;
    }
  >;
  scoresByCourse: Record<string, PlanScoreAttempt[]>;
  extraCourses: Array<{
    id: unknown;
    code: string;
    name: string;
    credit: number | null;
    score: number | string | null;
    countsTowardGpa: boolean | null;
    yearOffset: number | null;
    term: string;
  }>;
  socialTests: Array<{
    name: string;
    score: number | string | null;
    date: string;
  }>;
  creditReplacements: unknown[];
  scgMap: Record<string, unknown>;
  isArtMajor: boolean | null;
  summary: {
    /** Only distinct parent groups; category requirements must not be added again. */
    requiredCreditTotal: number | null;
    scoreCourseCount: number;
    scoreAttemptCount: number;
    gradedAttemptCount: number;
    ungradedAttemptCount: number;
    gradedCourseCount: number;
    ungradedOnlyCourseCount: number;
    duplicateScoreCourseCodes: string[];
    /** No inferred graduation/credit-recognition policy. */
    completedCredits: null;
  };
  raw: Record<string, unknown>;
}

const invalid = (): never => {
  throw new Error("教学计划响应格式无效。");
};
const object = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : invalid();
const list = (value: unknown): unknown[] =>
  Array.isArray(value) ? value : invalid();
const text = (value: unknown): string =>
  value == null
    ? ""
    : typeof value === "string" || typeof value === "number"
      ? String(value).trim()
      : invalid();
const numeric = (value: unknown): number | null => {
  if (value == null || value === "") return null;
  if (!["number", "string"].includes(typeof value)) return invalid();
  const n = Number(value);
  return Number.isFinite(n) ? n : invalid();
};
const score = (value: unknown): number | string | null => {
  if (value == null || value === "") return null;
  if (
    typeof value === "string" ||
    (typeof value === "number" && Number.isFinite(value))
  )
    return value;
  return invalid();
};
const yesNo = (value: unknown): boolean | null =>
  value === "是" ? true : value === "否" ? false : null;
function mapValues<T>(
  value: unknown,
  parse: (v: unknown, key: string) => T,
): Record<string, T> {
  return Object.fromEntries(
    Object.entries(object(value)).map(([key, v]) => [key, parse(v, key)]),
  );
}
function course(value: unknown): PlanCourse {
  const v = object(value);
  const code = text(v.courseCode),
    name = text(v.courseName);
  if (!code || !name) return invalid();
  return {
    code,
    name,
    credit: numeric(v.credit),
    yearTerm: text(v.yearTerm),
    smallSort: text(v.smallSort),
    direction: text(v.courseDirection),
    categoryDescription: text(v.categoryDesc),
    countsTowardCredit: yesNo(v.joinCredit),
    countsTowardGpa: yesNo(v.joinScorePoint),
  };
}

export function parseTeachingPlan(value: unknown): TeachingPlan {
  const raw = object(structuredClone(value));
  if (raw.success !== true) throw new Error("教务系统未成功返回教学计划。");
  const ts = object(raw.tsCourses);
  const groups = list(ts.bigSortKinds).map(text);
  const requiredCredits = mapValues(ts.tsCredits, numeric);
  const scoresByCourse = mapValues(ts.crScores, (v) =>
    list(v).map((row) => {
      const tuple = list(row);
      if (tuple.length < 4 || !text(tuple[0])) return invalid();
      return {
        semester: text(tuple[0]),
        score: score(tuple[1]),
        credit: numeric(tuple[2]),
        serverFlag: tuple[3],
      };
    }),
  );
  const attempts = Object.values(scoresByCourse).flat();
  const required = [...new Set(groups)].map((group) => requiredCredits[group]);
  return {
    groups,
    categoryNames: list(ts.courseCategory ?? []).map(text),
    requiredCredits,
    // These two misspellings are the actual upstream keys.
    coursesByGroup: mapValues(ts.tsCourseMapNoCagegory, (v) =>
      list(v).map(course),
    ),
    categoriesByGroup: mapValues(ts.tsCourseMapWidthCategory ?? {}, (v) =>
      list(v).map(text),
    ),
    recordedCoursesByCategory: mapValues(ts.categorySCGMap ?? {}, (v) =>
      list(v).map(course),
    ),
    categoryRequirements: mapValues(ts.tsCategoryCourseMap ?? {}, (v, name) => {
      const category = object(v),
        scope = text(category.scope);
      return {
        scope,
        requiredCredit: requiredCredits[`${scope}-${name}`] ?? null,
        courses: list(category.courses).map(course),
        reportedScores: numeric(category.scores),
      };
    }),
    scoresByCourse,
    extraCourses: list(raw.otherScore ?? []).map((value) => {
      const row = object(value);
      return {
        id: row.ID ?? null,
        code: text(row.KCBH),
        name: text(row.KCMC),
        credit: numeric(row.XF),
        score: score(row.CJ),
        countsTowardGpa: yesNo(row.SFJRJD),
        yearOffset: numeric(row.DIFFYEAR),
        term: text(row.TERM),
      };
    }),
    socialTests: list(raw.socialTestScore ?? []).map((value) => {
      const row = object(value);
      return { name: text(row.LX), score: score(row.CJ), date: text(row.KSSJ) };
    }),
    creditReplacements: list(raw.creditReplacedSet ?? []),
    scgMap: object(ts.scgMap ?? {}),
    isArtMajor: typeof raw.isArtMajor === "boolean" ? raw.isArtMajor : null,
    summary: {
      requiredCreditTotal:
        required.length && required.every((n) => typeof n === "number")
          ? required.reduce<number>((sum, n) => sum + n!, 0)
          : null,
      scoreCourseCount: Object.keys(scoresByCourse).length,
      scoreAttemptCount: attempts.length,
      gradedAttemptCount: attempts.filter((a) => a.score !== null).length,
      ungradedAttemptCount: attempts.filter((a) => a.score === null).length,
      gradedCourseCount: Object.values(scoresByCourse).filter((rows) =>
        rows.some((row) => row.score !== null),
      ).length,
      ungradedOnlyCourseCount: Object.values(scoresByCourse).filter(
        (rows) => rows.length > 0 && rows.every((row) => row.score === null),
      ).length,
      duplicateScoreCourseCodes: Object.keys(scoresByCourse).filter(
        (key) => scoresByCourse[key].length > 1,
      ),
      completedCredits: null,
    },
    raw,
  };
}
