import { test, expect } from "@playwright/test";

test("weekday timetable fits mobile, filters teaching weeks and supports keyboard dismissal", async ({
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
    {
      courseCode: "LONGCOURSECODEWITHOUTSPACES",
      courseName: "课程名称较长也需要完整显示的软件工程实践测试课程",
      classNo: "1",
      cttId: "3",
      teacher: "测试教师",
      credit: "2",
      schedule: [
        { weeks: "1-8周", time: "周五.3节", classroom: "长楼名测试教室" },
      ],
    },
    {
      courseCode: "SAT",
      courseName: "周末测试课程",
      classNo: "1",
      cttId: "4",
      teacher: "测试教师",
      credit: "2",
      schedule: [{ weeks: "1-8周", time: "周六.3节", classroom: "测试教室" }],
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
  const friday = page.getByRole("region", { name: "周五课程", exact: true });
  const card = friday.getByRole("button", {
    name: /周五测试课程，周五第3至4节/,
  });
  const longCard = friday.getByRole("button", { name: /软件工程实践测试课程/ });
  const calendar = page.locator(".cs-calendar-scroll");
  await expect(page.locator(".cs-calendar-day-lane")).toHaveCount(5);
  await expect(page.getByRole("button", { name: /周末测试课程/ })).toHaveCount(
    0,
  );
  for (const width of [320, 390, 430]) {
    await page.setViewportSize({ width, height: 844 });
    await expect(page.locator(".cs-calendar-grid-header")).toBeVisible();
    await expect(page.locator(".cs-calendar-time-axis")).toBeVisible();
    expect(
      await page.locator(".cs-calendar-grid-header > span").allTextContents(),
    ).toEqual(["节次", "周一", "周二", "周三", "周四", "周五"]);
    const lanes = await page
      .locator(".cs-calendar-day-lane")
      .evaluateAll((elements) =>
        elements.map((element) => {
          const rect = element.getBoundingClientRect();
          return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
        }),
      );
    expect(lanes).toHaveLength(5);
    for (let i = 1; i < lanes.length; i++) {
      expect(lanes[i].x).toBeGreaterThan(lanes[i - 1].x);
      expect(Math.abs(lanes[i].y - lanes[0].y)).toBeLessThanOrEqual(1);
    }
    await longCard.scrollIntoViewIfNeeded();
    await expect(longCard).toBeInViewport();
    const first = (await card.boundingBox())!;
    const second = (await longCard.boundingBox())!;
    expect(Math.abs(second.y - first.y)).toBeLessThanOrEqual(1);
    expect(first.height).toBeGreaterThan(second.height);
    expect(second.x + second.width).toBeLessThanOrEqual(width);
    expect(
      await calendar.evaluate(
        (element) => element.scrollWidth <= element.clientWidth,
      ),
    ).toBe(true);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    if (width === 390) {
      await page.screenshot({
        path: info.outputPath("timetable-week-mobile.png"),
        animations: "disabled",
      });
    }
  }
  await page.setViewportSize({ width: 1280, height: 900 });
  await expect(page.locator(".cs-calendar-grid-header")).toBeVisible();
  expect(
    await page.locator(".cs-calendar-grid-header > span").allTextContents(),
  ).toEqual(["节次", "周一", "周二", "周三", "周四", "周五"]);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByLabel("课表星期", { exact: true }).selectOption("5");
  await expect(page.locator(".cs-calendar-day-lane")).toHaveCount(1);
  await expect(card).toBeVisible();
  expect(
    (await card.locator(".cs-calendar-card-title").boundingBox())!.height,
  ).toBeGreaterThan(12);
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
