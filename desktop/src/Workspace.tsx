import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { DesktopView, DesktopTask } from "../shared/types";
import { semesterName, semesters } from "../../typescript/src/semester";
import WebProxyVerification from "../../typescript/src/WebProxyVerification";
import VpnPanel from "./VpnPanel";
import type { ConnectionMode } from "../../typescript/src/types";
export interface WorkspaceProps {
  view: DesktopView;
  request<T>(path: string, body?: Record<string, unknown>): Promise<T>;
  act(path: string, body?: Record<string, unknown>): Promise<boolean>;
  page: string;
}
const labels: Record<string, string> = {
  direct: "直接抢课",
  pickup: "捡漏",
  upgrade: "多候选升级",
  drop: "退课",
  paused: "已暂停",
  watching: "运行中",
  pending: "提交中",
  uncertain: "待确认",
  captcha: "待验证码",
  done: "已完成",
  failed: "失败",
};
export default function Workspace({
  view,
  request,
  act,
  page,
}: WorkspaceProps) {
  const [checked, setChecked] = useState<Set<string>>(new Set()),
    [allAccounts, setAllAccounts] = useState(false);
  const [manual, setManual] = useState(""),
    [dropCode, setDropCode] = useState(""),
    [dropClass, setDropClass] = useState("");
  const [time, setTime] = useState(""),
    [old, setOld] = useState("");
  const [interval, setInterval] = useState(view.settings.interval),
    [pickupInterval, setPickupInterval] = useState(view.settings.pickupInterval),
    [pushToken, setPushToken] = useState("");
  const [name, setName] = useState(""),
    [username, setUsername] = useState(""),
    [password, setPassword] = useState(""),
    [editing, setEditing] = useState(""),
    [people, setPeople] = useState<Set<string>>(new Set());
  const [connectionMode, setConnectionMode] = useState<ConnectionMode>("webproxy");
  const [term, setTerm] = useState(89),
    [codes, setCodes] = useState(""),
    [skipWait, setSkipWait] = useState(false),
    [logFilter, setLogFilter] = useState("");
  const [captcha, setCaptcha] = useState<{
    task: DesktopTask;
    image: string;
    code: string;
  }>();
  const logsRef = useRef<HTMLDivElement>(null);
  const followLogs = useRef(true);
  useLayoutEffect(() => {
    if (page === "logs") followLogs.current = true;
  }, [page, logFilter]);
  useLayoutEffect(() => {
    if (page === "logs" && followLogs.current && logsRef.current)
      logsRef.current.scrollTop = logsRef.current.scrollHeight;
  }, [page, logFilter, view.logs]);
  useEffect(() => {
    setInterval(view.settings.interval);
    setPickupInterval(view.settings.pickupInterval);
  }, [view.settings.interval, view.settings.pickupInterval]);
  const account = view.accounts.find((a) => a.id === view.currentAccount);
  const tasks = view.tasks.filter(
    (t) => !t.once && !t.groupedInto && (allAccounts || t.accountId === view.currentAccount),
  );
  const ids = tasks.filter((t) => checked.has(t.id)).map((t) => t.id);
  const toggle = (
    key: string,
    setter: React.Dispatch<React.SetStateAction<Set<string>>>,
  ) =>
    setter((old) => {
      const next = new Set(old);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  async function start() {
    if (
      !window.confirm(
        `确认${time ? "定时" : "立即"}启动所选 ${ids.length} 项计划？\n按各任务设置的模式执行，抢课间隔 ${interval} 秒，捡漏间隔 ${pickupInterval} 秒。\n所选退课计划会先执行，全部确认后才开始该账号的选课。升级可能失去旧课。`,
      )
    )
      return;
    if (!(await act("/desktop/settings", { interval, pickupInterval }))) return;
    await act("/desktop/start-many", {
      ids,
      interval,
      pickupInterval,
      ...(time ? { scheduledAt: time + "+08:00" } : {}),
      confirm: true,
    });
  }
  async function code(task: DesktopTask) {
    try {
      const value = await request<{ image: string }>("/captcha", {
        accountId: task.accountId,
      });
      setCaptcha({ task, image: value.image, code: "" });
    } catch (error) {
      window.alert(
        error instanceof Error ? error.message : "验证码加载失败，请重试。",
      );
    }
  }
  if (page === "tasks")
    return (
      <section className="workspace workspace--tasks">
        <div className="work-heading">
          <div>
            <h2>任务工作台</h2>
            <p>
              当前并发 {view.running} ·
              所有任务与定时按选课人保存
            </p>
          </div>
        </div>
        <div className="work-card task-inventory">
          <div className="work-row">
            <label>
              当前选课人
              <select
                aria-label="工作台选课人"
                value={view.currentAccount}
                onChange={(e) => void act("/account", { id: e.target.value })}
              >
                {view.people.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name} · {a.username}
                  </option>
                ))}
              </select>
            </label>
            <label className="inline">
              <input
                type="checkbox"
                checked={allAccounts}
                onChange={(e) => setAllAccounts(e.target.checked)}
              />
              显示所有选课人
            </label>
            <button onClick={() => void act("/selected")} disabled={!account}>
              刷新当前已选
            </button>
          </div>
          <details className="quick-add">
            <summary>
              手工添加计划<span>教学班编号 / 待退课程</span>
            </summary>
            <div className="work-row">
              <label>
                手工教学班课程编号
                <input
                  aria-label="手工教学班课程编号"
                  value={manual}
                  onChange={(e) => setManual(e.target.value)}
                  placeholder="cttId"
                />
              </label>
              <button
                disabled={!account || !manual.trim()}
                onClick={() => {
                  void act("/plan", { cttId: manual.trim() });
                  setManual("");
                }}
              >
                加入待选
              </button>
              <label>
                待退课程代码
                <input
                  value={dropCode}
                  onChange={(e) => setDropCode(e.target.value)}
                />
              </label>
              <label>
                班序
                <input
                  value={dropClass}
                  onChange={(e) => setDropClass(e.target.value)}
                />
              </label>
              <button
                disabled={!account || !dropCode || !dropClass}
                onClick={() =>
                  void act("/desktop/drop-plan", {
                    courseCode: dropCode,
                    classNo: dropClass,
                  })
                }
              >
                加入待退计划
              </button>
            </div>
          </details>
        </div>
        <div className="work-card task-execution">
          <div className="work-row">
            <label>
              抢课间隔（秒）
              <input
                aria-label="抢课间隔"
                type="number"
                min="0.1"
                max="300"
                step="0.1"
                value={interval}
                onChange={(e) => setInterval(Number(e.target.value))}
              />
            </label>
            <label>
              捡漏间隔（秒）
              <input
                aria-label="捡漏间隔"
                type="number"
                min="0.1"
                max="300"
                step="0.1"
                value={pickupInterval}
                onChange={(e) => setPickupInterval(Number(e.target.value))}
              />
            </label>
            <label>
              定时启动（香港时间，可空）
              <input
                aria-label="定时启动"
                type="datetime-local"
                step="1"
                value={time}
                onChange={(e) => setTime(e.target.value)}
              />
            </label>
            <button
              className="primary"
              disabled={!ids.length}
              onClick={() => void start()}
            >
              {time ? "确认定时启动" : "确认启动所选"}
            </button>
          </div>
          <div className="work-row">
            <button
              onClick={() =>
                setChecked(
                  new Set(
                    tasks
                      .filter(
                        (t) =>
                          !["done", "pending", "uncertain"].includes(t.state),
                      )
                      .map((t) => t.id),
                  ),
                )
              }
            >
              全选可操作计划
            </button>
            <button onClick={() => setChecked(new Set())}>清除选择</button>
            <span>已选 {ids.length} 项</span>
            <button
              disabled={!ids.length}
              onClick={() => void act("/pause", { ids })}
            >
              停止所选 / 取消定时
            </button>
            <button
              disabled={!ids.length}
              onClick={() => {
                if (window.confirm("删除所选计划？"))
                  void act("/desktop/remove-many", { ids });
              }}
            >
              删除所选（Delete）
            </button>
            <button
              disabled={!tasks.some(task => task.state === "done")}
              onClick={async () => {
                const completed = new Set(tasks.filter(task => task.state === "done").map(task => task.id));
                if (await act("/desktop/clear-successful", allAccounts ? { allAccounts: true } : { accountId: view.currentAccount }))
                  setChecked(previous => new Set([...previous].filter(id => !completed.has(id))));
              }}
            >
              清除已成功任务
            </button>
          </div>
          <div
            className="task-list"
            tabIndex={0}
            onKeyDown={(event) => {
              if (
                event.key === "Delete" &&
                ids.length &&
                window.confirm("删除所选计划？")
              )
                void act("/desktop/remove-many", { ids });
            }}
          >
            {tasks.map((task) => (
              <article className={"task " + task.state} key={task.id}>
                {(task.mode === "pickup" || task.mode === "direct") && <select className="task-mode" aria-label={"任务启动模式 " + task.section.cttId} value={task.mode} disabled={!["paused", "failed"].includes(task.state) || !!task.scheduledAt} onChange={e => void act("/desktop/task-mode", { id: task.id, mode: e.target.value })}>
                  <option value="pickup">捡漏</option>
                  <option value="direct">抢课</option>
                </select>}
                <label className="inline">
                  <input
                    type="checkbox"
                    aria-label={"选择任务 " + task.section.cttId}
                    checked={checked.has(task.id)}
                    onChange={() => toggle(task.id, setChecked)}
                  />
                  <strong>
                    {task.section.courseName} ·{" "}
                    {task.section.teacher || "教师未提供"} · 课程编号{" "}
                    {task.section.cttId || "未提供"}
                  </strong>
                </label>
                <p>
                  {view.people.find((a) => a.id === task.accountId)?.name} ·{" "}
                  {labels[task.mode]} · {labels[task.state]} ·{" "}
                  {task.mode === "pickup"
                    ? `已检查 ${["watching", "pending"].includes(task.state) ? Math.floor((task.checks ?? 0) / 100) * 100 : (task.checks ?? 0)} 次`
                    : `已提交 ${task.attempts} 次`} · {task.interval} 秒
                </p>
                <p>{task.message}</p>
                {task.current && (
                  <small>
                    旧班级：{task.current.courseName} ·{" "}
                    {task.current.courseCode} · {task.current.classNo}班
                  </small>
                )}
                {task.candidates.length > 1 && (
                  <small>
                    候选优先级：
                    {task.candidates
                      .map(
                        (s) =>
                          `${s.courseName} / ${s.teacher || "未知教师"} (${s.cttId})`,
                      )
                      .join(" → ")}
                  </small>
                )}
                {task.scheduledAt && (
                  <small>
                    启动时间：
                    {new Date(task.scheduledAt).toLocaleString("zh-CN", {
                      timeZone: "Asia/Hong_Kong",
                      hour12: false,
                    })}
                  </small>
                )}
                <div className="work-row">
                  {task.state === "captcha" && (
                    <button onClick={() => void code(task)}>
                      输入 / 刷新验证码
                    </button>
                  )}
                  {["pending", "uncertain"].includes(task.state) && (
                    <button
                      onClick={() =>
                        void act("/selected", { accountId: task.accountId })
                      }
                    >
                      回查已选结果
                    </button>
                  )}
                  {task.state === "uncertain" && (
                    <button
                      onClick={() => {
                        if (
                          window.confirm(
                            "请先在教务系统核对：上次操作确实没有生效。确认后将再次读取已选并解除暂停，仍需你手动确认启动才能重试。",
                          )
                        )
                          void act("/desktop/reconcile", {
                            id: task.id,
                            accountId: task.accountId,
                            confirm: true,
                          });
                      }}
                    >
                      人工核对后解除暂停
                    </button>
                  )}
                </div>
              </article>
            ))}
            {!tasks.length && (
              <p>
                从课程查询加入教学班，或手工添加课程编号。计划只有确认启动后才运行。
              </p>
            )}
          </div>
        </div>
        <div className="work-card task-upgrade">
          <h3>多候选升级</h3>
          <p>
            勾选当前账号的待选班级作为候选，按列表顺序查余量。任一候选有空位后先退旧班级，退课返回成功后直接提交候选；两个操作不能保证同时成功。
          </p>
          <div className="work-row">
            <label>
              替换的已选班级
              <select
                aria-label="升级旧班级"
                value={old}
                onChange={(e) => setOld(e.target.value)}
              >
                <option value="">请选择已选班级</option>
                {account?.selected.map((c) => (
                  <option key={c.cttId} value={c.cttId}>
                    {c.courseName} · {c.teacher} ({c.cttId})
                  </option>
                ))}
              </select>
            </label>
            <button
              disabled={!old || !ids.length}
              onClick={() => {
                const candidates = tasks
                  .filter(
                    (t) =>
                      checked.has(t.id) &&
                      t.accountId === view.currentAccount &&
                      t.mode !== "drop",
                  )
                  .flatMap((t) => t.candidates.map(s => s.cttId));
                if (
                  window.confirm(
                    `保存 ${candidates.length} 个候选的升级计划？启动后可能失去旧班级。`,
                  )
                )
                  void act("/desktop/upgrade-plan", {
                    currentCttId: old,
                    cttIds: candidates,
                    confirm: true,
                  });
              }}
            >
              建立升级计划
            </button>
          </div>
        </div>
        {captcha && (
          <div className="cs-captcha" role="dialog" aria-label="桌面教务验证码">
            <h3>人工图片验证码</h3>
            <img src={captcha.image} alt="教务验证码" />
            <input
              aria-label="桌面验证码"
              value={captcha.code}
              onChange={(e) => setCaptcha({ ...captcha, code: e.target.value })}
            />
            <div className="work-row">
              <button onClick={() => void code(captcha.task)}>换一张</button>
              <button
                disabled={!captcha.code}
                onClick={async () => {
                  await act("/captcha-submit", {
                    id: captcha.task.id,
                    accountId: captcha.task.accountId,
                    code: captcha.code,
                  });
                  setCaptcha(undefined);
                }}
              >
                确认提交
              </button>
              <button onClick={() => setCaptcha(undefined)}>取消</button>
            </div>
          </div>
        )}
      </section>
    );
  if (page === "settings")
    return (
      <section className="workspace workspace--settings">
        <h2>账号与设置</h2>
        {view.features?.vpn !== false && <VpnPanel view={view} act={act} />}
        <WebProxyVerification accounts={view.accounts} act={act} />
        <div className="work-card">
          <h3>管理选课人</h3>
          <div className="people-list">
            {view.people.map((a) => (
              <div className="work-row" key={a.id}>
                <label className="inline">
                  <input
                    type="checkbox"
                    aria-label={"批量登录 " + a.name}
                    checked={people.has(a.id)}
                    onChange={() => toggle(a.id, setPeople)}
                  />
                  {a.name} · {a.username} ·{" "}
                  {a.signedIn ? "会话已建立" : "需登录"} ·{" "}
                  {a.connectionMode === "direct" ? "直连" : "WebProxy"} ·{" "}
                  {a.savedPassword ? "已保存密码" : "未保存密码"}
                </label>
                <button
                  onClick={() => {
                    setEditing(a.id);
                    setName(a.name);
                    setUsername(a.username);
                    setPassword("");
                  }}
                >
                  编辑
                </button>
                <button
                  onClick={() => {
                    if (window.confirm("删除该账号及其计划？"))
                      void act("/remove-account", { id: a.id });
                  }}
                >
                  删除
                </button>
              </div>
            ))}
          </div>
          <div className="work-row">
            <button
              onClick={() => setPeople(new Set(view.people.map((a) => a.id)))}
            >
              全选账号
            </button>
            <div className="login-actions">
              <button
                disabled={!people.size}
                onClick={() =>
                  void act("/desktop/login-many", {
                    accountIds: [...people],
                    connectionMode: view.features?.directLogin === false ? "webproxy" : connectionMode,
                  })
                }
              >
                更新所选账号登录态
              </button>
              {view.features?.directLogin !== false && (
                <select className="login-connection" aria-label="更新登录态使用的链路" value={connectionMode} onChange={e => setConnectionMode(e.target.value as ConnectionMode)}>
                  <option value="webproxy">WebProxy</option>
                  <option value="direct">直连</option>
                </select>
              )}
            </div>
          </div>
          <form
            className="work-row"
            onSubmit={(event) => {
              event.preventDefault();
              void act("/desktop/account-save", {
                ...(editing ? { id: editing } : {}),
                name,
                username,
                password,
                remember: true,
              });
              setPassword("");
            }}
          >
            <label>
              显示名称
              <input
                aria-label="选课人名称"
                value={name}
                onChange={(e) => setName(e.target.value)}
                required
              />
            </label>
            <label>
              账号（学号 / 手机号 / 身份证号）
              <input
                aria-label="选课人账号"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                required
              />
            </label>
            <label>
              密码（编辑时留空保留）
              <input
                aria-label="选课人密码"
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </label>
            <button type="submit">{editing ? "保存修改" : "添加选课人"}</button>
            <button
              type="button"
              onClick={() => {
                setEditing("");
                setName("");
                setUsername("");
                setPassword("");
              }}
            >
              新建 / 取消编辑
            </button>
          </form>
        </div>
        <div className="work-card">
          <h3>运行与通知</h3>
          <div className="work-row">
            <label>
              默认抢课间隔（秒）
              <input
                type="number"
                min="0.1"
                step="0.1"
                value={interval}
                onChange={(e) => setInterval(Number(e.target.value))}
              />
            </label>
            <label>
              捡漏间隔（秒）
              <input
                type="number"
                min="0.1"
                max="300"
                step="0.1"
                value={pickupInterval}
                onChange={(e) => setPickupInterval(Number(e.target.value))}
              />
            </label>
            <button
              onClick={() =>
                void act("/desktop/settings", { interval, pickupInterval })
              }
            >
              保存运行设置
            </button>
            <button
              onClick={() =>
                void act("/desktop/settings", {
                  theme: view.settings.theme === "dark" ? "light" : "dark",
                })
              }
            >
              切换为{view.settings.theme === "dark" ? "浅色" : "深色"}模式
            </button>
          </div>
          <div className="work-row">
            <label>
              PushPlus Token
              <input
                aria-label="PushPlus Token"
                type="password"
                value={pushToken}
                onChange={(e) => setPushToken(e.target.value)}
                placeholder={
                  view.settings.pushConfigured
                    ? "已配置，输入新值替换"
                    : "未配置"
                }
              />
            </label>
            <button
              onClick={() => {
                void act("/desktop/settings", { pushToken });
                setPushToken("");
              }}
            >
              保存 / 清空 Token
            </button>
            <button
              disabled={!view.settings.pushConfigured}
              onClick={() => {
                if (window.confirm("向已配置的 PushPlus 发送一条测试通知？"))
                  void act("/desktop/push-test");
              }}
            >
              发送测试通知
            </button>
          </div>
          <p>Token 与账号一同加密保存。通知失败不会改变选课结果。</p>
          <button onClick={() => void act("/browser/notifications")}>
            开启浏览器通知
          </button>
        </div>
        <div className="work-card">
          <h3>旧配置与课程文件</h3>
          <div className="work-row">
            <button
              onClick={() => {
                if (
                  window.confirm(
                    "选择旧 Python 配置目录并导入账号、Cookie、待选、待退、设置与课程？导入的任务保持暂停。",
                  )
                )
                  void act("/desktop/import-legacy");
              }}
            >
              导入旧 Python 配置目录
            </button>
            <button onClick={() => void act("/desktop/import-catalog")}>
              导入课程 JSON
            </button>
            <button onClick={() => void act("/desktop/export-catalog")}>
              导出课程 JSON
            </button>
            <button onClick={() => void act("/desktop/backup")}>
              备份加密配置
            </button>
          </div>
          <p>
            仅将你选择的配置上传到本机后端。导入前保留加密备份；不导出明文账号或
            Token。
          </p>
        </div>
        <div className="work-card">
          <h3>重新抓取课程</h3>
          <div className="work-row">
            <label>
              学期
              <select
                aria-label="抓取学期"
                value={term}
                onChange={(e) => setTerm(Number(e.target.value))}
              >
                {semesters.map(([id]) => <option key={id} value={id}>{semesterName(id)}</option>)}
              </select>
            </label>
            <label>
              指定课程代码（留空抓取全部）
              <input
                aria-label="指定课程代码"
                value={codes}
                onChange={(e) => setCodes(e.target.value)}
                placeholder="多个代码以空格或逗号分隔"
              />
            </label>
            <label className="inline">
              <input
                type="checkbox"
                checked={skipWait}
                onChange={(e) => setSkipWait(e.target.checked)}
              />
              跳过请求间等待
            </label>
            <button
              disabled={!account || view.fetchProgress.running}
              onClick={() => {
                if (
                  window.confirm(
                    codes
                      ? "重新抓取指定课程并更新本地缓存？"
                      : "重新抓取该学期全部课程与教学班？这将访问教务接口。",
                  )
                )
                  void act("/desktop/fetch", { termId: term, codes, skipWait });
              }}
            >
              开始抓取
            </button>
            <button
              disabled={!view.fetchProgress.running}
              onClick={() => void act("/desktop/fetch-stop")}
            >
              停止抓取
            </button>
          </div>
          <p>
            {view.fetchProgress.message}{" "}
            {view.fetchProgress.total
              ? `${view.fetchProgress.current} / ${view.fetchProgress.total}`
              : ""}
          </p>
          <p>完整抓取成功后才替换原快照，停止或失败时保留原数据。</p>
        </div>
      </section>
    );
  return (
    <section className="workspace workspace--logs">
      <div className="work-heading">
        <h2>运行日志</h2>
        <div className="work-row">
          <input
            aria-label="日志筛选"
            placeholder="筛选课程、账号或状态"
            value={logFilter}
            onChange={(e) => setLogFilter(e.target.value)}
          />
          <button onClick={() => void act("/desktop/export-logs")}>
            导出日志
          </button>
          <button onClick={() => void act("/desktop/clear-logs")}>
            清空日志
          </button>
        </div>
      </div>
      <div className="logs" role="log" ref={logsRef} onScroll={event => {
        const element = event.currentTarget;
        followLogs.current = element.scrollHeight - element.scrollTop - element.clientHeight <= 32;
      }}>
        {view.logs
          .filter((l) => l.message.includes(logFilter))
          .slice(-500)
          .map((l) => (
            <div className={l.level} key={l.id}>
              <time>
                {new Date(l.at).toLocaleString("zh-CN", {
                  timeZone: "Asia/Hong_Kong",
                  hour12: false,
                })}
              </time>{" "}
              {l.message}
            </div>
          ))}
      </div>
    </section>
  );
}
