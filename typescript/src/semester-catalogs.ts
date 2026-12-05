import type { Course, Section } from "./types";

export interface SavedSemesterCatalog {
  courses: Course[];
  sections: Record<string, Section[]>;
  info: { termId: number; termName: string; recordedAt: string };
}
export type SemesterCatalogs = Record<string, SavedSemesterCatalog>;

/** Missing archives are legacy single-semester data; malformed archives must not be overwritten. */
export function readSemesterCatalogs(value: unknown): SemesterCatalogs {
  if (value === undefined) return {};
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("多学期课程数据无法读取，原数据已保留。");
  for (const [key, entry] of Object.entries(value)) {
    const term = Number(key);
    if (
      !Number.isInteger(term) ||
      term < 1 ||
      term > 10000 ||
      String(term) !== key ||
      !entry ||
      typeof entry !== "object" ||
      !Array.isArray(entry.courses) ||
      !entry.sections ||
      typeof entry.sections !== "object" ||
      Array.isArray(entry.sections) ||
      !Object.values(entry.sections).every(Array.isArray) ||
      entry.info?.termId !== term ||
      typeof entry.info.termName !== "string" ||
      typeof entry.info.recordedAt !== "string"
    )
      throw new Error("多学期课程数据无法读取，原数据已保留。");
  }
  return value as SemesterCatalogs;
}
