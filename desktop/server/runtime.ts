import { CookieJar, type SerializedCookieJar } from "tough-cookie";
import { CourseSelectError, isRequestTimeout } from "../../typescript/src/client";
import { DesktopAcademicClient } from "./student-exams";
import { CAS, JW, hasWebProxySession } from "../../typescript/src/webproxy";
import type { DesktopVpn } from "./vpn";
import { selectionResult, selectionMessage } from "../../typescript/src/parser";
import { rememberApplications, applicationView, withdrawApplication, type ApplicationDropLedger } from "../../typescript/src/applications";
import type { ApplicationSnapshot, ConnectionMode } from "../../typescript/src/types";
import { bundledCatalog, catalogMeta } from "../../typescript/src/snapshot";
import { validateSemester } from "../../typescript/src/timetable";
import { semesterName, semesters } from "../../typescript/src/semester";
import { matchStudentCourses } from "../../typescript/src/student-table";
import {
  savedSelection,
  rememberSelection,
} from "../../typescript/src/selected-semesters";
import {
  readSemesterCatalogs,
  type SemesterCatalogs,
} from "../../typescript/src/semester-catalogs";
import type {
  CourseSelectView,
  Host,
  Section,
  SelectedCourse,
  SelectionTask,
  SavedTimetable,
  SelectedSemesterView,
  SavedExamList,
  ExamListResult,
} from "../../typescript/src/types";

import type { Mode, DesktopTask, DesktopView, Log, RuntimeFeatureFlags } from "../shared/types";
export type { Mode, DesktopTask, DesktopView, Log } from "../shared/types";
interface Account {
  connectionMode?: ConnectionMode;
  id: string;
  name: string;
  username: string;
  password?: string;
  cookies: SerializedCookieJar;
  selected: SelectedCourse[];
  applications?: ApplicationSnapshot;
  expired?: boolean;
  timetable?: SavedTimetable;
  selectedSemesters?: Record<string, SavedTimetable>;
  exams?: Record<string, SavedExamList>;
}
interface Settings {
  interval: number;
  pickupInterval: number;
  theme: "dark" | "light";
  pushToken: string;
}
interface State {
  semesterCatalogs: SemesterCatalogs;
  catalogInfo?: { termId: number; termName: string; recordedAt: string };
  version: 1;
  desktopVersion: 1;
  accounts: Account[];
  currentAccount: string;
  termId: number;
  courses: CourseSelectView["courses"];
  sections: CourseSelectView["sections"];
  catalogRevision: string;
  tasks: DesktopTask[];
  drops: Record<string, "pending" | "done">;
  applicationDrops?: ApplicationDropLedger;
  settings: Settings;
  logs: Log[];
}
const fail = (message: string): never => {
  throw new CourseSelectError("ACADEMIC_INPUT", message);
};
const id = () => crypto.randomUUID();
const courseLogLabel = (section: Pick<Section, "courseName" | "cttId">) =>
  `${section.courseName?.trim() || "未知课程"} (${section.cttId || "编号未提供"})`;
const active = (task: DesktopTask) =>
  task.state === "watching" && !task.stopRequested;
const same = (a: SelectedCourse, b: Section | SelectedCourse) =>
  (!!a.cttId && a.cttId === b.cttId) ||
  (a.courseCode === b.courseCode && a.classNo === b.classNo);
export const desktopRoutes = new Set([
  "/state",
  "/login",
  "/login/code",
  "/login/verify",
  "/login/cancel",
  "/account",
  "/remove-account",
  "/selected",
  "/applications",
  "/applications/withdraw",
  "/exams",
  "/exams/add",
  "/exams/remove",
  "/selected/semester",
  "/teaching-plan",
  "/catalog",
  "/sections",
  "/plan",
  "/select",
  "/start",
  "/pause",
  "/captcha-submit",
  "/remove-task",
  "/captcha",
  "/drop",
  "/upgrade",
  "/timetable/semester",
  "/timetables",
  "/stop-all",
  "/desktop/account-save",
  "/desktop/login-many",
  "/desktop/settings",
  "/desktop/start-many",
  "/desktop/task-mode",
  "/desktop/remove-many",
  "/desktop/clear-successful",
  "/desktop/drop-plan",
  "/desktop/upgrade-plan",
  "/desktop/clear-logs",
  "/desktop/push-test",
  "/desktop/vpn/login",
  "/desktop/vpn/verify",
  "/desktop/vpn/disconnect",
  "/desktop/fetch",
  "/desktop/fetch-stop",
]);

function validSeatCount(value: unknown) {
  if (typeof value === "string" && /^\d+$/.test(value.trim())) value = Number(value);
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

export class DesktopRuntime {
  private state!: State;
  private ready?: Promise<void>;
  private saves: Promise<void> = Promise.resolve();
  private clients = new Map<string, DesktopAcademicClient>();
  private logins = new Map<string, Promise<void>>();
  private pendingLogins = new Map<string, DesktopAcademicClient>();
  private running = new Map<string, Promise<void>>();
  private locks = new Set<string>();
  private networkPushTimes = new Map<string, number>();
  private networkPushJobs = new Set<Promise<void>>();
  private vpnFailureNotified = false;
  private fetchStop = false;
  private fetchJob?: Promise<void>;
  private progress = { running: false, current: 0, total: 0, message: "" };
  private now: () => number;
  private catalogInfo = {
    termId: catalogMeta.termId,
    termName: catalogMeta.termName,
    recordedAt: catalogMeta.recordedAt,
  };
  constructor(
    private host: Host & {
      vpn?: DesktopVpn;
      minimumInterval?: () => number;
      features?: RuntimeFeatureFlags;
    },
    private initialCatalog = bundledCatalog(),
  ) {
    this.now = host.now ?? Date.now;
  }
  private directLoginAllowed() {
    return this.host.features?.directLogin ?? true;
  }
  private minimumInterval() {
    return this.host.minimumInterval?.() ?? 0;
  }
  private setRetryTime(task: DesktopTask, nominal: number, roundAt: number) {
    task.lastRoundAt = roundAt;
    task.nextAt = Math.max(nominal, roundAt + this.minimumInterval() * 1000);
  }
  private load() {
    return (this.ready ??= (async () => {
      const saved = (await this.host.storage.read()) as
        | Partial<State>
        | undefined;
      if (
        saved &&
        (saved.version !== 1 ||
          !Array.isArray(saved.accounts) ||
          !Array.isArray(saved.tasks))
      )
        throw new Error("本地教务数据无法读取，原数据未覆盖。");
      this.state = {
        version: 1,
        desktopVersion: 1,
        accounts: [],
        currentAccount: "",
        semesterCatalogs: {},
        termId: 89,
        ...structuredClone(this.initialCatalog),
        catalogRevision: catalogMeta.revision,
        tasks: [],
        drops: {},
        settings: {
          interval: 0.5,
          pickupInterval: 0.5,
          theme: "light",
          pushToken: "",
        },
        logs: [],
        ...saved,
      } as State;
      this.state.desktopVersion = 1;
      this.state.semesterCatalogs = readSemesterCatalogs(
        saved?.semesterCatalogs,
      );
      this.state.settings = {
        interval: 0.5,
        pickupInterval: 0.5,
        theme: "light",
        pushToken: "",
        ...saved?.settings,
      };
      this.state.settings.pickupInterval = saved?.settings?.pickupInterval ?? saved?.settings?.interval ?? 0.5;
      delete (this.state.settings as Settings & { concurrency?: number }).concurrency;
      const bundledInfo = {
        termId: 89,
        termName: semesterName(89),
        recordedAt: catalogMeta.recordedAt,
      };
      if (
        !this.state.semesterCatalogs["89"] ||
        saved?.catalogRevision !== catalogMeta.revision
      )
        this.state.semesterCatalogs["89"] = {
          ...structuredClone(this.initialCatalog),
          info: bundledInfo,
        };
      if (
        saved &&
        saved.catalogRevision !== catalogMeta.revision &&
        this.state.termId === 89
      )
        Object.assign(this.state, structuredClone(this.initialCatalog), {
          catalogInfo: bundledInfo,
        });
      this.state.catalogRevision = catalogMeta.revision;
      for (const account of this.state.accounts) {
        account.name ||= account.username;
        account.connectionMode ??= "webproxy";
        if (account.connectionMode === "webproxy" && !hasWebProxySession(account.cookies)) account.expired = true;
        if (account.connectionMode === "direct" && !account.cookies?.cookies?.some(c => c.domain === "jwgl.dhu.edu.cn" && c.key === "JSESSIONID")) account.expired = true;
        if (
          account.timetable &&
          !account.selectedSemesters?.[String(account.timetable.termId)]
        )
          rememberSelection(account, account.timetable);
      }
      this.catalogInfo =
        this.state.catalogInfo?.termId === this.state.termId
          ? this.state.catalogInfo
          : {
              termId: this.state.termId,
              termName:
                this.state.termId === 89
                  ? catalogMeta.termName
                  : semesterName(this.state.termId),
              recordedAt:
                this.state.termId === 89
                  ? catalogMeta.recordedAt
                  : "原缓存，时间未记录",
            };
      this.rememberCatalog();
      for (const task of this.state.tasks) {
        task.mode ??= task.kind === "upgrade" ? "upgrade" : "pickup";
        task.candidates ??= [task.section];
        task.prerequisites ??= [];
        task.failures ??= 0;
        task.checks ??= 0;
        if (task.state === "pending") {
          task.state = "uncertain";
          task.message = "上次提交中途退出，请回查已选课程；不会自动重发。";
        }
      }
      this.mergePickupPlans();
    })());
  }
  private save() {
    this.state.catalogInfo = this.catalogInfo;
    this.rememberCatalog();
    for (const account of this.state.accounts) {
      const client = this.clients.get(account.id);
      if (client) account.cookies = client.snapshot();
    }
    const value = structuredClone(this.state);
    const pending = this.saves
      .catch(() => {})
      .then(() => this.host.storage.write(value));
    this.saves = pending;
    return pending;
  }
  private log(message: string, level: Log["level"] = "info") {
    this.state.logs.push({
      id: (this.state.logs.at(-1)?.id ?? 0) + 1,
      at: this.now(),
      level,
      message,
    });
    if (this.state.logs.length > 1500)
      this.state.logs.splice(0, this.state.logs.length - 1500);
  }
  private view(): DesktopView {
    return structuredClone({
      features: this.host.features,
      vpn: this.host.vpn?.view(),
      accounts: this.state.accounts.map((a) => ({
        id: a.id,
        connectionMode: a.connectionMode ?? "webproxy",
        username:
          a.name === a.username ? a.username : `${a.name} (${a.username})`,
        savedPassword: !!a.password,
        signedIn: !a.expired,
        selected: a.selected,
        applications: applicationView(a, this.state.applicationDrops),
        timetable: a.timetable,
        exams: a.exams,
        loginChallenge: this.pendingLogins.get(a.id)?.challenge(),
      })),
      people: this.state.accounts.map((a) => ({
        id: a.id,
        connectionMode: a.connectionMode ?? "webproxy",
        name: a.name,
        username: a.username,
        savedPassword: !!a.password,
        signedIn: !a.expired,
      })),
      catalogInfo: this.catalogInfo,
      currentAccount: this.state.currentAccount,
      termId: this.state.termId,
      courses: this.state.courses,
      sections: this.state.sections,
      tasks: this.state.tasks,
      background: true,
      settings: {
        interval: this.state.settings.interval,
        pickupInterval: this.state.settings.pickupInterval,
        theme: this.state.settings.theme,
        pushConfigured: !!this.state.settings.pushToken,
      },
      logs: this.state.logs,
      running: this.running.size,
      fetchProgress: this.progress,
    });
  }
  private rememberCatalog() {
    this.state.semesterCatalogs[String(this.state.termId)] = {
      courses: this.state.courses,
      sections: this.state.sections,
      info: { ...this.catalogInfo },
    };
  }
  private async selectionCatalog(
    account: Account,
    termId: number,
    courses: SelectedCourse[],
  ) {
    const existing = this.state.semesterCatalogs[String(termId)];
    const catalog = existing
      ? structuredClone(existing)
      : {
          courses: await this.read(account, (client) => client.catalog(termId)),
          sections: {} as Record<string, Section[]>,
          info: {
            termId,
            termName: semesterName(termId),
            recordedAt: this.hkTime(),
          },
        };
    const normalize = (name: string) =>
      name.normalize("NFKC").replace(/\s+/g, "").toLowerCase();
    const needed = catalog.courses.filter((course) =>
      courses.some(
        (row) =>
          !row.cttId && normalize(row.courseName) === normalize(course.name),
      ),
    );
    for (const course of needed)
      if (!catalog.sections[course.code])
        catalog.sections[course.code] = await this.read(account, (client) =>
          client.sections(course.code, termId, course.name),
        );
    this.state.semesterCatalogs[String(termId)] = catalog;
    if (termId === this.state.termId) this.state.sections = catalog.sections;
    return catalog;
  }
  private account(value = this.state.currentAccount) {
    return (
      this.state.accounts.find((a) => a.id === value) ??
      fail("请先添加并选择教务账号。")
    );
  }
  private client(account: Account) {
    if (!this.clients.has(account.id))
      this.clients.set(
        account.id,
        new DesktopAcademicClient(this.academicFetch(account), account.cookies, account.connectionMode),
      );
    return this.clients.get(account.id)!;
  }
  private academicFetch(account: Account): typeof fetch {
    return async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      const direct = account.connectionMode === "direct" && !this.host.vpn?.view().routing
        && [CAS, JW].includes(url.origin);
      try {
        return await this.host.fetch(input, init);
      } catch (error) {
        if (direct) this.directTimeout(account, error, url.hostname);
        this.checkVpn();
        throw error;
      }
    };
  }
  private directTimeout(account: Account, error: unknown, target = "学校认证或教务服务") {
    if (account.connectionMode === "direct" && !this.host.vpn?.view().routing && isRequestTimeout(error))
      this.networkPush(`direct:${account.id}`, "直连请求超时",
        `${account.name}：访问 ${target} 超时，请检查后端网络及学校服务。`);
  }
  private checkVpn() {
    const vpn = this.host.vpn?.view();
    if (vpn?.status !== "failed" || !vpn.routing) {
      this.vpnFailureNotified = false;
      return;
    }
    if (!this.vpnFailureNotified) {
      this.vpnFailureNotified = true;
      this.networkPush("vpn", "VPN 已断开", "学校 VPN 连接异常，请检查本机 isec2socks 并重新登录 VPN。教务请求不会自动切换到公网。", 0);
    }
  }
  private networkPush(key: string, title: string, content: string, cooldown = 5 * 60_000) {
    if (!this.state.settings.pushToken) return;
    const previous = this.networkPushTimes.get(key), now = this.now();
    if (previous !== undefined && now - previous < cooldown) return;
    // Reserve before sending so parallel tasks cannot send duplicate alerts.
    this.networkPushTimes.set(key, now);
    this.log(`${title}，正在发送 PushPlus 通知。`, "error");
    const work = this.push(title, content).catch(async () => {
      this.log("PushPlus 网络告警推送未成功，请检查通知配置及网络。", "error");
      await this.save();
    }).catch(() => {});
    this.networkPushJobs.add(work);
    void work.then(() => this.networkPushJobs.delete(work));
  }
  private async loginAccount(account: Account, password = account.password) {
    const pending = this.pendingLogins.get(account.id);
    if (pending?.challenge()) throw new CourseSelectError("ACADEMIC_MFA_REQUIRED", "请在账号页完成企业微信验证。");
    this.pendingLogins.delete(account.id);
    if (!password) fail("该账号未保存密码，请输入密码重新登录。");
    let login = this.logins.get(account.id);
    if (!login) {
      login = (async () => {
        const client = new DesktopAcademicClient(this.academicFetch(account), undefined, account.connectionMode);
        account.expired = true;
        account.cookies = new CookieJar().serializeSync()!;
        this.clients.delete(account.id);
        try {
          await client.login(account.username, password!);
        } catch (error) {
          this.directTimeout(account, error);
          if (error instanceof CourseSelectError && error.code === "ACADEMIC_MFA_REQUIRED") {
            this.pendingLogins.set(account.id, client);
            this.log(`${account.name}：密码已验证，请在账号页完成企业微信验证。`);
          }
          await this.save();
          throw error;
        }
        this.clients.set(account.id, client);
        account.expired = false;
        this.log(`${account.name}：${account.connectionMode === "direct" ? "直连" : "WebProxy"} 教务登录成功。`, "success");
        await this.save();
      })();
      this.logins.set(account.id, login);
      void login.finally(() => this.logins.delete(account.id)).catch(() => {});
    }
    await login;
  }
  private pendingLogin(account: Account) {
    const client = this.pendingLogins.get(account.id);
    if (!client?.challenge()) {
      this.pendingLogins.delete(account.id);
      throw new CourseSelectError("ACADEMIC_VERIFICATION", "登录验证已过期，请重新输入密码登录。");
    }
    return client;
  }
  private async read<T>(
    account: Account,
    operation: (client: DesktopAcademicClient) => Promise<T>,
  ): Promise<T> {
    try {
      return await operation(this.client(account));
    } catch (error) {
      this.directTimeout(account, error);
      if (
        !(error instanceof CourseSelectError) ||
        error.code !== "ACADEMIC_SESSION"
      )
        throw error;
      account.expired = true;
      await this.save();
      await this.loginAccount(account);
      return operation(this.client(account));
    }
  }
  private section(value: unknown, manual = false): Section {
    const key = String(value ?? "").trim();
    const found = Object.values(this.state.sections)
      .flat()
      .find((s) => s.cttId === key);
    if (found) return structuredClone(found);
    if (!manual || !/^\d{1,16}$/.test(key))
      return fail("未找到教学班，请查询后选择或输入有效课程编号。");
    return {
      cttId: key,
      courseCode: "",
      courseName: "手工课程",
      classNo: "",
      teacher: "",
      capacity: 0,
      enrolled: 0,
      applied: 0,
      scope: "",
      campus: "",
      schedule: [],
    };
  }
  private task(
    account: Account,
    section: Section,
    mode: Mode = "pickup",
    current?: SelectedCourse,
    candidates = [section],
  ): DesktopTask {
    return {
      id: id(),
      accountId: account.id,
      section,
      candidates,
      current,
      mode,
      kind: mode === "upgrade" ? "upgrade" : "select",
      state: "paused",
      interval: mode === "pickup" || mode === "upgrade" ? this.state.settings.pickupInterval : this.state.settings.interval,
      nextAt: this.now(),
      attempts: 0,
      checks: 0,
      updatedAt: this.now(),
      message: "计划已保存，尚未启动。",
      prerequisites: [],
      failures: 0,
    };
  }
  private mergePickupPlans(preferredId?: string) {
    const owners = new Map<string, DesktopTask>();
    const removed = new Set<string>();
    for (const task of [...this.state.tasks].sort((a, b) => a.id === preferredId ? -1 : b.id === preferredId ? 1 : 0)) {
      if (task.mode !== "pickup" || !task.section.courseCode || !["paused", "failed"].includes(task.state) || this.running.has(task.id) || task.scheduledAt || task.once) continue;
      if (task.groupedInto && this.state.tasks.some(t => t.id === task.groupedInto && (active(t) || this.running.has(t.id) || ["pending", "uncertain", "captcha"].includes(t.state)))) continue;
      const key = `${task.accountId}:${task.section.courseCode}`;
      const owner = owners.get(key);
      if (!owner) { owners.set(key, task); delete task.groupedInto; continue; }
      owner.candidates = [...new Map([...owner.candidates, ...task.candidates].map(s => [s.cttId, s])).values()];
      owner.attempts += task.attempts;
      owner.checks = (owner.checks ?? 0) + (task.checks ?? 0);
      removed.add(task.id);
    }
    this.state.tasks = this.state.tasks.filter(t => !removed.has(t.id));
  }
  private async selected(
    account: Account,
    provided?: { courses: SelectedCourse[]; termId: number | null; applications?: SelectedCourse[] },
  ) {
    const result = provided ?? (await this.read(account, (c) => c.selected()));
    rememberApplications(account, result, this.now(), this.state.applicationDrops ??= {});
    const old =
      result.termId === null
        ? account.timetable
        : savedSelection(account, result.termId);
    account.selected = result.courses;
    account.timetable = {
      termId: result.termId,
      checkedAt: this.now(),
      courses: structuredClone(result.courses),
      source: "selection",
      anchorMonday:
        old?.termId === result.termId ? (old?.anchorMonday ?? null) : null,
      anchorWeek: old?.termId === result.termId ? (old?.anchorWeek ?? 1) : 1,
    };
    rememberSelection(account, account.timetable);
    for (const task of this.state.tasks.filter(
      (t) => t.accountId === account.id,
    )) {
      if (
        task.current &&
        !result.courses.some((c) => same(c, task.current!)) &&
        this.state.drops[
          `${account.id}:${task.current.courseCode}:${task.current.classNo}`
        ] === "pending"
      ) {
        this.state.drops[
          `${account.id}:${task.current.courseCode}:${task.current.classNo}`
        ] = "done";
        task.dropConfirmed = true;
      }
      if (
        task.current &&
        this.state.drops[
          `${account.id}:${task.current.courseCode}:${task.current.classNo}`
        ] === "done"
      )
        task.dropConfirmed = true;
      if (["pending", "uncertain"].includes(task.state)) {
        if (
          task.mode === "drop" &&
          task.current &&
          !result.courses.some((c) => same(c, task.current!))
        ) {
          task.state = "done";
          task.message = "已回读确认退课。";
        } else if (
          task.mode !== "drop" &&
          result.courses.some((c) => same(c, task.section))
        ) {
          task.state = "done";
          task.message = "已在已选课程中回读确认。";
        } else if (task.mode !== "drop" && result.applications?.some(c => same(c, task.section))) {
          task.state = "done";
          task.message = "已在申请列表中回读确认，等待录取。";
        }
      }
    }
    await this.save();
    return result.courses;
  }
  private async notice(task: DesktopTask, title: string) {
    const account = this.account(task.accountId),
      body = `${account.name} · ${task.section.courseName} · ${task.section.teacher} · ${task.section.cttId}\n${task.message}`;
    await this.resultNotice(task.id + ":" + task.state, title, body);
  }
  private async resultNotice(id: string, title: string, body: string, route = "/tasks") {
    await this.host
      .notify({ id, title, body, route })
      .catch(() => {});
    if (this.state.settings.pushToken)
      try {
        await this.push(title, body);
      } catch {
        this.log("PushPlus 推送未成功，操作结果已保留。", "error");
        await this.save();
      }
  }
  private async push(title: string, content: string) {
    const response = await this.host.fetch("https://www.pushplus.plus/send", {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(15000),
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        token: this.state.settings.pushToken,
        title,
        content,
        template: "txt",
      }),
    });
    const result = await response.json();
    if (!response.ok || result.code !== 200)
      throw new Error("PushPlus 推送未成功。");
  }
  private async submit(task: DesktopTask, captcha = "") {
    const account = this.account(task.accountId);
    if (["pending", "uncertain", "done"].includes(task.state))
      fail("提交结果待确认或已完成，不能重复发送。");
    task.state = "pending";
    task.attempts++;
    task.message = "正在提交，等待教务确认。";
    let responseReceived = false;
    try {
      const response = await this.client(account).select(task.section.cttId, captcha);
      responseReceived = true;
      const result = selectionResult(response);
      if (result === "captcha") {
        task.state = "captcha";
        task.message = "需要人工输入图片验证码。";
      } else if (result === "accepted" || result === "already") {
        const currentSelection = await this.read(account, c => c.selected());
        const selected = await this.selected(account, currentSelection),
          confirmed = selected.find((c) => same(c, task.section)),
          applied = currentSelection.applications?.find(c => same(c, task.section));
        task.state = confirmed || applied ? "done" : "uncertain";
        if (confirmed)
          Object.assign(task.section, {
            courseCode: confirmed.courseCode,
            courseName: confirmed.courseName,
            classNo: confirmed.classNo,
            teacher: confirmed.teacher,
            schedule: confirmed.schedule,
          });
        task.message =
          confirmed
            ? "选课成功，已回读确认。"
            : applied ? "选课申请已提交，等待录取。" : "教务已接受，已选及申请列表尚未确认，请刷新回查。";
      } else if (result === "uncertain") {
        task.state = "uncertain";
        task.message = "提交结果未知，请回查已选；不会自动重发。";
      } else {
        task.state = task.once || task.stopRequested ? "paused" : "watching";
        task.message = selectionMessage(response) || "未能解析教务返回的具体原因。";
        if (task.mode === "pickup" && task.candidates.length > 1)
          task.pickupAfter = task.section.cttId;
      }
    } catch (error) {
      this.directTimeout(account, error);
      if (!responseReceived && isRequestTimeout(error)) {
        task.state = task.once || task.stopRequested ? "paused" : "watching";
        task.message = task.once
          ? "本次选课请求超时，可再次点击选择课程。"
          : task.stopRequested ? "选课请求超时，任务已停止。" : "选课请求超时，按原任务模式继续重试。";
      } else if (
        error instanceof CourseSelectError &&
        error.code === "ACADEMIC_SESSION"
      ) {
        // A recognized login-page response explicitly rejected authentication; unknown redirects stay uncertain.
        account.expired = true;
        if (task.once) {
          task.state = "paused";
          task.message = "教务登录已失效，单次提交已停止，请重新登录。";
        } else {
          try {
            await this.loginAccount(account);
            const enrolled = await this.selected(account);
            task.state = enrolled.some((c) => same(c, task.section))
              ? "done"
              : task.stopRequested
                ? "paused"
                : "watching";
            task.message =
              task.state === "done"
                ? "重登后已回读确认选课成功。"
                : "明确登录失效后已重登，等待下一轮。";
          } catch {
            task.state = "paused";
            task.message = "登录失效且无法自动重登，请重新登录后继续。";
          }
        }
      } else {
        task.state = "uncertain";
        task.message = "提交响应丢失或无法识别，请回查已选；不会自动重发。";
      }
    }
    task.updatedAt = this.now();
    this.setRetryTime(task, task.updatedAt + task.interval * 1000, task.updatedAt);
    this.log(
      `${account.name} · ${courseLogLabel(task.section)}：${task.message}`,
      task.state === "done"
        ? "success"
        : task.state === "uncertain"
          ? "error"
          : "info",
    );
    await this.save();
    if (["done", "uncertain", "captcha"].includes(task.state))
      await this.notice(
        task,
        task.state === "done"
          ? account.selected.some(c => same(c, task.section)) ? "选课成功" : "选课申请已提交"
          : task.state === "captcha"
            ? "选课需要验证码"
            : "选课结果待确认",
      );
  }
  private async dropNow(account: Account, current: SelectedCourse) {
    const key = `${account.id}:${current.courseCode}:${current.classNo}`;
    if (this.state.drops[key] === "pending")
      throw new CourseSelectError("ACADEMIC_UNCERTAIN", "已有退课结果待确认，请先刷新已选课程或到教务系统核对。");
    this.state.drops[key] = "pending";
    try {
      const response = await this.client(account).drop(current.courseCode, current.classNo);
      const result = selectionResult(response);
      if (result === "rejected" || result === "captcha") {
        delete this.state.drops[key];
        throw new CourseSelectError("ACADEMIC_REJECTED", selectionMessage(response) || "教务拒绝退课，请核对后重试。");
      }
      if (result !== "accepted") throw new Error();
      const enrolled = await this.selected(account);
      if (enrolled.some(course => same(course, current))) throw new Error();
      this.state.drops[key] = "done";
    } catch (error) {
      this.directTimeout(account, error);
      const rejected = error instanceof CourseSelectError && error.code === "ACADEMIC_REJECTED";
      const message = rejected ? error.message : "退课结果未知，已加入任务工作台，请回查已选；不会自动重发。";
      let task = this.state.tasks.find(task => task.accountId === account.id && task.mode === "drop"
        && task.current && same(task.current, current) && task.state !== "done" && !this.running.has(task.id));
      if (!task) {
        task = this.task(account, { ...current, capacity: 0, enrolled: 0, applied: 0, scope: "", campus: "" }, "drop", current);
        this.state.tasks.push(task);
      }
      task.state = rejected ? "failed" : "uncertain";
      task.message = message;
      task.updatedAt = this.now();
      this.log(`${account.name} · ${courseLogLabel(current)}：${message}`, "error");
      throw new CourseSelectError(rejected ? "ACADEMIC_REJECTED" : "ACADEMIC_UNCERTAIN", message);
    }
    for (const task of this.state.tasks.filter(task => task.accountId === account.id && task.mode === "drop"
      && task.current && same(task.current, current) && !this.running.has(task.id))) {
      task.state = "done";
      task.dropConfirmed = true;
      task.message = "退课成功，已回读确认。";
      task.updatedAt = this.now();
    }
    this.log(`${account.name} · ${courseLogLabel(current)}：退课成功，已回读确认。`, "success");
    await this.resultNotice(`drop:${key}:${this.now()}`, "退课完成", `${account.name} · ${courseLogLabel(current)}\n退课成功，已回读确认。`, "/selected");
  }
  private async dropTask(task: DesktopTask, immediate = false) {
    const account = this.account(task.accountId),
      current = task.current ?? fail("没有待退班级。"),
      key = `${account.id}:${current.courseCode}:${current.classNo}`;
    if (!immediate) {
      const courses = await this.selected(account);
      if (!courses.some((c) => same(c, current))) {
        task.dropConfirmed = true;
        this.state.drops[key] = "done";
        return;
      }
    }
    if (this.state.drops[key] === "pending") {
      task.state = "uncertain";
      task.message = "此前退课结果待确认，不会重复退课。";
      return;
    }
    if (task.stopRequested) return;
    this.state.drops[key] = "pending";
    task.state = "pending";
    task.message = "正在退课，等待教务确认。";
    if (!immediate) await this.save();
    try {
      const result = selectionResult(
        await this.client(account).drop(current.courseCode, current.classNo),
      );
      if (result === "rejected" || result === "captcha") {
        delete this.state.drops[key];
        task.state = "failed";
        task.message = "教务拒绝退课，未继续选课。";
        return;
      }
      if (result !== "accepted") throw new Error();
      if (!immediate) {
        const enrolled = await this.selected(account);
        if (enrolled.some((c) => same(c, current))) throw new Error();
      } else {
        account.selected = account.selected.filter(course => !same(course, current));
      }
      task.dropConfirmed = true;
      this.state.drops[key] = "done";
      task.state = task.stopRequested ? "paused" : "watching";
      task.message = immediate ? "教务已接受退课，准备提交目标班级。" : "旧课退课已回读确认。";
    } catch (error) {
      this.directTimeout(account, error);
      task.state = "uncertain";
      task.message = "退课结果未知，已停止后续选课，请回查已选。";
    } finally {
      if (!immediate || !task.dropConfirmed) await this.save();
    }
  }
  private async canUpgrade(account: Account, task: DesktopTask, code: string) {
    const access = await this.read(account, c => c.access(code));
    if (selectionResult(access) === "already") {
      const selected = await this.selected(account);
      const found = task.candidates.find(s => selected.some(c => same(c, s)));
      if (!found) throw new CourseSelectError(
        "ACADEMIC_QUERY",
        selectionMessage(access) || "教务提示已选，但未找到候选班级，请核对已选课程。",
      );
      task.section = found;
      task.state = "done";
      task.message = "候选已在已选中，目标已完成，未退旧课。";
      return false;
    }
    if (access?.success !== true) throw new CourseSelectError(
      "ACADEMIC_QUERY",
      selectionMessage(access) || "教务未返回课程选课权限检查的具体原因。",
    );
    return active(task);
  }
  private async execute(task: DesktopTask, tickAt: number) {
    const account = this.account(task.accountId);
    let pollStartedAt: number | undefined;
    let pickupStartedAt: number | undefined;
    try {
      if (account.expired) await this.loginAccount(account);
      if (!active(task)) return;
      if (task.mode === "drop") {
        await this.dropTask(task);
        if (task.dropConfirmed) {
          task.state = "done";
          task.message = "退课成功，已回读确认。";
          await this.notice(task, "退课完成");
        }
        return;
      }
      if (task.mode === "direct") {
        await this.submit(task);
        return;
      }
      const vacancies = new Map<string, Map<string, boolean>>();
      const missing: string[] = [];
      // Only a definite rejection changes pickup priority. Keep the saved plan in order.
      const start = task.mode === "pickup" && task.pickupAfter
        ? task.candidates.findIndex(s => s.cttId === task.pickupAfter) + 1 : 0;
      let chosen: Section | undefined;
      for (let i = 0; i < task.candidates.length; i++) {
        const candidate = task.candidates[(start + i) % task.candidates.length];
        if (!active(task)) return;
        const code = candidate.courseCode;
        if (!code) fail("捡漏和升级需要课程代码，请先刷新或导入课程信息。");
        let seats = vacancies.get(code);
        if (!seats) {
          if (task.mode === "upgrade" && !await this.canUpgrade(account, task, code)) return;
          // Count the request itself toward the period. Ignore stale ticks
          // after a long login or stall instead of firing catch-up requests.
          if (task.mode === "pickup" && pollStartedAt === undefined) {
            const now = this.now();
            pickupStartedAt = now;
            pollStartedAt = now - tickAt < task.interval * 1000 ? tickAt : now;
          }
          task.checks = (task.checks ?? 0) + 1;
          const rows = await this.read(account, (c) => c.available(code));
          seats = new Map();
          for (const row of rows) {
            if (!row || !validSeatCount(row.maxCnt) || !validSeatCount(row.enrollCnt)) continue;
            seats.set(String(row.cttId).trim(), Number(row.maxCnt) > Number(row.enrollCnt));
          }
          vacancies.set(code, seats);
        }
        const open = seats.get(String(candidate.cttId).trim());
        if (open === undefined) missing.push(candidate.cttId);
        if (open) {
          chosen = candidate;
          break;
        }
      }
      if (!active(task)) return;
      task.failures = 0;
      if (!chosen) {
        const message = missing.length
          ? `教务未返回有效余位数据：${missing.join("、")}，继续监控。`
          : "所有候选班级暂无余量，继续监控。";
        if (missing.length && task.message !== message)
          this.log(`${account.name} · ${courseLogLabel(task.section)}：${message}`, "error");
        task.message = message;
        return;
      }
      task.section = chosen;
      if (task.mode === "upgrade" && !task.dropConfirmed) {
        await this.dropTask(task, true);
        if (!task.dropConfirmed || !active(task)) return;
      }
      await this.submit(task);
    } catch (error) {
      task.failures++;
      const auth =
        error instanceof CourseSelectError &&
        [
          "ACADEMIC_SESSION",
          "ACADEMIC_LOGIN",
          "ACADEMIC_VERIFICATION",
          "ACADEMIC_MFA_REQUIRED",
          "ACADEMIC_ACCOUNT",
        ].includes(error.code);
      if (task.state !== "pending" && task.state !== "uncertain")
        task.state = auth || task.stopRequested ? "paused" : "watching";
      task.message = auth
        ? "WebProxy 登录需要验证，请在账号页完成登录后继续。"
        : error instanceof CourseSelectError
          ? error.message
          : "读取失败，已退避等待重试。";
      this.log(
        `${account.name} · ${courseLogLabel(task.section)}：${task.message}`,
        "error",
      );
    } finally {
      task.updatedAt = this.now();
      const interval = Math.max(task.interval, this.minimumInterval());
      const nextAt = task.failures
        ? task.updatedAt + Math.max(5, Math.min(60, interval * 2 ** Math.min(task.failures, 8))) * 1000
        : (pollStartedAt ?? task.updatedAt) + task.interval * 1000;
      this.setRetryTime(task, nextAt, pickupStartedAt ?? task.updatedAt);
      if (task.state === "done")
        for (const child of this.state.tasks.filter(
          (t) => t.groupedInto === task.id,
        )) {
          child.state = "done";
          child.message = account.selected.some(c => same(c, task.section)) ? `同课程候选组已选入 ${task.section.cttId}，本候选不再提交。` : `同课程候选组已提交 ${task.section.cttId} 的申请，等待录取，本候选不再提交。`;
        }
      // Active pickup polls only update memory. submit() persists its own result,
      // and stops, session changes and terminal transitions persist separately.
      if (pollStartedAt === undefined || !active(task)) await this.save();
    }
  }
  async tick(tickAt = this.now()) {
    await this.load();
    this.checkVpn();
    for (const task of this.state.tasks) {
      if (task.scheduledAt && active(task) && task.scheduledAt <= this.now()) {
        if (this.now() - task.scheduledAt > 60000) {
          task.state = "paused";
          task.message = "错过定时启动超过一分钟，已暂停，请重新确认。";
        } else {
          task.message = "定时已触发。";
          this.log(
            `定时启动：${courseLogLabel(task.section)}`,
          );
        }
        delete task.scheduledAt;
        await this.save();
      }
      if (
        !active(task) ||
        task.groupedInto ||
        task.scheduledAt ||
        Math.max(task.nextAt, (task.lastRoundAt ?? -Infinity) + this.minimumInterval() * 1000) > this.now() ||
        this.running.has(task.id)
      )
        continue;
      const dependencies = task.prerequisites.map((key) =>
        this.state.tasks.find((t) => t.id === key),
      );
      if (
        dependencies.some(
          (t) => !t || ["failed", "uncertain", "paused"].includes(t.state),
        )
      ) {
        task.state = "paused";
        task.message = "前置退课未完成，已停止选课。";
        await this.save();
        continue;
      }
      if (dependencies.some((t) => t?.state !== "done")) continue;
      const keys = [
        task.current?.courseCode,
        ...task.candidates.map((s) => task.mode === "direct" ? `class:${s.cttId}` : s.courseCode || s.cttId),
      ]
        .filter(Boolean)
        .map((code) => `${task.accountId}:${code}`);
      if (keys.some((key) => this.locks.has(key))) continue;
      keys.forEach((key) => this.locks.add(key));
      const work = this.execute(task, tickAt)
        .catch(() => {
          task.state = "uncertain";
          task.message = "保存或执行异常，已停止自动提交，请核对。";
        })
        .finally(() => {
          keys.forEach((key) => this.locks.delete(key));
          this.running.delete(task.id);
        });
      this.running.set(task.id, work);
    }
  }
  async drain() {
    await Promise.all([...this.running.values()]);
    await Promise.all([...this.networkPushJobs]);
  }
  async busy() {
    await this.load();
    return (
      this.running.size > 0 ||
      this.state.tasks.some(active) ||
      this.progress.running
    );
  }
  async dispatch<T>(
    path: string,
    body: Record<string, unknown> = {},
  ): Promise<T> {
    await this.load();
    try {
      const value = await this.route(path, body);
      return (value ?? this.view()) as T;
    } finally {
      if (!["/state", "/timetables"].includes(path)) await this.save();
    }
  }
  private async route(
    path: string,
    body: Record<string, unknown>,
  ): Promise<unknown> {
    if (path === "/state") return this.view();
    if (path.startsWith("/desktop/vpn/")) {
      const vpn = this.host.vpn;
      if (!vpn) fail("此桌面实例尚未配置本机 VPN 服务。");
      if (path === "/desktop/vpn/login") {
        const account = this.account(String(body.accountId ?? this.state.currentAccount));
        if (!account.password) fail("请先为该账号保存密码，再登录 VPN。");
        await vpn!.login(account.id, account.username, account.password!);
      } else if (path === "/desktop/vpn/verify") {
        await vpn!.verify(String(body.code ?? ""));
      } else if (path === "/desktop/vpn/disconnect") {
        await vpn!.disconnect();
        this.log("VPN 已断开，所有账号恢复原有连接方式。");
        return;
      }
      const status = vpn!.view();
      this.log(status.status === "connected" ? "VPN 已连接，所有教务账号共用此隧道。"
        : "VPN 正在等待企业微信验证码，请在账号与设置中完成验证。", status.status === "connected" ? "success" : "info");
      return;
    }
    if (path === "/timetables") return { accounts: this.view().accounts };
    if (path === "/login/code") {
      const account = this.account(String(body.accountId ?? this.state.currentAccount));
      await this.pendingLogin(account).sendLoginCode();
      this.log(`${account.name}：企业微信验证码已发送。`);
      return;
    }
    if (path === "/login/verify") {
      const account = this.account(String(body.accountId ?? this.state.currentAccount));
      if (this.logins.has(account.id)) fail("该账号正在验证，请稍候。");
      const client = this.pendingLogin(account);
      const login = (async () => {
        await client.verifyLoginCode(String(body.code ?? ""));
        this.clients.set(account.id, client);
        this.pendingLogins.delete(account.id);
        account.expired = false;
        this.log(`${account.name}：WebProxy 教务登录成功。`, "success");
      })();
      this.logins.set(account.id, login);
      try { await login; } finally { this.logins.delete(account.id); }
      return;
    }
    if (path === "/login/cancel") {
      const account = this.account(String(body.accountId ?? this.state.currentAccount));
      if (this.logins.has(account.id)) fail("该账号正在验证，请稍候。");
      this.pendingLogins.delete(account.id);
      return;
    }
    if (path === "/desktop/clear-logs") {
      this.state.logs = [];
      return;
    }
    if (path === "/desktop/settings") {
      const interval = Number(body.interval ?? this.state.settings.interval),
        pickupInterval = Number(
          body.pickupInterval ?? this.state.settings.pickupInterval,
        );
      if (
        !Number.isFinite(interval) ||
        interval < 0.1 ||
        interval > 300 ||
        !Number.isFinite(pickupInterval) ||
        pickupInterval < 0.1 ||
        pickupInterval > 300
      )
        fail("抢课间隔和捡漏间隔均为 0.1–300 秒。");
      Object.assign(this.state.settings, { interval, pickupInterval });
      if (body.theme === "dark" || body.theme === "light")
        this.state.settings.theme = body.theme;
      if (typeof body.pushToken === "string") {
        if (body.pushToken.length > 256) fail("推送 Token 无效。");
        this.state.settings.pushToken = body.pushToken.trim();
      }
      return;
    }
    if (path === "/desktop/push-test") {
      if (!this.state.settings.pushToken) fail("请先配置 PushPlus Token。");
      await this.push("CourseSelect 测试通知", "TypeScript 桌面端推送已配置。");
      this.log("PushPlus 测试通知已发送。");
      return;
    }
    if (path === "/login" || path === "/desktop/account-save") {
      const username = String(body.username ?? "").trim(),
        password = String(body.password ?? "");
      if (!username || username.length > 128 || password.length > 512)
        fail("请输入有效账号与密码。");
      let account = body.id
        ? this.account(String(body.id))
        : this.state.accounts.find((a) => a.username === username);
      const connectionMode = body.connectionMode ?? account?.connectionMode ?? "webproxy";
      if (connectionMode !== "direct" && connectionMode !== "webproxy") fail("请选择直连或 WebProxy。");
      if (connectionMode === "direct" && !this.directLoginAllowed()) fail("当前实例未启用直连登录，请使用 WebProxy。");
      if (account && this.logins.has(account.id)) fail("该账号正在登录或验证，请稍候再编辑。");
      if (
        account &&
        this.state.tasks.some(
          (t) =>
            t.accountId === account!.id &&
            (active(t) || this.running.has(t.id)),
        )
      )
        fail("请先停止该账号的任务再编辑账号。");
      if (
        account &&
        this.state.accounts.some(
          (a) => a.id !== account!.id && a.username === username,
        )
      )
        fail("该登录账号已经存在。");
      const name = String(body.name ?? account?.name ?? username).trim();
      if (
        !name ||
        name.length > 100 ||
        this.state.accounts.some((a) => a.id !== account?.id && a.name === name)
      )
        fail("显示名称不能为空或重复。");
      if (path === "/login" && !password) fail("请输入统一认证密码。");
      if (!account) {
        account = {
          id: id(),
          name,
          username,
          selected: [],
          expired: true,
          cookies: new CookieJar().serializeSync()!,
        };
        this.state.accounts.push(account);
      }
      if (account.username !== username) {
        account.cookies = new CookieJar().serializeSync()!;
        account.expired = true;
        account.selected = [];
        delete account.applications;
        for (const key of Object.keys(this.state.applicationDrops ?? {})) if (key.startsWith(account.id + ":")) delete this.state.applicationDrops![key];
        delete account.timetable;
        delete account.selectedSemesters;
        delete account.exams;
        this.clients.delete(account.id);
        this.pendingLogins.delete(account.id);
        delete account.password;
      }
      if ((account.connectionMode ?? "webproxy") !== connectionMode) {
        account.cookies = new CookieJar().serializeSync()!;
        account.expired = true;
        this.clients.delete(account.id);
        this.pendingLogins.delete(account.id);
      }
      account.connectionMode = connectionMode as ConnectionMode;
      account.name = name;
      account.username = username;
      if (body.remember === false) delete account.password;
      else if (password) account.password = password;
      if (path === "/login") {
        this.state.currentAccount = account.id;
        try { await this.loginAccount(account, password); }
        catch (error) {
          if (!(error instanceof CourseSelectError && error.code === "ACADEMIC_MFA_REQUIRED")) throw error;
        }
      } else {
        if (!this.state.currentAccount) this.state.currentAccount = account.id;
        this.log(`选课人 ${name} 已保存。`);
      }
      return;
    }
    if (path === "/desktop/login-many") {
      const connectionMode = body.connectionMode;
      if (connectionMode !== undefined && connectionMode !== "direct" && connectionMode !== "webproxy") fail("请选择直连或 WebProxy。");
      if (connectionMode === "direct" && !this.directLoginAllowed()) fail("当前实例未启用直连登录，请使用 WebProxy。");
      const ids = Array.isArray(body.accountIds)
        ? body.accountIds.map(String)
        : [this.state.currentAccount];
      const accounts = [...new Set(ids)].map(key => this.account(key));
      // Validate the whole batch before changing any account's connection.
      for (const account of accounts) {
        if (this.logins.has(account.id)) fail("所选账号正在登录或验证，请稍候再更新。");
        if (connectionMode !== undefined && connectionMode !== (account.connectionMode ?? "webproxy") && this.state.tasks.some(t => t.accountId === account.id && (active(t) || this.running.has(t.id)))) fail("请先停止该账号的任务再切换登录链路。");
      }
      for (const account of accounts) {
        if (connectionMode !== undefined && connectionMode !== (account.connectionMode ?? "webproxy")) {
          account.connectionMode = connectionMode as ConnectionMode;
          account.cookies = new CookieJar().serializeSync()!;
          account.expired = true;
          this.clients.delete(account.id);
          this.pendingLogins.delete(account.id);
        }
        try {
          await this.loginAccount(account);
        } catch (error) {
          account.expired = true;
          this.log(
            error instanceof CourseSelectError && error.code === "ACADEMIC_MFA_REQUIRED"
              ? `${account.name}：等待企业微信验证码。` : `${account.name}：登录失败，${error instanceof CourseSelectError ? error.message : '请求未完成，请检查网络后重试。'}`,
            error instanceof CourseSelectError && error.code === "ACADEMIC_MFA_REQUIRED" ? "info" : "error",
          );
        }
      }
      return;
    }
    if (path === "/account") {
      this.account(String(body.id));
      this.state.currentAccount = String(body.id);
      return;
    }
    if (path === "/remove-account") {
      const account = this.account(String(body.id));
      if (this.logins.has(account.id)) fail("该账号正在登录或验证，请稍候再删除。");
      if (
        this.state.tasks.some(
          (t) =>
            t.accountId === account.id &&
            (this.running.has(t.id) ||
              active(t) ||
              ["pending", "uncertain"].includes(t.state)),
        )
      )
        fail("请先停止任务并回查未确认结果，再删除账号。");
      this.state.accounts = this.state.accounts.filter((a) => a !== account);
      this.state.tasks = this.state.tasks.filter(
        (t) => t.accountId !== account.id,
      );
      this.clients.delete(account.id);
      this.pendingLogins.delete(account.id);
      this.state.currentAccount = this.state.accounts[0]?.id ?? "";
      return;
    }
    if (path === "/catalog") {
      const term = Number(body.termId ?? this.state.termId);
      if (!Number.isInteger(term) || term < 1 || term > 10000)
        fail("学期无效。");
      if (this.progress.running) fail("请先停止抓取再切换学期。");
      const useCache = body.termId !== undefined && body.reload !== true;
      if (term === this.state.termId && useCache) return;
      const cached = useCache
        ? this.state.semesterCatalogs[String(term)]
        : undefined;
      if (cached || term === 89) {
        this.rememberCatalog();
        Object.assign(
          this.state,
          structuredClone(
            cached
              ? { courses: cached.courses, sections: cached.sections }
              : this.initialCatalog,
          ),
          { termId: term },
        );
        this.catalogInfo = cached
          ? structuredClone(cached.info)
          : {
              termId: term,
              termName: semesterName(term),
              recordedAt: catalogMeta.recordedAt,
            };
        return;
      }
    }
    if (path === "/stop-all") {
      for (const task of this.state.tasks) {
        if (active(task)) {
          task.state = "paused";
          task.message = "已停止。";
        }
        task.stopRequested = true;
        delete task.scheduledAt;
      }
      this.fetchStop = true;
      this.log("已停止全部任务和定时启动。");
      return;
    }
    if (path === "/desktop/clear-successful") {
      const accountId = body.allAccounts === true ? undefined : String(body.accountId ?? this.state.currentAccount);
      if (accountId !== undefined) this.account(accountId);
      const removed = new Set(this.state.tasks.filter(task =>
        !task.once && task.state === "done" && !this.running.has(task.id) &&
        (accountId === undefined || task.accountId === accountId) &&
        !this.state.tasks.some(child => child.groupedInto === task.id && child.state !== "done")
      ).map(task => task.id));
      for (const task of this.state.tasks)
        task.prerequisites = task.prerequisites.filter(id => !removed.has(id));
      this.state.tasks = this.state.tasks.filter(task => !removed.has(task.id));
      this.log(`已清除 ${removed.size} 项已成功任务。`);
      return;
    }
    if (path === "/desktop/fetch-stop") {
      this.fetchStop = true;
      return;
    }
    const account = this.account(
      String(body.accountId ?? this.state.currentAccount),
    );
    if (path === "/selected") {
      await this.selected(account);
      this.log(`${account.name}：已选课程已刷新。`);
      return;
    }
    if (path === "/exams") {
      const termId = typeof body.termId === "number" ? body.termId : fail("请选择有效的考试学期。");
      const exams = await this.read(account, client => client.studentExams(termId));
      const manualExams = (account.exams?.[String(termId)]?.exams ?? []).filter(item => item.manual);
      const snapshot: SavedExamList = {
        termId,
        checkedAt: this.now(),
        exams: [...structuredClone(exams), ...structuredClone(manualExams)],
      };
      (account.exams ??= {})[String(termId)] = snapshot;
      return { accountId: account.id, ...structuredClone(snapshot) } satisfies ExamListResult;
    }
    if (path === "/exams/add") {
      const termId = typeof body.termId === "number" && semesters.some(([key]) => key === body.termId)
        ? body.termId
        : fail("请选择有效的考试学期。");
      const courseName = String(body.courseName ?? "").trim();
      const date = String(body.date ?? "").trim();
      const time = String(body.time ?? "").trim();
      const room = String(body.room ?? "").trim();
      if (!courseName || courseName.length > 120) fail("请输入有效的考试课程名称。");
      if (!date || date.length > 40) fail("请输入有效的考试日期。");
      if (time.length > 60 || room.length > 100) fail("考试时间或考场信息过长。");
      const existing = account.exams?.[String(termId)]?.exams ?? [];
      const snapshot: SavedExamList = {
        termId,
        checkedAt: this.now(),
        exams: [...structuredClone(existing), { id: id(), manual: true, date, time, courseName, room }],
      };
      (account.exams ??= {})[String(termId)] = snapshot;
      return { accountId: account.id, ...structuredClone(snapshot) } satisfies ExamListResult;
    }
    if (path === "/exams/remove") {
      const termId = typeof body.termId === "number" ? body.termId : fail("请选择有效的考试学期。");
      const examId = String(body.id ?? "").trim();
      if (!examId) fail("缺少要删除的考试编号。");
      const existing = account.exams?.[String(termId)];
      if (!existing || !existing.exams.some(item => item.manual && item.id === examId))
        return fail("未找到该手动添加的考试记录。");
      const snapshot: SavedExamList = {
        termId,
        checkedAt: this.now(),
        exams: structuredClone(existing.exams.filter(item => !(item.manual && item.id === examId))),
      };
      (account.exams ??= {})[String(termId)] = snapshot;
      return { accountId: account.id, ...structuredClone(snapshot) } satisfies ExamListResult;
    }
    if (path === "/applications" || path === "/applications/withdraw") {
      const refresh = async () => {
        const result = await this.read(account, c => c.selected());
        if (result.applications === undefined) throw new CourseSelectError("ACADEMIC_FORMAT", "教务响应未提供已申请课程，原缓存已保留。");
        await this.selected(account, result);
      };
      if (path === "/applications") { await refresh(); return; }
      if (this.progress.running || this.running.size || this.state.tasks.some(t => t.accountId === account.id && (active(t) || t.state === "pending")))
        fail("请先等待请求结束或停止该账号的任务，再退选申请。");
      await withdrawApplication(account, body, this.state.applicationDrops ??= {}, {
        refresh, save: () => this.save(), submit: (code, classNo) => this.client(account).withdrawApplication(code, classNo),
      });
      this.log(`${account.name}：退选申请已回查确认。`);
      return;
    }
    if (path === "/selected/semester") {
      const termId = Number(body.termId);
      if (!Number.isInteger(termId) || termId < 1 || termId > 10000)
        fail("请选择有效学期。");
      const cached = savedSelection(account, termId);
      if (cached && body.reload !== true) {
        const match = matchStudentCourses(
          cached.courses,
          this.state.semesterCatalogs[String(termId)],
        );
        const timetable = { ...cached, courses: match.courses };
        rememberSelection(account, timetable);
        return {
          accountId: account.id,
          termId,
          timetable,
          cached: true,
          readOnly: true,
          catalogMatch: {
            matched: match.matched,
            ambiguous: match.ambiguous,
            unmatched: match.unmatched,
          },
        } satisfies SelectedSemesterView;
      }
      if (body.reload === true) {
        const current = await this.read(account, (client) => client.selected());
        rememberApplications(account, current, this.now(), this.state.applicationDrops ??= {});
        if (current.termId === termId) {
          await this.selected(account, current);
          return {
            accountId: account.id,
            termId,
            timetable: account.timetable!,
            cached: false,
            readOnly: false,
          } satisfies SelectedSemesterView;
        }
      }
      const courses = await this.read(account, async (client) =>
        client.selectedSemester(await client.studentNumber(), termId),
      );
      let catalog = this.state.semesterCatalogs[String(termId)],
        warning: string | undefined;
      try {
        if (courses.length)
          catalog = await this.selectionCatalog(account, termId, courses);
      } catch {
        warning = "该学期课程库暂时无法补全，已保留课表记录。";
      }
      const match = matchStudentCourses(courses, catalog);
      const snapshot: SavedTimetable = {
        termId,
        checkedAt: this.now(),
        courses: match.courses,
        anchorMonday: cached?.anchorMonday ?? null,
        anchorWeek: cached?.anchorWeek ?? 1,
        source: "student-table",
      };
      rememberSelection(account, snapshot);
      return {
        accountId: account.id,
        termId,
        timetable: snapshot,
        cached: false,
        readOnly: true,
        catalogMatch: {
          matched: match.matched,
          ambiguous: match.ambiguous,
          unmatched: match.unmatched,
          warning,
        },
      } satisfies SelectedSemesterView;
    }
    if (path === "/teaching-plan") {
      const scSemester = String(body.scSemester ?? "");
      const result = await this.read(account, async (client) => {
        const studentNo = await client.studentNumber();
        return { studentNo, data: await client.teachingPlan(studentNo, scSemester) };
      });
      return {
        accountId: account.id,
        studentNo: result.studentNo,
        scSemester,
        checkedAt: this.now(),
        data: result.data,
      } satisfies import("../shared/types").TeachingPlanResult;
    }
    if (path === "/timetable/semester") {
      if (!account.timetable) fail("请先刷新已选课程。");
      if (
        body.termId !== undefined &&
        Number(body.termId) !== account.timetable!.termId
      )
        fail("请先切换到当前课表学期。");
      Object.assign(
        account.timetable!,
        validateSemester(String(body.anchorMonday), Number(body.anchorWeek)),
      );
      return;
    }
    if (path === "/catalog") {
      if (this.progress.running) fail("请先停止抓取再切换目录。");
      const term = Number(body.termId ?? this.state.termId);
      if (!Number.isInteger(term) || term < 1 || term > 10000)
        fail("学期编号无效。");
      const courses = await this.read(account, (c) => c.catalog(term));
      this.rememberCatalog();
      if (term !== this.state.termId) this.state.sections = {};
      Object.assign(this.state, { termId: term, courses });
      this.catalogInfo = {
        termId: term,
        termName: semesterName(term),
        recordedAt: this.hkTime(),
      };
      return;
    }
    if (path === "/sections") {
      const course =
        this.state.courses.find((c) => c.code === body.courseCode) ??
        fail("请选择有效课程。");
      this.state.sections[course.code] = await this.read(account, (c) =>
        c.sections(course.code, this.state.termId, course.name),
      );
      return;
    }
    if (path === "/desktop/fetch") {
      this.startFetch(account, body);
      return;
    }
    if (path === "/captcha") {
      const bytes = await this.read(account, (c) => c.captcha());
      return {
        image: "data:image/png;base64," + Buffer.from(bytes).toString("base64"),
      };
    }
    if (path === "/plan") {
      const section = this.section(body.cttId, true);
      if (this.state.tasks.some(t => t.accountId === account.id && !!section.courseCode && t.section.courseCode === section.courseCode && (active(t) || this.running.has(t.id) || t.state === "pending"))) fail("请先停止该课程正在执行的任务，再添加候选班级。");
      if (
        !this.state.tasks.some(
          (t) =>
            t.accountId === account.id &&
            t.mode !== "drop" &&
            !t.once &&
            t.candidates.some(s => s.cttId === section.cttId) &&
            t.state !== "done",
        )
      )
        this.state.tasks.push(this.task(account, section));
      this.mergePickupPlans();
      return;
    }
    if (path === "/select") {
      if (body.confirm !== true) fail("请确认选择该教学班。");
      if (body.termId !== this.state.termId) fail("学期已变化，请刷新课程库后再选课。");
      if (account.expired) fail("请先登录当前教务账号。");
      const section = this.section(body.cttId);
      if (account.selected.some(c => same(c, section))) fail("已选该教学班，无需重复提交。");
      if (account.applications?.courses.some(c => same(c, section))) fail("已申请该教学班，请在申请列表中查看，无需重复提交。");
      let task = this.state.tasks.find(t => t.accountId === account.id && t.once && !this.running.has(t.id) && t.candidates.length === 1 && t.section.cttId === section.cttId && ["paused", "failed"].includes(t.state));
      if (!task) { task = this.task(account, section, "direct"); this.state.tasks.push(task); }
      Object.assign(task, { section, candidates: [section], mode: "direct", once: true, stopRequested: false, prerequisites: [] });
      delete task.scheduledAt;
      delete task.groupedInto;
      const work = this.submit(task).finally(() => { this.running.delete(task!.id); });
      this.running.set(task.id, work);
      await work;
      return;
    }
    if (path === "/desktop/drop-plan") {
      const code = String(body.courseCode ?? "").trim(),
        classNo = String(body.classNo ?? "").trim();
      if (!code || !classNo || code.length > 32 || classNo.length > 16)
        fail("请输入课程代码与班序。");
      if (
        this.state.tasks.some(
          (t) =>
            t.accountId === account.id &&
            t.mode === "drop" &&
            t.current?.courseCode === code &&
            t.current.classNo === classNo &&
            t.state !== "done",
        )
      )
        return;
      const current = account.selected.find(
        (c) => c.courseCode === code && c.classNo === classNo,
      ) ?? {
        courseCode: code,
        classNo,
        cttId: "",
        courseName: code,
        teacher: "",
        credit: "",
        schedule: [],
      };
      const section = {
        ...current,
        capacity: 0,
        enrolled: 0,
        applied: 0,
        scope: "",
        campus: "",
      };
      this.state.tasks.push(this.task(account, section, "drop", current));
      return;
    }
    if (path === "/desktop/upgrade-plan" || path === "/upgrade") {
      if (body.confirm !== true) fail("请确认退旧课后选入候选课的升级流程。");
      const candidates = [
        ...new Set(
          (Array.isArray(body.cttIds) ? body.cttIds : [body.cttId]).map(String),
        ),
      ].map((key) => this.section(key));
      if (!candidates.length) fail("请选择至少一个升级候选班级。");
      const enrolled = account.selected;
      if (
        body.termId !== undefined &&
        Number(body.termId) !== account.timetable?.termId
      )
        fail("选课学期已变化，请刷新已选课程后再操作。");
      const current =
        enrolled.find((c) => c.cttId === body.currentCttId) ??
        fail("旧班级不在已选课程中。");
      if (candidates.some((s) => same(current, s)))
        fail("候选班级不能包含旧班级。");
      if (path === "/upgrade") {
        const available = await this.read(account, (c) =>
          c.available(candidates[0].courseCode),
        );
        if (
          !available.some(
            (row) =>
              String(row.cttId) === candidates[0].cttId &&
              Number(row.maxCnt) > Number(row.enrollCnt),
          )
        )
          throw new CourseSelectError(
            "ACADEMIC_FULL",
            "该班级当前没有余量，未退掉旧课。需要等待空位时请建立升级监控计划。",
          );
      }
      const task = this.task(
        account,
        candidates[0],
        "upgrade",
        current,
        candidates,
      );
      this.state.tasks.push(task);
      if (path === "/upgrade") {
        task.state = "watching";
        await this.save();
        await this.tick();
        await this.drain();
        if ((task as DesktopTask).state !== "done") {
          if (task.state === "watching") {
            task.state = "paused";
            task.message = task.dropConfirmed
              ? "旧课已退，目标尚未选入；请到任务工作台核对后继续。"
              : "本次尚未完成换课，计划已暂停；请到工作台核对。";
          }
          await this.save();
          throw new CourseSelectError("ACADEMIC_UNCERTAIN", task.message);
        }
      }
      return;
    }
    if (path === "/drop") {
      if (body.confirm !== true) fail("请确认退课。");
      if (account.expired) await this.loginAccount(account);
      const matches = (course: SelectedCourse) => course.courseCode === body.courseCode && course.classNo === String(body.classNo);
      const cached = account.selected.find(matches);
      const enrolled = cached ? account.selected : await this.selected(account);
      if (
        body.termId !== undefined &&
        Number(body.termId) !== account.timetable?.termId
      )
        fail("选课学期已变化，请刷新已选课程后再操作。");
      const current =
        enrolled.find(matches) ?? fail("该班级不在已选中。");
      const key = `drop:${account.id}:${current.courseCode}:${current.classNo}`;
      if (this.running.has(key)) fail("该班级正在退课，请等待请求完成。");
      const work = this.dropNow(account, current).finally(() => { this.running.delete(key); });
      this.running.set(key, work);
      await work;
      return;
    }
    if (path === "/desktop/task-mode") {
      const task = this.state.tasks.find(t => t.id === String(body.id)) ?? fail("任务不存在。");
      if (task.once) fail("单次提交记录不能修改为监控任务，请通过加入待选建立计划。");
      if (body.mode !== "direct" && body.mode !== "pickup") fail("请选择抢课或捡漏模式。");
      if (task.mode === "drop" || task.mode === "upgrade" || !["paused", "failed"].includes(task.state) || task.scheduledAt || this.running.has(task.id)) fail("请先停止任务并处理未确认结果，再修改模式。");
      if (body.mode === "pickup" && task.candidates.some(s => !s.courseCode)) fail("捡漏需要完整课程代码。");
      task.mode = body.mode as Mode;
      delete task.once;
      this.mergePickupPlans(task.id);
      return;
    }
    if (path === "/desktop/start-many" || path === "/start") {
      if (body.confirm !== true) fail("请核对计划并确认启动。");
      const ids = new Set(
        (Array.isArray(body.ids) ? body.ids : [body.id]).map(String),
      );
      let tasks = this.state.tasks.filter((t) => ids.has(t.id));
      if (!tasks.length) fail("请选择需要启动的计划。");
      if (tasks.some(t => t.once)) fail("单次提交记录不能启动监控，请通过加入待选建立计划。");
      if (body.mode !== undefined && body.mode !== "direct" && body.mode !== "pickup") fail("请选择抢课或捡漏模式。");
      if (tasks.some(t => this.state.tasks.some(other => other.id !== t.id && !ids.has(other.id) && other.accountId === t.accountId && (active(other) || this.running.has(other.id) || other.state === "captcha") && ((body.mode ?? t.mode) !== "direct" || other.mode !== "direct") && other.candidates.some(a => t.candidates.some(b => a.courseCode && a.courseCode === b.courseCode))))) fail("该课程已有任务运行，请先停止后再启动。");
      if (
        tasks.some(
          (t) =>
            this.running.has(t.id) ||
            active(t) ||
            ["pending", "uncertain", "done", "captcha"].includes(t.state),
        )
      )
        fail("运行中、待验证码、待确认或已完成计划不能重复启动。");
      if (
        tasks.some((t) =>
          this.state.tasks.some(
            (other) =>
              other.id !== t.id &&
              other.accountId === t.accountId &&
              ["pending", "uncertain"].includes(other.state) &&
              other.candidates.some((candidate) =>
                t.candidates.some(
                  (s) =>
                    candidate.cttId === s.cttId ||
                    (!!s.courseCode && candidate.courseCode === s.courseCode),
                ),
              ),
          ),
        )
      )
        fail("相同课程仍有未确认提交，请先回查，不能另起计划绕过。");
      if (
        tasks.some(
          (t) =>
            t.groupedInto &&
            this.state.tasks.some(
              (owner) =>
                owner.id === t.groupedInto &&
                (active(owner) || this.running.has(owner.id)),
            ),
        )
      )
        fail("该候选所属分组仍在运行，请先停止分组。");
      const interval = Number(body.interval ?? this.state.settings.interval);
      const pickupInterval = Number(body.pickupInterval ?? this.state.settings.pickupInterval);
      if (![interval, pickupInterval].every(value => Number.isFinite(value) && value >= 0.1 && value <= 300))
        fail("抢课间隔和捡漏间隔均为 0.1–300 秒。");
      const scheduledAt = body.scheduledAt
        ? Date.parse(String(body.scheduledAt))
        : undefined;
      if (
        scheduledAt !== undefined &&
        (!Number.isFinite(scheduledAt) || scheduledAt <= this.now())
      )
        fail("请选择未来的香港时间。");
      for (const task of tasks) {
        delete task.once;
        if (body.mode !== undefined && task.mode !== "drop" && task.mode !== "upgrade")
          task.mode = body.mode === "direct" ? "direct" : "pickup";
        if (
          task.mode !== "direct" &&
          task.candidates.some((s) => !s.courseCode)
        )
          fail("未知编号只支持直接抢课；捡漏或升级请先补齐课程信息。");
        delete task.groupedInto;
      }
      {
        const groups = new Map<string, DesktopTask[]>();
        for (const task of tasks.filter((t) => t.mode === "pickup")) {
          const key = task.accountId + ":" + task.section.courseCode;
          groups.set(key, [...(groups.get(key) ?? []), task]);
        }
        for (const group of groups.values()) {
          const owner = group[0];
          owner.candidates = [...new Map(group.flatMap(t => t.candidates).map(s => [s.cttId, s])).values()];
          for (const child of group.slice(1)) child.groupedInto = owner.id;
        }
      }
      // Direct mode retains one independently scheduled submission per teaching class.
      const expanded: DesktopTask[] = [];
      for (const task of tasks) {
        if (task.mode !== "direct" || task.candidates.length < 2) { expanded.push(task); continue; }
        const candidates = [...task.candidates];
        task.section = candidates[0]; task.candidates = [candidates[0]];
        expanded.push(task);
        for (const section of candidates.slice(1)) {
          const child = this.task(this.account(task.accountId), section, "direct");
          this.state.tasks.push(child); expanded.push(child);
        }
      }
      tasks = expanded;
      const drops = tasks.filter((t) => t.mode === "drop");
      for (const task of tasks) {
        task.stopRequested = false;
        task.failures = 0;
        delete task.pickupAfter;
        task.state = task.groupedInto ? "paused" : "watching";
        task.interval = task.mode === "pickup" || task.mode === "upgrade" ? pickupInterval : interval;
        task.nextAt = this.now();
        task.scheduledAt = scheduledAt;
        task.prerequisites =
          task.mode === "drop"
            ? []
            : drops
                .filter((t) => t.accountId === task.accountId)
                .map((t) => t.id);
        task.message = task.groupedInto
          ? "已并入同课程候选组。"
          : scheduledAt
            ? "等待定时启动。"
            : "已启动。";
      }
      this.log(
        `已${scheduledAt ? "定时" : ""}启动 ${tasks.length} 项计划，按任务模式执行，抢课间隔 ${interval} 秒，捡漏间隔 ${pickupInterval} 秒。`,
      );
      return;
    }
    const ids = new Set(
      (Array.isArray(body.ids) ? body.ids : [body.id]).map(String),
    );
    const tasks = this.state.tasks.filter((t) => ids.has(t.id));
    if (path === "/desktop/reconcile") {
      const task = tasks[0] ?? fail("任务不存在。");
      if (
        body.confirm !== true ||
        task.state !== "uncertain" ||
        this.running.has(task.id)
      )
        fail("请先人工核对该未确认任务。");
      await this.selected(this.account(task.accountId));
      if (task.state === "done") return;
      if (task.current) {
        const key = `${task.accountId}:${task.current.courseCode}:${task.current.classNo}`;
        if (this.state.drops[key] === "pending") delete this.state.drops[key];
      }
      task.state = "paused";
      task.stopRequested = true;
      task.message = "用户已核对上次未生效，等待重新确认启动。";
      this.log(`人工核对并解除待确认：${this.account(task.accountId).name} · ${courseLogLabel(task.section)}`);
      return;
    }
    if (path === "/pause") {
      for (const task of tasks) {
        task.stopRequested = true;
        if (active(task) || task.state === "watching") task.state = "paused";
        delete task.scheduledAt;
      }
      return;
    }
    if (path === "/remove-task" || path === "/desktop/remove-many") {
      if (
        tasks.some(
          (t) =>
            this.running.has(t.id) ||
            active(t) ||
            ["pending", "uncertain"].includes(t.state),
        )
      )
        fail("请先停止任务并回查待确认结果，再删除计划。");
      this.state.tasks = this.state.tasks.filter((t) => !ids.has(t.id));
      for (const t of this.state.tasks)
        if (t.groupedInto && ids.has(t.groupedInto)) {
          delete t.groupedInto;
          t.message = "候选组已移除，等待手动启动。";
        }
      return;
    }
    if (path === "/captcha-submit") {
      const task = tasks[0] ?? fail("任务不存在。");
      if (
        task.state !== "captcha" ||
        !/^[a-zA-Z0-9]{1,16}$/.test(String(body.code))
      )
        fail("请输入当前图片验证码。");
      if (this.running.has(task.id)) fail("该任务的请求仍在处理中，请稍后提交验证码。");
      task.stopRequested = false;
      const work = this.submit(task, String(body.code)).finally(() => this.running.delete(task.id));
      this.running.set(task.id, work);
      await work;
      return;
    }
    fail("不支持的桌面操作。");
  }
  private startFetch(account: Account, body: Record<string, unknown>) {
    if (
      this.progress.running ||
      this.state.tasks.some(active) ||
      this.running.size
    )
      fail("请先停止任务与已有抓取。");
    const term = Number(body.termId);
    if (!Number.isInteger(term) || term < 1 || term > 10000)
      fail("学期编号无效。");
    const codes = String(body.codes ?? "")
      .split(/[\s,，;；]+/)
      .filter(Boolean);
    if (codes.some((c) => !/^[\w-]{1,32}$/.test(c))) fail("课程代码格式无效。");
    this.fetchStop = false;
    this.progress = {
      running: true,
      current: 0,
      total: 0,
      message: "正在读取完整课程目录。",
    };
    this.fetchJob = (async () => {
      try {
        const courses = await this.read(account, (c) => c.catalog(term));
        const wanted = codes.length
          ? courses.filter((c) => codes.includes(c.code))
          : courses;
        if (codes.some((code) => !wanted.some((c) => c.code === code)))
          fail("部分指定课程不在该学期目录，原快照已保留。");
        const sections: Record<string, Section[]> = {};
        this.progress.total = wanted.length;
        for (const course of wanted) {
          if (this.fetchStop) {
            this.progress.message = "已停止，未覆盖原快照。";
            return;
          }
          this.progress.message = `正在抓取 ${course.code} ${course.name}`;
          sections[course.code] = await this.read(account, (c) =>
            c.sections(course.code, term, course.name),
          );
          this.progress.current++;
          if (body.skipWait !== true)
            await new Promise((resolve) => setTimeout(resolve, 350));
        }
        if (this.fetchStop) return;
        this.state.sections =
          codes.length && term === this.state.termId
            ? { ...this.state.sections, ...sections }
            : sections;
        this.state.courses = courses;
        this.state.termId = term;
        this.catalogInfo = {
          termId: term,
          termName: semesterName(term),
          recordedAt: this.hkTime(),
        };
        this.progress.message = `完成 ${wanted.length} 门课程抓取。`;
        this.log(this.progress.message, "success");
        await this.save();
      } catch (error) {
        this.progress.message =
          error instanceof CourseSelectError
            ? error.message
            : "抓取失败，保留原数据。";
        this.log(this.progress.message, "error");
      } finally {
        this.progress.running = false;
      }
    })();
  }
  async importLegacy(files: Record<string, unknown>) {
    await this.load();
    if (await this.busy()) fail("请先停止全部任务与抓取再导入。");
    const { importLegacy } = await import("./transfer");
    const next = importLegacy(structuredClone(this.state), files, this.now());
    this.state = next;
    if (files["courses_full.json"])
      this.catalogInfo = {
        termId: next.termId,
        termName: semesterName(next.termId),
        recordedAt: String(
          (files["courses_full.json"] as any)?.meta?.fetch_time ??
            this.hkTime(),
        ),
      };
    this.clients.clear();
    this.log("旧配置已导入；所有导入任务保持暂停。", "success");
    await this.save();
    return this.view();
  }
  private hkTime() {
    return new Date(this.now()).toLocaleString("sv-SE", {
      timeZone: "Asia/Hong_Kong",
    });
  }
  async importCatalog(value: unknown) {
    await this.load();
    if (await this.busy()) fail("请先停止任务与抓取再导入课程。");
    const { decodeCatalog } = await import("./transfer");
    Object.assign(this.state, decodeCatalog(value));
    this.catalogInfo = {
      termId: this.state.termId,
      termName:
        this.state.termId === 89
          ? catalogMeta.termName
          : semesterName(this.state.termId),
      recordedAt: String(
        (value as any)?.catalogInfo?.recordedAt ??
          (value as any)?.meta?.fetch_time ??
          (value as any)?.meta?.recordedAt ??
          this.hkTime(),
      ),
    };
    await this.save();
    return this.view();
  }
  async exportCatalog() {
    await this.load();
    return {
      version: 1,
      termId: this.state.termId,
      catalogInfo: this.catalogInfo,
      courses: this.state.courses,
      sections: this.state.sections,
    };
  }
  async exportLogs() {
    await this.load();
    return this.state.logs
      .map(
        (l) =>
          `${new Date(l.at).toLocaleString("zh-CN", { timeZone: "Asia/Hong_Kong" })} [${l.level}] ${l.message}`,
      )
      .join("\n");
  }
  async close() { await this.host.vpn?.close(); }
}
export type { State };
desktopRoutes.add("/desktop/reconcile");
