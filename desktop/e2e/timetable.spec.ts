import { test, expect } from "@playwright/test";

test("single-day timetable fits mobile, filters teaching weeks and supports keyboard dismissal", async ({
  page,
}, info) => {
  const baseline = await (await page.request.get("/api/state")).json();
  delete baseline.catalogRef;
  const courses = [
    {
      courseCode: "MON",
      courseName: "周一测试课程",
      classNo: "1",
      cttId: "1",
      teacher: "测试教师",
      credit: "2",
      schedule: [
        { weeks: "1-16周", time: "周一.1.2节", classroom: "测试教室" },
      ],
    },
    {
      courseCode: "FRI",
      courseName: "周五测试课程",
      classNo: "1",
      cttId: "2",
      teacher: "测试教师",
      credit: "2",
      schedule: [{ weeks: "1-8周", time: "周五.3.4节", classroom: "测试教室" }],
    },
  ];
  const timetable = {
    termId: 89,
    checkedAt: 1,
    anchorMonday: null,
    anchorWeek: 1,
    courses,
  };
  const state = {
    ...baseline,
    accounts: [
      {
        id: "fixture",
        username: "虚构用户",
        signedIn: true,
        savedPassword: false,
        selected: courses,
        timetable,
      },
    ],
    people: [
      {
        id: "fixture",
        username: "虚构用户",
        name: "虚构用户",
        signedIn: true,
        savedPassword: false,
      },
    ],
    currentAccount: "fixture",
  };
  await page.route("**/api/state", (route) => route.fulfill({ json: state }));
  await page.route("**/api/selected/semester", (route) =>
    route.fulfill({
      json: {
        accountId: "fixture",
        termId: 89,
        timetable,
        cached: true,
        readOnly: true,
      },
    }),
  );
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await page.getByRole("button", { name: "已选课程", exact: true }).click();
  await page.getByRole("button", { name: "课程表", exact: true }).click();
  await page.getByLabel("课表星期", { exact: true }).selectOption("5");
  await expect(page.locator(".cs-calendar-day-lane")).toHaveCount(1);
  const card = page.getByRole("button", { name: /周五测试课程，周五第3至4节/ });
  await expect(card).toBeVisible();
  expect((await card.locator(".cs-calendar-card-title").boundingBox())!.height).toBeGreaterThan(12);
  expect(
    await page
      .locator(".cs-calendar-scroll")
      .evaluate((element) => element.scrollWidth <= element.clientWidth),
  ).toBe(true);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await card.focus();
  await expect(page.getByLabel("课程卡片详情", { exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByLabel("课程卡片详情", { exact: true })).toHaveCount(0);
  await expect(card).toBeFocused();
  await page.screenshot({
    path: info.outputPath("timetable-single-day-mobile.png"),
    animations: "disabled",
  });
  await page.getByLabel("课表教学周", { exact: true }).selectOption("9");
  await expect(page.locator(".cs-calendar-card")).toHaveCount(0);
  await expect(
    page.getByText("周五第 9 周暂无已排课课程。", { exact: true }),
  ).toBeVisible();
});
