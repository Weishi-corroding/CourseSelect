import { describe, expect, it, vi } from "vitest";
import { adjacentSemester, semesterCode, semesterName, semesters } from "../../typescript/src/semester";
import { AcademicClient } from "../../typescript/src/client";
import studentTable from "../../postman/mocks/academic/student-table.json";

describe("official semester IDs", () => {
  it("skips missing IDs and follows chronology when IDs move backwards", () => {
    expect(adjacentSemester(88, -1)).toBe(85);
    expect(adjacentSemester(85, 1)).toBe(88);
    expect(adjacentSemester(72, -1)).toBe(27);
    expect(adjacentSemester(26, -1)).toBe(71);
    expect(adjacentSemester(71, 1)).toBe(26);
    expect(adjacentSemester(89, 1)).toBeUndefined();
    expect(adjacentSemester(58, -1)).toBeUndefined();
    expect(adjacentSemester(86, 1)).toBe(89);
    expect(semesterName(87)).toBe("学期 87");
  });
  it("keeps unique IDs and codes in chronological order", () => {
    expect(new Set(semesters.map(([id]) => id)).size).toBe(semesters.length);
    const codes = semesters.map(([, code]) => code);
    expect(new Set(codes).size).toBe(codes.length);
    expect(codes).toEqual([...codes].sort().reverse());
  });
  it("posts the official ID and academic year for 2026 spring", async () => {
    const wire = vi.fn<typeof fetch>(async () => Response.json(studentTable));
    await expect(new AcademicClient(wire).selectedSemester("202500001", 85)).resolves.toHaveLength(3);
    expect(wire).toHaveBeenCalledTimes(1);
    const fields = new URLSearchParams(String(wire.mock.calls[0][1]?.body));
    expect(fields.get("yearTermId")).toBe("85");
    expect(fields.get("yearTermName")).toBe("20252026s");
    expect(semesterCode(85)).toBe("20252026s");
  });
  it.each([86, 87])("rejects nonexistent historical semester %s before requesting a timetable", async (termId) => {
    const wire = vi.fn<typeof fetch>();
    await expect(new AcademicClient(wire).selectedSemester("202500001", termId)).rejects.toMatchObject({ code: "ACADEMIC_INPUT" });
    expect(wire).not.toHaveBeenCalled();
  });
});
