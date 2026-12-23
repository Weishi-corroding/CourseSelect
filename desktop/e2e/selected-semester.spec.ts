import { test, expect } from "@playwright/test";

test("selected courses switch semesters independently and keep historical records read-only", async ({
  page,
}, info) => {
  const baseline = await (await page.request.get("/api/state")).json();
  delete baseline.catalogRef;
  const springCourse = {
    courseCode: "SPRING",
    courseName: "春季已选课程",
    classNo: "1",
    cttId: "89001",
    teacher: "春季教师",
    credit: "2",
    schedule: [],
  };
  const fallCourse = {
    ...springCourse,
    courseCode: "FALL",
    courseName: "秋季已选课程",
    cttId: "88001",
    teacher: "秋季教师",
  };
  const snapshot = (termId: number) => ({
    termId,
    checkedAt: Date.now(),
    anchorMonday: null,
    anchorWeek: 1,
    source: termId === 89 ? "selection" : "student-table",
    courses: [termId === 89 ? springCourse : fallCourse],
  });
  const state = {
    ...baseline,
    accounts: [
      {
        id: "history-user",
        username: "202500001",
        signedIn: true,
        savedPassword: false,
        applications: { termId: 89, checkedAt: 1, courses: [], pendingWithdrawals: [] },
        selected: [springCourse],
        timetable: snapshot(89),
      },
    ],
    people: [
      {
        id: "history-user",
        name: "虚构课表用户",
        username: "202500001",
        signedIn: true,
        savedPassword: false,
      },
    ],
    currentAccount: "history-user",
  };
  await page.route("**/api/state", (route) => route.fulfill({ json: state }));
  const calls: Array<{ termId: number; reload: boolean }> = [];
  await page.route("**/api/selected/semester", (route) => {
    const body = route.request().postDataJSON();
    calls.push(body);
    if (body.termId === 85)
      return route.fulfill({
        status: 503,
        json: { error: "学期课表读取失败" },
      });
    return route.fulfill({
      json: {
        accountId: "history-user",
        termId: body.termId,
        timetable: snapshot(body.termId),
        cached: !body.reload,
        readOnly: body.termId !== 89 || !body.reload,
        catalogMatch: { matched: 1, ambiguous: 0, unmatched: 0 },
      },
    });
  });
  await page.goto("/");
  await expect(page.locator(".cs-course-title")).toHaveCount(20);
  await page.getByRole("button", { name: "已选课程", exact: true }).click();
  const semester = page.getByRole("spinbutton", { name: "已选课程学期" });
  await expect(semester).toHaveText("2027春");
  await expect(page.locator(".course-select > .cs-list").first()).toContainText("春季已选课程");
  await page.getByRole("button", { name: "上一学期", exact: true }).click();
  await expect(semester).toHaveText("2026秋");
  await expect(page.locator(".course-select > .cs-list").first()).toContainText("秋季已选课程");
  await expect(page.locator(".course-select > .cs-list").first()).not.toContainText("春季已选课程");
  await expect(
    page.getByText("教学班课程编号 88001", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "退课", exact: true }),
  ).toBeDisabled();
  await semester.focus();
  await page.keyboard.press("ArrowDown");
  await expect(page.getByRole("alert")).toContainText("学期课表读取失败");
  await expect(semester).toHaveText("2026秋");
  await expect(page.locator(".course-select > .cs-list").first()).toContainText("秋季已选课程");
  await page.getByRole("button", { name: "下一学期", exact: true }).click();
  await expect(semester).toHaveText("2027春");
  await page.getByRole("button", { name: "刷新已选课程", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "退课", exact: true }),
  ).toHaveCount(1);
  await expect(page.getByRole("alert")).toHaveCount(0);
  expect(calls.map((c) => c.termId)).toEqual([89, 88, 85, 89, 89]);
  expect(calls.at(-1)?.reload).toBe(true);
  await page.setViewportSize({ width: 390, height: 844 });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await page.screenshot({
    path: info.outputPath("selected-semester-mobile.png"),
    animations: "disabled",
  });
});
