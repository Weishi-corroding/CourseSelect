// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import SelectedTimetable from "../../typescript/src/SelectedTimetable";
import AppliedCourses from "../../typescript/src/AppliedCourses";
import type { SelectedCourse } from "../../typescript/src/types";

let root: Root | undefined;
afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = undefined;
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});
const lesson = (
  code: string,
  time: string,
  weeks = "1-16周",
): SelectedCourse => ({
  courseCode: code,
  courseName: code,
  cttId: code,
  classNo: "1",
  teacher: "测试教师",
  credit: "2",
  schedule: [{ weeks, time, classroom: "测试教室" }],
});
async function render(element: React.ReactNode) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(element));
  return host;
}
async function choose(host: HTMLElement, label: string, value: string) {
  const select = host.querySelector<HTMLSelectElement>(
    `select[aria-label="${label}"]`,
  )!;
  await act(async () => {
    select.value = value;
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

it("filters a single day together with teaching weeks and keeps weekday labels correct", async () => {
  const host = await render(
    React.createElement(SelectedTimetable, {
      termId: 89,
      courses: [
        lesson("周一课程", "周一.1.2节"),
        lesson("周五课程", "周五.3.4节", "1-8周"),
      ],
    }),
  );
  expect(host.querySelectorAll(".cs-calendar-day-lane")).toHaveLength(7);
  await choose(host, "课表星期", "5");
  expect(host.querySelectorAll(".cs-calendar-day-lane")).toHaveLength(1);
  expect(
    host.querySelector(".cs-calendar-day-lane")?.getAttribute("aria-label"),
  ).toBe("周五课程");
  expect(
    host.querySelector(".cs-calendar-card")?.getAttribute("aria-label"),
  ).toContain("周五第3至4节");
  expect(host.querySelector(".cs-calendar-single-day")).not.toBeNull();
  expect(host.querySelector('[role="status"]')?.textContent).toContain(
    "周五 · 1 门",
  );
  await choose(host, "课表教学周", "9");
  expect(host.querySelectorAll(".cs-calendar-card")).toHaveLength(0);
  expect(host.textContent).toContain("周五第 9 周暂无已排课课程");
  await choose(host, "课表星期", "0");
  expect(host.querySelectorAll(".cs-calendar-day-lane")).toHaveLength(7);
  expect(host.querySelectorAll(".cs-calendar-card")).toHaveLength(1);
});

it("lets keyboard users reveal details and dismiss them with Escape, exposing conflicts in accessible names", async () => {
  const host = await render(
    React.createElement(SelectedTimetable, {
      termId: 89,
      courses: [lesson("课程A", "周一.1.2节"), lesson("课程B", "周一.2.3节")],
    }),
  );
  const card = host.querySelector<HTMLButtonElement>(".cs-calendar-card")!;
  expect(card.getAttribute("aria-label")).toContain("与其他课程时间冲突");
  await act(async () => card.focus());
  expect(host.querySelector(".cs-calendar-details")).not.toBeNull();
  await act(async () =>
    card.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    ),
  );
  expect(host.querySelector(".cs-calendar-details")).toBeNull();
  expect(document.activeElement).toBe(card);
});

it("explains why incomplete application rows cannot be withdrawn and preserves pending withdrawals", async () => {
  const withdraw = vi.fn();
  const missing = { ...lesson("未知班级课程", "周二.1节"), classNo: "" };
  const pending = lesson("待确认课程", "周三.1节");
  const host = await render(
    React.createElement(AppliedCourses, {
      snapshot: {
        termId: 89,
        checkedAt: 1,
        courses: [missing, pending],
        pendingWithdrawals: ["待确认课程:1"],
      },
      signedIn: true,
      busy: false,
      onRefresh: vi.fn(),
      onWithdraw: withdraw,
    }),
  );
  const buttons = [
    ...host.querySelectorAll<HTMLButtonElement>(
      'button[aria-label^="退选申请"]',
    ),
  ];
  expect(buttons).toHaveLength(2);
  expect(buttons.every((button) => button.disabled)).toBe(true);
  await act(async () => buttons.forEach((button) => button.click()));
  expect(withdraw).not.toHaveBeenCalled();
  expect(host.textContent).toContain("课程代码或班序缺失");
  expect(host.querySelector('[role="status"]')?.textContent).toContain(
    "退选结果待确认",
  );
});
