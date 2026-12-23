import { test, expect } from "@playwright/test";

test("desktop layout keeps course rows, expanded sections and theme controls usable", async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto("/");
  await expect(page.locator(".cs-course-title")).toHaveCount(20);
  const light = page.getByRole("button", { name: "切换浅色外观" });
  if (await light.isVisible()) await light.click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await page.screenshot({
    animations: "disabled",
    path: info.outputPath("catalog-light.png"),
  });
  await page.getByLabel("课程代码或名称", { exact: true }).fill("130101");
  await page.getByRole("button", { name: /课程代码 130101/ }).click();
  await expect(
    page.getByText("教学班课程编号 294277", { exact: true }),
  ).toBeVisible();
  await page.screenshot({
    animations: "disabled",
    path: info.outputPath("sections-light.png"),
  });
  await page.getByRole("button", { name: "切换深色外观" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await page.screenshot({
    animations: "disabled",
    path: info.outputPath("sections-dark.png"),
  });
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await page.getByRole("button", { name: "任务工作台", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "任务工作台", level: 1 }),
  ).toBeVisible();
  await page.screenshot({
    animations: "disabled",
    path: info.outputPath("tasks-dark.png"),
  });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
});

test("mobile drawer navigates every workspace without horizontal overflow", async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await expect(page.locator(".cs-course-title")).toHaveCount(20);
  const light = page.getByRole("button", { name: "切换浅色外观" });
  if (await light.isVisible()) await light.click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await page.screenshot({
    animations: "disabled",
    path: info.outputPath("catalog-mobile.png"),
  });
  const trigger = page.locator('button[aria-controls="app-navigation"]');
  await trigger.click();
  await expect(trigger).toHaveAttribute("aria-expanded", "true");
  await page.screenshot({
    animations: "disabled",
    path: info.outputPath("navigation-mobile.png"),
  });
  await page.keyboard.press("Escape");
  await expect(trigger).toHaveAttribute("aria-expanded", "false");
  await expect(trigger).toBeFocused();
  for (const name of ["任务工作台", "账号与设置", "运行日志", "课程与已选"]) {
    await trigger.click();
    await page.getByRole("button", { name, exact: true }).click();
    await expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
  }
  await page.getByLabel("课程代码或名称", { exact: true }).fill("130101");
  await page.getByRole("button", { name: /课程代码 130101/ }).click();
  await expect(
    page.getByText("教学班课程编号 294277", { exact: true }),
  ).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await page.screenshot({
    animations: "disabled",
    path: info.outputPath("sections-mobile.png"),
    fullPage: true,
  });
});
