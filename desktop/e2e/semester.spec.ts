import { test, expect } from "@playwright/test";

test("semester arrows immediately change course data and preserve the old data on failure", async ({
  page,
}, info) => {
  const spring = await (await page.request.get("/api/state")).json();
  delete spring.catalogRef;
  let displayed = spring;
  const requested: number[] = [];
  await page.route("**/api/state", (route) =>
    route.fulfill({ json: displayed }),
  );
  await page.route("**/api/catalog", async (route) => {
    const { termId } = route.request().postDataJSON();
    requested.push(termId);
    if (termId === 85)
      return route.fulfill({
        status: 503,
        json: { error: "该学期暂时无法加载" },
      });
    displayed =
      termId === 89
        ? spring
        : {
            ...spring,
            termId: 88,
            catalogInfo: {
              termId: 88,
              termName: "2026秋",
              recordedAt: "2026-12-04",
            },
            courses: [
              {
                code: "F88",
                name: "虚构秋季课程",
                credit: "2",
                department: "测试学院",
              },
            ],
            sections: { F88: [] },
          };
    await route.fulfill({ json: displayed });
  });
  await page.goto("/");
  const semester = page.getByRole("spinbutton", { name: "课程学期" });
  await expect(semester).toHaveAttribute("aria-valuetext", "2027春");
  await expect(page.locator(".cs-course-title")).toHaveCount(20);
  await page.getByRole("button", { name: "上一学期", exact: true }).click();
  await expect(semester).toHaveText("2026秋");
  await expect(page.locator(".cs-course-title")).toHaveCount(1);
  await expect(page.locator(".cs-course-title")).toContainText("虚构秋季课程");
  await expect(page.locator(".semester-chip")).toHaveText("2026秋");
  await expect(page.getByText(/termID 89|学期编号/)).toHaveCount(0);
  await semester.focus();
  await page.keyboard.press("ArrowDown");
  await expect(page.getByRole("alert")).toContainText("该学期暂时无法加载");
  await expect(semester).toHaveText("2026秋");
  await expect(page.locator(".cs-course-title")).toHaveCount(1);
  await page.keyboard.press("ArrowUp");
  await expect(semester).toHaveText("2027春");
  await expect(page.locator(".cs-course-title")).toHaveCount(20);
  await expect(page.getByRole("button", { name: "下一学期", exact: true })).toBeDisabled();
  expect(requested).toEqual([88, 85, 89]);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(
    page.getByRole("button", { name: "上一学期", exact: true }),
  ).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await page.screenshot({
    path: info.outputPath("semester-mobile.png"),
    animations: "disabled",
  });
});
