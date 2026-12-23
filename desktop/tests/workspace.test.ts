// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import Workspace from "../src/Workspace";
import type { DesktopView } from "../server/runtime";
let root: Root | undefined;
afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = undefined;
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
const view: DesktopView = {
  catalogInfo: { termId: 89, termName: "2027 春学期", recordedAt: "fixture" },
  accounts: [
    {
      id: "a",
      username: "fixture",
      signedIn: true,
      savedPassword: true,
      selected: [],
    },
  ],
  people: [
    {
      id: "a",
      name: "虚构选课人",
      username: "fixture",
      signedIn: true,
      savedPassword: true,
    },
  ],
  currentAccount: "a",
  termId: 89,
  courses: [],
  sections: {},
  tasks: [
    {
      id: "task1",
      accountId: "a",
      kind: "select",
      mode: "pickup",
      state: "paused",
      candidates: [],
      prerequisites: [],
      interval: 0.5,
      nextAt: 0,
      attempts: 0,
      updatedAt: 0,
      message: "尚未启动",
      failures: 0,
      section: {
        cttId: "294277",
        courseCode: "130101",
        classNo: "1",
        courseName: "数据结构",
        teacher: "冯向阳",
        capacity: 95,
        enrolled: 89,
        applied: 0,
        campus: "",
        scope: "",
        schedule: [],
      },
    },
  ],
  background: true,
  settings: {
    pickupInterval: 0.5,
    interval: 0.5,
    theme: "dark",
    pushConfigured: true,
  },
  logs: [{ id: 1, at: 1, level: "success", message: "已确认选课结果" }],
  running: 0,
  fetchProgress: { running: false, current: 0, total: 0, message: "" },
};
async function page(name: string, value = view) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const el = document.createElement("div");
  document.body.append(el);
  root = createRoot(el);
  const action = vi.fn(async () => true),
    request = vi.fn();
  await act(async () =>
    root!.render(
      React.createElement(Workspace, {
        view: structuredClone(value),
        request,
        act: action,
        page: name,
      }),
    ),
  );
  return { el, action };
}
const click = async (el: Element) =>
  act(async () => (el as HTMLElement).click());
it('puts VPN direct selection beside batch login and reuses the selected academic accounts', async () => {
  const snapshot = structuredClone(view); snapshot.vpnAvailable = true;
  const { el, action } = await page('settings', snapshot);
  const picker = el.querySelector<HTMLSelectElement>('[aria-label="更新登录态使用的链路"]')!;
  const button = [...el.querySelectorAll('button')].find(b => b.textContent === '更新所选账号登录态')!;
  expect(button.nextElementSibling).toBe(picker);
  expect(picker.value).toBe('webproxy');
  expect(picker.querySelector('option[value="direct"]')).toBeNull();
  await click(el.querySelector('[aria-label="批量登录 虚构选课人"]')!);
  await act(async () => { picker.value = 'vpn'; picker.dispatchEvent(new Event('change', { bubbles: true })); });
  await click(button);
  expect(action).toHaveBeenCalledWith('/desktop/login-many', { accountIds: ['a'], connectionMode: 'vpn' });
  expect(el.textContent).not.toContain('VPN 密码');
});
it('disables VPN selection when the server has no VPN service configured', async () => {
  const { el } = await page('settings');
  expect(el.querySelector<HTMLOptionElement>('option[value="vpn"]')?.disabled).toBe(true);
});
it('shows VPN MFA without a fabricated resend action', async () => {
  const snapshot = structuredClone(view);
  snapshot.accounts[0].loginChallenge = { source: 'vpn', method: 'workwechat', canResend: false, sent: true, resendAt: 0, expiresAt: Date.now() + 60_000 };
  const { el } = await page('settings', snapshot);
  const prompt = el.querySelector('.cs-login-verification')!;
  expect(prompt.textContent).toContain('VPN 登录验证');
  expect(prompt.textContent).toContain('完成 VPN 登录');
  expect(prompt.textContent).not.toContain('发送企业微信验证码');
});
it.each([
  ['watching', 99, 0], ['watching', 100, 100], ['watching', 199, 100],
  ['watching', 200, 200], ['pending', 127, 100], ['paused', 127, 127],
  ['done', 127, 127], ['captcha', 127, 127], ['uncertain', 127, 127],
] as const)('shows pickup checks for %s at %i refreshes', async (state, checks, displayed) => {
  const snapshot = structuredClone(view);
  Object.assign(snapshot.tasks[0], { state, checks, attempts: 7 });
  const { el } = await page('tasks', snapshot);
  expect(el.querySelector('.task')?.textContent).toContain(`已检查 ${displayed} 次`);
  expect(el.querySelector('.task')?.textContent).not.toContain('已提交');
});
it('continues showing submission attempts for direct tasks', async () => {
  const snapshot = structuredClone(view);
  Object.assign(snapshot.tasks[0], { mode: 'direct', checks: 127, attempts: 7 });
  const { el } = await page('tasks', snapshot);
  expect(el.querySelector('.task')?.textContent).toContain('已提交 7 次');
});
it("shows full course/teacher/id labels and requires confirmation for batch starts", async () => {
  vi.spyOn(window, "confirm").mockReturnValue(true);
  const { el, action } = await page("tasks");
  expect(el.textContent).toContain("数据结构 · 冯向阳 · 课程编号 294277");
  expect(el.querySelector('[aria-label="并发上限"]')).toBeNull();
  expect(el.querySelector('[aria-label="抢课间隔"]')).not.toBeNull();
  expect(el.querySelector('[aria-label="捡漏间隔"]')).not.toBeNull();
  await click(el.querySelector('[aria-label="选择任务 294277"]')!);
  await click(
    [...el.querySelectorAll("button")].find(
      (b) => b.textContent === "确认启动所选",
    )!,
  );
  expect(action).toHaveBeenCalledWith(
    "/desktop/start-many",
    expect.objectContaining({
      ids: ["task1"],
      confirm: true,
      interval: 0.5,
    }),
  );
});
it("does not start when the user cancels or settings fail", async () => {
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  const { el, action } = await page("tasks");
  await click(el.querySelector('[aria-label="选择任务 294277"]')!);
  const start = [...el.querySelectorAll("button")].find(
    (b) => b.textContent === "确认启动所选",
  )!;
  await click(start);
  expect(action).not.toHaveBeenCalled();
  confirm.mockReturnValue(true);
  action.mockResolvedValue(false);
  await click(start);
  expect(action).not.toHaveBeenCalledWith(
    "/desktop/start-many",
    expect.anything(),
  );
});
it('provides a separate mode menu on each selection task', async () => {
  const { el, action } = await page('tasks');
  expect(el.querySelector('[aria-label="启动模式"]')).toBeNull();
  const picker = el.querySelector<HTMLSelectElement>('[aria-label="任务启动模式 294277"]')!;
  expect(picker.closest('article')).not.toBeNull();
  await act(async () => { picker.value = 'direct'; picker.dispatchEvent(new Event('change', { bubbles: true })); });
  expect(action).toHaveBeenCalledWith('/desktop/task-mode', { id: 'task1', mode: 'direct' });
});
it("exposes migration, full fetch, batch login, push and theme controls", async () => {
  const { el, action } = await page("settings");
  expect(el.textContent).toContain("导入旧 Python 配置目录");
  expect(el.textContent).toContain("开始抓取");
  expect(
    el.querySelector('[aria-label="PushPlus Token"]')?.getAttribute("type"),
  ).toBe("password");
  await click(
    [...el.querySelectorAll("button")].find(
      (b) => b.textContent === "切换为浅色模式",
    )!,
  );
  expect(action).toHaveBeenCalledWith("/desktop/settings", { theme: "light" });
});
it("renders logs and exports without displaying stored secrets", async () => {
  const { el, action } = await page("logs");
  expect(el.textContent).toContain("已确认选课结果");
  await click(
    [...el.querySelectorAll("button")].find(
      (b) => b.textContent === "导出日志",
    )!,
  );
  expect(action).toHaveBeenCalledWith("/desktop/export-logs");
});
it('excludes one-shot submission records from the pending plans list', async () => {
  const snapshot = structuredClone(view);
  snapshot.tasks[0].once = true;
  const { el } = await page('tasks', snapshot);
  expect(el.querySelector('[aria-label="选择任务 294277"]')).toBeNull();
  expect(el.querySelectorAll('.task')).toHaveLength(0);
});
it('clears successful tasks without selecting them and follows the current account scope', async () => {
  const snapshot = structuredClone(view); snapshot.tasks[0].state = 'done';
  const { el, action } = await page('tasks', snapshot);
  const button = [...el.querySelectorAll('button')].find(button => button.textContent === '清除已成功任务')!;
  expect(button.disabled).toBe(false);
  await click(button);
  expect(action).toHaveBeenCalledWith('/desktop/clear-successful', { accountId: 'a' });
  const all = [...el.querySelectorAll('label')].find(label => label.textContent?.includes('显示所有选课人'))!.querySelector('input')!;
  await click(all); await click(button);
  expect(action).toHaveBeenLastCalledWith('/desktop/clear-successful', { allAccounts: true });
});
it("selects the official 2026 spring ID when starting a catalog fetch", async () => {
  vi.spyOn(window, "confirm").mockReturnValue(true);
  const { el, action } = await page("settings");
  const picker = el.querySelector<HTMLSelectElement>('[aria-label="抓取学期"]')!;
  expect(picker.tagName).toBe("SELECT");
  expect([...picker.options].find(option => option.textContent === "2026春")?.value).toBe("85");
  expect([...picker.options].some(option => ["86", "87"].includes(option.value))).toBe(false);
  await act(async () => { picker.value = "85"; picker.dispatchEvent(new Event("change", { bubbles: true })); });
  await click([...el.querySelectorAll("button")].find(button => button.textContent === "开始抓取")!);
  expect(action).toHaveBeenCalledWith("/desktop/fetch", expect.objectContaining({ termId: 85 }));
});
it('shows WebProxy verification, sends only on a click and clears a submitted code', async () => {
  const waiting = structuredClone(view);
  waiting.accounts[0].signedIn = false;
  waiting.accounts[0].loginChallenge = { method: 'workwechat', sent: true, expiresAt: Date.now() + 300000, resendAt: 0 };
  const { el, action } = await page('settings', waiting);
  expect(action).not.toHaveBeenCalled();
  await click([...el.querySelectorAll('button')].find(button => button.textContent === '重新发送企业微信验证码')!);
  expect(action).toHaveBeenCalledWith('/login/code', { accountId: 'a' });
  const input = el.querySelector<HTMLInputElement>('[autocomplete="one-time-code"]')!;
  expect(input.type).toBe('password');
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '123456');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => input.closest('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
  expect(action).toHaveBeenCalledWith('/login/verify', { accountId: 'a', code: '123456' });
  expect(input.value).toBe('');
});
