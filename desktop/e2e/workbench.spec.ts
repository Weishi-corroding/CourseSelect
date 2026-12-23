import { test, expect } from "@playwright/test";
import { readFile, mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
test("real browser uses HTTP for cached course query, plans, settings and downloads", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const calls: string[] = [];
  page.on("request", (r) => calls.push(new URL(r.url()).pathname));
  await page.goto("/");
  await expect(page.locator(".cs-course-title")).toHaveCount(20);
  expect(await page.evaluate(() => typeof (window as any).courseSelect)).toBe(
    "undefined",
  );
  await page.getByLabel("课程代码或名称", { exact: true }).fill("130101");
  await page.getByRole("button", { name: /课程代码 130101/ }).click();
  await expect(
    page.getByText("教学班课程编号 294277", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText("已录 89 / 容量 95", { exact: false }),
  ).toBeVisible();
  expect(calls.filter((p) => p === "/api/sections")).toHaveLength(0);
  await page.getByRole("button", { name: "账号与设置", exact: true }).click();
  await page.getByLabel("选课人名称", { exact: true }).fill("虚构浏览器用户");
  await page
    .getByLabel("选课人账号", { exact: true })
    .fill("fictional-browser");
  await page.getByRole("button", { name: "添加选课人", exact: true }).click();
  await expect(
    page.getByText("虚构浏览器用户 · fictional-browser", { exact: false }),
  ).toBeVisible();
  await page.getByRole("button", { name: "课程与已选", exact: true }).click();
  await page.getByLabel("课程代码或名称", { exact: true }).fill("130101");
  const courseButton = page.getByRole("button", { name: /课程代码 130101/ });
  if (await courseButton.getAttribute("aria-expanded") !== "true") await courseButton.click();
  await page
    .getByRole("button", { name: "加入待选", exact: true })
    .first()
    .click();
  await page.getByRole("button", { name: "任务工作台", exact: true }).click();
  await expect(page.locator(".task")).toHaveCount(1);
  await expect(page.locator(".task")).toContainText(
    "数据结构 · 冯向阳 · 课程编号 294277",
  );
  await expect(page.locator(".task")).toContainText("已暂停");
  expect(calls).toContain("/api/plan");
  await page.getByRole("button", { name: "账号与设置", exact: true }).click();
  const downloading = page.waitForEvent("download");
  await page
    .getByRole("button", { name: "导出课程 JSON", exact: true })
    .click();
  const downloaded = await downloading;
  const data = JSON.parse(await readFile((await downloaded.path())!, "utf8"));
  expect(data.termId).toBe(89);
  expect(data.courses).toHaveLength(1643);
  expect(JSON.stringify(data)).not.toContain("fictional-browser");
  await page.getByRole("button", { name: "运行日志", exact: true }).click();
  await expect(page.getByRole("log")).toContainText("虚构浏览器用户");
  expect(errors).toEqual([]);
});
test("imports a browser-selected legacy directory through the backend without starting its plans", async ({
  page,
}) => {
  const directory = await mkdtemp(join(tmpdir(), "course-browser-import-"));
  try {
    await writeFile(
      join(directory, "accounts.json"),
      JSON.stringify([
        { name: "导入的虚构用户", username: "fictional-import" },
      ]),
    );
    await writeFile(
      join(directory, "courses.json"),
      JSON.stringify({ 导入的虚构用户: ["294278"] }),
    );
    await page.goto("/");
    await page.getByRole("button", { name: "账号与设置", exact: true }).click();
    page.on("dialog", (dialog) => void dialog.accept());
    const choosing = page.waitForEvent("filechooser");
    await page
      .getByRole("button", { name: "导入旧 Python 配置目录", exact: true })
      .click();
    await (await choosing).setFiles(directory);
    await expect(
      page.getByText("导入的虚构用户 · fictional-import", { exact: false }),
    ).toBeVisible();
    await page.getByRole("button", { name: "任务工作台", exact: true }).click();
    await page
      .getByLabel("工作台选课人", { exact: true })
      .selectOption({ label: "导入的虚构用户 · fictional-import" });
    await expect(page.locator(".task")).toHaveCount(1);
    await expect(page.locator(".task")).toContainText("294278");
    await expect(page.locator(".task")).toContainText("已暂停");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
