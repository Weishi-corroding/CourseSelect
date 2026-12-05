import { describe, expect, it } from "vitest";
import fixture from "../../postman/mocks/academic/student-table.json";
import {
  parseStudentCourseTable,
  matchStudentCourses,
} from "../../typescript/src/student-table";
import { semesterCode } from "../../typescript/src/semester";

describe("student course table parser", () => {
  it("fills identifiers and credit only from matching course names and teachers in the supplied semester catalog", () => {
    const rows = parseStudentCourseTable(fixture);
    const section = {
      cttId: "88001",
      classNo: "3",
      courseCode: "C880",
      courseName: "虚构历史课程",
      teacher: "测试教师",
      capacity: 20,
      enrolled: 10,
      applied: 0,
      scope: "",
      campus: "松江",
      schedule: [],
    };
    const catalog = {
      info: { termId: 88, termName: "2026秋", recordedAt: "" },
      courses: [
        { code: "C880", name: "虚构历史课程", credit: "2", department: "" },
      ],
      sections: {
        C880: [section, { ...section, cttId: "88002", teacher: "其他教师" }],
      },
    };
    const match = matchStudentCourses(rows, catalog);
    expect(match.courses[0]).toMatchObject({
      courseCode: "C880",
      cttId: "88001",
      classNo: "3",
      credit: "2",
    });
    expect(match.courses[0].schedule).toEqual(rows[0].schedule);
    const ambiguous = matchStudentCourses(rows, {
      ...catalog,
      sections: {
        C880: [section, { ...section, cttId: "88003", classNo: "4" }],
      },
    });
    expect(ambiguous.courses[0]).toMatchObject({
      courseCode: "C880",
      cttId: "",
      classNo: "",
      credit: "2",
    });
    expect(ambiguous.ambiguous).toBe(1);
    expect(rows[0].cttId).toBe("");
  });
  it("combines rowspan grid courses and unscheduled list records without inventing identifiers", () => {
    const courses = parseStudentCourseTable(fixture);
    expect(courses).toHaveLength(3);
    expect(courses.find((c) => c.courseName === "虚构历史课程")).toMatchObject({
      courseCode: "",
      cttId: "",
      classNo: "",
      credit: "",
      teacher: "测试教师",
      schedule: [
        { weeks: "1-16周", time: "周一.1.2.3节", classroom: "松1101" },
        { weeks: "9-16周", time: "周二.1节", classroom: "松1103" },
      ],
    });
    expect(
      courses.find((c) => c.courseName === "虚构交替课程")?.schedule,
    ).toEqual([{ weeks: "1-8周", time: "周二.1.2节", classroom: "松1102" }]);
    expect(courses.find((c) => c.courseCode === "UNSCHEDULED")).toMatchObject({
      cttId: "99001",
      classNo: "1",
      schedule: [],
    });
  });
  it("recognizes an authoritative empty timetable", () => {
    const input = structuredClone(fixture);
    input.list = [];
    input.content =
      "<table><tr><td>节</td><td>星期一</td><td>星期二</td><td>星期三</td><td>星期四</td><td>星期五</td><td>星期六</td><td>星期日</td></tr><tr><td>一节</td>" +
      "<td></td>".repeat(7) +
      "</tr></table>";
    expect(parseStudentCourseTable(input)).toEqual([]);
  });
  it.each([
    null,
    { success: false },
    { success: true, list: [], content: "<table></table>" },
  ])(
    "does not interpret an invalid response as an empty semester: %j",
    (value) => {
      expect(() => parseStudentCourseTable(value)).toThrow();
    },
  );
  it("retains unrecognized course text rather than silently losing a lesson", () => {
    const value = {
      ...fixture,
      content: fixture.content.replace(
        "虚构历史课程 1-16周 测试教师 松1101",
        "待排定时间课程",
      ),
    };
    expect(
      parseStudentCourseTable(value).find(
        (c) => c.courseName === "待排定时间课程",
      )?.schedule[0].weeks,
    ).toBe("");
  });
  it("maps numeric semester IDs to the official academic-year form fields", () => {
    expect([85, 88, 89, 27, 71].map(semesterCode)).toEqual([
      "20252026s",
      "20262027a",
      "20262027s",
      "20182019s",
      "20172018s",
    ]);
  });
  it.each([86, 87, 90, 0, NaN])("does not invent a semester code for %s", (termId) => {
    expect(() => semesterCode(termId)).toThrow("教务学期表");
  });
});
