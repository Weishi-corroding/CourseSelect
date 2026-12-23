import { describe, expect, it } from "vitest";
import fixture from "../../postman/mocks/academic/teaching-plan.json";
import { parseTeachingPlan } from "../../typescript/src/teaching-plan";

describe("teaching plan interpretation", () => {
  it("keeps parent and category credit requirements separate", () => {
    const plan = parseTeachingPlan(fixture);
    expect(plan.summary.requiredCreditTotal).toBe(14);
    expect(plan.categoryRequirements["体育类"].requiredCredit).toBe(3);
    expect(plan.categoryRequirements["体育类"].reportedScores).toBe(0);
    expect(plan.recordedCoursesByCategory["体育类"]).toHaveLength(1);
    expect(plan.categoriesByGroup["通识教育-必修课"]).toEqual(["体育类"]);
  });
  it("retains duplicate attempts, null grades, zero grades and textual grades without awarding credits", () => {
    const plan = parseTeachingPlan(fixture);
    expect(plan.summary).toMatchObject({
      scoreCourseCount: 4,
      scoreAttemptCount: 5,
      gradedAttemptCount: 4,
      ungradedAttemptCount: 1,
      gradedCourseCount: 3,
      ungradedOnlyCourseCount: 1,
      duplicateScoreCourseCodes: ["C001"],
      completedCredits: null,
    });
    expect(plan.scoresByCourse.C002[0].score).toBeNull();
    expect(plan.scoresByCourse.C003[0].score).toBe(0);
    expect(plan.scoresByCourse.C004[0]).toMatchObject({
      score: "免修",
      serverFlag: 7,
    });
    expect(plan.coursesByGroup["学科基础-必修课"][0]).toMatchObject({
      yearTerm: "1A",
      countsTowardCredit: true,
      countsTowardGpa: false,
    });
  });
  it("parses extra and social exam records without treating pending credit as completed", () => {
    const plan = parseTeachingPlan(fixture);
    expect(plan.extraCourses[0]).toMatchObject({
      code: "C005",
      credit: 3,
      score: null,
      yearOffset: 1,
      term: "a",
    });
    expect(plan.socialTests[0]).toEqual({
      name: "虚构社会考试",
      score: "400",
      date: "2026-06-01",
    });
    expect(plan.isArtMajor).toBe(false);
    expect(plan.creditReplacements).toEqual([]);
  });
  it("keeps unknown data and does not alias the supplied response", () => {
    const input = structuredClone(fixture),
      plan = parseTeachingPlan(input);
    input.futureField.preserved = false;
    expect(plan.raw.futureField).toEqual({ preserved: true });
    expect(plan.raw.tsCourses).not.toBe(input.tsCourses);
  });
  it("keeps missing credits unknown rather than reporting zero", () => {
    const input = structuredClone(fixture);
    (input.tsCourses.tsCredits as Record<string, unknown>)["学科基础-必修课"] =
      null;
    expect(parseTeachingPlan(input).summary.requiredCreditTotal).toBeNull();
  });
  it.each([null, [], { success: false }, { success: true, tsCourses: {} }])(
    "rejects failed or unrecognized responses: %j",
    (input) => {
      expect(() => parseTeachingPlan(input)).toThrow(/教学计划/);
    },
  );
  it("rejects malformed score tuples instead of silently losing records", () => {
    const input = structuredClone(fixture);
    input.tsCourses.crScores.C001 = [["20252026a", 80]];
    expect(() => parseTeachingPlan(input)).toThrow(/教学计划/);
  });
});
