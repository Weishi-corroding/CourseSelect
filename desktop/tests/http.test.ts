import { beforeEach, describe, expect, it } from "vitest";
import { DesktopRuntime, type DesktopView } from "../server/runtime";
import { AcademicClient } from "../../typescript/src/client";
import { CookieJar } from "tough-cookie";
import { WEBPROXY, WEBPROXY_COOKIE, webproxyUrl } from "../../typescript/src/webproxy";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createBackend } from "../server/app";
import type { TeachingPlanResult } from "../shared/types";
const base = process.env.ACADEMIC_TEST_BASE || "http://127.0.0.1:4900/academic";
const transport: typeof fetch = async (input, init) => {
  const url = new URL(String(input));
  const response = await fetch(base + url.pathname + url.search, init);
  Object.defineProperty(response, "url", { value: url.href });
  return response;
};
async function control(mode = "normal", reset = false) {
  const response = await fetch(base + "/__control", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ mode, reset }),
  });
  const result = await response.json();
  expect(result.contract).toBe("dhu-academic-contract");
  return result;
}
beforeEach(async () => {
  await control("normal", true);
});
function planClient() {
  const jar = new CookieJar();
  jar.setCookieSync(
    `${WEBPROXY_COOKIE}=fixture-vpn-session; Path=/; Secure`,
    WEBPROXY,
  );
  return new AcademicClient(transport, jar.serializeSync());
}
describe("academic HTTP contract", () => {
  it('drops an enrollment with cancelType=1 and confirms removal without touching applications', async () => {
    const client = planClient();
    await client.drop('C001', '1');
    const result = await client.selected();
    expect(result.courses).toEqual([]);
    expect(result.applications?.map(course => course.cttId)).toEqual(['1003']);
    expect((await control()).lastCancel).toEqual({ courseCode: 'C001', classNo: '1', cancelType: '1' });
  });
  it('withdraws an application with cancelType=2 and confirms removal without touching enrollments', async () => {
    const client = planClient();
    await client.withdrawApplication('C002', '3');
    const result = await client.selected();
    expect(result.courses.map(course => course.cttId)).toEqual(['1001']);
    expect(result.applications).toEqual([]);
    expect((await control()).lastCancel).toEqual({ courseCode: 'C002', classNo: '3', cancelType: '2' });
  });
  it("posts the official historical timetable form and parses both grid and unscheduled courses", async () => {
    const courses = await planClient().selectedSemester("202500001", 88);
    expect(courses).toHaveLength(3);
    const log = await control();
    expect(log.lastStudentTable).toMatchObject({
      method: "POST",
      body: {
        studentCode: "202500001",
        yearTermId: "88",
        yearTermName: "20262027a",
      },
      headers: {
        referer: webproxyUrl("https://jwgl.dhu.edu.cn/dhu/StudentCourseTable/toPage"),
        origin: WEBPROXY,
      },
    });
    expect(log.lastStudentTable.headers.cookie).toContain(
      `${WEBPROXY_COOKIE}=fixture-vpn-session`,
    );
    expect(log.calls["/dhu/selectcourse/scSubmit"]).toBeUndefined();
    expect(log.calls["/dhu/selectcourse/cancelSC"]).toBeUndefined();
  });
  it.each([
    ["student-table-error", "ACADEMIC_HTTP"],
    ["student-table-invalid", "ACADEMIC_FORMAT"],
    ["expired", "ACADEMIC_SESSION"],
  ])(
    "rejects %s rather than replacing historical courses with an empty list",
    async (mode, code) => {
      await control(mode);
      await expect(
        planClient().selectedSemester("202500001", 88),
      ).rejects.toMatchObject({ code });
    },
  );
  it("sends the supplied form contract with account cookies and the toSH referrer", async () => {
    const plan = await planClient().teachingPlan("202500001", "20262027s");
    expect(plan.summary.requiredCreditTotal).toBe(14);
    const log = await control();
    expect(log.lastPlan).toMatchObject({
      method: "POST",
      body: {
        studNo: "202500001",
        scSemester: "20262027s",
        type: "selectCourse",
      },
      headers: {
        origin: WEBPROXY,
        referer: webproxyUrl("https://jwgl.dhu.edu.cn/dhu/selectcourse/toSH"),
        xhr: "XMLHttpRequest",
      },
    });
    expect(log.lastPlan.headers.contentType).toMatch(
      /^application\/x-www-form-urlencoded/i,
    );
    expect(log.lastPlan.headers.cookie).toContain(
      `${WEBPROXY_COOKIE}=fixture-vpn-session`,
    );
    expect(log.lastPlan.headers.cookie).not.toContain("newjwgl=");
    expect(Object.keys(log.calls)).toEqual(["/dhu/selectcourse/initTSCourses"]);
  });
  it("rejects a numeric termID or malformed student number before making requests", async () => {
    const client = planClient();
    await expect(client.teachingPlan("202500001", "89")).rejects.toMatchObject({
      code: "ACADEMIC_INPUT",
    });
    await expect(client.teachingPlan("", "20262027s")).rejects.toMatchObject({
      code: "ACADEMIC_INPUT",
    });
    await expect(
      client.teachingPlan("202500001", "20262028s"),
    ).rejects.toMatchObject({ code: "ACADEMIC_INPUT" });
    expect((await control()).calls).toEqual({});
  });
  it.each([
    ["expired", "ACADEMIC_SESSION"],
    ["plan-http-error", "ACADEMIC_HTTP"],
    ["plan-invalid-json", "ACADEMIC_FORMAT"],
    ["plan-rejected", "ACADEMIC_FORMAT"],
    ["plan-invalid-shape", "ACADEMIC_FORMAT"],
  ])("does not turn %s into an empty or completed plan", async (mode, code) => {
    await control(mode);
    await expect(
      planClient().teachingPlan("202500001", "20262027s"),
    ).rejects.toMatchObject({ code });
  });
  it("exposes a protected backend query, binds studNo to the account, and retries a read after session renewal", async () => {
    const directory = await mkdtemp(join(tmpdir(), "course-plan-http-"));
    let saved: unknown;
    const runtime = new DesktopRuntime({
      fetch: transport,
      notify: async () => {},
      storage: {
        read: async () => saved,
        write: async (value) => {
          saved = structuredClone(value);
        },
      },
    });
    await runtime.importLegacy({
      "accounts.json": [
        {
          name: "虚构计划用户",
          username: "202500001",
          password: "fixture-password",
        },
      ],
      "cookies.json": {
        虚构计划用户: "JSESSIONID=fixture-jw-session; newjwgl=fixture-route",
      },
    });
    await runtime.dispatch('/login', { username: '202500001', password: 'fixture-password', remember: true });
    await control('normal', true);
    const service = await createBackend({ directory, port: 0, runtime });
    try {
      const url = await service.listen();
      const csrf = (await (await fetch(url + "/api/bootstrap")).json()).csrf;
      await fetch(url + "/api/state");
      expect((await control()).calls).toEqual({});
      const post = (token: string, semester = "20262027s") =>
        fetch(url + "/api/teaching-plan", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-CSRF-Token": token,
          },
          body: JSON.stringify({ scSemester: semester, studNo: "999999999" }),
        });
      expect((await post("")).status).toBe(403);
      expect((await post(csrf, "89")).status).toBe(400);
      await control("plan-session-once");
      const response = await post(csrf),
        result = (await response.json()) as TeachingPlanResult;
      expect(response.status).toBe(200);
      expect(result).toMatchObject({
        studentNo: "202500001",
        scSemester: "20262027s",
        data: { summary: { completedCredits: null } },
      });
      const calls = (await control()).calls;
      expect(calls["/dhu/selectcourse/initTSCourses"]).toBe(2);
      expect(calls["/esc-sso/authn/login"]).toBe(1);
      expect(calls["/dhu/selectcourse/scSubmit"]).toBeUndefined();
      expect(calls["/dhu/selectcourse/cancelSC"]).toBeUndefined();
      const state = await (await fetch(url + "/api/state")).json();
      expect(state.tasks).toHaveLength(0);
      expect(JSON.stringify(state)).not.toContain("futureField");
      expect(JSON.stringify(result)).not.toContain("fixture-password");
    } finally {
      await service.close();
      await rm(directory, { recursive: true, force: true });
    }
  });
});
async function environment() {
  let saved: unknown;
  const manager = new DesktopRuntime({
    storage: {
      read: async () => structuredClone(saved),
      write: async (value) => {
        saved = structuredClone(value);
      },
    },
    fetch: transport,
    notify: async () => {},
  });
  await manager.dispatch("/login", {
    username: "fixture-student",
    password: "fixture-password",
    remember: true,
  });
  await manager.dispatch("/catalog", { termId: 88 });
  await manager.dispatch("/sections", { courseCode: "C001" });
  await manager.dispatch("/plan", { cttId: "1002" });
  const state = () => manager.dispatch<DesktopView>("/state");
  const task = (await state()).tasks[0];
  const run = async () => {
    await manager.tick();
    await manager.drain();
  };
  return { manager, state, run, task };
}
describe("real desktop caller against existing academic HTTP simulation", () => {
  it('drops immediately with the enrolled table parameter and confirms removal without adding a task', async () => {
    const e = await environment();
    await e.manager.dispatch('/selected');
    const before = await e.state();
    await e.manager.dispatch('/drop', { courseCode: 'C001', classNo: '1', termId: 88, confirm: true });
    const after = await e.state(), log = await control();
    expect(log.lastCancel).toEqual({ courseCode: 'C001', classNo: '1', cancelType: '1' });
    expect(log.selected).toEqual([]);
    expect(after.accounts[0].selected).toEqual([]);
    expect(after.accounts[0].applications?.courses.map(course => course.cttId)).toEqual(['1003']);
    expect(after.tasks).toEqual(before.tasks);
  });
  it.each(['drop-unknown', 'drop-unconfirmed'])('retains an unconfirmed immediate drop as a task without replaying it, mode=%s', async mode => {
    const e = await environment();
    await e.manager.dispatch('/selected'); await control(mode);
    const body = { courseCode: 'C001', classNo: '1', termId: 88, confirm: true };
    await expect(e.manager.dispatch('/drop', body)).rejects.toMatchObject({ code: 'ACADEMIC_UNCERTAIN' });
    expect((await e.state()).tasks.filter(task => task.mode === 'drop')).toMatchObject([{ state: 'uncertain' }]);
    await e.run();
    await expect(e.manager.dispatch('/drop', body)).rejects.toMatchObject({ code: 'ACADEMIC_UNCERTAIN' });
    const log = await control();
    expect(log.lastCancel.cancelType).toBe('1');
    expect(log.selected.map((course: { jxbdm: string }) => course.jxbdm)).toEqual(['1001']);
    expect(log.calls['/dhu/selectcourse/cancelSC']).toBe(1);
  });
  it("runs CAS, cookies, public query and initACC-only pickup, then confirms the enrolled class", async () => {
    const e = await environment();
    await e.manager.dispatch("/desktop/start-many", {
      ids: [e.task.id],
      mode: "pickup",
      confirm: true,
    });
    await e.run();
    expect((await e.state()).tasks[0].state).toBe("done");
    const log = await control();
    expect(log.calls["/dhu/selectcourse/accessJudge"]).toBeUndefined();
    expect(log.calls["/dhu/selectcourse/initACC"]).toBe(1);
    expect(log.calls["/dhu/selectcourse/scSubmit"]).toBe(1);
  });
  it("executes direct selection without polling availability first", async () => {
    const e = await environment();
    await e.manager.dispatch("/desktop/start-many", {
      ids: [e.task.id],
      mode: "direct",
      confirm: true,
      interval: 0.1,
    });
    await e.run();
    const log = await control();
    expect(log.calls["/dhu/selectcourse/initACC"]).toBeUndefined();
    expect(log.calls["/dhu/selectcourse/scSubmit"]).toBe(1);
    expect((await e.state()).tasks[0].state).toBe("done");
  });
  it("retains unknown write results across repeated ticks without a second submission", async () => {
    const e = await environment();
    await control("unknown");
    await e.manager.dispatch("/desktop/start-many", {
      ids: [e.task.id],
      mode: "direct",
      confirm: true,
    });
    await e.run();
    await e.run();
    expect((await e.state()).tasks[0].state).toBe("uncertain");
    expect((await control()).calls["/dhu/selectcourse/scSubmit"]).toBe(1);
  });
  it("submits immediately after an accepted drop for a multi-candidate upgrade", async () => {
    const e = await environment();
    await e.manager.dispatch("/selected");
    await e.manager.dispatch("/desktop/upgrade-plan", {
      currentCttId: "1001",
      cttIds: ["1002"],
      confirm: true,
    });
    const task = (await e.state()).tasks.find((t) => t.mode === "upgrade")!;
    await e.manager.dispatch("/desktop/start-many", {
      ids: [task.id],
      confirm: true,
    });
    await e.run();
    const log = await control();
    expect(log.calls["/dhu/selectcourse/cancelSC"]).toBe(1);
    expect(log.calls["/dhu/selectcourse/scSubmit"]).toBe(1);
    expect(log.selected.map((c: any) => c.jxbdm)).toEqual(["1002"]);
  });
  it("never submits the replacement after a lost drop response", async () => {
    const e = await environment();
    await e.manager.dispatch("/selected");
    await control("drop-unknown");
    await e.manager.dispatch("/desktop/upgrade-plan", {
      currentCttId: "1001",
      cttIds: ["1002"],
      confirm: true,
    });
    const task = (await e.state()).tasks.find((t) => t.mode === "upgrade")!;
    await e.manager.dispatch("/desktop/start-many", {
      ids: [task.id],
      confirm: true,
    });
    await e.run();
    expect((await e.state()).tasks.find((t) => t.id === task.id)?.state).toBe(
      "uncertain",
    );
    const log = await control();
    expect(log.calls["/dhu/selectcourse/scSubmit"]).toBeUndefined();
  });
  it("pauses for manual CAPTCHA and submits only the typed value", async () => {
    const e = await environment();
    await control("captcha");
    await e.manager.dispatch("/desktop/start-many", {
      ids: [e.task.id],
      mode: "direct",
      confirm: true,
    });
    await e.run();
    expect((await e.state()).tasks[0].state).toBe("captcha");
    await e.manager.dispatch("/captcha-submit", {
      id: e.task.id,
      code: "fixture",
    });
    expect((await e.state()).tasks[0].state).toBe("done");
    expect((await control()).calls["/dhu/selectcourse/scSubmit"]).toBe(2);
  });
});
